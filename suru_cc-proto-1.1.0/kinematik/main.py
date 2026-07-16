import asyncio
import math
import struct
import time
import uuid
import json
import threading
import os
import sys
from collections import deque
import pandas as pd
from typing import List, Optional, Dict, Any
from pathlib import Path
from pyproj import Transformer
from pydantic import BaseModel
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, BackgroundTasks, HTTPException, Response, Request
from fastapi.middleware.cors import CORSMiddleware
from dataclasses import replace
import numpy as np
from pymavlink.dialects.v20 import common as mavlink_common

# Add project root, planning, and kinematik directories to Python's system path to resolve imports
PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.append(str(PROJECT_ROOT))
sys.path.append(str(PROJECT_ROOT / "planning"))
sys.path.append(str(PROJECT_ROOT / "kinematik"))

# Modüllerin
from formation import FORMATIONS, rotate_offset, formation_bounding_radius
# Eski planning/ paketi (pipeline_config, build_roadmap, fast_create_path,
# TerrainMap3D, GlobalTerrainMosaic) RouteCore planlayıcısıyla değiştirildi — bkz.
# kinematik/route_adapter.py (d:/pathplanning/route_core paketini kullanır: CSR store +
# array A* + raw-path gate + fillet smoothing + no-fly zone maskeleri).
import route_adapter
import route_map
from shapely.geometry import Point

from alarms import AlarmManager, TelemetrySnapshot

app = FastAPI(title="UAV Swarm Orchestrator")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ==============================================================================
# 1. API VERİ MODELLERİ (Frontend Sözleşmesi)
# ==============================================================================
class GeoPoint(BaseModel):
    lat: float
    lon: float
    alt: float

class MissionPayload(BaseModel):
    start: GeoPoint
    goal: GeoPoint
    formation: str = "V"
    N: int = 5
    restricted_areas: Optional[List[Dict[str, Any]]] = None
    # Kullanıcının haritada çizdiği çok noktalı rotanın start/goal ARASINDAKİ ara
    # noktaları (sırayla ziyaret edilir) — bkz. _run_route_planner (bacak bacak planlama). None/boş ise
    # eskisi gibi start->goal arası backend'in kendi roadmap'i doğrudan planlar.
    waypoints: Optional[List[GeoPoint]] = None
    # "Çember At" komutu — verilirse `goal` çemberin KENAR (yaklaşım) noktası
    # sayılır: sürü önce oraya normal rota/kaçınmayla gider, vardığında YENİ
    # bir komut verilene kadar bu merkez etrafında sonsuza dek döner (bkz.
    # _run_route_planner'in dairesel kuyruk eklemesi,
    # CoordinatedUAVEngine.orbit_loop_start_idx).
    orbit_center: Optional[GeoPoint] = None
    orbit_radius_m: Optional[float] = None


def validate_mission_payload(payload: MissionPayload):
    if payload.formation not in FORMATIONS:
        allowed = ", ".join(sorted(FORMATIONS))
        raise ValueError(f"Gecersiz formasyon: {payload.formation}. Izin verilenler: {allowed}")
    if payload.N < 1:
        raise ValueError("N en az 1 olmali.")
    if payload.N > 50:
        raise ValueError("Prototip backend icin N en fazla 50 olmali.")
    named_points = [("baslangic", payload.start), ("hedef", payload.goal)]
    named_points += [(f"ara nokta {i + 1}", wp) for i, wp in enumerate(payload.waypoints or [])]
    if payload.orbit_center is not None:
        named_points.append(("cember merkezi", payload.orbit_center))
        if payload.orbit_radius_m is None or not math.isfinite(payload.orbit_radius_m) or payload.orbit_radius_m <= 0:
            raise ValueError("Cember yaricapi (orbit_radius_m) pozitif ve sonlu bir sayi olmali.")
    for label, point in named_points:
        if not (-90 <= point.lat <= 90 and -180 <= point.lon <= 180):
            raise ValueError(f"{label} koordinati gecersiz lat/lon araliginda.")
        if not math.isfinite(point.alt):
            raise ValueError(f"{label} irtifasi sonlu bir sayi olmali.")


# ==============================================================================
# 2. GLOBAL DURUM (STATE) YÖNETİMİ
# ==============================================================================
active_missions: dict[str, 'SwarmEngine'] = {}
mission_statuses: dict[str, str] = {}
mission_route_packets: dict[str, bytes] = {}
# Frontend'den /plan'e GERÇEKTEN gelen ham payload'ı (formation, N, start/goal,
# yasak bölgeler, ara noktalar, çember bilgisi) mission_id'ye göre saklar —
# SADECE /debug/missions görünümü için (bkz. api_plan), hiçbir planlama
# mantığı buna bağlı değil. dict insertion-order (Python 3.7+) sayesinde en
# son eklenen mission son sırada durur, view bunu ters çevirip gösterir.
MISSION_REQUEST_LOG_MAX = 200
mission_requests: dict[str, dict] = {}
# NoSafeRawPathError'ın (bkz. plan_mission_task'in except bloğu) örnek nokta/
# segmentlerini lat/lon'a çevrilmiş hâliyle saklar — SADECE /debug/missions'ın
# haritada gösterebilmesi için, hiçbir planlama mantığı buna bağlı değil.
mission_failure_geometry: dict[str, dict] = {}


# Global CONFIG ve PRM yapısını ezerken race-condition olmaması için kilit
planning_lock = threading.Lock()


def encode_route_packet(latlon_rows):
    """MAVLink-benzeri kompakt rota paketi: GPLN v1 + int32 lat/lon + float alt."""
    rows = list(latlon_rows)
    if len(rows) > 65535:
        raise ValueError("Rota paketi 65535 waypoint sinirini asiyor.")
    payload = bytearray(struct.pack("<4sBH", b"GPLN", 1, len(rows)))
    for row in rows:
        lat_i = int(round(float(row["latitude"]) * 1e7))
        lon_i = int(round(float(row["longitude"]) * 1e7))
        alt = float(row["altitude_msl"])
        payload.extend(struct.pack("<iif", lat_i, lon_i, alt))
    return bytes(payload)


# frontend'in mavlinkDecoder.js'i (mavlink-mappings kütüphanesinden üretilmiş
# gerçek CRC_EXTRA/alan tablolarını kullanır) ile birebir bit-uyumlu olduğu
# doğrulandı: GLOBAL_POSITION_INT (msgid 33) için pymavlink'in crc_extra'sı
# (104) ile frontend'in MSG_ID_MAGIC_NUMBER[33]'ü (104) eşleşiyor, alan
# sırası/tipleri de (time_boot_ms, lat, lon, alt, relative_alt, vx, vy, vz,
# hdg) aynı. Eskiden burada backend'in kendi uydurma "SWM" binary paketi
# gönderiliyordu (gerçek MAVLink DEĞİLDİ) — frontend'in zaten hazır olan
# gerçek MAVLink v2 çözücüsü hiç kullanılamıyordu.
_mavlink = mavlink_common.MAVLink(None, srcSystem=1, srcComponent=1)
_mavlink_seq = 0


def encode_swarm_mavlink_batch(swarm) -> bytes:
    """Sürüdeki her UAV için bir GLOBAL_POSITION_INT, bir SYS_STATUS ve bir
    BATTERY_STATUS MAVLink v2 çerçevesi üretir, hepsini tek bir WS mesajında
    ardışık olarak birleştirir (mavlinkDecoder.js#decodeMavlinkBatch'in
    beklediği format). sysid = i+1 — frontend'in
    useHybridEngine.js#sysidToAircraftId eşlemesiyle (orijinal filo dizisindeki
    1-tabanlı indeks) aynı kural.

    SYS_STATUS: pil bilgisini (uav.battery — CoordinatedUAVEngine'in HER
    tick'te gerçekten hesapladığı, 100'den başlayıp uçuş süresince azalan
    GERÇEK bir değer) taşıyan standart MAVLink mesajı — battery_remaining
    alanı (%, 0-100).
    BATTERY_STATUS: yakıt bilgisini (uav.fuel — battery'den BAĞIMSIZ, AYNI
    şekilde gerçekten azalan bir kaynak) taşır — battery_remaining alanı
    burada "yakıt tankı" anlamında kullanılıyor (id=0, tek "battery" örneği).
    Ölçülmeyen/modellenmeyen diğer alanlar (her iki mesajda da: voltaj, akım,
    CPU yükü, sıcaklık vb.) MAVLink spesifikasyonunun "bilinmiyor" sentinel
    değerleriyle (UINT16_MAX, -1) işaretlenir — sahte bir sayı UYDURULMAZ.
    """
    global _mavlink_seq
    now_ms = int(time.time() * 1000) & 0xFFFFFFFF
    frames = bytearray()

    for i, uav in enumerate(swarm.uavs):
        lon, lat = swarm.geo_transformer.transform(float(uav.x), float(uav.y))
        # yaw, CoordinatedUAVEngine.update()'te AYNI atan2(dy,dx) kuralıyla
        # üretiliyor (bkz. main.py'nin fly_towards'ı) — burada tersine
        # çevirip vx/vy'yi speed*cos/sin(yaw) ile yeniden kurmak, frontend'in
        # Math.hypot(vx,vy) ile hesapladığı hız büyüklüğünün uav.speed'e
        # (m/s) tam eşit çıkmasını sağlar.
        vx_ms = uav.speed * math.cos(uav.yaw)
        vy_ms = uav.speed * math.sin(uav.yaw)
        # ÖNEMLİ: uav.yaw MATEMATİK açısı (0°=Doğu, SAAT YÖNÜNÜN TERSİNE artar —
        # atan2(dy,dx), UTM x/y üzerinde). MAVLink'in hdg alanı VE frontend'in
        # AircraftLayer.jsx'i PUSULA açısı bekler (0°=Kuzey, SAAT YÖNÜNDE artar).
        # Bu dönüşüm olmadan uçak ikonları ~90° yanlış yöne (gerçek rotanın
        # dikine) bakıyordu.
        hdg_deg = (90.0 - math.degrees(uav.yaw)) % 360.0

        _mavlink.srcSystem = i + 1
        _mavlink_seq = (_mavlink_seq + 1) & 0xFF
        _mavlink.seq = _mavlink_seq

        msg = _mavlink.global_position_int_encode(
            now_ms,
            int(round(lat * 1e7)),
            int(round(lon * 1e7)),
            int(round(float(uav.z) * 1000)),      # alt: mm
            int(round(float(uav.z) * 1000)),      # relative_alt: mm (zemin referansı ayrı taşınmıyor)
            int(round(vx_ms * 100)),               # cm/s
            int(round(vy_ms * 100)),               # cm/s
            0,                                       # vz: cm/s (dikey hız ayrı izlenmiyor)
            int(round(hdg_deg * 100)) % 36000,     # centidegree
        )
        frames.extend(msg.pack(_mavlink))

        _mavlink_seq = (_mavlink_seq + 1) & 0xFF
        _mavlink.seq = _mavlink_seq
        battery_msg = _mavlink.sys_status_encode(
            0, 0, 0,           # onboard_control_sensors_present/enabled/health — hiç sensör modellenmiyor
            0,                  # load: CPU yükü — modellenmiyor
            0xFFFF,             # voltage_battery: bilinmiyor (MAVLink "unknown" sentinel'i)
            -1,                 # current_battery: bilinmiyor
            int(round(max(0.0, min(100.0, uav.battery)))),  # battery_remaining (%) — GERÇEK, uav.battery'den
            0, 0, 0, 0, 0, 0,   # drop_rate_comm/errors_* — izlenmiyor
        )
        frames.extend(battery_msg.pack(_mavlink))

        _mavlink_seq = (_mavlink_seq + 1) & 0xFF
        _mavlink.seq = _mavlink_seq
        fuel_msg = _mavlink.battery_status_encode(
            0, 0, 0,                       # id, battery_function, type — hiçbiri anlamlı şekilde modellenmiyor
            32767,                          # temperature: bilinmiyor (INT16_MAX sentinel'i)
            [0xFFFF] * 10,                  # voltages: bilinmiyor (hücre başına "yok" sentinel'i)
            -1, -1, -1,                     # current_battery/current_consumed/energy_consumed: bilinmiyor
            int(round(max(0.0, min(100.0, uav.fuel)))),  # battery_remaining (%) — GERÇEK, uav.fuel'den ("yakıt tankı")
        )
        frames.extend(fuel_msg.pack(_mavlink))

    return bytes(frames)


# Bir mission'ın SON N tick'inde GERÇEKTEN gönderilen paketlerin (ham
# alanlar + bunlardan türetilen wire-row) yakalandığı, sınırlı boyutlu
# (bounded) bir tampon — SADECE /debug/missions sayfasının "Paket İzleyici"
# sekmesi için (bkz. capture_swarm_packet_snapshot), hiçbir uçuş/telemetri
# mantığını etkilemez. deque(maxlen=...) en eski kaydı OTOMATİK atar —
# sınırsız büyümez.
MISSION_PACKET_LOG_MAX = 2000  # 50Hz'de ~40 saniyelik geçmiş
mission_packet_log: dict[str, deque] = {}


def capture_swarm_packet_snapshot(mission_id: str, swarm, packet_bytes: int | None = None) -> None:
    """encode_swarm_mavlink_batch'in BU TICK'TE GERÇEKTEN gönderdiği ile
    AYNI değerleri (yeniden hesaplayarak — MAVLink baytlarını tekrar
    ÇÖZMEDEN) hem "ham" (İHA'nın o anki gerçek konum/hız/pil/yakıt alanları)
    hem "wireRow" (frontend'in mavlinkMessagesToWireRows'unun ÜRETTİĞİ İLE
    AYNI şekil) olarak saklar — kullanıcı /debug/missions sayfasında bu
    paketleri tek tek (ileri/geri) gezebilir. packet_bytes: bu tick'te WS
    üzerinden GERÇEKTEN gönderilen MAVLink batch'inin toplam bayt boyutu
    (çağıran taraf zaten encode_swarm_mavlink_batch'i hesaplayıp gönderdiği
    için burada YENİDEN hesaplanmaz, olduğu gibi alınır) — None ise (örn.
    doğrudan test amaçlı çağrılmışsa) paket boyutu bilinmiyor sayılır.
    """
    aircraft = []
    for i, uav in enumerate(swarm.uavs):
        lon, lat = swarm.geo_transformer.transform(float(uav.x), float(uav.y))
        vx_ms = uav.speed * math.cos(uav.yaw)
        vy_ms = uav.speed * math.sin(uav.yaw)
        hdg_deg = (90.0 - math.degrees(uav.yaw)) % 360.0
        speed_kmh = math.hypot(vx_ms, vy_ms) * 3.6
        battery_pct = round(max(0.0, min(100.0, uav.battery)), 1)
        fuel_pct = round(max(0.0, min(100.0, uav.fuel)), 1)
        aircraft.append({
            "aircraftId": i + 1,
            "raw": {
                "lat": round(float(lat), 7), "lon": round(float(lon), 7),
                "alt_m": round(float(uav.z), 2), "hdg_deg": round(hdg_deg, 2),
                "vx_ms": round(vx_ms, 3), "vy_ms": round(vy_ms, 3),
                "battery_remaining_pct": battery_pct, "fuel_remaining_pct": fuel_pct,
            },
            "wireRow": [
                i + 1, swarm.formation_name, round(float(lat), 7), round(float(lon), 7),
                round(float(uav.z), 2), round(hdg_deg, 2), round(speed_kmh, 2),
                fuel_pct, battery_pct,
            ],
        })
    log = mission_packet_log.setdefault(mission_id, deque(maxlen=MISSION_PACKET_LOG_MAX))
    log.append({"t": time.time(), "bytes": packet_bytes, "aircraft": aircraft})


def _mission_restricted_geojson(payload: MissionPayload):
    if not payload.restricted_areas:
        return None
    return {"type": "FeatureCollection", "features": payload.restricted_areas}


def _point_payload(point: GeoPoint):
    return point.model_dump() if hasattr(point, "model_dump") else point.dict()


def _run_route_planner(mission_id: str, payload: MissionPayload, csv_path: str):
    """RouteCore planlayıcısıyla (bkz. route_adapter.py) tam rota üretir; eski
    _run_global_planner_in_process ile AYNI mission-dizini artefaktlarını
    (request.json, restricted.geojson, path_latlon.csv, path_meta.json) yazar,
    mission_route_packets'i doldurur ve SwarmEngine'in beklediği meta'yı
    (dst_crs, orbit_loop_start_idx, restricted_geometry) döndürür.

    Ara noktalar bacak bacak planlanır; yasak bölgeler RouteCore'nin idempotent zone
    maskesiyle SADECE bu görev süresince uygulanır; her bacak RouteCore'nin raw-path
    gate + final validation güvencesinden geçer (smoothing güvensiz rotayı
    maskeleyemez)."""
    mission_dir = PROJECT_ROOT / "kinematik" / "missions" / mission_id
    mission_dir.mkdir(parents=True, exist_ok=True)

    restricted_geojson = _mission_restricted_geojson(payload)
    if restricted_geojson:
        with open(mission_dir / "restricted.geojson", "w", encoding="utf-8") as f:
            json.dump(restricted_geojson, f, ensure_ascii=False)

    request = {
        "start": _point_payload(payload.start),
        "goal": _point_payload(payload.goal),
        "waypoints": [_point_payload(wp) for wp in (payload.waypoints or [])],
        "restricted_features": payload.restricted_areas or [],
        "orbit_center": _point_payload(payload.orbit_center) if payload.orbit_center is not None else None,
        "orbit_radius_m": payload.orbit_radius_m,
        # formasyon yarıçapı YATAY tampon olarak yasak bölgelere eklenir (eski
        # backend'in formation_radius_m -> effective_horizontal_safety_distance
        # düzeltmesinin karşılığı; z offsetleri hep 0, dikeye eklenmez).
        "formation_radius_m": formation_bounding_radius(payload.formation, payload.N, 15.0),
    }
    with open(mission_dir / "request.json", "w", encoding="utf-8") as f:
        json.dump(request, f, ensure_ascii=False, indent=2)

    meta = route_adapter.plan_route_mission(mission_id, request, csv_path)

    latlon_rows = meta.pop("latlon_rows")
    with open(mission_dir / "path_latlon.csv", "w", encoding="utf-8") as f:
        f.write("latitude,longitude,altitude_msl\n")
        for r in latlon_rows:
            f.write(f"{r['latitude']:.7f},{r['longitude']:.7f},{r['altitude_msl']:.2f}\n")

    restricted_geometry = meta.pop("restricted_geometry")
    with open(mission_dir / "path_meta.json", "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    mission_route_packets[mission_id] = encode_route_packet(latlon_rows)
    # shapely geometrisi JSON'a yazılamaz — sadece çağırana (SwarmEngine'e
    # GEOFENCE_BREACH alarmı için) bellek-içi aktarılır.
    meta["restricted_geometry"] = restricted_geometry
    return meta

# ==============================================================================
# 3. KİNEMATİK MOTORLAR
# ==============================================================================
# Pil/yakıt azalma hızı — CoordinatedUAVEngine.update()/_fly_towards() HER
# çağrıldığında `- BATTERY_DRAIN_PER_SECOND * dt` uygulanır. dt'ler üzerinden
# toplandığında GERÇEK ZAMANDA saniyede %1 (0.01) azalma anlamına gelir (canlı
# testte doğrulandı: 1000 simüle saniyede %100'den %90'a düştü). Frontend'in
# ARTIK hiçbir "tahmini azalma hızı" varsaymasına gerek yok — bu sabit,
# backend'in KENDİ gerçek simülasyon hızıdır, battery/fuel ETA hesapları
# (bkz. SwarmEngine.get_derived_metrics) bunu kullanır.
BATTERY_DRAIN_PER_SECOND = 0.01
# frontend'in eski (silinmiş) services/TelemetryData.js#RTB_BATTERY_THRESHOLD
# ile AYNI değer — RTB'yi TETİKLEYEN eşik (şu an bu tetikleme hâlâ frontend'de,
# bkz. useHybridEngine.js; burada SADECE "eşiğe kaç dakika kaldı" tahmini için kullanılır).
RTB_BATTERY_THRESHOLD_PCT = 15.0
# Risk skoru hesabı için (eski, silinmiş SIM motorunun computeFuelBatteryRisk'iyle
# AYNI eşikler/formül — bkz. SwarmEngine.get_derived_metrics).
LOW_FUEL_THRESHOLD_PCT = 20.0
LOW_BATTERY_RISK_THRESHOLD_PCT = 20.0


def compute_risk_score(battery_pct: float, fuel_pct: float) -> float:
    """0-100 risk skoru — battery/fuel ikisinden HANGİSİ eşiğe daha yakınsa
    (oranca) onu esas alır. Eski (silinmiş) frontend SIM'inin
    computeFuelBatteryRisk'iyle BİREBİR AYNI formül — artık istemci tarafında
    DEĞİL, burada, backend'in GERÇEK battery/fuel değerleriyle hesaplanıyor.
    """
    fuel_ratio = max(0.0, (LOW_FUEL_THRESHOLD_PCT - fuel_pct) / LOW_FUEL_THRESHOLD_PCT)
    battery_ratio = max(0.0, (LOW_BATTERY_RISK_THRESHOLD_PCT - battery_pct) / LOW_BATTERY_RISK_THRESHOLD_PCT)
    return round(min(100.0, max(fuel_ratio, battery_ratio) * 100.0), 1)


class CoordinatedUAVEngine:
    # orbit_loop_start_idx: verilirse (bkz. main.py'nin orbit mission desteği,
    # _run_route_planner'in path'e eklediği dairesel kuyruk),
    # rota bittiğinde uçak DURMAK yerine bu indekse SARAR — yani CSV'nin son
    # kısmı (dairesel kuyruk) sonsuza dek tekrar tekrar dolanılır. Takipçiler
    # bu döngüyü AYRICA bilmek zorunda değil: onlar kendi .update()'lerini hiç
    # çağırmaz, SADECE bu (lider/center_uav) nesnenin x/y/yaw'ına göre
    # SwarmEngine._fly_towards ile göreli formasyon offsetini takip ederler —
    # lider sonsuza dek dönerse takipçiler de (mevcut rotate_offset/feedforward
    # mekanizmasıyla, bkz. SwarmEngine.update) doğal olarak onunla dönmeye devam eder.
    def __init__(self, utm_csv_path: str, orbit_loop_start_idx: int | None = None):
        self.df_utm = pd.read_csv(utm_csv_path)
        self.total_points = len(self.df_utm)
        self.orbit_loop_start_idx = orbit_loop_start_idx

        self.x = self.df_utm.iloc[0]['x']
        self.y = self.df_utm.iloc[0]['y']
        self.z = self.df_utm.iloc[0]['z']

        self.roll, self.pitch, self.yaw = 0.0, 0.0, 0.0
        self.yaw_rate = 0.0

        self.current_idx = 0
        self.status = "READY"
        self.battery = 100.0
        # Battery'den (elektronik güç) TAMAMEN BAĞIMSIZ, ayrı bir kaynak —
        # menzil (range) tahmini buna dayanır. Eskiden (silinmiş SIM'de) sadece
        # istemci tarafında sahte olarak vardı; artık backend'in KENDİ gerçek
        # simülasyonunun bir parçası.
        self.fuel = 100.0

        self.V_max = 25.0
        self.speed = 0.0  # Smooth dynamic speed
        self.gamma_max = math.radians(15)
        self.roll_max = math.radians(30)
        self.g = 9.81
        self.look_ahead_distance = 12.0

        # Bu uçağın en son BAŞARIYLA güncellendiği an (time.monotonic()) —
        # alarms/rules.py#ConnectionLostRule'un CONNECTION_LOST alarmı için
        # "son telemetriden bu yana geçen süre"yi hesaplamakta kullanılır
        # (bkz. SwarmEngine.update()/_fly_towards()'daki güncelleme).
        self.last_ok_update_ts = time.monotonic()

    def update(self, dt: float):
        self.last_ok_update_ts = time.monotonic()
        if self.status != "FLYING":
            self.speed = 0.0
            return
        if self.current_idx >= self.total_points:
            if self.orbit_loop_start_idx is not None:
                # Çember (orbit) modu — rota bitince BAŞA (dairesel kuyruğun
                # başlangıcına) SAR, durma. Yeni bir komut (backend'de bu
                # mission'ın WS bağlantısı kapatılıp yerine yenisi açılana
                # kadar) gelmez, frontend zaten "yeni hedef" verildiğinde bu
                # mission'ı terk edip yeni bir POST /plan başlatıyor (bkz.
                # useHybridEngine.js#dispatchToBackend'in redirect mantığı).
                self.current_idx = self.orbit_loop_start_idx
            else:
                self.speed = 0.0
                return

        target_x = self.df_utm.iloc[self.current_idx]['x']
        target_y = self.df_utm.iloc[self.current_idx]['y']
        target_z = self.df_utm.iloc[self.current_idx]['z']

        dx = target_x - self.x
        dy = target_y - self.y
        dz = target_z - self.z
        distance = math.sqrt(dx**2 + dy**2 + dz**2)

        if distance < self.look_ahead_distance:
            self.current_idx += 1
            return

        # 1. Coordinated Turn Speed Limit based on turn rate
        # V_safe = g * tan(roll_max) / |yaw_rate|
        if abs(self.yaw_rate) > 0.01:
            v_safe = (self.g * math.tan(self.roll_max)) / abs(self.yaw_rate)
            V_target = min(self.V_max, max(5.0, v_safe))
        else:
            V_target = self.V_max

        # 2. Smooth Acceleration/Deceleration (max_accel = 4.0 m/s^2)
        max_accel = 4.0
        dv = V_target - self.speed
        accel_step = max_accel * dt
        if abs(dv) > accel_step:
            self.speed += math.copysign(accel_step, dv)
        else:
            self.speed = V_target

        vx = (dx / distance) * self.speed
        vy = (dy / distance) * self.speed
        vz = (dz / distance) * self.speed
        
        actual_gamma = math.asin(vz / self.speed) if self.speed > 0 else 0.0
        if abs(actual_gamma) > self.gamma_max:
            actual_gamma = math.copysign(self.gamma_max, actual_gamma)
            vz = self.speed * math.sin(actual_gamma)
            v_xy_mag = self.speed * math.cos(actual_gamma)
            old_v_xy_mag = math.sqrt(vx**2 + vy**2)
            if old_v_xy_mag > 0:
                vx = (vx / old_v_xy_mag) * v_xy_mag
                vy = (vy / old_v_xy_mag) * v_xy_mag

        self.x += vx * dt
        self.y += vy * dt
        self.z += vz * dt
        self.battery = max(0.0, self.battery - BATTERY_DRAIN_PER_SECOND * dt)
        self.fuel = max(0.0, self.fuel - BATTERY_DRAIN_PER_SECOND * dt)

        if math.fabs(vx) > 0.01 or math.fabs(vy) > 0.01:
            old_yaw = self.yaw
            self.yaw = math.atan2(vy, vx)
            self.yaw_rate = (self.yaw - old_yaw) / dt
            
            calculated_roll = math.atan2(self.yaw_rate * self.speed, self.g)
            self.roll = max(-self.roll_max, min(self.roll_max, calculated_roll))
            
        self.pitch = actual_gamma


class SwarmEngine:
    def __init__(
        self, utm_csv_path: str, N: int, formation_name: str, d: float, crs,
        orbit_loop_start_idx: int | None = None, restricted_geometry=None,
    ):
        self.N = N
        self.d = d
        # Kullanıcının bu mission için çizdiği yasak bölge(ler) — terrain'in
        # dst_crs'ine (yani self.uavs[i].x/y ile AYNI UTM izdüşümüne) zaten
        # reprojekte edilmiş bir shapely geometrisi (bkz.
        # _run_route_planner'in meta["restricted_geometry"]'si).
        # None ise (bölge çizilmemiş) GEOFENCE_BREACH hiçbir zaman tetiklenmez.
        self.restricted_geometry = restricted_geometry
        # Her uçak için AYRI bir AlarmManager — alarm durumu (aktif/pasif,
        # id, timestamp) uçaklar arasında KARIŞMAZ (bkz. alarms/manager.py).
        self.alarm_managers = [AlarmManager() for _ in range(N)]
        # SADECE lider (center_uav) döngüyü bilir — takipçiler kendi
        # .update()'lerini hiç çağırmaz (bkz. CoordinatedUAVEngine'in dosya
        # başı yorumu), o yüzden onlara orbit_loop_start_idx VERİLMEZ.
        self.center_uav = CoordinatedUAVEngine(utm_csv_path, orbit_loop_start_idx=orbit_loop_start_idx)
        self.uavs = [CoordinatedUAVEngine(utm_csv_path) for _ in range(N)]
        # ÖNEMLİ (DÜZELTME 3 — asıl kök neden): takipçiler eskiden liderle
        # AYNI V_max'a (25.0) sahipti. Lider tepe hızda seyrederken bir
        # takipçinin (formasyon slotuna göre) yanal/boyuna KONUM HATASINI
        # düzeltebilmesi için liderin hızının ÜSTÜNDE bir hız payına ihtiyacı
        # var — aksi halde "istenen hız" (lider hızı + düzeltme terimi) her
        # zaman V_max'a KIRPILIYOR, düzeltme bileşeni SEYRELİYOR ve takipçi
        # asla tam offsete YERLEŞEMİYOR. Bu, özden BÜYÜK (echelon/hilal gibi
        # geniş yarıçaplı) formasyonlarda kalıcı, yarıçapla orantılı bir
        # sapma olarak görünüyordu ("V/eşkiyat/hilal her yönde doğru şekli
        # almalı" şikayeti) — yön DEĞİL, formasyonun o yöndeki rotada ne kadar
        # düzeltme gerektirdiği belirleyiciydi. %35 hız payı, tipik formasyon
        # yarıçaplarında (100m'ye kadar) saniyeler içinde tam yakınsama için yeterli.
        for uav in self.uavs:
            uav.V_max = self.center_uav.V_max * 1.35
        self.geo_transformer = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)

        self.center_uav.yaw_rate = 0.0
        self.set_formation(formation_name)

    def set_formation(self, formation_name: str):
        self.formation_name = formation_name
        self.offsets = FORMATIONS[formation_name](self.N, self.d)
        self.max_offset = formation_bounding_radius(formation_name, self.N, self.d)
        
        for i in range(self.N):
            x_rot, y_rot, z_rot = rotate_offset(self.offsets[i], self.center_uav.yaw)
            self.uavs[i].x = self.center_uav.x + x_rot
            self.uavs[i].y = self.center_uav.y + y_rot
            self.uavs[i].z = self.center_uav.z + z_rot

    def start_flight(self):
        self.center_uav.status = "FLYING"
        for uav in self.uavs:
            uav.status = "FLYING"

    def update(self, dt: float):
        if self.center_uav.status != "FLYING":
            return

        original_v_max = self.center_uav.V_max
        if abs(self.center_uav.yaw_rate) > 1e-3:
            R_turn = self.center_uav.V_max / abs(self.center_uav.yaw_rate)
            effective_v_max = original_v_max * (R_turn / (R_turn + self.max_offset))
            self.center_uav.V_max = max(5.0, effective_v_max)

        # ÖNEMLİ (uçak-uçak izolasyon): lider güncellemesi başarısız olursa
        # (beklenmedik bir sayısal hata — sıfıra bölme, NaN vb.) bunu
        # YAKALAYIP SADECE bu sürünün liderini durduruyoruz — aksi halde
        # istisna simulation_loop'un TÜM sürüleri güncelleyen ortak döngüsüne
        # kadar yükselip HERKESİN telemetrisini kalıcı olarak dondururdu.
        try:
            self.center_uav.update(dt)
        except Exception as e:
            print(f"[HATA] Lider UAV güncellemesi başarısız — SADECE bu uçak durduruldu: {e}")
            self.center_uav.status = "ERROR"
        self.center_uav.V_max = original_v_max

        # Takipçilerin izlediği formasyon "slotu" lider ilerledikçe SÜREKLİ
        # ileri kayar — _fly_towards'a liderin o anki hızını feedforward
        # olarak veriyoruz (bkz. o fonksiyonun dosya başı yorumu).
        leader_vx = self.center_uav.speed * math.cos(self.center_uav.yaw)
        leader_vy = self.center_uav.speed * math.sin(self.center_uav.yaw)
        # ÖNEMLİ (DÜZELTME 2): rota tam düz bir çizgi DEĞİL — roadmap tabanlı
        # gerçek rotalar her zaman az da olsa kavis içerir (lider yaw_rate'i
        # tam sıfır değildir). Lider dönerken formasyon offseti de ONUNLA
        # BİRLİKTE döner (rotate_offset her tick yeniden hesaplanıyor) — bu,
        # merkezden UZAK uçaklar için (büyük yarıçap × açısal hız) ekstra bir
        # TEĞETSEL hız gerektirir. Sadece düz-hareket feedforward'ı (yukarısı)
        # bunu karşılamadığından, SADECE-ORANTISAL denetleyici sabit açısal
        # hızlı bir dönüşte KALICI bir gecikme hatası biriktiriyordu (yarıçapla
        # orantılı — tam "uzak uçaklar V/eşkiyat/hilalden dışarı taşıyor"
        # şikayetiyle örtüşüyordu, yönle DEĞİL rotanın o yöndeki kavis
        # miktarıyla ilişkiliydi). Rijit-cisim kinematiği: offset (ox,oy)
        # noktasının ω açısal hızlı dönüşten kaynaklanan ek hızı ω×(ox,oy) =
        # (-ω·oy, ω·ox)'tir — bu, aşağıda her uçağın feedforward'ına ayrı
        # ayrı eklenir (offset büyüklüğüne göre otomatik ölçeklenir).
        omega = self.center_uav.yaw_rate

        for i in range(self.N):
            target_offset = rotate_offset(self.offsets[i], self.center_uav.yaw)
            target_x = self.center_uav.x + target_offset[0]
            target_y = self.center_uav.y + target_offset[1]
            target_z = self.center_uav.z + target_offset[2]
            ff_vx = leader_vx - omega * target_offset[1]
            ff_vy = leader_vy + omega * target_offset[0]
            # ÖNEMLİ (uçak-uçak izolasyon, devamı): HER takipçi KENDİ try/except'i
            # içinde — döngü tek bir ortak blokta olduğundan, bunu sarmazsak
            # #i'deki bir hata #i+1..N-1'deki takipçilerin hiç güncellenmemesine
            # (bu tick'te "donmasına") yol açardı. Artık sadece o TEK uçak
            # etkileniyor, aynı sürüdeki diğerleri (lider dahil) sorunsuz devam ediyor.
            try:
                self._fly_towards(self.uavs[i], target_x, target_y, target_z, dt, ff_vx, ff_vy)
            except Exception as e:
                print(f"[HATA] Takipçi UAV #{i} güncellemesi başarısız — SADECE bu uçak durduruldu: {e}")
                # status="ERROR" — alarms/rules.py#MotorFailureRule'un GERÇEK
                # bir arızayı (uydurma değil) MOTOR_FAILURE alarmı olarak
                # görebilmesi için (bkz. _evaluate_alarms/telemetry adapter).
                self.uavs[i].status = "ERROR"

        # Bu tick'te güncellenmiş TÜM uçakların telemetrisi üzerinden alarm
        # kurallarını değerlendir — bkz. dosya başı "alarms" paket yorumu.
        self._evaluate_alarms()

    def _build_telemetry_snapshot(self, uav) -> TelemetrySnapshot:
        """Bir CoordinatedUAVEngine'in o anki durumunu, alarms paketinin
        anlayacağı jenerik TelemetrySnapshot şekline çevirir — bu METOD
        (alarms paketinin KENDİSİ DEĞİL) bu projenin simülasyonuna özel
        "adapter"dır; ileride gerçek İHA telemetrisi entegre edilirse SADECE
        burada (veya onun için yazılacak eşdeğer bir adapter'da) değişiklik
        gerekir, alarms/rules.py ve alarms/manager.py'ye DOKUNULMAZ.

        gps_fix ve motor_rpm için bu simülasyonda GERÇEK bir sinyal
        modellenmiyor — sahte alarm üretmemek için hep "sağlıklı" (gps_fix=
        True, motor_rpm=None → MotorFailureRule bu alanı atlar) varsayılır;
        gerçek telemetri bu alanları doldurduğunda ilgili kurallar kendiliğinden
        devreye girer.
        """
        inside_geofence = True
        if self.restricted_geometry is not None:
            inside_geofence = not self.restricted_geometry.contains(Point(uav.x, uav.y))

        return TelemetrySnapshot(
            battery_pct=uav.battery,
            gps_fix=True,
            speed_mps=uav.speed,
            altitude_m=uav.z,
            motor_rpm=None,
            motor_status="FAILED" if uav.status == "ERROR" else "OK",
            is_flying=uav.status == "FLYING",
            seconds_since_last_update=time.monotonic() - uav.last_ok_update_ts,
            inside_geofence=inside_geofence,
        )

    def _evaluate_alarms(self):
        for i, uav in enumerate(self.uavs):
            self.alarm_managers[i].evaluate(self._build_telemetry_snapshot(uav))

    def get_active_alarms(self) -> list[dict]:
        """Frontend'e /alarms/{mission_id} ile döndürülecek düz liste —
        her alarma, hangi uçağa ait olduğunu belirten aircraftId eklenir
        (bkz. telemetry_rows()'un AYNI 1-tabanlı uçak numaralandırması)."""
        alarms = []
        for i, manager in enumerate(self.alarm_managers):
            for alarm in manager.get_active_alarms():
                alarms.append({**alarm.to_dict(), "aircraftId": i + 1})
        return alarms

    def get_derived_metrics(self) -> dict:
        """Frontend'e /plan/telemetry-extra/{mission_id} ile döndürülecek,
        TAMAMEN backend'de hesaplanmış türetilmiş metrikler — risk skoru,
        battery/fuel ETA'sı (dakika/km) ve mission ilerleme yüzdesi/ETA'sı.
        Frontend bu değerleri OLDUĞU GİBİ gösterir — hiçbir eşik/oran/hız
        VARSAYIMI yapmaz (eskiden — silinmiş SIM'in kalıntısı olarak —
        istemci tarafında TAHMİN edilen bu değerler artık backend'in
        KENDİ gerçek battery/fuel/hız/rota verisinden hesaplanıyor).
        """
        aircraft = []
        for i, uav in enumerate(self.uavs):
            fuel_seconds_remaining = uav.fuel / BATTERY_DRAIN_PER_SECOND if uav.fuel > 0 else 0.0
            fuel_range_km = (fuel_seconds_remaining * uav.speed) / 1000.0
            battery_minutes_remaining = max(0.0, (uav.battery - RTB_BATTERY_THRESHOLD_PCT) / BATTERY_DRAIN_PER_SECOND / 60.0)
            aircraft.append({
                "aircraftId": i + 1,
                "riskScore": compute_risk_score(uav.battery, uav.fuel),
                "batteryMinutesRemaining": round(battery_minutes_remaining, 1),
                "fuelRangeKm": round(fuel_range_km, 1),
            })

        # Mission ilerlemesi/ETA'sı LİDERİN (center_uav) planlanan rota
        # üzerindeki GERÇEK konumundan hesaplanır — takipçiler kendi
        # rotalarını hesaplamaz (bkz. _fly_towards'ın dosya başı yorumu),
        # o yüzden "sürünün ilerlemesi" anlamlı tek referans liderdir.
        total_points = self.center_uav.total_points
        current_idx = min(self.center_uav.current_idx, total_points)
        progress = min(1.0, max(0.0, current_idx / total_points)) if total_points > 0 else 1.0

        remaining_m = 0.0
        if current_idx < total_points:
            xs = self.center_uav.df_utm['x'].to_numpy()
            ys = self.center_uav.df_utm['y'].to_numpy()
            zs = self.center_uav.df_utm['z'].to_numpy()
            # Lider şu an bir sonraki waypoint'e (current_idx) doğru YOLDA —
            # önce KENDİ o anki konumundan bu hedefe olan KISMİ mesafe
            # eklenir, sonra current_idx'ten sona kadar TAM bacaklar toplanır.
            # Bu kısmi mesafe olmadan (eski hâli) uçak henüz varmadan hemen
            # ÖNCE (son bacakta current_idx==total_points-1 iken) ETA yanlışlıkla
            # 0'a düşüyordu.
            remaining_m += math.sqrt(
                (xs[current_idx] - self.center_uav.x) ** 2
                + (ys[current_idx] - self.center_uav.y) ** 2
                + (zs[current_idx] - self.center_uav.z) ** 2
            )
            for j in range(current_idx, total_points - 1):
                remaining_m += math.sqrt(
                    (xs[j + 1] - xs[j]) ** 2 + (ys[j + 1] - ys[j]) ** 2 + (zs[j + 1] - zs[j]) ** 2
                )
        eta_seconds = (remaining_m / self.center_uav.speed) if self.center_uav.speed > 1e-3 else None

        # orbit_loop_start_idx VARSA rota sonsuza dek döner (bkz.
        # CoordinatedUAVEngine.update()'in orbit dalı) — bu mission ASLA
        # "DONE" olmaz, sürekli "ACTIVE" kalır (gerçek davranışla tutarlı).
        is_orbiting = self.center_uav.orbit_loop_start_idx is not None
        mission_status = "DONE" if (progress >= 1.0 and not is_orbiting) else "ACTIVE"

        return {
            "aircraft": aircraft,
            "mission": {
                "progress": round(progress, 4),
                "etaSeconds": round(eta_seconds, 1) if eta_seconds is not None else None,
                "status": mission_status,
            },
        }

    def _fly_towards(self, uav, tx, ty, tz, dt, base_vx=0.0, base_vy=0.0):
        """
        ÖNEMLİ (DÜZELTME): Hedef (tx,ty,tz) formasyon uçuşunda SABİT bir nokta
        DEĞİL — lider ilerledikçe sürekli aynı yönde kayan bir slottur. Eski
        kod hızı SADECE ham mesafeye göre (`distance / dt`) hesaplıyordu; bu,
        hedefin SABİT olduğu varsayımıyla doğrudur ama HAREKETLİ bir hedef
        için yanlıştır: takipçi yaklaştıkça `distance` küçülür, hesaplanan hız
        da küçülür — takipçi TAM YETİŞECEĞİ ANDA yavaşlıyordu, ama slot aynı
        hızda kaçmaya devam ettiğinden hemen geride kalıyor, mesafe yeniden
        açılıyor, tekrar hızlanıyordu. Bu sonsuz salınım, DÜZ UÇUŞTA BİLE
        formasyonun hiçbir zaman sabit bir V şeklinde oturmayıp dağınık
        görünmesine yol açıyordu ("V formasyonu bozuk" şikâyeti).
        Düzeltme: istenen hıza, liderin o anki hızı (base_vx/base_vy,
        FEEDFORWARD) eklenir — pozisyon hatası sıfır olsa bile takipçi zaten
        doğru hızda hareket eder; ham mesafe terimi (k_pos ile) SADECE
        yetişme (geri-besleme) düzeltmesi olarak üstüne eklenir.
        """
        uav.last_ok_update_ts = time.monotonic()
        dx, dy, dz = tx - uav.x, ty - uav.y, tz - uav.z
        distance = math.sqrt(dx**2 + dy**2 + dz**2)

        k_pos = 1.5  # pozisyon hatası kazancı (1/s) — yetişme agresifliği
        desired_vx = base_vx + k_pos * dx
        desired_vy = base_vy + k_pos * dy
        desired_vz = k_pos * dz
        desired_speed = math.sqrt(desired_vx**2 + desired_vy**2 + desired_vz**2)

        # Sadece hem konum hatası HEM de istenen hız sıfıra yakınsa dur —
        # lider hareket ederken (base_vx/vy sıfır değilken) burası hiç
        # tetiklenmez, takipçi liderle birlikte hareket etmeye devam eder.
        if distance < 0.1 and desired_speed < 0.1:
            uav.speed = 0.0
            uav.battery = max(0.0, uav.battery - BATTERY_DRAIN_PER_SECOND * dt)
            uav.fuel = max(0.0, uav.fuel - BATTERY_DRAIN_PER_SECOND * dt)
            return

        speed = min(uav.V_max, desired_speed)

        # Smooth follower acceleration/deceleration (max_accel = 6.0 m/s^2)
        max_accel = 6.0
        dv = speed - uav.speed
        accel_step = max_accel * dt
        if abs(dv) > accel_step:
            uav.speed += math.copysign(accel_step, dv)
        else:
            uav.speed = speed

        if desired_speed > 1e-6:
            vx = (desired_vx / desired_speed) * uav.speed
            vy = (desired_vy / desired_speed) * uav.speed
            vz = (desired_vz / desired_speed) * uav.speed
        else:
            vx = vy = vz = 0.0

        uav.x += vx * dt
        uav.y += vy * dt
        uav.z += vz * dt
        uav.battery = max(0.0, uav.battery - BATTERY_DRAIN_PER_SECOND * dt)
        uav.fuel = max(0.0, uav.fuel - BATTERY_DRAIN_PER_SECOND * dt)

        if abs(vx) > 0.01 or abs(vy) > 0.01:
            uav.yaw = math.atan2(vy, vx)
            uav.pitch = math.asin(vz / uav.speed) if uav.speed > 0 else 0.0
            uav.roll = 0.0

    def telemetry_rows(self):
        rows = []
        for i, uav in enumerate(self.uavs):
            lon, lat = self.geo_transformer.transform(float(uav.x), float(uav.y))
            speed_val = self.center_uav.speed if i == 0 else uav.speed
            rows.append([
                i + 1,
                self.formation_name,
                float(lat),
                float(lon),
                float(uav.z),
                # uav.yaw matematik açısı — encode_swarm_mavlink_batch'teki AYNI
                # dönüşüm: pusula açısına (0°=Kuzey, saat yönünde) çevrilir.
                (90.0 - math.degrees(uav.yaw)) % 360.0,
                float(speed_val if uav.status == "FLYING" else 0.0),
            ])
        return rows


# ==============================================================================
# 4. ORKESTRASYON: ASENKRON GÖREV PLANLAYICI (Faz C ve D)
# ==============================================================================
def plan_mission_task(mission_id: str, payload: MissionPayload):
    with planning_lock:
        try:
            validate_mission_payload(payload)
            # Lazy tile inşası (bölgede ilk görevse) + RouteCore cold-load bu adımda —
            # frontend bu durumları poll edip kullanıcıya gösterir.
            mission_statuses[mission_id] = "BUILDING_ENVIRONMENT"
            csv_path = f"path_{mission_id}.csv"

            mission_statuses[mission_id] = "PLANNING_GLOBAL_PATH"
            meta = _run_route_planner(mission_id, payload, csv_path)
            active_missions[mission_id] = SwarmEngine(
                csv_path,
                N=payload.N,
                formation_name=payload.formation,
                d=15.0,
                crs=meta["dst_crs"],
                orbit_loop_start_idx=meta.get("orbit_loop_start_idx"),
                restricted_geometry=meta.get("restricted_geometry"),
            )
            mission_statuses[mission_id] = "READY"
            print(
                f"[BASARILI] RouteCore gorevi {mission_id} planlandi: "
                f"{meta.get('waypoints')} waypoint, packet={len(mission_route_packets.get(mission_id, b''))} byte."
            )
            # 2D yukselti haritasi + rota PNG'si (artifacts/route_maps/) — ayri
            # daemon thread'de, planning_lock'u ve gorev akisini bloklamaz.
            route_map.render_route_map_async(mission_id, csv_path)
        except route_adapter.RoutePlannerError as e:
            # RouteCore'nin sınıflandırılmış hataları (NoPathError/NoSafeRawPathError/
            # RegionTooLargeError...) — mesaj kullanıcıya olduğu gibi taşınır.
            mission_statuses[mission_id] = f"FAILED: {type(e).__name__}: {e}"
            print(f"[HATA] Görev planlama yarıda kaldı (RouteCore): {type(e).__name__}: {e}")
        except Exception as e:
            mission_statuses[mission_id] = f"FAILED: {str(e)}"
            print(f"[HATA] Görev planlama yarıda kaldı: {e}")
# ==============================================================================
# 5. FASTAPI ENDPOINT'LERİ (Faz E ve F)
# ==============================================================================
def _record_mission_request(mission_id: str, payload: MissionPayload, raw_body_bytes: int) -> None:
    """/debug/missions görünümü için — frontend'den GERÇEKTEN gelen ham
    payload'ı (doğrulamadan/planlamadan ÖNCE, geçerli ya da geçersiz fark
    etmez) saklar. Sadece teşhis amaçlı, hiçbir planlama akışını etkilemez.
    raw_body_bytes: FastAPI'nin Pydantic ile ayrıştırmadan ÖNCEKİ ham HTTP
    gövdesinin TAM bayt sayısı (request.body() ile alınır) — paket boyutu
    sorusuna dogru cevap icin."""
    mission_requests[mission_id] = {
        "received_at": time.time(),
        "payload": payload.model_dump(),
        "request_bytes": raw_body_bytes,
    }
    if len(mission_requests) > MISSION_REQUEST_LOG_MAX:
        oldest_id = next(iter(mission_requests))
        mission_requests.pop(oldest_id, None)


@app.post("/plan")
async def api_plan(payload: MissionPayload, request: Request, bg_tasks: BackgroundTasks):
    raw_body = await request.body()
    mission_id = str(uuid.uuid4())[:8] # Örn: 'a1b2c3d4'
    _record_mission_request(mission_id, payload, len(raw_body))
    try:
        validate_mission_payload(payload)
    except ValueError as e:
        mission_statuses[mission_id] = f"REJECTED: {e}"
        raise HTTPException(status_code=400, detail=str(e))
    mission_statuses[mission_id] = "ACCEPTED"
    bg_tasks.add_task(plan_mission_task, mission_id, payload)
    return {"mission_id": mission_id, "status": "ACCEPTED"}

@app.get("/health")
async def api_health():
    return {
        "status": "ok",
        "active_missions": len(active_missions),
        "route_packets": len(mission_route_packets),
        "global_planner": {
            "enabled": True,
            "engine": "route_core",
            "store": str(route_adapter.STORE_PATH),
            "store_exists": route_adapter.STORE_PATH.exists(),
            "dem_dir": str(route_adapter.DEM_DIR),
            "dem_exists": route_adapter.DEM_DIR.exists(),
        },
    }

@app.get("/plan/status/{mission_id}")
async def api_status(mission_id: str):
    status = mission_statuses.get(mission_id, "NOT_FOUND")
    return {"mission_id": mission_id, "status": status}

# Alarm üretimi TAMAMEN backend'de yapılır (bkz. alarms/ paketi,
# SwarmEngine._evaluate_alarms) — frontend SADECE bu uç noktadan gelen aktif
# alarmları gösterir, kendi tarafında hiçbir alarm/eşik hesabı yapmaz.
@app.get("/alarms/{mission_id}")
async def api_alarms(mission_id: str):
    swarm = active_missions.get(mission_id)
    if swarm is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadı veya henüz hazır değil.")
    return {"mission_id": mission_id, "alarms": swarm.get_active_alarms()}

# Risk skoru, battery/fuel ETA'sı ve mission ilerleme/ETA'sı TAMAMEN backend'de
# hesaplanır (bkz. SwarmEngine.get_derived_metrics) — frontend bu değerleri
# olduğu gibi gösterir, kendi tarafında hiçbir tahmin/oran hesabı yapmaz.
@app.get("/plan/telemetry-extra/{mission_id}")
async def api_telemetry_extra(mission_id: str):
    swarm = active_missions.get(mission_id)
    if swarm is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadı veya henüz hazır değil.")
    return {"mission_id": mission_id, **swarm.get_derived_metrics()}

# mission_packet_log'a websocket_telemetry tarafından yakalanan ham paketleri
# /debug/missions sayfasının "Paket İzleyici" bölümüne döndürür — SADECE
# teşhis amaçlı, hiçbir uçuş/telemetri mantığını etkilemez.
@app.get("/debug/missions/{mission_id}/packets")
async def api_debug_mission_packets(mission_id: str):
    log = mission_packet_log.get(mission_id)
    if not log:
        return {"mission_id": mission_id, "packets": []}
    return {"mission_id": mission_id, "packets": list(log)}

# ==============================================================================
# 6. DEBUG GÖRÜNÜMÜ — frontend'den /plan'e gelen ham paketleri (seçili uçak
# sayısı/formasyon, yasak bölge koordinatları, hedef, ara noktalar, çember
# bilgisi) canlı izlemek için. SADECE teşhis amaçlı — hiçbir planlama/uçuş
# mantığını etkilemez, mission_requests'i (yukarısı) okur.
# ==============================================================================
def _restricted_areas_summary(restricted_areas):
    if not restricted_areas:
        return None
    features = []
    for feature in restricted_areas:
        geometry = (feature or {}).get("geometry") or {}
        coords = geometry.get("coordinates") or []
        # Polygon: coordinates[0] = dış halka [[lon,lat], ...] — bkz.
        # zoneToRestrictedFeature (frontend/useHybridEngine.js).
        ring = coords[0] if coords else []
        features.append({
            "name": (feature or {}).get("properties", {}).get("name", ""),
            "point_count": len(ring),
            "points_lonlat": ring,
        })
    return features


@app.get("/debug/missions/data")
async def api_debug_missions_data():
    rows = []
    for mission_id, entry in mission_requests.items():
        payload = entry["payload"]
        rows.append({
            "mission_id": mission_id,
            "status": mission_statuses.get(mission_id, "?"),
            "received_at": entry["received_at"],
            "formation": payload.get("formation"),
            "N": payload.get("N"),
            "start": payload.get("start"),
            "goal": payload.get("goal"),
            "waypoints": payload.get("waypoints") or [],
            "restricted_areas": _restricted_areas_summary(payload.get("restricted_areas")),
            "orbit_center": payload.get("orbit_center"),
            "orbit_radius_m": payload.get("orbit_radius_m"),
            "failure_geometry": mission_failure_geometry.get(mission_id),
            "request_bytes": entry.get("request_bytes"),
            "route_packet_bytes": (
                len(mission_route_packets[mission_id]) if mission_id in mission_route_packets else None
            ),
        })
    rows.reverse()  # en yeni mission en üstte
    return {"missions": rows}


@app.get("/debug/missions")
async def api_debug_missions_page():
    html = """<!doctype html>
<html lang="tr"><head><meta charset="utf-8">
<title>Mission Paket İzleyici</title>
<style>
  body { font-family: ui-monospace, monospace; background:#0b0e14; color:#d7dde5; margin:0; padding:16px; }
  h1 { font-size:15px; color:#8ab4f8; margin:0 0 12px; }
  .mission { border:1px solid #2a3040; border-radius:6px; margin-bottom:10px; padding:10px 14px; background:#12151d; }
  .mission summary { cursor:pointer; display:flex; gap:14px; align-items:center; list-style:none; }
  .mission summary::-webkit-details-marker { display:none; }
  .id { color:#8ab4f8; font-weight:700; }
  .status { padding:1px 8px; border-radius:10px; font-size:11px; font-weight:700; }
  .st-READY, .st-ACCEPTED { background:#1e3a2a; color:#4ade80; }
  .st-FAILED, .st-REJECTED { background:#3a1e1e; color:#f87171; }
  .st-other { background:#2a2a1e; color:#facc15; }
  .meta { color:#8a94a6; font-size:12px; }
  pre { white-space:pre-wrap; word-break:break-all; background:#0b0e14; border:1px solid #232838; border-radius:4px; padding:8px; margin-top:8px; font-size:12px; }
  #empty { color:#8a94a6; }
  .mapwrap { background:#0b0e14; border:1px solid #232838; border-radius:4px; margin-top:8px; padding:6px; }
  .maplegend { display:flex; gap:12px; font-size:10px; color:#8a94a6; padding:2px 4px 4px; }
  .maplegend span { display:inline-flex; align-items:center; gap:4px; }
  .dot { width:8px; height:8px; border-radius:50%; display:inline-block; }
  .pv { border:1px solid #2a3040; border-radius:6px; margin-bottom:16px; padding:10px 14px; background:#12151d; }
  .pv h2 { font-size:13px; color:#8ab4f8; margin:0 0 10px; }
  .pv-controls { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:8px; }
  .pv select, .pv button { background:#1a1f2b; color:#d7dde5; border:1px solid #2a3040; border-radius:4px; padding:4px 10px; font-family:inherit; font-size:12px; cursor:pointer; }
  .pv button:disabled { opacity:0.4; cursor:default; }
  .pv-counter { color:#8a94a6; font-size:12px; }
  .pv-ac { border:1px solid #232838; border-radius:4px; padding:8px; margin-top:8px; }
  .pv-ac-title { color:#facc15; font-size:12px; font-weight:700; margin-bottom:4px; }
  .pv-cols { display:flex; gap:16px; flex-wrap:wrap; }
  .pv-cols > div { min-width:220px; }
  .pv-cols h3 { font-size:11px; color:#8a94a6; margin:0 0 4px; }
</style></head>
<body>
<h1>/plan paket izleyici — frontend'den gelen ham istekler (en yeni üstte, otomatik yenilenir)</h1>
<div class="pv">
  <h2>Paket İzleyici — WS ile gönderilen ham MAVLink alanları ve işlenmiş wire row</h2>
  <div class="pv-controls">
    <select id="pv-mission"><option value="">Mission seç…</option></select>
    <button id="pv-load">Yükle</button>
    <button id="pv-prev" disabled>&larr; Geri</button>
    <span class="pv-counter" id="pv-counter">—</span>
    <button id="pv-next" disabled>İleri &rarr;</button>
  </div>
  <div id="pv-body"><div id="empty">Henüz paket yüklenmedi…</div></div>
</div>
<div id="list"><div id="empty">Henüz mission yok…</div></div>
<script>
function statusClass(s) {
  if (!s) return "st-other";
  if (s.startsWith("FAILED") || s.startsWith("REJECTED")) return "st-FAILED";
  if (s === "READY" || s === "ACCEPTED") return "st-READY";
  return "st-other";
}

// Basit ekvidistant (enlem/boylam düz) projeksiyon — gerçek bir harita altlığı
// YOK (bu araç tamamen offline/bağımlılıksız), sadece göreli geometriyi
// (başlangıç/hedef/yasak bölge/hata noktaları) doğru ORANLARLA göstermek için
// yeterli — küçük alanlarda (birkaç km) bozulma ihmal edilebilir.
function renderMapSVG(m) {
  const pts = []; // {lat, lon, kind, label}
  if (m.start) pts.push({ lat: m.start.lat, lon: m.start.lon, kind: "start", label: "Başlangıç" });
  if (m.goal) pts.push({ lat: m.goal.lat, lon: m.goal.lon, kind: "goal", label: "Hedef" });
  (m.waypoints || []).forEach((wp, i) => pts.push({ lat: wp.lat, lon: wp.lon, kind: "wp", label: `Ara nokta ${i + 1}` }));
  const zoneRings = (m.restricted_areas || []).map(z => z.points_lonlat.map(([lon, lat]) => ({ lat, lon })));
  zoneRings.forEach(ring => ring.forEach(p => pts.push({ ...p, kind: "zone" })));
  const failSegments = []; // [{a:{lat,lon}, b:{lat,lon}|null, kind, label}]
  if (m.failure_geometry) {
    for (const ex of m.failure_geometry.points) {
      const a = { lat: ex.points[0][0], lon: ex.points[0][1] };
      const b = ex.points[1] ? { lat: ex.points[1][0], lon: ex.points[1][1] } : null;
      pts.push(a); if (b) pts.push(b);
      failSegments.push({ a, b, kind: ex.kind, label: ex.gamma_deg ? `${ex.kind} (${ex.gamma_deg.toFixed(1)}°)` : ex.kind });
    }
  }
  if (pts.length < 2) return "";

  const lats = pts.map(p => p.lat), lons = pts.map(p => p.lon);
  const latMin = Math.min(...lats), latMax = Math.max(...lats);
  const lonMin = Math.min(...lons), lonMax = Math.max(...lons);
  const padLat = Math.max((latMax - latMin) * 0.15, 0.0005);
  const padLon = Math.max((lonMax - lonMin) * 0.15, 0.0005);
  const W = 420, H = 300;
  const cosLat = Math.cos((latMin + latMax) / 2 * Math.PI / 180); // boylam sıkışmasını kabaca telafi eder
  const lonSpan = (lonMax - lonMin + 2 * padLon) * cosLat || 1;
  const latSpan = (latMax - latMin + 2 * padLat) || 1;
  const scale = Math.min(W / lonSpan, H / latSpan);
  const ox = (W - lonSpan * scale) / 2, oy = (H - latSpan * scale) / 2;
  const px = lon => ox + ((lon - (lonMin - padLon)) * cosLat) * scale;
  const py = lat => H - (oy + (lat - (latMin - padLat)) * scale); // lat yukarı = ekranda yukarı

  let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:520px;display:block">`;
  svg += `<rect x="0" y="0" width="${W}" height="${H}" fill="#0b0e14"/>`;

  zoneRings.forEach(ring => {
    if (ring.length < 3) return;
    const d = ring.map(p => `${px(p.lon)},${py(p.lat)}`).join(" ");
    svg += `<polygon points="${d}" fill="#ff3b55" fill-opacity="0.12" stroke="#ff3b55" stroke-width="1.5" stroke-dasharray="4,3"/>`;
  });

  if (m.start && m.goal) {
    svg += `<line x1="${px(m.start.lon)}" y1="${py(m.start.lat)}" x2="${px(m.goal.lon)}" y2="${py(m.goal.lat)}" stroke="#3a4256" stroke-width="1" stroke-dasharray="2,3"/>`;
  }

  failSegments.forEach(seg => {
    const color = seg.kind === "restricted_zone" ? "#ff3b55" : "#f59e0b";
    if (seg.b) {
      svg += `<line x1="${px(seg.a.lon)}" y1="${py(seg.a.lat)}" x2="${px(seg.b.lon)}" y2="${py(seg.b.lat)}" stroke="${color}" stroke-width="3"/>`;
    }
    const mid = seg.b ? { lat: (seg.a.lat + seg.b.lat) / 2, lon: (seg.a.lon + seg.b.lon) / 2 } : seg.a;
    svg += `<circle cx="${px(mid.lon)}" cy="${py(mid.lat)}" r="4" fill="${color}"/>`;
    svg += `<text x="${px(mid.lon) + 6}" y="${py(mid.lat) - 6}" fill="${color}" font-size="9">${seg.label}</text>`;
  });

  if (m.start) svg += `<circle cx="${px(m.start.lon)}" cy="${py(m.start.lat)}" r="6" fill="#4ade80" stroke="#0b0e14" stroke-width="1.5"/>`;
  if (m.goal) svg += `<circle cx="${px(m.goal.lon)}" cy="${py(m.goal.lat)}" r="6" fill="#f87171" stroke="#0b0e14" stroke-width="1.5"/>`;
  (m.waypoints || []).forEach(wp => svg += `<circle cx="${px(wp.lon)}" cy="${py(wp.lat)}" r="4" fill="#8ab4f8" stroke="#0b0e14" stroke-width="1"/>`);

  svg += "</svg>";
  return `<div class="mapwrap">${svg}
    <div class="maplegend">
      <span><i class="dot" style="background:#4ade80"></i>Başlangıç</span>
      <span><i class="dot" style="background:#f87171"></i>Hedef</span>
      ${zoneRings.length ? '<span><i class="dot" style="background:#ff3b55"></i>Yasak bölge</span>' : ""}
      ${failSegments.length ? '<span><i class="dot" style="background:#f59e0b"></i>Hata noktası (tırmanma/çarpışma)</span>' : ""}
    </div>
  </div>`;
}

function formatBytes(n) {
  if (n == null) return null;
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(2)} KB`;
}

// --- Paket İzleyici: seçilen mission'ın WS ile GERÇEKTEN gönderilen son N
// paketini (ham İHA alanları + işlenmiş wire row) Prev/Next ile adım adım
// gezmek için. /debug/missions/{mission_id}/packets'ten çeker, mevcut
// refresh() döngüsüne dokunmaz (bağımsız, kendi state'i var).
let pvPackets = [];
let pvIndex = 0;

function pvRenderCurrent() {
  const body = document.getElementById("pv-body");
  const counter = document.getElementById("pv-counter");
  const prevBtn = document.getElementById("pv-prev");
  const nextBtn = document.getElementById("pv-next");
  if (!pvPackets.length) {
    body.innerHTML = '<div id="empty">Bu mission için henüz yakalanmış paket yok…</div>';
    counter.textContent = "—";
    prevBtn.disabled = true; nextBtn.disabled = true;
    return;
  }
  prevBtn.disabled = pvIndex <= 0;
  nextBtn.disabled = pvIndex >= pvPackets.length - 1;
  const pkt = pvPackets[pvIndex];
  const t = new Date(pkt.t * 1000).toLocaleTimeString("tr-TR", { hour12: false });
  const sizeLabel = formatBytes(pkt.bytes);
  counter.textContent = `Paket ${pvIndex + 1} / ${pvPackets.length} — ${t}${sizeLabel ? " · " + sizeLabel : ""}`;
  body.innerHTML = pkt.aircraft.map(ac => `
    <div class="pv-ac">
      <div class="pv-ac-title">İHA #${ac.aircraftId}</div>
      <div class="pv-cols">
        <div>
          <h3>Ham MAVLink alanları</h3>
          <pre>${JSON.stringify(ac.raw, null, 2)}</pre>
        </div>
        <div>
          <h3>Wire row (işlenmiş)</h3>
          <pre>${JSON.stringify(ac.wireRow, null, 2)}</pre>
        </div>
      </div>
    </div>`).join("");
}

async function pvLoad() {
  const missionId = document.getElementById("pv-mission").value;
  if (!missionId) return;
  const res = await fetch(`/debug/missions/${missionId}/packets`);
  const data = await res.json();
  pvPackets = data.packets || [];
  pvIndex = pvPackets.length ? pvPackets.length - 1 : 0; // en yeni paketten başla
  pvRenderCurrent();
}

document.getElementById("pv-load").addEventListener("click", pvLoad);
document.getElementById("pv-prev").addEventListener("click", () => { if (pvIndex > 0) { pvIndex--; pvRenderCurrent(); } });
document.getElementById("pv-next").addEventListener("click", () => { if (pvIndex < pvPackets.length - 1) { pvIndex++; pvRenderCurrent(); } });

function pvSyncMissionOptions(missions) {
  const sel = document.getElementById("pv-mission");
  const current = sel.value;
  const ids = missions.map(m => m.mission_id);
  sel.innerHTML = '<option value="">Mission seç…</option>' + ids.map(id => `<option value="${id}">${id}</option>`).join("");
  if (ids.includes(current)) sel.value = current;
}

async function refresh() {
  const res = await fetch("/debug/missions/data");
  const data = await res.json();
  pvSyncMissionOptions(data.missions);
  const list = document.getElementById("list");
  if (!data.missions.length) { list.innerHTML = '<div id="empty">Henüz mission yok…</div>'; return; }
  const openIds = new Set([...list.querySelectorAll("details[open]")].map(d => d.dataset.id));
  list.innerHTML = data.missions.map(m => {
    const t = new Date(m.received_at * 1000).toLocaleTimeString("tr-TR", { hour12: false });
    const openAttr = openIds.has(m.mission_id) ? "open" : "";
    const reqSize = formatBytes(m.request_bytes);
    const routeSize = formatBytes(m.route_packet_bytes);
    return `<details class="mission" data-id="${m.mission_id}" ${openAttr}>
      <summary>
        <span class="id">${m.mission_id}</span>
        <span class="status ${statusClass(m.status)}">${m.status}</span>
        <span class="meta">${t} · N=${m.N} · ${m.formation} · wp=${m.waypoints.length}${m.restricted_areas ? " · yasak bölge=" + m.restricted_areas.length : ""}${m.orbit_center ? " · ÇEMBER r=" + m.orbit_radius_m + "m" : ""} · istek=${reqSize}${routeSize ? " · rota paketi=" + routeSize : ""}</span>
      </summary>
      ${renderMapSVG(m)}
      <pre>${JSON.stringify(m, null, 2).replace(/</g, "&lt;")}</pre>
    </details>`;
  }).join("");
}
refresh();
setInterval(refresh, 1500);
</script>
</body></html>"""
    return Response(content=html, media_type="text/html")

@app.get("/plan/path-bytes/{mission_id}")
async def api_path_bytes(mission_id: str):
    packet = mission_route_packets.get(mission_id)
    if packet is None:
        raise HTTPException(status_code=404, detail="Rota paketi bulunamadi veya gorev henuz hazir degil.")
    return Response(content=packet, media_type="application/octet-stream")

@app.websocket("/ws/telemetry/{mission_id}")
async def websocket_telemetry(websocket: WebSocket, mission_id: str):
    await websocket.accept()
    if mission_id not in active_missions:
        await websocket.close(code=1008)
        return
        
    print(f"[SOKET] Sürü istemcisi {mission_id} icin baglandi. Ucus basliyor!")
    swarm = active_missions[mission_id]
    swarm.start_flight()
    
    try:
        while True:
            batch = encode_swarm_mavlink_batch(swarm)
            await websocket.send_bytes(batch)
            capture_swarm_packet_snapshot(mission_id, swarm, len(batch))
            await asyncio.sleep(0.02)

    except WebSocketDisconnect:
        print(f"[SOKET] {mission_id} istemcisi ayrildi.")

@app.websocket("/ws/telemetry-json/{mission_id}")
async def websocket_telemetry_json(websocket: WebSocket, mission_id: str):
    await websocket.accept()
    if mission_id not in active_missions:
        await websocket.close(code=1008)
        return

    print(f"[SOKET] JSON istemcisi {mission_id} icin baglandi. Ucus basliyor!")
    swarm = active_missions[mission_id]
    swarm.start_flight()

    try:
        while True:
            await websocket.send_text(json.dumps(swarm.telemetry_rows()))
            await asyncio.sleep(0.05)
    except WebSocketDisconnect:
        print(f"[SOKET] JSON {mission_id} istemcisi ayrildi.")

# ==============================================================================
# 6. ANA DÖNGÜ (Tüm Sürülere Hayat Verir)
# ==============================================================================
async def simulation_loop():
    dt = 0.02 # 50Hz
    while True:
        # Aktif olan tüm sürüler için zamanı akıt. SwarmEngine.update() artık
        # kendi içinde uçak-uçak izole (bkz. o metodun try/except'leri) — bu
        # dıştaki try/except, teorik olarak bambaşka bir mission'ın TAMAMEN
        # beklenmedik bir şekilde patlaması ihtimaline karşı SON bir güvenlik
        # ağı: tek bir mission'ın çökmesi asla bu paylaşılan döngüyü (ve
        # dolayısıyla TÜM diğer mission'ların telemetrisini) durdurmasın.
        for mission_id, swarm in list(active_missions.items()):
            try:
                swarm.update(dt)
            except Exception as e:
                print(f"[HATA] Mission {mission_id} güncellemesi başarısız — SADECE bu mission durduruldu: {e}")
        await asyncio.sleep(dt)

@app.on_event("startup")
async def start_simulation():
    asyncio.create_task(simulation_loop())
