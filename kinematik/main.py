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
from pymavlink.dialects.v20 import common as mavlink2

# Add project root, planning, and kinematik directories to Python's system path to resolve imports
PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.append(str(PROJECT_ROOT))
sys.path.append(str(PROJECT_ROOT / "planning"))
sys.path.append(str(PROJECT_ROOT / "kinematik"))

# Modüllerin
from formation import FORMATIONS, rotate_offset, formation_bounding_radius
import pipeline_config
import build_roadmap
import fast_create_path
from TerrainMap3D import TerrainMap3D
from global_terrain import GlobalTerrainMosaic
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
    # noktaları (sırayla ziyaret edilir) — bkz. _plan_chained_path. None/boş ise
    # eskisi gibi start->goal arası backend'in kendi roadmap'i doğrudan planlar.
    waypoints: Optional[List[GeoPoint]] = None
    # "Çember At" komutu — verilirse `goal` çemberin KENAR (yaklaşım) noktası
    # sayılır: sürü önce oraya normal rota/kaçınmayla gider, vardığında YENİ
    # bir komut verilene kadar bu merkez etrafında sonsuza dek döner (bkz.
    # _run_global_planner_in_process'in dairesel kuyruk eklemesi,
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


def reset_fast_path_cache():
    fast_create_path.NODES_COORDS = None
    fast_create_path.GLOBAL_GRAPH = None
    fast_create_path.SPATIAL_INDEX = None
    fast_create_path.ROADMAP_METADATA = None
    fast_create_path.MACRO_ROADMAP = None
    fast_create_path.MACRO_HUB_LABELS = None
    fast_create_path.TEMP_VIRTUAL_COORDS.clear()


def point_in_map_bounds(terrain_map: TerrainMap3D, x: float, y: float):
    return (
        terrain_map.utm_left <= x <= terrain_map.utm_right
        and terrain_map.utm_bottom <= y <= terrain_map.utm_top
    )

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


def _convert_failure_examples(examples, inverse_transformer):
    """e.details['raw']['examples'] içindeki UTM/AEQD (yerel projeksiyon)
    noktalarını [lat, lon, alt] listelerine çevirir — kayıt şekli örneğin
    türüne göre değişir (bkz. fast_create_path.py#inspect_path_against_terrain):
    "point"/"ceiling_breach" -> tek [x,y,z]; "segment"/"restricted_zone" ->
    ([x,y,z],[x,y,z]) çift; "gamma" -> {"gamma_deg":..., "segment": (...)}.
    """
    def to_latlon(xyz):
        lon, lat = inverse_transformer.transform(float(xyz[0]), float(xyz[1]))
        return [lat, lon, float(xyz[2])]

    converted = []
    for kind, idx, data in examples:
        if kind == "gamma":
            seg = data["segment"]
            converted.append({
                "kind": kind, "idx": idx, "gamma_deg": data["gamma_deg"],
                "points": [to_latlon(seg[0]), to_latlon(seg[1])],
            })
        elif isinstance(data[0], (list, tuple)):
            converted.append({"kind": kind, "idx": idx, "points": [to_latlon(data[0]), to_latlon(data[1])]})
        else:
            converted.append({"kind": kind, "idx": idx, "points": [to_latlon(data)]})
    return converted
# Global CONFIG ve PRM yapısını ezerken race-condition olmaması için kilit
planning_lock = threading.Lock()

# Global Terrain Mosaic Cache
GLOBAL_TERRAIN_MOSAIC = None
GLOBAL_TERRAIN_STORE_PATH = None

def resolve_global_store_path() -> Path:
    # 1. Check environment variable
    env_store = os.environ.get("GLOBAL_ROADMAP_STORE")
    if env_store:
        p = Path(env_store)
        if p.exists():
            return p
        # If absolute path doesn't exist, try relative to project root
        p_rel = PROJECT_ROOT / env_store
        if p_rel.exists():
            return p_rel

    # 2. Check for Turkey databases or validated SQLite stores in planning, project root, and sibling globalPlanning
    candidates = []
    planning_dir = PROJECT_ROOT / "planning"
    if planning_dir.exists():
        candidates.extend(list(planning_dir.glob("*.sqlite")))
    if PROJECT_ROOT.exists():
        candidates.extend(list(PROJECT_ROOT.glob("*.sqlite")))
    sibling_dir = PROJECT_ROOT.parent / "globalPlanning"
    if sibling_dir.exists():
        candidates.extend(list(sibling_dir.glob("*.sqlite")))
    
    # Filter candidates to avoid files that are not database stores
    db_candidates = [c for c in candidates if "checkpoint" not in c.name and "summary" not in c.name]
    
    if db_candidates:
        # Prioritize turkey database files (the user is planning to run on Turkey)
        for c in db_candidates:
            if "turkey" in c.name.lower():
                return c
        for c in db_candidates:
            if "validated" in c.name.lower():
                return c
        return db_candidates[0]
        
    # 3. Default fallback
    return PROJECT_ROOT / "global_region_7x7.sqlite"

USE_GLOBAL_PLANNER = os.environ.get("USE_GLOBAL_PLANNER", "1") != "0"
GLOBAL_VALIDATE_EDGES = os.environ.get("GLOBAL_VALIDATE_EDGES", "0") == "1"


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
_mavlink = mavlink2.MAVLink(None, srcSystem=1, srcComponent=1)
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


def _plan_chained_path(leg_coords, terrain_map, collision_fn, label=""):
    """leg_coords: [[x,y,z], ...] en az 2 nokta (start, *ara noktalar, goal) —
    her ardışık çift için ayrı ayrı get_path_in_milliseconds çağrılıp sonuçlar
    TEK bir smoothed/raw rotada birleştirilir.

    2+ bacak varsa (yani en az bir ara nokta verildiyse) bacaklar arası
    ekleme noktalarında (her bacağın kendi endpoint-rampası ayrı
    hesaplandığından) kalabilecek keskin "dikiş" köşelerini gidermek için,
    birleştirilmiş TAM rota üzerinde get_path_in_milliseconds'ın kendi içinde
    kullandığı AYNI fillet-arc yumuşatması (trajectory_planning.
    smooth_trajectory_fillet_arc) TEKRAR uygulanır. ÖNEMLİ: bu, kullanıcının
    çizdiği ara noktaları SİLMEZ/atlamaz (shortcut_path_by_visibility'nin
    aksine) — her ara nokta civarında minimum dönüş yarıçapı (R_min)
    garantili dairesel bir yay ile köşeyi yuvarlar, rota o noktanın YAKININDAN
    hâlâ geçer, sadece yön değişimi ani bir açı yerine yumuşak bir kavis
    olur. Çarpışma/tırmanma kontrolü sağlanamayan bir köşede fillet
    uygulanmaz, orijinal (keskin) köşe GÜVENLİK İÇİN olduğu gibi kalır.
    """
    smoothed_all, raw_all = [], []
    for i in range(len(leg_coords) - 1):
        leg_label = f"{label} (bacak {i + 1}/{len(leg_coords) - 1})" if label else None
        leg_smoothed, leg_raw = fast_create_path.get_path_in_milliseconds(
            leg_coords[i], leg_coords[i + 1], terrain_map, collision_fn
        )
        if not fast_create_path.validate_path_against_terrain(leg_smoothed, terrain_map, label=leg_label or ""):
            raise RuntimeError(f"Guvenli rota uretilemedi: bacak {i + 1}/{len(leg_coords) - 1}.")
        if i == 0:
            smoothed_all.extend(leg_smoothed)
            raw_all.extend(leg_raw)
        else:
            # Bu bacağın ilk noktası bir önceki bacağın son noktasıyla (ara
            # nokta) aynı konumu temsil eder — rotada aynı noktayı iki kez
            # yazmamak için atlanır.
            smoothed_all.extend(leg_smoothed[1:])
            raw_all.extend(leg_raw[1:])

    if len(leg_coords) > 2:
        collision_fn_local = lambda p: terrain_map.is_colliding(p[0], p[1], p[2])
        R_min = fast_create_path.tp.compute_min_turn_radius(
            fast_create_path.CONFIG.v_cruise, fast_create_path.CONFIG.max_bank
        )
        merged_smoothed = fast_create_path.tp.smooth_trajectory_fillet_arc(
            smoothed_all, R_min=R_min, num_points=12,
            collision_check_fn=collision_fn_local,
            climb_check_fn=terrain_map.check_climb_rate,
        )
        merged_smoothed = fast_create_path._fix_steep_segments(merged_smoothed, terrain_map)
        merge_label = f"{label} (bacaklar arasi fillet yumusatma)" if label else ""
        if fast_create_path.validate_path_against_terrain(merged_smoothed, terrain_map, label=merge_label):
            smoothed_all = merged_smoothed
        # Fillet geçişi (beklenmedik şekilde) güvensiz bir sonuç üretirse
        # sessizce ATLANIR — bacak bazlı (zaten doğrulanmış) rota korunur,
        # tüm mission FAILED olmaz.

    return smoothed_all, raw_all


def _circle_utm_points(cx, cy, radius_m, start_x, start_y, z, sides=36):
    """"Çember At" komutu için UTM/aeqd düzleminde (yerel ölçekte metrik
    doğru) bir daire üretir — start_x/start_y (yaklaşım/goal noktası) TAM
    çemberin üzerinde olduğundan, üretilen ilk nokta start noktasıyla
    ÇAKIŞIR (sıçrama yok, bkz. çağıran taraf). Yön matematiksel (saat
    yönünün tersi, artan theta) — simetrik bir daire için önemli değil."""
    start_theta = math.atan2(start_y - cy, start_x - cx)
    return [
        [cx + radius_m * math.cos(start_theta + 2 * math.pi * i / sides),
         cy + radius_m * math.sin(start_theta + 2 * math.pi * i / sides),
         z]
        for i in range(sides)
    ]


def _point_payload(point: GeoPoint):
    return point.model_dump() if hasattr(point, "model_dump") else point.dict()


def _run_global_planner_in_process(mission_id: str, payload: MissionPayload, csv_path: str, store_path: Path):
    global GLOBAL_TERRAIN_MOSAIC, GLOBAL_TERRAIN_STORE_PATH

    mission_dir = PROJECT_ROOT / "kinematik" / "missions" / mission_id
    mission_dir.mkdir(parents=True, exist_ok=True)
    request_path = mission_dir / "request.json"
    restricted_path = mission_dir / "restricted.geojson"
    latlon_csv = mission_dir / "path_latlon.csv"
    meta_path = mission_dir / "path_meta.json"

    restricted_geojson = _mission_restricted_geojson(payload)
    restricted_for_request = None
    if restricted_geojson:
        with open(restricted_path, "w", encoding="utf-8") as f:
            json.dump(restricted_geojson, f, ensure_ascii=False)
        restricted_for_request = str(restricted_path)

    request = {
        "start": _point_payload(payload.start),
        "goal": _point_payload(payload.goal),
        "waypoints": [_point_payload(wp) for wp in (payload.waypoints or [])],
        "restricted_geojson_path": restricted_for_request,
        "orbit_center": _point_payload(payload.orbit_center) if payload.orbit_center is not None else None,
        "orbit_radius_m": payload.orbit_radius_m,
    }
    with open(request_path, "w", encoding="utf-8") as f:
        json.dump(request, f, ensure_ascii=False, indent=2)

    # 1. Update config dynamically in-process
    # formation_radius_m: yeni pipeline_config şeması, sürünün formasyon
    # genişliğini (+ araç/GPS belirsizliği, burada 0 bırakılıyor — o veriler
    # elimizde yok) footprint_buffer_m'e katıp effective_horizontal_safety_
    # distance_m'i türetiyor (bkz. planning/global_mission_pipeline.py'nin
    # REFERANS entegrasyonu). Eskiden form_radius SADECE (yerel/legacy
    # planlayıcı dalında) clearance_margin'e (dikey) ekleniyordu — küçük yasak
    # bölgelerin geniş bir formasyonun kanat açıklığını hesaba katmayan dar
    # bir yatay payla "atlanabilmesi" sorununun bir parçası buydu.
    form_radius = formation_bounding_radius(payload.formation, payload.N, 15.0)
    # ÖNEMLİ (canlı testte doğrulandı, iki katmanlı hata):
    # 1) clearance_margin BURADA açıkça verilmezse pipeline_config.CONFIG'in
    #    üzerine yazılmadan KALIR — paylaşılan, değişebilir (mutable) tek bir
    #    modül-seviyesi nesne, legacy/yerel planlayıcı dalı (aşağıda, ~satır 888)
    #    onu KENDİ hesabıyla HER SEFERİNDE YENİDEN YAZIYOR. Bu dal çalıştığında
    #    hâlâ bir ÖNCEKİ mission'dan kalma clearance_margin'i miras alabiliyordu.
    # 2) form_radius'u (formation_bounding_radius) clearance_margin'e (DİKEY)
    #    eklemek YANLIŞ — formation.py'deki TÜM formasyonların (V/wall/turan/
    #    echelon) offset'lerinin z bileşeni HER ZAMAN 0.0: sürü, liderle AYNI
    #    irtifada, sadece YATAY olarak yayılıyor. form_radius zaten (doğru
    #    şekilde) formation_radius_m üzerinden effective_horizontal_safety_
    #    distance_m'e ekleniyor — burada AYRICA dikey clearance_margin'e
    #    eklemek aynı büyüklüğü YANLIŞ eksende bir daha sayıp (double-count)
    #    geniş formasyonlarda (N=5 V testinde ~42m) gayet güvenli, gerçek
    #    zeminden yeterli mesafedeki waypoint'leri "çarpışma" diye reddettiriyordu.
    #    clearance_margin sabit tabanında (5.0) kalmalı.
    config = replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_roadmap_store=str(store_path),
        global_corridor_loading_enabled=True,
        global_validate_edges_against_current_terrain=GLOBAL_VALIDATE_EDGES,
        launch_visualizer=False,
        restricted_geojson_path=restricted_for_request,
        smoothed_csv=str(Path(csv_path).resolve()),
        smoothed_latlon_csv=str(latlon_csv),
        formation_radius_m=form_radius,
        clearance_margin=5.0,
        # moving_window_enabled: canlı testte doğrulandı — bu KAPALIYKEN uzak/
        # imkansız bir hedef (örn. yanlışlıkla girilmiş çok uzak bir nokta)
        # get_path_in_milliseconds'ı SINIRSIZ sürede tam-graf aramasında
        # takılı bırakabiliyordu (95+ saniye sonra bile bitmemişti) — bu süre
        # boyunca planning_lock TÜM yeni mission'ları da bekletiyor. Açılınca
        # (1) başarısız bir arama moving_window_restricted_fallback_scales
        # ile birkaç kez daha (2x/4x/8x daha geniş pencere) denenir, (2) mesafe
        # macro_guided_session_trigger_distance_m'i (30km) aşarsa
        # macro_guided_session_enabled (zaten varsayılan True) devreye girip
        # yolu macro_guided_session_total_budget_s (45sn) ile SINIRLI bir
        # bütçede güvenli yerel bacaklara böler — sınırsız asılı kalma yerine
        # makul sürede ya READY ya da net bir FAILED. Kısa/normal (birkaç km)
        # mission'larımız zaten scale=1.0'da başarılı olduğundan bu ek
        # denemeler hiç tetiklenmiyor — mevcut davranış DEĞİŞMİYOR, sadece
        # şu ana kadar hiç bitmeyen uç durumlara bir üst sınır ekleniyor.
        moving_window_enabled=True,
    )
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config

    # 2. Reuse or Initialize GlobalTerrainMosaic (RAM Cache for TIFF maps)
    # ÖNEMLİ: horizontal_safety_distance artık config.effective_horizontal_
    # safety_distance_m (clearance_margin gibi mission'a göre değişir, bkz.
    # yukarısı) — RAM önbellek yeniden-kullanım kontrolü bunu da karşılaştırmalı,
    # aksi halde küçük bir formasyonla planlanmış bir mosaic, daha büyük bir
    # formasyonun gerektirdiği daha geniş yatay payı YANLIŞLIKLA miras alır.
    # restricted_geojson_path karşılaştırması da ŞART — bu alan yoktu, ve
    # canlı testte tam olarak bunun sonucu görüldü: yasak-bölgeli bir mission'dan
    # SONRA gelen bölgesiz (ya da FARKLI bölgeli) bir mission, N/formasyon
    # değişmediği sürece AYNI (önceki bölgenin raster maskesi hâlâ İÇİNDE
    # PİŞMİŞ) mosaic'i yeniden kullanıyordu — start noktası bile "güvenli
    # irtifaya yerleştirilemedi" diye başarısız oluyordu, oysa BU mission'ın
    # hiç yasak bölgesi yoktu.
    if (GLOBAL_TERRAIN_MOSAIC is None or
        GLOBAL_TERRAIN_STORE_PATH != store_path or
        GLOBAL_TERRAIN_MOSAIC.clearance_margin != config.clearance_margin or
        GLOBAL_TERRAIN_MOSAIC.horizontal_safety_distance != config.effective_horizontal_safety_distance_m or
        GLOBAL_TERRAIN_MOSAIC.restricted_geojson_path != config.restricted_geojson_path):

        print("[TERRAIN] Yeni GlobalTerrainMosaic baslatiliyor...")
        GLOBAL_TERRAIN_MOSAIC = GlobalTerrainMosaic(
            str(store_path),
            clearance_margin=config.clearance_margin,
            gamma_max_deg=config.gamma_max_deg,
            horizontal_safety_distance=config.effective_horizontal_safety_distance_m,
            restricted_geojson_path=config.restricted_geojson_path,
            restricted_area_height=(
                config.absolute_altitude_ceiling_msl + config.restricted_area_height_buffer
                if config.absolute_altitude_ceiling_msl is not None
                else None
            ),
            cache_size=config.global_terrain_cache_size,
        )
        GLOBAL_TERRAIN_STORE_PATH = store_path
    else:
        print("[CACHE] Mevcut GlobalTerrainMosaic RAM onbelleginden yeniden kullaniliyor.")

    terrain = GLOBAL_TERRAIN_MOSAIC
    terrain.altitude_ceiling = config.absolute_altitude_ceiling_msl

    # 2b. Yasak bölgeyi YENİ vektör-tabanlı runtime registry'ye kaydet — bkz.
    # planning/global_mission_pipeline.py#plan_mission'ın REFERANS deseni.
    # fast_create_path.get_path_in_milliseconds'ın shortcut/fillet-arc
    # yumuşatma adımları artık raster maskesi yerine (ya da onun yanında)
    # global_corridor_loader.runtime_restricted_segment_intersects ile GERÇEK
    # poligon kesişimi kontrol ediyor — bu kayıt yapılmazsa o kontrol her
    # zaman "kesişme yok" döner (kaba raster'ın küçük bölgeleri kaçırma
    # sorununun tam olarak konusu buydu).
    #
    # ÖNEMLİ: fast_create_path.add_mission_restricted_zone(...) HER ZAMAN
    # fast_create_path.GLOBAL_GRAPH'ı (modül-seviyesi, ÖNCEKİ mission'dan
    # kalma) kullanarak bölgeyi hemen CSR kenar-maskesine de uygulamaya
    # çalışıyor — sunucumuz TEK bir süreçte ART ARDA birçok mission işlediği
    # için (bu upstream kod muhtemelen tek-seferlik script/benchmark kullanımı
    # varsayıyor) bu, BAŞKA bir mission'ın (farklı boyutlu) graf'ına karşı
    # şekil uyuşmazlığı (numpy broadcast hatası, canlı testte doğrulandı) ile
    # HER YASAK BÖLGELİ GÖREVİ ÇÖKERTİYORDU. Bunun yerine düşük seviyeli
    # fonksiyon graph=None ile çağrılıyor — bölge yine self.zones'a kaydedilip
    # yukarıdaki segment/path kesişim kontrollerinde tam olarak uygulanıyor,
    # sadece (bu mission'ın KENDİ grafiği henüz kurulmadığından) erken kenar-
    # maskeleme optimizasyonu atlanıyor — arama biraz daha fazla aday
    # deneyebilir ama SONUÇ güvenliği bundan etkilenmez.
    from global_corridor_loader import clear_runtime_restricted_zones, add_runtime_restricted_zone, geometry_from_geojson
    clear_runtime_restricted_zones()
    # restricted_geometry (terrain.dst_crs'e, yani SwarmEngine'in kendi UTM
    # x/y'siyle AYNI izdüşüme, zaten reprojekte edilmiş) asagida meta'ya da
    # eklenir — GEOFENCE_BREACH alarmı (bkz. alarms/rules.py) bu GERÇEK,
    # kullanıcının çizdiği yasak-bölge geometrisine karşı point-in-polygon
    # kontrolü yapar; uydurma bir "operasyon alanı" İCAT EDİLMEZ.
    restricted_geometry = None
    if config.restricted_geojson_path:
        restricted_geometry = geometry_from_geojson(config.restricted_geojson_path, terrain.dst_crs)
        if restricted_geometry is not None:
            add_runtime_restricted_zone(
                "mission_restricted_geojson", restricted_geometry, graph=None, buffer_m=config.footprint_buffer_m
            )

    # Local mapper helper from WGS84 coordinates to metric projection
    def _coord_from_lonlat_local(point):
        lon = float(point["lon"])
        lat = float(point["lat"])
        requested_alt = float(point["alt"])
        x, y = terrain.transformer.transform(lon, lat)
        ground = terrain.get_height(x, y)
        if not math.isfinite(ground):
            raise ValueError(f"Nokta global DEM kapsami disinda veya zemin okunamadi: lat={lat}, lon={lon}")

        min_alt = ground + terrain.clearance_margin + 5.0
        alt = max(requested_alt, min_alt)
        if terrain.altitude_ceiling is not None:
            alt = min(alt, float(terrain.altitude_ceiling) - 1.0)
        coord = [float(x), float(y), float(alt)]
        if terrain.is_colliding(*coord):
            raise ValueError(f"Nokta guvenli irtifaya yerlestirilemedi: lat={lat}, lon={lon}, alt={alt}")
        return coord

    # start -> ara nokta(lar) -> goal: kullanıcının çizdiği rota sırasıyla
    # kendi bacağı olarak planlanır (bkz. _plan_chained_path).
    leg_points = [request["start"], *request["waypoints"], request["goal"]]
    leg_coords = [_coord_from_lonlat_local(p) for p in leg_points]
    collision_fn = lambda p: terrain.is_colliding(p[0], p[1], p[2])

    # 3. Calculate path in-process (allowing RAM cache reuse)
    smoothed, raw = _plan_chained_path(leg_coords, terrain, collision_fn, label="Simulator global path")

    # 3b. "Çember At" — goal'e (yaklaşım noktasına) ULAŞILDIKTAN SONRA sonsuza
    # dek dönülecek dairesel kuyruk. goal ZATEN çemberin kenarında bir nokta
    # olduğundan (frontend'in ikinci tıklaması), dairenin ilk noktası
    # smoothed'in son noktasıyla ÇAKIŞIR — sıçrama olmaz. orbit_loop_start_idx,
    # CoordinatedUAVEngine'e (main.py) bu dairenin CSV'DEKİ başlangıç indeksini
    # bildirir; SwarmEngine oraya iletir (bkz. plan_mission_task).
    orbit_loop_start_idx = None
    if request["orbit_center"] is not None:
        center_coord = _coord_from_lonlat_local(request["orbit_center"])
        last = smoothed[-1]
        circle_points = _circle_utm_points(
            center_coord[0], center_coord[1], request["orbit_radius_m"],
            last[0], last[1], last[2],
        )
        if not fast_create_path.validate_path_against_terrain(
            circle_points + [circle_points[0]], terrain, label="Orbit circle"
        ):
            raise RuntimeError("Cember (orbit) bu yaricapta/irtifada guvenli degil (arazi/carpisma).")
        orbit_loop_start_idx = len(smoothed)
        smoothed = smoothed + circle_points

    # 4. Save CSV
    output_csv = Path(csv_path).resolve()
    output_csv.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(smoothed, columns=["x", "y", "z"]).to_csv(output_csv, index=False)

    # 5. Save LatLon CSV
    arr = np.asarray(smoothed, dtype=float)
    lons, lats = terrain._to_lonlat.transform(arr[:, 0], arr[:, 1])
    latlon_df = pd.DataFrame({
        "latitude": lats,
        "longitude": lons,
        "altitude_msl": arr[:, 2],
    })
    latlon_df.to_csv(latlon_csv, index=False)

    # 6. Save metadata JSON
    meta = {
        "dst_crs": str(terrain.dst_crs),
        "waypoints": int(len(smoothed)),
        "raw_waypoints": int(len(raw)),
        "via_points": len(request["waypoints"]),
        "orbit_loop_start_idx": orbit_loop_start_idx,
        # NOT: birden fazla bacak varsa bu profil sadece SON bacağa ait
        # (_profile_reset her get_path_in_milliseconds çağrısında sıfırlanır).
        "profile": fast_create_path.get_last_query_profile(),
        "store": str(store_path.resolve()),
        "validate_edges": GLOBAL_VALIDATE_EDGES,
    }
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    mission_route_packets[mission_id] = encode_route_packet(latlon_df.to_dict("records"))
    # JSON dosyasına YAZILDIKTAN SONRA eklenir — shapely geometrisi
    # serileştirilemez, sadece bu fonksiyonun çağıranına (SwarmEngine'e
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
    # _run_global_planner_in_process'in path'e eklediği dairesel kuyruk),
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
        # _run_global_planner_in_process'in meta["restricted_geometry"]'si).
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
            mission_statuses[mission_id] = "BUILDING_ENVIRONMENT"
            
            # 1. GeoJSON Kaydetme
            geojson_path = f"restricted_{mission_id}.geojson"
            if payload.restricted_areas:
                with open(geojson_path, "w") as f:
                    json.dump({"type": "FeatureCollection", "features": payload.restricted_areas}, f)
                restricted_geojson_path = geojson_path
            else:
                restricted_geojson_path = None
            
            # Göreve özel dosya yolları
            roadmap_path = f"roadmap_{mission_id}.pkl"
            csv_path = f"path_{mission_id}.csv"
            smoothed_csv = csv_path
            
            # 2. Formasyona Özel Güvenlik Çemberi
            # form_radius YATAY bir mesafedir (formation.py'deki tüm offsetlerin
            # z bileşeni hep 0.0) — DİKEY clearance_margin'e eklenmez, bkz.
            # _run_global_planner_in_process'teki (gerçek aktif yol) AYNI
            # düzeltmenin gerekçesi. Bu dal (legacy/yerel, global store
            # bulunamazsa devreye girer) tutarlılık için aynı şekilde düzeltildi.
            base_clearance = 5.0
            form_radius = formation_bounding_radius(payload.formation, payload.N, 15.0)
            clearance_margin = base_clearance

            # Update frozen CONFIG via replace
            new_config = replace(
                pipeline_config.CONFIG,
                restricted_geojson_path=restricted_geojson_path,
                roadmap_path=roadmap_path,
                smoothed_csv=smoothed_csv,
                clearance_margin=clearance_margin
            )
            pipeline_config.CONFIG = new_config
            fast_create_path.CONFIG = new_config

            # Dynamically resolve store path and check fallback
            store_path = resolve_global_store_path()
            use_global = USE_GLOBAL_PLANNER
            if use_global:
                if not store_path.exists():
                    print(f"[UYARI] Global veritabani bulunamadi ({store_path}). Yerel planlayiciya geciliyor.")
                    use_global = False

            if use_global:
                mission_statuses[mission_id] = "PLANNING_GLOBAL_PATH"
                meta = _run_global_planner_in_process(mission_id, payload, csv_path, store_path)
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
                    f"[BASARILI] Global gorev {mission_id} planlandi: "
                    f"{meta.get('waypoints')} waypoint, store={store_path.name}, packet={len(mission_route_packets.get(mission_id, b''))} byte."
                )
                return
            
            # 3. Haritayı Yükle ve CRS Çözümle
            terrain_map = TerrainMap3D(
                tiff_path=pipeline_config.CONFIG.map_path,
                clearance_margin=pipeline_config.CONFIG.clearance_margin,
                gamma_max_deg=pipeline_config.CONFIG.gamma_max_deg,
                horizontal_safety_distance=pipeline_config.CONFIG.horizontal_safety_distance,
                restricted_geojson_path=pipeline_config.CONFIG.restricted_geojson_path,
                restricted_area_height=(pipeline_config.CONFIG.absolute_altitude_ceiling_msl + pipeline_config.CONFIG.restricted_area_height_buffer if pipeline_config.CONFIG.absolute_altitude_ceiling_msl else None)
            )
            terrain_map.altitude_ceiling = pipeline_config.CONFIG.absolute_altitude_ceiling_msl
            
            # --- KRİTİK DÜZELTME: CRS String Çözümleme Güvencesi ---
            # Eğer terrain_map.crs karmaşık bir nesneyse, pyproj'un anlayacağı string veya EPSG formatına zorluyoruz.
            fwd_transformer = Transformer.from_crs("EPSG:4326", terrain_map.dst_crs, always_xy=True)
            sx, sy = fwd_transformer.transform(payload.start.lon, payload.start.lat)
            gx, gy = fwd_transformer.transform(payload.goal.lon, payload.goal.lat)
            
            if not (math.isfinite(sx) and math.isfinite(sy) and math.isfinite(gx) and math.isfinite(gy)):
                raise ValueError("Koordinat donusumu gecersiz sonuc uretti.")

            if not point_in_map_bounds(terrain_map, sx, sy):
                raise ValueError(f"Baslangic noktasi terrain.tif sinirlari disinda. Zemin UTM limitleri: {terrain_map.utm_left:.1f} to {terrain_map.utm_right:.1f}")
            if not point_in_map_bounds(terrain_map, gx, gy):
                raise ValueError(f"Hedef noktasi terrain.tif sinirlari disinda. Zemin UTM limitleri: {terrain_map.utm_left:.1f} to {terrain_map.utm_right:.1f}")

            # 4. İrtifa Emniyet Kontrolleri
            ground_start = terrain_map.get_height(sx, sy)
            ground_goal = terrain_map.get_height(gx, gy)
            
            if ground_start is None or np.isnan(ground_start) or np.isinf(ground_start):
                raise ValueError("Baslangic zemin yuksekligi okunamadi.")
            if ground_goal is None or np.isnan(ground_goal) or np.isinf(ground_goal):
                raise ValueError("Hedef zemin yuksekligi okunamadi.")

            min_allowed_start_z = ground_start + pipeline_config.CONFIG.clearance_margin + 5.0
            min_allowed_goal_z = ground_goal + pipeline_config.CONFIG.clearance_margin + 5.0
            
            final_start_alt = max(payload.start.alt, min_allowed_start_z)
            final_goal_alt = max(payload.goal.alt, min_allowed_goal_z)
            
            start_coord = [float(sx), float(sy), float(final_start_alt)]
            goal_coord = [float(gx), float(gy), float(final_goal_alt)]
            # NOT: bu YEREL (global store bulunamadığında devreye giren)
            # fallback yol, payload.waypoints'i (ara noktaları) VE
            # payload.orbit_center'ı (çember komutu) HENÜZ desteklemiyor —
            # sadece start->goal tek bacak planlanır (orbit istenmiş olsa
            # bile hedefe varınca DURUR, dönmez). Zaten bu dal
            # mission_route_packets üretmiyor (fetchMissionRoute burada da
            # 404 döner), bu prototipte aktif yol her zaman global planlayıcı
            # (_run_global_planner_in_process, waypoints+orbit destekli).

            # 5. Roadmap Üretimi ve Path Arama
            build_roadmap.main()
            reset_fast_path_cache()
            
            collision_fn = lambda p: terrain_map.is_colliding(p[0], p[1], p[2])
            smoothed_wp, _ = fast_create_path.get_path_in_milliseconds(start_coord, goal_coord, terrain_map, collision_fn)
            
            # CSV Kaydı
            df = pd.DataFrame(smoothed_wp, columns=["x", "y", "z"])
            df.to_csv(csv_path, index=False)
            
            active_missions[mission_id] = SwarmEngine(
                csv_path,
                N=payload.N,
                formation_name=payload.formation,
                d=15.0,
                crs=terrain_map.dst_crs,
            )
            mission_statuses[mission_id] = "READY"
            print(f"[BAŞARILI] Görev {mission_id} başarıyla planlandı.")
            
        except fast_create_path.NoSafeRawPathError as e:
            # Yeni planning/'in sınıflandırılmış hata türü (bkz. main.py'nin
            # başındaki bu oturumdaki restricted-zone soruşturması) — artık
            # "path bulunamadı" düz bir mesaj değil, e.details içinde HANGİ
            # kısıtlamanın (terrain_collision/climb_angle_violation/
            # altitude_ceiling_violation/restricted_zone_intersection) engel
            # olduğu bilgisini taşıyor; kullanıcıya/loglara olduğu gibi geçiriyoruz.
            mission_statuses[mission_id] = f"FAILED: {e.reason} ({e.details})"
            print(f"[HATA] Görev planlama yarıda kaldı (no-safe-raw-path): {e.reason} — {e.details}")
            # /debug/missions haritada gösterebilsin diye — e.details["raw"]["examples"]
            # içindeki noktalar terrain'in yerel (UTM/AEQD) izdüşümünde, doğrudan
            # haritada kullanılamaz. GLOBAL_TERRAIN_MOSAIC hâlâ bu mission'ın
            # kullandığı projeksiyonu taşıdığından (modül-seviyesi, planning_lock
            # altında bu mission için en son kurulan hâliyle) burada lat/lon'a
            # çevrilip ayrıca saklanıyor.
            try:
                if GLOBAL_TERRAIN_MOSAIC is not None:
                    inv = Transformer.from_crs(GLOBAL_TERRAIN_MOSAIC.dst_crs, "EPSG:4326", always_xy=True)
                    mission_failure_geometry[mission_id] = {
                        "reason": e.reason,
                        "points": _convert_failure_examples(e.details.get("raw", {}).get("examples", []), inv),
                    }
            except Exception as geo_err:
                print(f"[UYARI] Hata geometrisi lat/lon'a cevrilemedi: {geo_err}")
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
    store_path = resolve_global_store_path()
    return {
        "status": "ok",
        "active_missions": len(active_missions),
        "route_packets": len(mission_route_packets),
        "global_planner": {
            "enabled": USE_GLOBAL_PLANNER,
            "store": str(store_path),
            "store_exists": store_path.exists(),
            "validate_edges": GLOBAL_VALIDATE_EDGES,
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
