"""UAV Swarm Orchestrator — SkyPath / Sürü GCS backend'inin FastAPI giriş noktası.

Bu modül, `skypath/` çekirdek rota-planlama kütüphanesini `skypath_adapter.py`
üzerinden (hiçbir zaman doğrudan) kullanarak REST + WebSocket API sunar ve
planlanan rotayı gerçekçi bir uçuş fiziğiyle (bkz. `CoordinatedUAVEngine`,
`SwarmEngine`) 50 Hz'de simüle eder. Uç nokta/model referansı için repo
kökündeki `docs/API.md`, fizik modeli için `docs/ALGORITMALAR.md`
(bölüm 8 "Kinematik fizik modeli") kullanılabilir.

Kabaca üç katman:
  1. API veri modelleri (Pydantic) + `/plan` isteğinin doğrulanması.
  2. Global durum (aktif mission'lar, paket önbellekleri, process-pool) ve
     `skypath_adapter`/`global_route` ile konuşan planlama orkestrasyonu.
  3. Kinematik motorlar (`CoordinatedUAVEngine` tek İHA, `SwarmEngine` N-İHA
     sürü) + bunları 50 Hz'de ileri saran `simulation_loop` + FastAPI route/
     WebSocket handler'ları.
"""
import asyncio
import logging
import math
import struct
import time
import uuid
import json
import threading
import os
import sys
from collections import deque
from concurrent.futures import ProcessPoolExecutor
import pandas as pd
from typing import List, Optional, Dict, Any
from pathlib import Path
from pyproj import Transformer
from pydantic import BaseModel
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, BackgroundTasks, HTTPException, Response, Request
from fastapi.middleware.cors import CORSMiddleware
from dataclasses import replace
import numpy as np
from pymavlink.dialects.v20 import common as mavlinskypath

# Add project root, planning, and kinematik directories to Python's system path to resolve imports
PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.append(str(PROJECT_ROOT))
sys.path.append(str(PROJECT_ROOT / "planning"))
sys.path.append(str(PROJECT_ROOT / "kinematik"))

# Modüllerin
from formation import FORMATIONS, rotate_offset, formation_envelope
# Eski planning/ paketi (pipeline_config, build_roadmap, fast_create_path,
# TerrainMap3D, GlobalTerrainMosaic) SkyPath planlayıcısıyla değiştirildi — bkz.
# kinematik/skypath_adapter.py (d:/pathplanning/skypath paketini kullanır: CSR store +
# array A* + raw-path gate + fillet smoothing + no-fly zone maskeleri).
import skypath_adapter
import route_map
import flight_profile
from shapely.geometry import Point

from alarms import AlarmManager, TelemetrySnapshot, DEFAULT_RULES, AltitudeLimitRule
from swarm_registry import (
    CreateSwarmRequest,
    SwarmConflictError,
    SwarmNotFoundError,
    SwarmRegistry,
    SwarmStateVersionConflict,
    SwarmRecord,
    ReplaceSwarmMembersRequest,
    UpdateSwarmRequest,
    TransferSwarmMemberRequest,
)

from ground_operations import (
    GroundOperationsService, GroundOperationError, StageAircraftRequest,
    StagingZoneUpdateRequest, GroundEngageCommandRequest,
)

from simulation_twin import SimulationTwin

from command_service import (
    CommandCreateRequest, CommandRescheduleRequest, CommandService, CommandNotFoundError,
    CommandConflictError, CommandStateVersionConflict, CommandType,
)

# Eskiden burada TEK diagnostik yol print(f"[ETIKET] ...") idi — seviye yok,
# kalıcılık yok, sorgulanamaz (mentör geri bildirimi: "debug eksik"). Artık
# gerçek logging.Logger: seviye SkyPath_LOG_LEVEL ile ayarlanır (varsayılan
# INFO), format zaman damgası + seviye + modül taşır. Konsola print'in yaptığı
# GİBİ hâlâ stdout'a yazar (davranış değişmiyor), ama artık filtrelenebilir/
# yönlendirilebilir (örn. dosyaya, ya da uvicorn'un kendi log altyapısına).
logging.basicConfig(
    level=os.environ.get("SkyPath_LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger("skypath.kinematik")

app = FastAPI(title="UAV Swarm Orchestrator")
# /health ile calisan sunucunun hangi kodu yukledigini ayirtmak icin sabit
# surum isareti. Planlayici kodu degistiginde eski uvicorn surecinin bellekte
# kalmasi, UI'da eski hata davranisinin gorunmesine yol acabiliyordu.
BACKEND_BUILD = "skypath-terminal-arrival-2026-07-20-r20"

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
    """WGS84 coğrafi nokta: enlem/boylam (derece) + MSL irtifa (metre)."""
    lat: float
    lon: float
    alt: float

class MissionPayload(BaseModel):
    """`POST /plan` istek gövdesi — frontend'in bir sürü görevi tanımlamak için
    gönderdiği sözleşme. `_run_skypath_planner` bunu SkyPath'nin anladığı
    `request` dict'ine çevirir; doğrulama `validate_mission_payload`'dadır."""
    start: GeoPoint
    goal: GeoPoint
    formation: str = "V"
    N: int = 5
    restricted_areas: Optional[List[Dict[str, Any]]] = None
    # Kullanıcının haritada çizdiği çok noktalı rotanın start/goal ARASINDAKİ ara
    # noktaları (sırayla ziyaret edilir) — bkz. _run_skypath_planner (bacak bacak planlama). None/boş ise
    # eskisi gibi start->goal arası backend'in kendi roadmap'i doğrudan planlar.
    waypoints: Optional[List[GeoPoint]] = None
    # Ara duraklar sert rota köşesi değildir: planner, bu yarıçap içinde
    # checkpoint'i yakalayarak minimum dönüş yarıçapını korur. Sıfır yarıçap
    # yalnızca fiziksel olarak mümkünse kabul edilir; aksi halde görev açık bir
    # fizibilite hatasıyla reddedilir.
    checkpoint_mode: str = "PASS_THROUGH"
    checkpoint_capture_radius_m: float = 250.0
    # "Çember At" komutu — verilirse `goal` çemberin KENAR (yaklaşım) noktası
    # sayılır: sürü önce oraya normal rota/kaçınmayla gider, vardığında YENİ
    # bir komut verilene kadar bu merkez etrafında sonsuza dek döner (bkz.
    # _run_skypath_planner'in dairesel kuyruk eklemesi,
    # CoordinatedUAVEngine.orbit_loop_start_idx).
    orbit_center: Optional[GeoPoint] = None
    orbit_radius_m: Optional[float] = None
    # Ucus halindeki bir alt grubu yeniden yonlendirirken istemci, son GERCEK
    # telemetriden gelen bas/yol hizini da tasir. Bunlar rota baslangicinda
    # SkyPath'nin attach/fillet asamasina girer; boylece yeni rota bir anda ters
    # yone kirilmak yerine mevcut hareket vektorunu dikkate alir.
    # heading pusula derecesidir: 0=Kuzey, 90=Dogı.
    initial_heading_deg: Optional[float] = None
    initial_speed_mps: Optional[float] = None
    # Canli yeniden yonlendirmede rota, aracin o anki MSL irtifasini korur.
    # Verilmezse mevcut arazi-guvenlik payli planlama davranisi devam eder.
    hold_altitude_msl: Optional[float] = None
    # Mission başlamadan önce verilebilen MSL tavanı. SkyPath bunu yalnızca
    # alarm eşiği olarak değil, attachment + A* + final doğrulama kısıtı olarak
    # uygular; araç servis tavanını gevşetemez.
    mission_ceiling_msl: Optional[float] = None
    # Formasyon geometrisini lider yerine rota merkezine ankore et. Canli split
    # grubunda cizilen rota, grubun ortasindan gecmelidir.
    center_formation_on_route: bool = False
    # Bir backend-authoritative suru icin plan isteniyorsa zorunlu kimlik.
    # Verilmezse eski tekil /plan sozlesmesi aynen calismaya devam eder.
    swarm_id: Optional[str] = None


class ReformPayload(BaseModel):
    """Bir mission'da kalan 1-tabanli UAV numaralarini yeniden formasyona al."""
    aircraft_ids: List[int]
    formation: str


def validate_mission_payload(payload: MissionPayload):
    """`MissionPayload`'ı planlamadan ÖNCE denetler; geçersizse `ValueError`
    fırlatır (bkz. `api_plan`'in bunu 400 HTTP hatasına çevirmesi). Formasyon
    üyeliği, N aralığı, tüm nokta türlerinin (start/goal/waypoints/orbit_center)
    lat/lon/irtifa geçerliliği, çember yarıçapı ve checkpoint parametreleri
    burada kontrol edilir — SkyPath'nin kendi (arazi/geometri tabanlı)
    doğrulaması bundan AYRIDIR ve planlama sırasında ayrıca çalışır."""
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
    if payload.initial_heading_deg is not None and not math.isfinite(payload.initial_heading_deg):
        raise ValueError("Baslangic bas acisi sonlu bir sayi olmali.")
    if payload.initial_speed_mps is not None:
        if not math.isfinite(payload.initial_speed_mps) or payload.initial_speed_mps < 0:
            raise ValueError("Baslangic hizi negatif olmayan sonlu bir sayi olmali.")
    if payload.hold_altitude_msl is not None and not math.isfinite(payload.hold_altitude_msl):
        raise ValueError("Korunacak irtifa sonlu bir sayi olmali.")
    if payload.mission_ceiling_msl is not None:
        if not math.isfinite(payload.mission_ceiling_msl) or payload.mission_ceiling_msl <= 0:
            raise ValueError("Gorev irtifa tavani pozitif ve sonlu bir sayi olmali.")
    if payload.checkpoint_mode != "PASS_THROUGH":
        raise ValueError("checkpoint_mode yalnizca PASS_THROUGH olabilir.")
    if (not math.isfinite(payload.checkpoint_capture_radius_m)
            or payload.checkpoint_capture_radius_m < 0
            or payload.checkpoint_capture_radius_m > 5_000):
        raise ValueError("Checkpoint gecis yaricapi 0 ile 5000 m arasynda sonlu olmali.")



def validate_swarm_plan_binding(payload: MissionPayload) -> None:
    """Validate that a planned mission cannot contradict backend swarm state."""
    if payload.swarm_id is None:
        return
    try:
        record = swarm_registry.get(payload.swarm_id)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if record.lifecycle_state.value == "DISBANDED":
        raise HTTPException(status_code=409, detail="Disbanded swarm cannot receive a mission.")
    if len(record.member_ids) != payload.N:
        raise HTTPException(status_code=409, detail=f"Swarm {record.swarm_id} has {len(record.member_ids)} members but plan requests N={payload.N}.")
    if record.formation_type != "FREE" and record.formation_type != payload.formation:
        raise HTTPException(status_code=409, detail=f"Swarm formation is {record.formation_type}; plan formation must match.")

# ==============================================================================
# 2. GLOBAL DURUM (STATE) YÖNETİMİ
# ==============================================================================
active_missions: dict[str, 'SwarmEngine'] = {}
# Missionlardan bağımsız otoriter sürü kimliği/üyeliği. Frontend sadece bu
# kaydın görünümünü yansıtır; hiçbir browser-local sürü state'i otoriter değildir.
swarm_registry = SwarmRegistry()
# Mission -> authoritative swarm baglantisi. Bu esleme telemetri ve komut
# katmaninin browser tarafinda yeniden kurulmasini engeller.
mission_swarm_ids: dict[str, str] = {}
# Backend ground operations keep static staging/runway state out of browser drawings.
ground_operations = GroundOperationsService()
# Backend-only state for non-ground Timeline commands; never talks to hardware.
simulation_twin = SimulationTwin()
simulation_purge_generation = 0
# Backend command queue; UI only observes submitted command state.
command_service = CommandService(
    sim_time=lambda: current_sim_time(),
    swarm_member_resolver=lambda swarm_id: swarm_registry.get(swarm_id).member_ids,
)
mission_statuses: dict[str, str] = {}
mission_route_packets: dict[str, bytes] = {}
mission_followed_route_packets: dict[str, bytes] = {}
mission_planning_seconds: dict[str, float] = {}
# Her mission için kabul, kuyruk ve hesap süreleri. Yalnızca teşhis/status içindir.
mission_planning_metrics: dict[str, dict] = {}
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

# Terminal mission retention configuration. These values are environment
# configurable so operational capacity is not hard-coded into the service.
def _env_non_negative_float(name: str, default: float) -> float:
    try:
        return max(0.0, float(os.getenv(name, str(default))))
    except ValueError:
        logger.warning("Invalid %s; using %s", name, default)
        return default


def _env_non_negative_int(name: str, default: int) -> int:
    try:
        return max(0, int(os.getenv(name, str(default))))
    except ValueError:
        logger.warning("Invalid %s; using %s", name, default)
        return default


# Terminal missions remain queryable for this interval. A zero budget disables
# early budget eviction. Explicitly cancelled active missions are evicted as
# soon as their telemetry streams close, rather than waiting for retention.
MISSION_RETENTION_S = _env_non_negative_float("SKYPATH_MISSION_RETENTION_S", 300.0)
MISSION_TERMINAL_MEMORY_BUDGET_BYTES = _env_non_negative_int(
    "SKYPATH_MISSION_TERMINAL_MEMORY_BUDGET_BYTES", 64 * 1024 * 1024
)
MISSION_CLEANUP_INTERVAL_S = _env_non_negative_float("SKYPATH_MISSION_CLEANUP_INTERVAL_S", 1.0)
MISSION_EXPIRED_TOMBSTONE_MAX = _env_non_negative_int("SKYPATH_MISSION_EXPIRED_TOMBSTONE_MAX", 200)

# Packet inspector snapshots materialize nested Python objects for every UAV and
# telemetry frame. They are diagnostic-only and must never occupy the normal
# 10 Hz operational path. Set SKYPATH_DEBUG_PACKET_CAPTURE=1 only during a
# short, targeted packet investigation.
DEBUG_PACKET_CAPTURE_ENABLED = os.getenv("SKYPATH_DEBUG_PACKET_CAPTURE", "0").strip().lower() in {"1", "true", "yes", "on"}

# Mission lifecycle metadata lives outside SwarmEngine: engine physics remains
# independent from backend retention policy. The RLock also covers writes from
# planning/preview worker threads and reads from asyncio handlers.
mission_state_lock = threading.RLock()
mission_terminal_states: dict[str, dict[str, Any]] = {}
mission_ws_connections: dict[str, int] = {}
mission_expired_tombstones: dict[str, dict[str, Any]] = {}
mission_eviction_stats = {"total": 0, "retention": 0, "memory_budget": 0, "cancelled": 0}
_mission_cleanup_last_monotonic = 0.0


# Global CONFIG ve PRM yapısını ezerken race-condition olmaması için kilit
planning_lock = threading.Lock()


def _pool_worker_init() -> None:
    """Her process-pool worker'i acilista AYNI JIT/servis on-yuklemesini
    yapar (bkz. skypath_adapter.warm_region, ana surecin startup'ta yaptigi
    isitmanin birebir ayni) — boylece worker'daki ILK gercek plan istegi
    JIT derleme/soguk-karo bedeli odemez. Worker kendi ayri process'i
    oldugu icin kilit yalnizca bicimsel (ayni worker icinde baska bir
    thread'le yaris yok)."""
    skypath_adapter.warm_region(threading.Lock())


_PLANNER_POOL: ProcessPoolExecutor | None = None
_PLANNER_WORKER_WARMUP_FUTURE = None
PLANNER_WORKER_WARM_STATE = {"state": "IDLE", "seconds": None, "pid": None}


def _planner_worker_ready_probe() -> dict:
    """Initializer bittikten sonra worker'ın gerçekten görev kabul ettiğini doğrular."""
    return {"pid": os.getpid()}


async def warm_planner_worker_after_main_warmup() -> None:
    """Ana terrain ısınması bitince tek planner worker'ı ayrı süreçte ısıt.

    İki büyük cache yükünü aynı anda oluşturmamak için ana warmup WARMING iken
    beklenir. ProcessPool worker'ı yalnız ilk submit'te oluştuğundan bu küçük
    probe, initializer'ın ilk gerçek /plan isteğinden önce tamamlanmasını sağlar.
    """
    global _PLANNER_WORKER_WARMUP_FUTURE
    while skypath_adapter.WARM_STATE.get("state") == "WARMING":
        await asyncio.sleep(0.2)

    PLANNER_WORKER_WARM_STATE.update(state="WARMING", seconds=None, pid=None)
    started = time.perf_counter()
    try:
        future = _get_planner_pool().submit(_planner_worker_ready_probe)
        _PLANNER_WORKER_WARMUP_FUTURE = future
        result = await asyncio.wrap_future(future)
        PLANNER_WORKER_WARM_STATE.update(
            state="READY",
            seconds=round(time.perf_counter() - started, 2),
            pid=result.get("pid"),
        )
    except Exception as exc:
        PLANNER_WORKER_WARM_STATE.update(
            state=f"FAILED: {exc}",
            seconds=round(time.perf_counter() - started, 2),
            pid=None,
        )
        logger.exception("Planner worker warmup başarısız")


def _get_planner_pool() -> ProcessPoolExecutor:
    """CPU-agir SkyPath aramasini AYRI bir process'te kosturan havuz — bkz.
    plan_mission_task. Tek worker: bugune kadarki "ayni anda tek gorev
    planlanir" davranisi (planning_lock ile) korunur; degisen tek sey
    aramanin ARTIK ana surecin GIL'ini (dolayisiyla 50 Hz simulation_loop'u)
    paylasmamasidir. Lazy: ilk kullanimda kurulur (test/CLI import'larinda
    gereksiz process acmaz)."""
    global _PLANNER_POOL
    if _PLANNER_POOL is None:
        _PLANNER_POOL = ProcessPoolExecutor(max_workers=1, initializer=_pool_worker_init)
    return _PLANNER_POOL


ROUTE_PACKET_DISPLAY_MAX_POINTS = 60_000


def make_display_route_rows(latlon_rows, max_points: int = ROUTE_PACKET_DISPLAY_MAX_POINTS):
    """Harita icin rota kopyasini paket sinirinin altina indir.

    Kinematik motoru, rota koridoruna kilitli kalmak icin ~20 m aralikli TAM
    ``latlon_rows`` dizisini kullanmaya devam eder. GPLN v1 paketi ise sadece
    Cesium'da cizim icindir; uzun ulke-capli rotalarda 16-bit sayac sinirini
    asmamasi icin esit mesafeli bir alt ornek gonderilir. Ilk/son nokta her
    zaman korunur ve cizim paketinin sadelemesi ucus davranisini etkilemez.
    """
    rows = list(latlon_rows)
    if len(rows) <= max_points:
        return rows, 1
    stride = math.ceil((len(rows) - 1) / (max_points - 1))
    display = rows[::stride]
    if display[-1] is not rows[-1]:
        display.append(rows[-1])
    return display, stride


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
_mavlink = mavlinskypath.MAVLink(None, srcSystem=1, srcComponent=1)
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
        # GPS arızası enjekte edilmişse son sağlıklı fix gönderilir (bkz.
        # SwarmEngine.reported_latlon) — gerçek konum değil.
        lon, lat = swarm.reported_latlon(uav)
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
            # vz: cm/s, MAVLink NED kuralı POZİTİF = AŞAĞI — simülasyonun
            # tırmanış-pozitif vz_mps'i işaret çevrilerek gönderilir
            # (apply_energy_model/update her tick gerçek değeri üretir).
            int(round(-uav.vz_mps * 100)),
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
MISSION_PACKET_LOG_MAX = 2000  # 10 Hz UI telemetrisiyle yaklaşık 200 saniyelik geçmiş
mission_packet_log: dict[str, deque] = {}
def _mark_mission_terminal(mission_id: str, reason: str, status: str | None = None) -> bool:
    """Record a terminal state once without coupling retention to SwarmEngine."""
    now = time.monotonic()
    with mission_state_lock:
        if mission_id in mission_terminal_states:
            if status is not None:
                mission_statuses[mission_id] = status
            return False
        mission_terminal_states[mission_id] = {
            "reason": reason,
            "status": status or mission_statuses.get(mission_id, reason),
            "finished_at_monotonic": now,
        }
        if status is not None:
            mission_statuses[mission_id] = status
    return True


def _mission_is_terminal(mission_id: str) -> bool:
    with mission_state_lock:
        return mission_id in mission_terminal_states


def _mission_retention_expired(mission_id: str, now: float | None = None) -> bool:
    now = time.monotonic() if now is None else now
    with mission_state_lock:
        terminal = mission_terminal_states.get(mission_id)
        return bool(terminal and now - terminal["finished_at_monotonic"] >= MISSION_RETENTION_S)


def _terminal_cached_packet_bytes() -> int:
    """A cheap lower-bound for retained terminal packet/debug payloads."""
    with mission_state_lock:
        total = 0
        for mission_id in mission_terminal_states:
            total += len(mission_route_packets.get(mission_id, b""))
            total += len(mission_followed_route_packets.get(mission_id, b""))
            total += sum(int(entry.get("bytes") or 0) for entry in mission_packet_log.get(mission_id, ()))
        return total


def _cancel_mission(mission_id: str) -> bool:
    """Mark a mission cancelled and release it immediately when unstreamed.

    A planning worker cannot be forcibly interrupted safely, so a mission that
    is still planning is discarded by plan_mission_task when that worker returns.
    """
    with mission_state_lock:
        known = mission_id in mission_statuses or mission_id in active_missions or mission_id in mission_terminal_states
        if not known:
            raise KeyError(mission_id)
        if mission_id in mission_terminal_states:
            raise ValueError("MISSION_ALREADY_TERMINAL")
        mission_terminal_states[mission_id] = {
            "reason": "cancelled",
            "status": "CANCELLED",
            "finished_at_monotonic": time.monotonic(),
        }
        mission_statuses[mission_id] = "CANCELLED"
        active = mission_id in active_missions
        swarm_id = mission_swarm_ids.get(mission_id)

    if not active:
        if swarm_id is not None:
            try:
                swarm_registry.complete_mission(swarm_id, mission_id, ready=False)
            except (SwarmNotFoundError, SwarmConflictError) as exc:
                logger.warning("Cancelled mission %s could not release swarm: %s", mission_id, exc)
        return False
    return _evict_mission(mission_id, "cancelled")


def _open_mission_stream(mission_id: str) -> "SwarmEngine | None":
    """Pin an in-memory mission while a telemetry WebSocket is using it."""
    with mission_state_lock:
        swarm = active_missions.get(mission_id)
        if swarm is None:
            return None
        mission_ws_connections[mission_id] = mission_ws_connections.get(mission_id, 0) + 1
        performance_counters["telemetry_ws_connections"] += 1
        return swarm


def _close_mission_stream(mission_id: str) -> None:
    with mission_state_lock:
        count = mission_ws_connections.get(mission_id, 0)
        if count <= 1:
            mission_ws_connections.pop(mission_id, None)
        else:
            mission_ws_connections[mission_id] = count - 1
        performance_counters["telemetry_ws_connections"] = max(
            0, performance_counters["telemetry_ws_connections"] - 1
        )
        terminal = mission_terminal_states.get(mission_id)
        evict_cancelled = terminal is not None and terminal["reason"] == "cancelled" and mission_ws_connections.get(mission_id, 0) == 0
    if evict_cancelled:
        _evict_mission(mission_id, "cancelled")


def _remember_expired_mission(mission_id: str, terminal: dict[str, Any]) -> None:
    if MISSION_EXPIRED_TOMBSTONE_MAX <= 0:
        return
    mission_expired_tombstones[mission_id] = {
        "expired_at": time.time(),
        "terminal_status": terminal["status"],
        "reason": terminal["reason"],
    }
    while len(mission_expired_tombstones) > MISSION_EXPIRED_TOMBSTONE_MAX:
        mission_expired_tombstones.pop(next(iter(mission_expired_tombstones)), None)


def _evict_mission(mission_id: str, reason: str) -> bool:
    """Remove every mission-scoped in-memory record in one idempotent operation."""
    with mission_state_lock:
        terminal = mission_terminal_states.get(mission_id)
        if terminal is None or mission_ws_connections.get(mission_id, 0) > 0:
            return False
        had_engine = mission_id in active_missions
        swarm_id = mission_swarm_ids.get(mission_id)
        _remember_expired_mission(mission_id, terminal)
        active_missions.pop(mission_id, None)
        mission_route_packets.pop(mission_id, None)
        mission_followed_route_packets.pop(mission_id, None)
        mission_statuses.pop(mission_id, None)
        mission_packet_log.pop(mission_id, None)
        mission_planning_seconds.pop(mission_id, None)
        mission_planning_metrics.pop(mission_id, None)
        mission_requests.pop(mission_id, None)
        mission_failure_geometry.pop(mission_id, None)
        mission_swarm_ids.pop(mission_id, None)
        mission_terminal_states.pop(mission_id, None)
        mission_eviction_stats["total"] += 1
        mission_eviction_stats[reason] = mission_eviction_stats.get(reason, 0) + 1
    if had_engine and swarm_id is not None:
        try:
            swarm_registry.complete_mission(swarm_id, mission_id, ready=False)
        except (SwarmNotFoundError, SwarmConflictError) as exc:
            logger.warning("Mission %s evicted but swarm release was skipped: %s", mission_id, exc)
    logger.info("Mission %s evicted (%s)", mission_id, reason)
    return True


def _cleanup_retained_missions(*, now: float | None = None, force: bool = False) -> int:
    """Evict expired terminal missions, then enforce the terminal cache budget."""
    global _mission_cleanup_last_monotonic
    now = time.monotonic() if now is None else now
    with mission_state_lock:
        if not force and now - _mission_cleanup_last_monotonic < MISSION_CLEANUP_INTERVAL_S:
            return 0
        _mission_cleanup_last_monotonic = now
        expired_ids = [
            mission_id for mission_id, terminal in mission_terminal_states.items()
            if mission_ws_connections.get(mission_id, 0) == 0
            and now - terminal["finished_at_monotonic"] >= MISSION_RETENTION_S
        ]
    evicted = sum(1 for mission_id in expired_ids if _evict_mission(mission_id, "retention"))
    budget = MISSION_TERMINAL_MEMORY_BUDGET_BYTES
    while budget and _terminal_cached_packet_bytes() > budget:
        with mission_state_lock:
            candidates = sorted(
                (
                    (terminal["finished_at_monotonic"], mission_id)
                    for mission_id, terminal in mission_terminal_states.items()
                    if mission_ws_connections.get(mission_id, 0) == 0
                )
            )
        if not candidates:
            break
        if not _evict_mission(candidates[0][1], "memory_budget"):
            break
        evicted += 1
    return evicted

# Simülasyon fiziği SIM_TICK_S ile 50 Hz çalışır. Ağ ve Cesium/React tarafı
# her fizik adımını çizmek zorunda değildir; UI yayınını 10 Hz ile sınırlamak,
# özellikle çoklu aircraft yükünde encode/send/render maliyetini azaltır.
TELEMETRY_UI_TICK_S = 0.1  # 10 Hz

# Teşhis metrikleri yalnızca bellekteki son örnekleri tutar. Ölçüm kodu,
# planlama/telemetri davranışını değiştirmez ve disk/log yazımı yapmaz.
PERFORMANCE_METRIC_WINDOW = 3000
performance_metrics: dict[str, deque] = {
    "sim_tick_wall_ms": deque(maxlen=PERFORMANCE_METRIC_WINDOW),
    "sim_tick_lag_ms": deque(maxlen=PERFORMANCE_METRIC_WINDOW),
    "sim_update_ms": deque(maxlen=PERFORMANCE_METRIC_WINDOW),
    "telemetry_encode_ms": deque(maxlen=PERFORMANCE_METRIC_WINDOW),
    "telemetry_send_ms": deque(maxlen=PERFORMANCE_METRIC_WINDOW),
    "telemetry_cycle_ms": deque(maxlen=PERFORMANCE_METRIC_WINDOW),
    "telemetry_interval_ms": deque(maxlen=PERFORMANCE_METRIC_WINDOW),
    "telemetry_frame_bytes": deque(maxlen=PERFORMANCE_METRIC_WINDOW),
    "telemetry_schedule_lag_ms": deque(maxlen=PERFORMANCE_METRIC_WINDOW),
    "telemetry_missed_periods": deque(maxlen=PERFORMANCE_METRIC_WINDOW),
}
performance_counters = {"telemetry_ws_connections": 0}


def _record_performance_metric(name: str, value: float) -> None:
    if math.isfinite(value):
        performance_metrics[name].append(float(value))


def _metric_summary(values: deque) -> dict:
    samples = sorted(values)
    if not samples:
        return {"samples": 0}

    def percentile(p: float) -> float:
        index = min(len(samples) - 1, max(0, math.ceil(len(samples) * p) - 1))
        return round(samples[index], 3)

    return {
        "samples": len(samples),
        "avg": round(sum(samples) / len(samples), 3),
        "min": round(samples[0], 3),
        "p50": percentile(0.50),
        "p95": percentile(0.95),
        "p99": percentile(0.99),
        "max": round(samples[-1], 3),
    }


def performance_snapshot() -> dict:
    return {
        "captured_at": time.time(),
        "targets": {
            "simulation_hz": round(1.0 / SIM_TICK_S, 2),
            "ui_telemetry_hz": round(1.0 / TELEMETRY_UI_TICK_S, 2),
        },
        "active_missions": len(active_missions),
        "telemetry_ws_connections": performance_counters["telemetry_ws_connections"],
        "metrics_ms": {name: _metric_summary(values) for name, values in performance_metrics.items()},
    }


def next_periodic_deadline(previous_deadline: float, now: float, interval: float) -> tuple[float, int]:
    """Return the next monotonic deadline without accumulating send-time drift."""
    deadline = previous_deadline + interval
    if now < deadline:
        return deadline, 0
    # Do not burst stale frames after a slow encode/send or a paused event loop.
    missed_periods = math.floor((now - deadline) / interval) + 1
    return deadline + missed_periods * interval, missed_periods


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
        # encode_swarm_mavlink_batch ile AYNI raporlama kuralı: GPS arızasında
        # donmuş (son sağlıklı) fix gösterilir.
        lon, lat = swarm.reported_latlon(uav)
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
                "vz_ms": round(float(uav.vz_mps), 3),
                "motor_rpm": round(float(uav.motor_rpm), 0),
                "gps_fix": not uav.fault_gps,
                "fuel_rate_pct_s": round(float(uav.fuel_rate_pct_s), 5),
                "separation_min_m": (
                    round(float(uav.separation_min_m), 1) if uav.separation_min_m is not None else None
                ),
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


def _run_skypath_planner(mission_id: str, payload: MissionPayload, csv_path: str):
    """SkyPath planlayıcısıyla (bkz. skypath_adapter.py) tam rota üretir; eski
    _run_global_planner_in_process ile AYNI mission-dizini artefaktlarını
    (request.json, restricted.geojson, path_latlon.csv, path_meta.json) yazar,
    mission_route_packets'i doldurur ve SwarmEngine'in beklediği meta'yı
    (dst_crs, orbit_loop_start_idx, restricted_geometry) döndürür.

    Ara noktalar bacak bacak planlanır; yasak bölgeler SkyPath'nin idempotent zone
    maskesiyle SADECE bu görev süresince uygulanır; her bacak SkyPath'nin raw-path
    gate + final validation güvencesinden geçer (smoothing güvensiz rotayı
    maskeleyemez)."""
    mission_dir = PROJECT_ROOT / "kinematik" / "missions" / mission_id
    mission_dir.mkdir(parents=True, exist_ok=True)

    restricted_geojson = _mission_restricted_geojson(payload)
    if restricted_geojson:
        with open(mission_dir / "restricted.geojson", "w", encoding="utf-8") as f:
            json.dump(restricted_geojson, f, ensure_ascii=False)

    envelope = formation_envelope(payload.formation, payload.N, 15.0)
    if payload.center_formation_on_route:
        envelope["active_offsets_m"] = envelope["centered_offsets_m"]
    else:
        # Ilk mission'larda rota lideri referans alir; bu nedenle zone ve
        # terrain sweep'i formasyonun gorunur/gercek lider-ofsetleriyle yap.
        envelope["lateral_radius_m"] = envelope["leader_lateral_radius_m"]
        envelope["turn_radius_m"] = envelope["leader_turn_radius_m"]
        envelope["active_offsets_m"] = envelope["leader_offsets_m"]
    # Duz bir LINE, ucaklarin ayni merkezi hatti zaman kaymali izledigi
    # dejenere durumdur; tek ucakla ayni koridoru kullanir. Enine acilimi olan
    # formasyonlarsa donuste de guvenli kalmak icin dairesel donus zarfi kadar
    # zone tamponu alir. Bu, V/WALL/echelon'un dar bir gecidi "sadece merkez
    # sigiyor" diye secmesini engeller.
    envelope["zone_radius_m"] = (
        envelope["turn_radius_m"] if envelope["lateral_radius_m"] > 1e-9 else 0.0
    )

    request = {
        "start": _point_payload(payload.start),
        "goal": _point_payload(payload.goal),
        "waypoints": [_point_payload(wp) for wp in (payload.waypoints or [])],
        "checkpoint_mode": payload.checkpoint_mode,
        "checkpoint_capture_radius_m": payload.checkpoint_capture_radius_m,
        "restricted_features": payload.restricted_areas or [],
        "orbit_center": _point_payload(payload.orbit_center) if payload.orbit_center is not None else None,
        "orbit_radius_m": payload.orbit_radius_m,
        "initial_heading_deg": payload.initial_heading_deg,
        "initial_speed_mps": payload.initial_speed_mps,
        "hold_altitude_msl": payload.hold_altitude_msl,
        "mission_ceiling_msl": payload.mission_ceiling_msl,
        "center_formation_on_route": payload.center_formation_on_route,
        # formasyon yarıçapı YATAY tampon olarak yasak bölgelere eklenir (eski
        # backend'in formation_radius_m -> effective_horizontal_safety_distance
        # düzeltmesinin karşılığı; z offsetleri hep 0, dikeye eklenmez).
        # Dar koridor karari formasyonun rota eksenine DIK, merkezlenmis
        # genisligiyle verilir. LINE bu nedenle V/WALL ile ayni dairesel
        # yaricapa zorlanmaz; donus zarfi da metada korunur.
        "formation_envelope": envelope,
    }
    with open(mission_dir / "request.json", "w", encoding="utf-8") as f:
        json.dump(request, f, ensure_ascii=False, indent=2)

    meta = skypath_adapter.plan_skypath_mission_auto(mission_id, request, csv_path)

    latlon_rows = meta.pop("latlon_rows")
    with open(mission_dir / "path_latlon.csv", "w", encoding="utf-8") as f:
        f.write("latitude,longitude,altitude_msl\n")
        for r in latlon_rows:
            f.write(f"{r['latitude']:.7f},{r['longitude']:.7f},{r['altitude_msl']:.2f}\n")

    display_rows, display_stride = make_display_route_rows(latlon_rows)
    # GPLN v1 paketini sadece harita cizimi icin kullan. SwarmEngine'in
    # okudugu CSV ve plan meta verisi TAM rota noktalariyla kalir.
    meta["display_waypoints"] = len(display_rows)
    meta["display_decimation_stride"] = display_stride
    restricted_geometry = meta.pop("restricted_geometry")
    with open(mission_dir / "path_meta.json", "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    # mission_route_packets'e BURADA yazilmaz: bu fonksiyon bir process pool
    # worker'inda calisabilir (bkz. plan_mission_task), o zaman modul-seviyesi
    # dict'ler worker'in KENDI bellek uzayinda olur, ana surece hic yansimaz.
    # Paket bytes'i meta icinde dondurulur; ana surec (plan_mission_task)
    # kendi mission_route_packets'ine BURADAN atar.
    meta["_route_packet_bytes"] = encode_route_packet(display_rows)
    # shapely geometrisi JSON'a yazılamaz — sadece çağırana (SwarmEngine'e
    # GEOFENCE_BREACH alarmı için) bellek-içi aktarılır.
    meta["restricted_geometry"] = restricted_geometry
    return meta

# ==============================================================================
# 3. KİNEMATİK MOTORLAR
# ==============================================================================
# Batarya azalma hızı (%/sn) — batarya bu simülasyonda AVİYONİK/haberleşme
# yükünü besler ("hotel load"), uçuş rejiminden bağımsız sabit erir; itki
# enerjisi ise AYRI kaynaktan, YAKITTAN gelir (bkz. aşağıdaki fiziksel yakıt
# modeli). battery ETA hesapları (SwarmEngine.get_derived_metrics) bu sabiti
# kullanmaya devam eder.
BATTERY_DRAIN_PER_SECOND = 0.01

# ------------------------------------------------------------------------------
# FİZİKSEL YAKIT/GÜÇ MODELİ — yakıt tüketimi artık sabit oran DEĞİL, uçuş
# rejiminden (hız, tırmanış, yatış) hesaplanan itki gücüne bağlı:
#
#   P_itki(V, vz, φ) = [ D(V, φ) · V + W · max(vz, 0) ] / η_pervane
#   D(V, φ) = q·S·CD0 + k·(n·W)² / (q·S),   q = ½ρV²,  n = 1/cos(φ) (yük faktörü)
#
# İlk terim parazit sürükleme (hızla ARTAR), ikinci terim endüktif sürükleme
# (hızla AZALIR, yatışta n² ile artar), üçüncü terim tırmanış gücü (potansiyel
# enerji). Parametreler 25 m/s sınıfı sabit-kanat taktik İHA içindir (SwarmEngine
# kinematiğinin V_max=25 zarfıyla tutarlı; SkyPath PLANLAMA profilinin 800 kg'lık
# uçağından BAĞIMSIZ — o profil rota fizibilitesi için, bu model telemetri
# simülasyonu için). En iyi süzülme hızı ~21 m/s → seyir (25) ön taraftadır:
# hızlanmak ve tırmanmak yakıtı gözle görülür şekilde daha hızlı eritir.
# KALİBRASYON: düz seyirde (V=25, vz=0, φ=0) yakıt tüketimi eski sabit oranla
# (%0.01/sn) BİREBİR aynı — mevcut menzil/ETA beklentileri korunur, diğer tüm
# rejimler bu referansa oranlanır.
SIM_MASS_KG = 45.0
SIM_WING_AREA_M2 = 2.2
SIM_CD0 = 0.035
SIM_INDUCED_K = 0.05
SIM_AIR_RHO = 1.112          # ~1000 m MSL standart atmosfer
SIM_PROP_EFFICIENCY = 0.72
SIM_CRUISE_SPEED_MPS = 25.0  # CoordinatedUAVEngine.V_max ile aynı referans
FUEL_CRUISE_PCT_PER_S = 0.01
# İnce-kanat teorisinin sonlu-kanat (AR~6-8 sabit-kanat İHA) icin tipik
# derate edilmis egimi (2*pi/rad ~6.28 yerine indüklenmis akis kaybi
# nedeniyle daha dusuk). CL = CL_ALPHA * alpha (CL0=0 varsayimi — simetrik
# profil yaklasimi, mevcut modelde kanat kesiti yok).
SIM_CL_ALPHA = 5.5            # 1/rad
SIM_ALPHA_MAX = math.radians(14.0)  # stall-oncesi guvenlik kirpma siniri
# Motor arızası enjekte edildiğinde itkisiz süzülüş parametreleri
# (CoordinatedUAVEngine.glide_without_thrust).
SIM_GLIDE_SPEED_MPS = 18.0
SIM_GLIDE_ANGLE_DEG = 5.0
# motor_rpm modeli — alarms/rules.py#MotorFailureRule'un "is_flying && rpm==0"
# koşulunu GERÇEK bir sinyalle besler: rpm itki gücüyle orantılı, arızada 0.
SIM_MOTOR_RPM_IDLE = 1800.0
SIM_MOTOR_RPM_MAX = 6500.0
# Uçuş profili (hız/roll grafiği, bkz. flight_profile.py) örnekleme aralığı —
# SwarmEngine._record_flight_sample HER tick değil, bu kadar sim-saniyede bir
# örnek ekler; asıl ağır iş (matplotlib) uçuş bitene kadar hiç çalışmaz.
FLIGHT_PROFILE_SAMPLE_INTERVAL_S = 0.5


def propulsion_power_w(speed_mps: float, vz_mps: float, roll_rad: float = 0.0) -> float:
    """Yukarıdaki drag-polar modelinden anlık itki gücü (Watt)."""
    if speed_mps < 1.0:
        return 0.0  # yerde/duruşta pervane yük çekmiyor
    # Stall altı hızlarda endüktif terim 1/V² ile patlar — model geçerlilik
    # tabanı olarak süzülme hızını kullan (kinematik motor zaten bu bandın
    # altına inmez, sadece geçici fren anları için korkuluk).
    v = max(speed_mps, 12.0)
    q_s = 0.5 * SIM_AIR_RHO * v * v * SIM_WING_AREA_M2
    weight_n = SIM_MASS_KG * 9.81
    load_factor = 1.0 / max(0.5, math.cos(roll_rad))
    drag_n = q_s * SIM_CD0 + SIM_INDUCED_K * (load_factor * weight_n) ** 2 / q_s
    power_w = drag_n * v + weight_n * max(vz_mps, 0.0)
    return power_w / SIM_PROP_EFFICIENCY


def angle_of_attack_rad(speed_mps: float, roll_rad: float = 0.0) -> float:
    """Yarı-durağan (quasi-steady) hücum açısı α.

    Denge kaldırma katsayısı CL = (n·W)/(q·S) — propulsion_power_w'deki AYNI
    q_s/load_factor terimleriyle (n = 1/cos(yatış), q_s = ½ρV²S) hesaplanır;
    ince-kanat teorisiyle (CL = CL_ALPHA·α, CL0=0) α'ya çözülür. "Yarı-durağan"
    çünkü gerçek geçiş dinamiği (pitch-rate/atalet) modellenmez — her tick,
    o anki hız/yatışın gerektirdiği kaldırmayı üreten α'nın ANINDA kurulduğu
    varsayılır. Gerçek pitch açısı theta = gamma (uçuş yolu açısı) + bu α'dır
    (bkz. CoordinatedUAVEngine.update()) — gamma'dan bağımsız, ayrı bir sinyal.
    """
    if speed_mps < 1.0:
        return 0.0
    v = max(speed_mps, 12.0)
    q_s = 0.5 * SIM_AIR_RHO * v * v * SIM_WING_AREA_M2
    weight_n = SIM_MASS_KG * 9.81
    load_factor = 1.0 / max(0.5, math.cos(roll_rad))
    cl = (load_factor * weight_n) / q_s
    alpha = cl / SIM_CL_ALPHA
    return max(-SIM_ALPHA_MAX, min(SIM_ALPHA_MAX, alpha))


_P_CRUISE_W = propulsion_power_w(SIM_CRUISE_SPEED_MPS, 0.0)


def fuel_burn_pct_per_s(speed_mps: float, vz_mps: float, roll_rad: float = 0.0) -> float:
    """Anlık yakıt tüketimi (%/sn) — seyir gücüne oranlanmış kalibrasyon."""
    return FUEL_CRUISE_PCT_PER_S * propulsion_power_w(speed_mps, vz_mps, roll_rad) / _P_CRUISE_W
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
    """Tek bir İHA'nın gerçekçi uçuş kinematiğini ve enerji/yakıt modelini
    simüle eden motor.

    Planlanmış rotayı (UTM/metrik CSV) `_route_lookahead_target` ile takip
    eder; hız, yatış (roll), tırmanma açısı (gamma) ve hücum açısı (alpha)
    her tick `update()` içinde birlikte hesaplanır (`pitch = gamma + alpha`,
    bkz. `angle_of_attack_rad`). Yakıt/batarya/motor-rpm `apply_energy_model`
    ile, motor arızasında `glide_without_thrust` ile güncellenir.

    Bir `SwarmEngine` içinde hem lider (`center_uav` — rotayı bilen TEK
    nesne) hem her takipçi UAV bu sınıftan bir örnektir: takipçiler kendi
    `update()`'lerini ÇAĞIRMAZ, bunun yerine `SwarmEngine._fly_towards` ile
    lidere göreli bir formasyon slotunu izlerler.
    """
    # orbit_loop_start_idx: verilirse (bkz. main.py'nin orbit mission desteği,
    # _run_skypath_planner'in path'e eklediği dairesel kuyruk),
    # rota bittiğinde uçak DURMAK yerine bu indekse SARAR — yani CSV'nin son
    # kısmı (dairesel kuyruk) sonsuza dek tekrar tekrar dolanılır. Takipçiler
    # bu döngüyü AYRICA bilmek zorunda değil: onlar kendi .update()'lerini hiç
    # çağırmaz, SADECE bu (lider/center_uav) nesnenin x/y/yaw'ına göre
    # SwarmEngine._fly_towards ile göreli formasyon offsetini takip ederler —
    # lider sonsuza dek dönerse takipçiler de (mevcut rotate_offset/feedforward
    # mekanizmasıyla, bkz. SwarmEngine.update) doğal olarak onunla dönmeye devam eder.
    def __init__(self, utm_csv_path: str, orbit_loop_start_idx: int | None = None, route_geometry=None):
        """utm_csv_path: `_run_skypath_planner`'ın yazdığı x,y,z (metrik/UTM)
        rota CSV'si — rota noktaları ve "rota sonuna kalan yatay mesafe"
        suffix dizisi burada bir kez önceden hesaplanır. orbit_loop_start_idx
        verilirse (bkz. yukarıdaki sınıf-öncesi yorum) rota bitince bu
        indekse sarılır; None ise normal doğrusal rota (sonda durur)."""
        # The route is immutable mission geometry. Followers never execute
        # route-following, so sharing this avoids N identical pandas frames
        # and NumPy arrays for an N-aircraft swarm.
        if route_geometry is None:
            df_utm = pd.read_csv(utm_csv_path)
            route_xyz = df_utm[['x', 'y', 'z']].to_numpy(dtype=float)
            remaining_xy_m = np.zeros(len(df_utm), dtype=float)
            if len(df_utm) > 1:
                leg_xy = np.diff(route_xyz[:, :2], axis=0)
                remaining_xy_m[:-1] = np.cumsum(np.hypot(leg_xy[:, 0], leg_xy[:, 1])[::-1])[::-1]
            route_geometry = (df_utm, route_xyz, remaining_xy_m)
        self.route_geometry = route_geometry
        self.df_utm, self.route_xyz, self.remaining_xy_m = route_geometry
        self.total_points = len(self.route_xyz)
        self.orbit_loop_start_idx = orbit_loop_start_idx
        self.route_remaining_m = float(self.remaining_xy_m[0]) if self.total_points else 0.0        # Rotanın bakış (lookahead) mesafesi boyunca biriken mutlak yön
        # değişimi / kat edilen mesafe (rad/m) — SADECE rota geometrisine
        # bakar, aracın o anki başına BAĞLI DEĞİLDİR. update()'in koordineli
        # dönüş hız sınırı bunu kullanır (bkz. _route_lookahead_target).
        self.path_curvature_ahead = 0.0

        self.x, self.y, self.z = self.route_xyz[0]

        self.roll, self.pitch, self.yaw = 0.0, 0.0, 0.0
        self.yaw_rate = 0.0
        # pitch = flight_path_angle (gamma, hıza göre iz açısı) + angle_of_attack
        # (alpha, kaldırma dengesinin gerektirdiği hücum açısı) — bkz.
        # angle_of_attack_rad() ve update()'in bunları topladığı yer. İkisi ayrı
        # ayrı da saklanır (debug/telemetri için); self.pitch = toplamlarıdır.
        self.flight_path_angle = 0.0
        self.angle_of_attack = 0.0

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

        # --- Sensör/arıza simülasyon durumu (bkz. SwarmEngine.inject_fault) ---
        # fault_motor: itki kaybı — rota/slot takibi bırakılır, uçak
        # glide_without_thrust ile süzülerek alçalır, motor_rpm=0 olur
        # (MotorFailureRule'u gerçek sinyalle tetikler).
        self.fault_motor = False
        # fault_gps: telemetriye SON SAĞLIKLI konum gönderilmeye devam eder
        # (gerçek GCS'in GPS kaybında gördüğü "donmuş fix" davranışı), uçuş
        # fiziği etkilenmez; GpsLostRule alarmı tetiklenir.
        self.fault_gps = False
        self.last_gps_fix: tuple[float, float] | None = None  # (lon, lat)
        # Türetilmiş anlık sinyaller — her tick enerji modeliyle güncellenir.
        self.vz_mps = 0.0
        self.motor_rpm = 0.0
        self.fuel_rate_pct_s = 0.0
        # En yakın diğer İHA'ya 3B mesafe — SwarmEngine._update_separation
        # doldurur; tek uçak/veri yoksa None kalır (alarm kuralı atlar).
        self.separation_min_m: float | None = None

        # Bu uçağın en son BAŞARIYLA güncellendiği an (time.monotonic()) —
        # alarms/rules.py#ConnectionLostRule'un CONNECTION_LOST alarmı için
        # "son telemetriden bu yana geçen süre"yi hesaplamakta kullanılır
        # (bkz. SwarmEngine.update()/_fly_towards()'daki güncelleme).
        self.last_ok_update_ts = time.monotonic()

    def _route_lookahead_target(self):
        """En yakin planli kesitten ileride, rota uzerinde bir hedef dondur.

        Sadece sonraki waypoint'e bakmak, uzun duz bir bacagi iki nokta olarak
        alan rota paketlerinde ucagin hedefe paralel ucmasina yol aciyordu.
        Bu rehber rota kesitine projekte edilir; donus yaricapi nedeniyle
        tasan liderin hedefi rota uzerinde kaldigi icin tekrar koridora girer.
        """
        if self.total_points < 2:
            self.path_curvature_ahead = 0.0
            return tuple(self.route_xyz[0])

        # Biraz geriye bakmak keskin donuslerde waypoint atlamayi, sadece
        # ileri bakmak ise paralel/yakin bacakli rotada geri sarilmayi onler.
        first = max(0, self.current_idx - 2)
        last = min(self.total_points - 2, self.current_idx + 160)
        best = None
        for i in range(first, last + 1):
            ax, ay, _ = self.route_xyz[i]
            bx, by, _ = self.route_xyz[i + 1]
            sx, sy = bx - ax, by - ay
            seg_sq = sx * sx + sy * sy
            if seg_sq < 1e-9:
                t, px, py = 0.0, ax, ay
            else:
                t = max(0.0, min(1.0, ((self.x - ax) * sx + (self.y - ay) * sy) / seg_sq))
                px, py = ax + t * sx, ay + t * sy
            d_sq = (self.x - px) ** 2 + (self.y - py) ** 2
            if best is None or d_sq < best[0]:
                best = (d_sq, i, t)

        _, segment_idx, segment_t = best
        self.current_idx = max(self.current_idx, segment_idx)
        ax, ay, _ = self.route_xyz[segment_idx]
        bx, by, _ = self.route_xyz[segment_idx + 1]
        segment_length = math.hypot(bx - ax, by - ay)
        self.route_remaining_m = max(
            0.0,
            (1.0 - segment_t) * segment_length + float(self.remaining_xy_m[segment_idx + 1]),
        )

        # Hizla orantili bakis mesafesi, hem yumusak donus hem de yanal hata
        # kapatmasi verir. Ust sinir, uzaktaki hedefe bakip yine paralel bir
        # iz yakalamayi engeller.
        remaining = max(self.look_ahead_distance, min(70.0, 12.0 + self.speed * 1.5))
        i, t = segment_idx, segment_t
        # Ayni tarama sirasinda, bakis noktasina kadar gecilen segmentlerin
        # baslarindaki mutlak yon degisimini de biriktir — path_curvature_ahead
        # (rad/m) update()'in koordineli donus hiz siniri icin kullanilir
        # (bkz. o bloktaki yorum). Aracin o anki basindan TAMAMEN bagimsizdir.
        prev_heading = None
        turn_accum_rad = 0.0
        dist_walked_m = 0.0
        while i < self.total_points - 1:
            ax, ay, az = self.route_xyz[i]
            bx, by, bz = self.route_xyz[i + 1]
            seg_len = math.hypot(bx - ax, by - ay)
            if seg_len < 1e-9:
                i, t = i + 1, 0.0
                continue
            heading = math.atan2(by - ay, bx - ax)
            if prev_heading is not None:
                turn_accum_rad += abs(math.atan2(math.sin(heading - prev_heading), math.cos(heading - prev_heading)))
            prev_heading = heading
            available = (1.0 - t) * seg_len
            if remaining <= available:
                q = t + remaining / seg_len
                dist_walked_m += remaining
                self.path_curvature_ahead = (turn_accum_rad / dist_walked_m) if dist_walked_m > 1e-6 else 0.0
                return ax + (bx - ax) * q, ay + (by - ay) * q, az + (bz - az) * q
            dist_walked_m += available
            remaining -= available
            i, t = i + 1, 0.0

        self.path_curvature_ahead = (turn_accum_rad / dist_walked_m) if dist_walked_m > 1e-6 else 0.0
        ex, ey, ez = self.route_xyz[-1]
        if math.sqrt((self.x - ex) ** 2 + (self.y - ey) ** 2 + (self.z - ez) ** 2) < self.look_ahead_distance:
            self.current_idx = self.total_points
        return ex, ey, ez

    def apply_energy_model(self, dt: float):
        """Yakıt/batarya/motor-rpm güncellemesinin TEK noktası (lider VE
        takipçi her tick burayı çağırır). Yakıt anlık itki gücüyle, batarya
        sabit aviyonik yüküyle erir; motor_rpm güç oranından türetilir."""
        power_w = propulsion_power_w(self.speed, self.vz_mps, self.roll)
        self.fuel_rate_pct_s = FUEL_CRUISE_PCT_PER_S * power_w / _P_CRUISE_W
        self.fuel = max(0.0, self.fuel - self.fuel_rate_pct_s * dt)
        self.battery = max(0.0, self.battery - BATTERY_DRAIN_PER_SECOND * dt)
        if self.fault_motor or self.status != "FLYING":
            self.motor_rpm = 0.0
        else:
            self.motor_rpm = SIM_MOTOR_RPM_IDLE + (SIM_MOTOR_RPM_MAX - SIM_MOTOR_RPM_IDLE) * min(
                1.0, power_w / (1.8 * _P_CRUISE_W)
            )

    def glide_without_thrust(self, dt: float):
        """İtkisiz süzülüş — motor arızası enjekte edildiğinde rota/slot
        takibi bırakılır: hız en iyi süzülme hızına yaklaşır, sabit süzülme
        açısıyla alçalır, baş yönü korunur. Yakıt akışı durur (motor yok),
        aviyonik (batarya) yükü sürer; motor_rpm=0 MotorFailureRule'u besler."""
        self.last_ok_update_ts = time.monotonic()
        dv = SIM_GLIDE_SPEED_MPS - self.speed
        step = 1.5 * dt
        self.speed += math.copysign(min(abs(dv), step), dv) if abs(dv) > 1e-9 else 0.0
        gamma = -math.radians(SIM_GLIDE_ANGLE_DEG)
        v_xy = self.speed * math.cos(gamma)
        vz = self.speed * math.sin(gamma)
        self.x += v_xy * math.cos(self.yaw) * dt
        self.y += v_xy * math.sin(self.yaw) * dt
        self.z += vz * dt
        self.vz_mps = vz
        self.flight_path_angle = gamma
        self.angle_of_attack = angle_of_attack_rad(self.speed, 0.0)
        self.pitch = gamma + self.angle_of_attack
        self.roll = 0.0
        self.yaw_rate = 0.0
        self.motor_rpm = 0.0
        self.fuel_rate_pct_s = 0.0
        self.battery = max(0.0, self.battery - BATTERY_DRAIN_PER_SECOND * dt)

    def update(self, dt: float):
        """Liderin (veya orbit-modundaki UAV'ın) TEK tick'lik fizik adımı.

        Sırasıyla: (1) `_route_lookahead_target` ile bakış noktasına doğru
        rota takibi, (2) rotanın önündeki eğriliğe göre koordineli-dönüş hız
        sınırı (`V = sqrt(g·tanφ_max / kappa)`) + durma-mesafesi zarfı,
        (3) yumuşak ivme/yavaşlama, (4) istenen başa yaklaşan yaw hızı ve
        ondan türetilen roll, (5) tırmanma açısı gamma (±`gamma_max` kırpılı)
        ve buna bağlı vz, (6) `pitch = gamma + angle_of_attack_rad(...)`,
        (7) `apply_energy_model` ile yakıt/batarya/motor-rpm güncellemesi.
        Motor arızasında (`fault_motor`) bunun yerine `glide_without_thrust`
        çağrılır; uçuşta değilse (`status != "FLYING"`) sadece hız sıfırlanır.
        """
        self.last_ok_update_ts = time.monotonic()
        if self.status != "FLYING":
            self.speed = 0.0
            self.vz_mps = 0.0
            self.motor_rpm = 0.0
            return
        if self.fault_motor:
            self.glide_without_thrust(dt)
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

        target_x, target_y, target_z = self._route_lookahead_target()

        dx = target_x - self.x
        dy = target_y - self.y
        dz = target_z - self.z
        distance = math.sqrt(dx**2 + dy**2 + dz**2)

        # 1. Coordinated Turn Speed Limit — ROTANIN ÖNÜMÜZDEKİ geometrik
        # eğriliğine (path_curvature_ahead, bkz. _route_lookahead_target —
        # bakış mesafesi boyunca biriken mutlak yön değişimi / kat edilen
        # mesafe, rad/m) göre hesaplanır. Sabit-yarıçaplı koordineli dönüş
        # fiziğinin standart formülü: R = V²/(g·tanφ)  =>  V = sqrt(g·tanφ·R)
        # = sqrt(g·tanφ / kappa).
        # ÖNEMLİ DÜZELTME (kullanıcı raporu: "profilde hiç hız kesmemiş
        # dönüşlerde"): eskiden burada bir ÖNCEKİ tick'in ZATEN hız-kırpılı
        # self.yaw_rate'i kullanılıyordu. max_yaw_rate her tick CARİ hıza göre
        # (g·tanφ/hız) hesaplandığından, "o hızdan üretilen yaw_rate"i tekrar
        # v_safe'e sokmak matematiksel olarak neredeyse AYNI hızı geri
        # veriyordu — kendi kendini doğrulayan bir döngü. Rota ne kadar keskin
        # dönerse dönsün gerçek bir yavaşlama hiç üretilmiyordu, çünkü sinyal
        # aracın KENDİ (zaten kırpılmış) dönüşünden geliyordu, rotanın kendisinden
        # değil. path_curvature_ahead SADECE rota geometrisine bakar — artık
        # keskin bir viraj gerçekten ÖNCEDEN yavaşlamayı tetikliyor.
        kappa = self.path_curvature_ahead
        if kappa > 1e-6:
            v_safe = math.sqrt((self.g * math.tan(self.roll_max)) / kappa)
            V_target = min(self.V_max, max(5.0, v_safe))
        else:
            V_target = self.V_max

        # 2. Smooth Acceleration/Deceleration (max_accel = 4.0 m/s^2)
        max_accel = 4.0
        if self.orbit_loop_start_idx is None:
            # Stop-distance envelope for ordinary missions. Without this the
            # leader reaches the endpoint at cruise speed; if its bank-limited
            # path misses the 12 m capture sphere it circles the point forever.
            terminal_speed = math.sqrt(max(0.0, 2.0 * max_accel * self.route_remaining_m))
            V_target = min(V_target, terminal_speed)
        dv = V_target - self.speed
        accel_step = max_accel * dt
        if abs(dv) > accel_step:
            self.speed += math.copysign(accel_step, dv)
        else:
            self.speed = V_target

        # Ucak, waypoint'e aninda "bakip" o yone ziplayamaz. Istek basiyla
        # mevcut bas arasindaki fark, yatıs limitinden turetilen azami yaw
        # hizi ile kapatilir. Bu ozellikle havada yeniden hedeflemede ilk
        # telemetri karesindeki unrealistik yon kirilmasini engeller.
        desired_yaw = math.atan2(dy, dx)
        yaw_error = math.atan2(math.sin(desired_yaw - self.yaw), math.cos(desired_yaw - self.yaw))
        turn_speed = max(self.speed, 5.0)
        max_yaw_rate = (self.g * math.tan(self.roll_max)) / turn_speed
        self.yaw_rate = max(-max_yaw_rate, min(max_yaw_rate, yaw_error / dt))
        self.yaw += self.yaw_rate * dt
        self.yaw = math.atan2(math.sin(self.yaw), math.cos(self.yaw))

        horizontal_distance = math.hypot(dx, dy)
        actual_gamma = math.atan2(dz, horizontal_distance) if self.speed > 0 else 0.0
        if abs(actual_gamma) > self.gamma_max:
            actual_gamma = math.copysign(self.gamma_max, actual_gamma)
        v_xy_mag = self.speed * math.cos(actual_gamma)
        vx = v_xy_mag * math.cos(self.yaw)
        vy = v_xy_mag * math.sin(self.yaw)
        vz = self.speed * math.sin(actual_gamma)

        self.x += vx * dt
        self.y += vy * dt
        self.z += vz * dt
        self.vz_mps = vz

        if math.fabs(vx) > 0.01 or math.fabs(vy) > 0.01:
            calculated_roll = math.atan2(self.yaw_rate * self.speed, self.g)
            self.roll = max(-self.roll_max, min(self.roll_max, calculated_roll))
        # pitch (dikilme açısı) uçuş yolu açısıyla (gamma, yukarıda) AYNI ŞEY
        # DEĞİLDİR: gerçek gövde açısı, hıza göre iz açısına ek olarak o anki
        # yatış/hızın gerektirdiği kaldırma dengesi için hücum açısını (alpha)
        # da içerir — bkz. angle_of_attack_rad(). theta = gamma + alpha.
        self.flight_path_angle = actual_gamma
        self.angle_of_attack = angle_of_attack_rad(self.speed, self.roll)
        self.pitch = actual_gamma + self.angle_of_attack
        # Enerji, GÜNCEL hız/tırmanış/yatıştan sonra hesaplanır — dönüşte
        # (n² endüktif terim) ve tırmanışta yakıt gerçekten daha hızlı erir.
        self.apply_energy_model(dt)

    def predicted_followed_route_rows(self, geo_transformer, step_seconds: float = 0.5,
                                      sample_spacing_m: float = 10.0):
        """Bu UAV'ın kendi `update()` fiziğini, canlı görevdeki bir aracı
        DEĞİL, geçici bir kopyayı ileri sararak rotayı önceden yürütür ve
        örneklenmiş lat/lon/alt satırları döner — "Öngörülen takipçi-rota"
        (`/plan/followed-path-bytes`) paketi bunun üzerine kuruludur. Tüm
        durum alanları (`saved` dict'i) `finally` içinde geri yüklenir, yani
        gerçek uçağın durumu bu çağrıdan ETKİLENMEZ (yan etkisiz önizleme)."""
        if self.total_points == 0:
            return []

        saved = {
            name: getattr(self, name)
            for name in (
                "x", "y", "z", "roll", "pitch", "yaw", "yaw_rate", "current_idx",
                "status", "battery", "fuel", "speed", "orbit_loop_start_idx", "last_ok_update_ts",
                "vz_mps", "motor_rpm", "fuel_rate_pct_s", "route_remaining_m", "path_curvature_ahead",
                "flight_path_angle", "angle_of_attack",
            )
        }

        def as_row():
            lon, lat = geo_transformer.transform(float(self.x), float(self.y))
            return {"latitude": float(lat), "longitude": float(lon), "altitude_msl": float(self.z)}

        rows = []
        try:
            self.orbit_loop_start_idx = None
            self.status = "FLYING"
            rows.append(as_row())
            last_sample_x, last_sample_y, last_sample_z = self.x, self.y, self.z
            horizontal_length = float(np.sum(np.hypot(
                np.diff(self.route_xyz[:, 0]), np.diff(self.route_xyz[:, 1])
            ))) if self.total_points > 1 else 0.0
            max_steps = max(3_000, int(horizontal_length / max(self.V_max * step_seconds, 0.1) * 3.0) + 3_000)
            for _ in range(max_steps):
                self.update(step_seconds)
                if math.dist((self.x, self.y, self.z), (last_sample_x, last_sample_y, last_sample_z)) >= sample_spacing_m:
                    rows.append(as_row())
                    last_sample_x, last_sample_y, last_sample_z = self.x, self.y, self.z
                if self.current_idx >= self.total_points:
                    break
            else:
                return []

            final_row = as_row()
            if not rows or math.dist(
                (float(rows[-1]["longitude"]), float(rows[-1]["latitude"]), float(rows[-1]["altitude_msl"])),
                (float(final_row["longitude"]), float(final_row["latitude"]), float(final_row["altitude_msl"])),
            ) > 1e-7:
                rows.append(final_row)
            return rows
        finally:
            for name, value in saved.items():
                setattr(self, name, value)


class SwarmEngine:
    """N-İHA sürüsünü orkestre eder: formasyon geometrisi/geçişleri (kalkış
    LINE → seyir formasyonu → terminal LINE), her tick'te lider + tüm
    takipçilerin `CoordinatedUAVEngine` fiziğini ilerletme, uçak-başına alarm
    değerlendirmesi (`alarms/`), ayrışma-mesafesi hesabı, arıza enjeksiyonu,
    MAVLink/JSON telemetri satırları ve türetilmiş metrikler (risk skoru,
    ETA) üretimi. Yalnızca lider (`center_uav`) planlanmış rotayı bilir;
    takipçiler `_fly_towards` ile ona göreli bir formasyon slotunu izler."""
    def __init__(
        self, utm_csv_path: str, N: int, formation_name: str, d: float, crs,
        orbit_loop_start_idx: int | None = None, restricted_geometry=None,
        initial_heading_deg: float | None = None, initial_speed_mps: float | None = None,
        center_formation_on_route: bool = False,
        takeoff_line_switch_m: float | None = None,
        terminal_line_switch_m: float | None = None,
        max_altitude_m: float | None = None,
    ):
        """utm_csv_path/crs: lider rotası ve rotanın metrik CRS'i (SkyPath
        planlamasından gelir). N/formation_name/d: sürü büyüklüğü, seçili
        formasyon adı, formasyon slot aralığı (m). orbit_loop_start_idx/
        restricted_geometry: bkz. `CoordinatedUAVEngine`/`_build_telemetry_snapshot`.
        initial_heading_deg/initial_speed_mps: canlı yeniden yönlendirmede
        mevcut telemetriyle tohumlama. takeoff_line_switch_m/
        terminal_line_switch_m: kalkış/iniş fazlarında LINE'a geçiş eşikleri.
        max_altitude_m: mission'a özel `AltitudeLimitRule` eşiği (None ise
        `alarms/config.py` varsayılanı kullanılır)."""
        self.N = N
        self.d = d
        self.center_formation_on_route = center_formation_on_route
        # Seyirde kullanicinin sectigi formasyon korunur. Son yaklasimda ise
        # genis V/WALL/echelon slotlari touchdown civarinda arazi/engel
        # zarfini gereksiz buyutmesin diye fiziksel hedefler LINE'a alinir.
        self.cruise_formation_name = formation_name
        self.terminal_formation_name = "LINE"
        self.terminal_formation_engaged = False
        self.takeoff_line_active = N > 1 and formation_name != "LINE"
        # Kullanıcının bu mission için çizdiği yasak bölge(ler) — terrain'in
        # dst_crs'ine (yani self.uavs[i].x/y ile AYNI UTM izdüşümüne) zaten
        # reprojekte edilmiş bir shapely geometrisi (bkz.
        # _run_skypath_planner'in meta["restricted_geometry"]'si).
        # None ise (bölge çizilmemiş) GEOFENCE_BREACH hiçbir zaman tetiklenmez.
        self.restricted_geometry = restricted_geometry
        # Her uçak için AYRI bir AlarmManager — alarm durumu (aktif/pasif,
        # id, timestamp) uçaklar arasında KARIŞMAZ (bkz. alarms/manager.py).
        # max_altitude_m verilirse (payload.mission_ceiling_msl, bkz. api_plan)
        # DEFAULT_RULES'daki AltitudeLimitRule bu mission'a özel eşikle
        # DEĞİŞTİRİLİR — diğer tüm kurallar (battery/gps/separation/...)
        # varsayılan haliyle korunur, sadece bu bir kural override edilir.
        if max_altitude_m is not None:
            mission_rules = [
                AltitudeLimitRule(max_altitude_m=max_altitude_m) if isinstance(rule, AltitudeLimitRule) else rule
                for rule in DEFAULT_RULES
            ]
            self.alarm_managers = [AlarmManager(rules=mission_rules) for _ in range(N)]
        else:
            self.alarm_managers = [AlarmManager() for _ in range(N)]
        # SADECE lider (center_uav) döngüyü bilir — takipçiler kendi
        # .update()'lerini hiç çağırmaz (bkz. CoordinatedUAVEngine'in dosya
        # başı yorumu), o yüzden onlara orbit_loop_start_idx VERİLMEZ.
        self.center_uav = CoordinatedUAVEngine(utm_csv_path, orbit_loop_start_idx=orbit_loop_start_idx)
        self.uavs = [CoordinatedUAVEngine(utm_csv_path, route_geometry=self.center_uav.route_geometry) for _ in range(N)]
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

        # Yeni bir rota, havadaki grubun son telemetrisinden baslatilabilir.
        # Rota geometrisi zaten SkyPath'ye ayni bas acisiyla verildi; burada da
        # kinematik durumunu ayni vektorle tohumlayarak ilk telemetri
        # karesindeki yapay "dur-kalk" ve ani yon atlamasini onluyoruz.
        if initial_heading_deg is not None:
            yaw = math.radians(90.0 - initial_heading_deg)
            self.center_uav.yaw = yaw
            for uav in self.uavs:
                uav.yaw = yaw
        if initial_speed_mps is not None:
            self.center_uav.speed = min(self.center_uav.V_max, initial_speed_mps)
            for uav in self.uavs:
                uav.speed = min(uav.V_max, initial_speed_mps)
        self.center_uav.yaw_rate = 0.0
        default_span_switch = 4.0 * max(0, N - 1) * d
        self.takeoff_line_switch_m = max(
            0.0, float(takeoff_line_switch_m if takeoff_line_switch_m is not None else max(1_000.0, default_span_switch)),
        )
        self.terminal_formation_switch_m = max(
            0.0, float(terminal_line_switch_m if terminal_line_switch_m is not None else max(3_000.0, default_span_switch)),
        )
        # Kalkışta geniş formasyon yerine LINE ile toplan; seyir fazına
        # ulaşıldığında seçili formasyona yumuşakça geçilir.
        self.formation_recovery_state = "FORMATION_RESTORED"
        self._formation_health_signature: tuple[int, ...] = tuple(range(N))
        self.set_formation("LINE" if self.takeoff_line_active else formation_name)

        # --- Uçuş profili kaydı (bkz. flight_profile.py) ---
        # Liderin hız/roll geçmişi — kasıtlı olarak HAFİF: her tick DEĞİL,
        # FLIGHT_PROFILE_SAMPLE_INTERVAL_S'te bir örnek eklenir (bkz.
        # _record_flight_sample). Asıl AĞIR iş (matplotlib çizimi) burada
        # HİÇ yapılmaz — sadece uçuş bitince (bkz. simulation_loop/
        # websocket_telemetry'nin export tetikleri) bir kez, ayrı thread'de.
        self.flight_profile_samples: list[tuple[float, float, float]] = []
        self._flight_profile_elapsed_s = 0.0
        self._flight_profile_since_sample_s = 0.0
        self.flight_profile_exported = False

    def _record_flight_sample(self, dt: float) -> None:
        self._flight_profile_elapsed_s += dt
        self._flight_profile_since_sample_s += dt
        if self._flight_profile_since_sample_s < FLIGHT_PROFILE_SAMPLE_INTERVAL_S:
            return
        self._flight_profile_since_sample_s = 0.0
        self.flight_profile_samples.append((
            round(self._flight_profile_elapsed_s, 3),
            float(self.center_uav.speed),
            round(math.degrees(self.center_uav.roll), 3),
        ))

    def is_finished(self) -> bool:
        """Lider hedefe/varış eşiğine ulaştı mı — orbit görevleri ASLA
        bitmez (bkz. CoordinatedUAVEngine.update()'in orbit dalı), bunlar
        için uçuş profili yalnızca WS bağlantısı kapanınca dışa aktarılır."""
        return (
            self.center_uav.orbit_loop_start_idx is None
            and self.center_uav.current_idx >= self.center_uav.total_points
        )

    def set_formation(self, formation_name: str, aircraft_indices: Optional[List[int]] = None,
                      reposition: bool = True):
        """Verilen fiziksel UAV alt-kumesi icin formasyon hedeflerini kur.

        ``reposition=False`` ayrilma sonrasi kullanilir: kalan araclar aniden
        yeni slotlara isinlanmaz, normal takip denetleyicisiyle yeni formasyona
        yumusakca toplanir.
        """
        indices = list(range(self.N)) if aircraft_indices is None else list(aircraft_indices)
        if not indices:
            raise ValueError("Formasyon en az bir UAV icermeli.")
        if len(set(indices)) != len(indices) or any(i < 0 or i >= self.N for i in indices):
            raise ValueError("Formasyon UAV indeksleri gecersiz.")
        self.formation_name = formation_name
        self.active_uav_indices = indices
        offsets = FORMATIONS[formation_name](len(indices), self.d)
        if self.center_formation_on_route:
            # V/echelon gibi "lideri referans alan" standart formasyonlar,
            # aksi halde tum grubun geometrik merkezini rota ekseninin bir
            # tarafina tasir. Sekli degistirmeden ortak merkezi (0,0)'a al.
            mean_x = sum(offset[0] for offset in offsets) / len(offsets)
            mean_y = sum(offset[1] for offset in offsets) / len(offsets)
            mean_z = sum(offset[2] for offset in offsets) / len(offsets)
            offsets = [(x - mean_x, y - mean_y, z - mean_z) for x, y, z in offsets]
        self.offsets = offsets
        self.max_offset = max(math.hypot(offset[0], offset[1]) for offset in offsets)

        if reposition:
            for slot, uav_index in enumerate(indices):
                x_rot, y_rot, z_rot = rotate_offset(self.offsets[slot], self.center_uav.yaw)
                self.uavs[uav_index].x = self.center_uav.x + x_rot
                self.uavs[uav_index].y = self.center_uav.y + y_rot
                self.uavs[uav_index].z = self.center_uav.z + z_rot

    def reform_remaining(self, aircraft_ids: List[int], formation_name: str):
        """Kalan mission-ici (1-tabanli) UAV'lari mevcut rota uzerinde topla."""
        if formation_name not in FORMATIONS:
            allowed = ", ".join(sorted(FORMATIONS))
            raise ValueError(f"Gecersiz formasyon: {formation_name}. Izin verilenler: {allowed}")
        indices = [int(aircraft_id) - 1 for aircraft_id in aircraft_ids]
        self.set_formation(formation_name, indices, reposition=False)

    def start_flight(self):
        """Tüm uçakları (lider + takipçiler) FLYING durumuna geçirir — ilk
        WebSocket istemcisi bağlandığında çağrılır (bkz. `websocket_telemetry`).
        Bu çağrıya kadar `update()` hiçbir hareket üretmez."""
        self.center_uav.status = "FLYING"
        for uav in self.uavs:
            uav.status = "FLYING"

    def update(self, dt: float):
        """Sürünün TEK tick'lik güncellemesi — `simulation_loop` tarafından
        50 Hz'de (alt-adımlarla) çağrılır. Sırasıyla: (1) kalkış/terminal
        formasyon geçişlerini kalan rota mesafesine göre tetikler, (2) dönüşte
        dıştaki slotların gerçek hızının V_max'ı aşmaması için liderin
        V_max'ını geçici daraltır, (3) lideri `CoordinatedUAVEngine.update`
        ile ilerletir (hata izole edilir — SADECE lider durur), (4) liderin
        hız+açısal-hız feedforward'ıyla her takipçiyi `_fly_towards` ile
        (veya motor arızalıysa `glide_without_thrust` ile) günceller (her
        takipçi kendi try/except'i içinde izole), (5) ayrışma mesafelerini
        ve alarm kurallarını değerlendirir."""
        if self.center_uav.status != "FLYING":
            return

        # Orbit gorevleri iniş/sonlanma yapmaz. Diger görevlerde liderin
        # kalan rota mesafesi terminal yaklaşım eşiğine düşünce, uçakları
        # ışınlamadan LINE'a geçir. set_formation(..., reposition=False)
        # takip denetleyicisinin gerçek hız/ivme limitleriyle toplanmasını
        # sağlar; seyirdeki seçili formasyon bu ana kadar aynen korunur.
        remaining_route_m = self._remaining_route_m()
        route_total_m = float(self.center_uav.remaining_xy_m[0])
        if (
            self.takeoff_line_active
            and not self.terminal_formation_engaged
            and remaining_route_m > self.terminal_formation_switch_m
            and route_total_m - remaining_route_m >= self.takeoff_line_switch_m
        ):
            self.set_formation(self.cruise_formation_name, reposition=False)
            self.takeoff_line_active = False
            logger.info(
                "kalkış fazı tamam: sürü %s formasyonuna geçiyor.", self.cruise_formation_name,
            )
        if (
            not self.terminal_formation_engaged
            and self.center_uav.orbit_loop_start_idx is None
            and remaining_route_m <= self.terminal_formation_switch_m
        ):
            self.set_formation(self.terminal_formation_name, reposition=False)
            self.terminal_formation_engaged = True
            logger.info(
                "terminal yaklaşım: sürü %.0f m kala LINE formasyonuna geçiyor.",
                self.terminal_formation_switch_m,
            )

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
            logger.error("Lider UAV güncellemesi başarısız — SADECE bu uçak durduruldu: %s", e, exc_info=True)
            self.center_uav.status = "ERROR"
        self.center_uav.V_max = original_v_max
        # Hafif örnekleme — bkz. __init__'in "Uçuş profili kaydı" yorumu.
        self._record_flight_sample(dt)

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

        for slot, i in enumerate(self.active_uav_indices):
            target_offset = rotate_offset(self.offsets[slot], self.center_uav.yaw)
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
                # Motor arızası enjekte edilmiş takipçi slot takibini bırakır,
                # itkisiz süzülüşe geçer (bkz. glide_without_thrust) — sürünün
                # geri kalanı formasyonda devam eder.
                if self.uavs[i].fault_motor:
                    self.uavs[i].glide_without_thrust(dt)
                else:
                    self._fly_towards(self.uavs[i], target_x, target_y, target_z, dt, ff_vx, ff_vy)
            except Exception as e:
                logger.error("Takipçi UAV #%s güncellemesi başarısız — SADECE bu uçak durduruldu: %s", i, e, exc_info=True)
                # status="ERROR" — alarms/rules.py#MotorFailureRule'un GERÇEK
                # bir arızayı (uydurma değil) MOTOR_FAILURE alarmı olarak
                # görebilmesi için (bkz. _evaluate_alarms/telemetry adapter).
                self.uavs[i].status = "ERROR"

        # Bu tick'te güncellenmiş TÜM uçakların telemetrisi üzerinden önce
        # uçaklar arası ayrışma mesafelerini, sonra alarm kurallarını
        # değerlendir — bkz. dosya başı "alarms" paket yorumu.
        self._update_separation()
        self._evaluate_alarms()

    def _update_separation(self):
        """Her aktif uçak için en yakın DİĞER uçağa 3B mesafeyi hesapla —
        SeparationBreachRule'un girdisi. Tek uçak/uçmayan uçak için None
        bırakılır (kural atlar); N≤50 için O(N²) kaba kuvvet 50 Hz'de ucuz."""
        for uav in self.uavs:
            uav.separation_min_m = None
        flying = [i for i in self.active_uav_indices if self.uavs[i].status == "FLYING"]
        if len(flying) < 2:
            return
        pts = np.array([[self.uavs[i].x, self.uavs[i].y, self.uavs[i].z] for i in flying])
        diff = pts[:, None, :] - pts[None, :, :]
        dist = np.sqrt((diff * diff).sum(axis=2))
        np.fill_diagonal(dist, np.inf)
        mins = dist.min(axis=1)
        for row, i in enumerate(flying):
            self.uavs[i].separation_min_m = float(mins[row])

    def inject_fault(self, aircraft_id: int, failure: str, value: float | None = None):
        """Demo/test arıza enjeksiyonu — /debug/inject/{mission_id} endpoint'i
        çağırır. aircraft_id 1-tabanlıdır (telemetry_rows/alarms ile aynı kural).
        MOTOR_FAILURE: itki kaybı → süzülerek alçalma + MOTOR_FAILURE alarmı.
        GPS_LOSS: telemetri son sağlıklı konumda donar + GPS_LOST alarmı.
        BATTERY_DROP: bataryayı verilen yüzdeye düşürür (vars. %12 → LOW_BATTERY).
        CLEAR: motor/GPS arızalarını kaldırır (batarya geri DOLDURULMAZ)."""
        idx = int(aircraft_id) - 1
        if idx < 0 or idx >= self.N:
            raise ValueError(f"aircraft_id 1..{self.N} araliginda olmali.")
        uav = self.uavs[idx]
        if failure == "MOTOR_FAILURE":
            uav.fault_motor = True
        elif failure == "GPS_LOSS":
            uav.fault_gps = True
        elif failure == "BATTERY_DROP":
            level = 12.0 if value is None else float(value)
            if not math.isfinite(level) or not (0.0 <= level <= 100.0):
                raise ValueError("BATTERY_DROP degeri 0-100 araliginda olmali.")
            uav.battery = min(uav.battery, level)
        elif failure == "CLEAR":
            uav.fault_motor = False
            uav.fault_gps = False
        else:
            raise ValueError(
                "Gecersiz ariza tipi. Izin verilenler: MOTOR_FAILURE, GPS_LOSS, BATTERY_DROP, CLEAR."
            )

    def reported_latlon(self, uav) -> tuple[float, float]:
        """Telemetriye YAZILAN (lon, lat) — GPS arızasında gerçek konum yerine
        son sağlıklı fix döner (gerçek bir GCS'in GPS kaybında gördüğü donmuş
        konum davranışı). Uçuş fiziği ve geofence denetimi GERÇEK konumla
        çalışmaya devam eder; sadece raporlama katmanı etkilenir."""
        lon, lat = self.geo_transformer.transform(float(uav.x), float(uav.y))
        if uav.fault_gps and uav.last_gps_fix is not None:
            return uav.last_gps_fix
        uav.last_gps_fix = (lon, lat)
        return lon, lat

    def _remaining_route_m(self) -> float:
        """Liderin mevcut kesitten rota sonuna kalan yatay mesafesi."""
        route = self.center_uav.route_xyz
        total = self.center_uav.total_points
        idx = min(max(int(self.center_uav.current_idx), 0), total)
        if idx >= total:
            return 0.0
        target = route[idx]
        return (
            math.hypot(target[0] - self.center_uav.x, target[1] - self.center_uav.y)
            + float(self.center_uav.remaining_xy_m[idx])
        )

    def _build_telemetry_snapshot(self, uav) -> TelemetrySnapshot:
        """Bir CoordinatedUAVEngine'in o anki durumunu, alarms paketinin
        anlayacağı jenerik TelemetrySnapshot şekline çevirir — bu METOD
        (alarms paketinin KENDİSİ DEĞİL) bu projenin simülasyonuna özel
        "adapter"dır; ileride gerçek İHA telemetrisi entegre edilirse SADECE
        burada (veya onun için yazılacak eşdeğer bir adapter'da) değişiklik
        gerekir, alarms/rules.py ve alarms/manager.py'ye DOKUNULMAZ.

        gps_fix, motor_rpm ve separation_min_m artık GERÇEK simülasyon
        sinyalleridir: gps_fix arıza enjeksiyonuyla düşer (inject_fault),
        motor_rpm her tick itki gücünden türetilir (apply_energy_model,
        arızada 0), separation_min_m sürü içi en yakın komşu mesafesidir
        (_update_separation). Böylece GPS_LOST / MOTOR_FAILURE /
        SEPARATION_BREACH kuralları canlı olarak tetiklenebilir.
        """
        inside_geofence = True
        if self.restricted_geometry is not None:
            inside_geofence = not self.restricted_geometry.contains(Point(uav.x, uav.y))

        return TelemetrySnapshot(
            battery_pct=uav.battery,
            gps_fix=not uav.fault_gps,
            speed_mps=uav.speed,
            altitude_m=uav.z,
            motor_rpm=uav.motor_rpm,
            motor_status="FAILED" if uav.status == "ERROR" else "OK",
            is_flying=uav.status == "FLYING",
            seconds_since_last_update=time.monotonic() - uav.last_ok_update_ts,
            inside_geofence=inside_geofence,
            separation_min_m=uav.separation_min_m,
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
            # Yakıt ETA'sı ANLIK tüketim oranıyla hesaplanır (fiziksel model,
            # bkz. apply_energy_model) — uçak henüz uçmuyorsa/oran sıfırsa
            # seyir kalibrasyonu referans alınır ki menzil tahmini boş dönmesin.
            fuel_rate = uav.fuel_rate_pct_s if uav.fuel_rate_pct_s > 1e-9 else FUEL_CRUISE_PCT_PER_S
            fuel_seconds_remaining = uav.fuel / fuel_rate if uav.fuel > 0 else 0.0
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
            uav.vz_mps = 0.0
            uav.apply_energy_model(dt)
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
        uav.vz_mps = vz

        if abs(vx) > 0.01 or abs(vy) > 0.01:
            uav.yaw = math.atan2(vy, vx)
            uav.roll = 0.0
            gamma = math.asin(vz / uav.speed) if uav.speed > 0 else 0.0
            # Takipçi de LİDERLE (update()) AYNI pitch=gamma+alpha kuralını
            # kullanır — burada roll her zaman 0 olduğu için load_factor=1.
            uav.flight_path_angle = gamma
            uav.angle_of_attack = angle_of_attack_rad(uav.speed, 0.0)
            uav.pitch = gamma + uav.angle_of_attack
        uav.apply_energy_model(dt)

    def telemetry_rows(self):
        """`/ws/telemetry-json/{mission_id}` için düz satır listesi üretir:
        her uçak için [aircraftId, formation, lat, lon, alt, hdg_deg,
        speed_mps] — `encode_swarm_mavlink_batch`'in ikili karşılığının
        JSON/insan-okunabilir versiyonu (aynı raporlama kuralları: GPS
        arızasında donmuş fix, pusula açısına çevrilmiş yaw)."""
        rows = []
        for i, uav in enumerate(self.uavs):
            lon, lat = self.reported_latlon(uav)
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


def _export_flight_profile_if_ready(mission_id: str, swarm: "SwarmEngine", *, release_samples: bool = False) -> None:
    """Uçuş profili (hız/roll grafiği) dışa aktarma — TEK giriş noktası,
    aşağıdaki İKİ bağımsız tetikten (simulation_loop'ta varış tespiti,
    websocket_telemetry'de bağlantı kopması) da çağrılır; flight_profile_exported
    bayrağı ikisinin de aynı mission'ı İKİ KEZ çizmesini engeller (asyncio tek
    thread'li event loop'ta yarış koşulu yok — bkz. main.py dosya başı notları)."""
    if swarm.flight_profile_exported:
        if release_samples:
            swarm.flight_profile_samples.clear()
        return
    if not swarm.flight_profile_samples:
        return
    samples = list(swarm.flight_profile_samples)
    swarm.flight_profile_exported = True
    if release_samples:
        swarm.flight_profile_samples.clear()
    flight_profile.render_flight_profile_async(mission_id, samples)


# ==============================================================================
# 4. ORKESTRASYON: ASENKRON GÖREV PLANLAYICI (Faz C ve D)
# ==============================================================================
def build_followed_route_packet_async(mission_id: str, csv_path: str, crs,
                                      orbit_loop_start_idx: int | None,
                                      initial_yaw: float, initial_speed_mps: float):
    """`predicted_followed_route_rows`'u geçici bir `CoordinatedUAVEngine`
    üzerinde çalıştırıp sonucu `mission_followed_route_packets`e yazar —
    A* rota bulmadan BAĞIMSIZ, salt fizik-tabanlı görsel bir tahmin (bkz.
    `plan_mission_task`'in bunu ayrı bir thread'de tetiklemesi)."""
    try:
        preview_uav = CoordinatedUAVEngine(csv_path, orbit_loop_start_idx=orbit_loop_start_idx)
        preview_uav.yaw = initial_yaw
        preview_uav.speed = initial_speed_mps
        transformer = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
        followed_rows = preview_uav.predicted_followed_route_rows(transformer)
        if followed_rows:
            followed_display_rows, _ = make_display_route_rows(followed_rows)
            packet = encode_route_packet(followed_display_rows)
            with mission_state_lock:
                if mission_id in active_missions:
                    mission_followed_route_packets[mission_id] = packet
    except Exception as exc:
        logger.warning("Takip-izi onizlemesi uretilmedi (%s): %s", mission_id, exc)


def _finish_mission_timing(mission_id: str, compute_started: float) -> None:
    metrics = mission_planning_metrics.setdefault(mission_id, {})
    finished = time.perf_counter()
    metrics["planning_compute_ms"] = round((finished - compute_started) * 1000, 3)
    queued_at = metrics.get("queue_enqueued_at")
    if queued_at is not None:
        metrics["total_elapsed_ms"] = round((finished - queued_at) * 1000, 3)


def plan_mission_task(mission_id: str, payload: MissionPayload, command_id: str | None = None):
    # A cancelled request may still have a queued background task. Do not let
    # it create a new engine or resurrect its cached mission data.
    if _mission_is_terminal(mission_id):
        _evict_mission(mission_id, "cancelled")
        return
    # A timeline command may be accepted well before its execution window.
    # Keep route planning behind that window, rather than silently completing a
    # future command as soon as the HTTP request returns.
    if command_id is not None:
        while True:
            try:
                scheduled_command = command_service.get(command_id)
            except CommandNotFoundError:
                return
            if scheduled_command.status.value == "CANCELLED":
                return
            remaining = scheduled_command.scheduled_for - time.time()
            if remaining <= 0:
                break
    lock_requested = time.perf_counter()
    with planning_lock:
        if _mission_is_terminal(mission_id):
            _evict_mission(mission_id, "cancelled")
            return
        t_plan = time.perf_counter()
        metrics = mission_planning_metrics.setdefault(mission_id, {})
        queued_at = metrics.get("queue_enqueued_at", lock_requested)
        metrics.update(
            queue_wait_ms=round((t_plan - queued_at) * 1000, 3),
            lock_wait_ms=round((t_plan - lock_requested) * 1000, 3),
            planning_started_at=time.time(),
        )
        try:
            validate_mission_payload(payload)
            # Lazy tile inşası (bölgede ilk görevse) + SkyPath cold-load bu adımda —
            # frontend bu durumları poll edip kullanıcıya gösterir.
            mission_statuses[mission_id] = "BUILDING_ENVIRONMENT"
            csv_path = f"path_{mission_id}.csv"

            mission_statuses[mission_id] = "PLANNING_GLOBAL_PATH"
            # CPU-agir arama AYRI bir process'te kosar (bkz. _get_planner_pool)
            # — boylece ayni anda ucan mission'larin 50 Hz simulation_loop'u
            # (ayni GIL'i paylasan bu thread'le) arama suresince YAVASLAMAZ.
            # future.result() bu thread'i bloklar ama GIL'i BEKLERKEN serbest
            # birakir; gercek CPU isi baska bir cekirdekte, ayri bir GIL'de olur.
            worker_started = time.perf_counter()
            future = _get_planner_pool().submit(_run_skypath_planner, mission_id, payload, csv_path)
            meta = future.result()
            route_packet = meta.pop("_route_packet_bytes")
            swarm = SwarmEngine(
                csv_path,
                N=payload.N,
                formation_name=payload.formation,
                d=15.0,
                crs=meta["dst_crs"],
                orbit_loop_start_idx=meta.get("orbit_loop_start_idx"),
                restricted_geometry=meta.get("restricted_geometry"),
                initial_heading_deg=payload.initial_heading_deg,
                initial_speed_mps=payload.initial_speed_mps,
                center_formation_on_route=payload.center_formation_on_route,
                takeoff_line_switch_m=meta.get("takeoff_line_switch_m"),
                terminal_line_switch_m=meta.get("terminal_line_switch_m"),
                max_altitude_m=payload.mission_ceiling_msl,
            )
            planning_seconds = round(time.perf_counter() - t_plan, 3)
            with mission_state_lock:
                cancelled = mission_id in mission_terminal_states
                if not cancelled:
                    mission_planning_metrics.setdefault(mission_id, {})["planner_worker_ms"] = round(
                        (time.perf_counter() - worker_started) * 1000, 3
                    )
                    mission_route_packets[mission_id] = route_packet
                    active_missions[mission_id] = swarm
                    mission_planning_seconds[mission_id] = planning_seconds
                    _finish_mission_timing(mission_id, t_plan)
                    mission_statuses[mission_id] = "READY"
            if cancelled:
                _evict_mission(mission_id, "cancelled")
                return
            if command_id is not None:
                command_service.complete(command_id)
            if payload.swarm_id is not None:
                swarm_registry.complete_mission(payload.swarm_id, mission_id, ready=True)
            leader = swarm.center_uav
            threading.Thread(
                target=build_followed_route_packet_async,
                args=(mission_id, csv_path, meta["dst_crs"], meta.get("orbit_loop_start_idx"), leader.yaw, leader.speed),
                name=f"followed-route-{mission_id}",
                daemon=True,
            ).start()
            logger.info(
                "SkyPath gorevi %s planlandi: %s waypoint, packet=%s byte, plan=%s sn.",
                mission_id, meta.get('waypoints'),
                len(route_packet),
                planning_seconds,
            )
            # 2D yukselti haritasi + rota PNG'si (artifacts/route_maps/) — ayri
            # daemon thread'de, planning_lock'u ve gorev akisini bloklamaz.
            route_map.render_route_map_async(mission_id, csv_path)
        except skypath_adapter.SkyPathError as e:
            # SkyPath'nin sınıflandırılmış hataları (NoPathError/NoSafeRawPathError/
            # RegionTooLargeError...) — mesaj kullanıcıya olduğu gibi taşınır.
            mission_planning_seconds[mission_id] = round(time.perf_counter() - t_plan, 3)
            _finish_mission_timing(mission_id, t_plan)
            failed_status = f"FAILED: {type(e).__name__}: {e}"
            _mark_mission_terminal(mission_id, "failed", failed_status)
            if command_id is not None:
                command_service.fail(command_id, str(e))
            if payload.swarm_id is not None:
                swarm_registry.complete_mission(payload.swarm_id, mission_id, ready=False)
            logger.error("Görev planlama yarıda kaldı (SkyPath): %s: %s", type(e).__name__, e)
        except Exception as e:
            mission_planning_seconds[mission_id] = round(time.perf_counter() - t_plan, 3)
            _finish_mission_timing(mission_id, t_plan)
            failed_status = f"FAILED: {str(e)}"
            _mark_mission_terminal(mission_id, "failed", failed_status)
            if command_id is not None:
                command_service.fail(command_id, str(e))
            if payload.swarm_id is not None:
                swarm_registry.complete_mission(payload.swarm_id, mission_id, ready=False)
            logger.error("Görev planlama yarıda kaldı: %s", e, exc_info=True)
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
    mission_planning_metrics[mission_id] = {"queue_enqueued_at": time.perf_counter()}
    if len(mission_requests) > MISSION_REQUEST_LOG_MAX:
        oldest_id = next(iter(mission_requests))
        mission_requests.pop(oldest_id, None)
        mission_planning_metrics.pop(oldest_id, None)


@app.get("/ground/infrastructure")
async def api_ground_infrastructure():
    """Static staging aprons, taxi graph and runway definitions."""
    return {"sites": ground_operations.infrastructure()}


@app.get("/ground/aircraft")
async def api_ground_aircraft():
    return {
        "aircraft": ground_operations.aircraft_states(),
        "runways": ground_operations.runway_statuses(),
        "staging_zones": ground_operations.staging_zone_statuses(),
        "history": ground_operations.audit_history(),
    }


@app.get("/ground/taxi-options")
async def api_ground_taxi_options(aircraft_id: list[str] | None = None):
    """Backend-defined taxi graph choices and each aircraft's valid hold-shorts."""
    return ground_operations.taxi_options(aircraft_id)


@app.get("/ground/status")
async def api_ground_status():
    return {
        "aircraft": ground_operations.aircraft_states(),
        "runways": ground_operations.runway_statuses(),
        "staging_zones": ground_operations.staging_zone_statuses(),
        "history": ground_operations.audit_history(),
    }


@app.patch("/ground/staging-zones/{staging_zone_id}")
async def api_update_ground_staging_zone(staging_zone_id: str, payload: StagingZoneUpdateRequest):
    """Update the simulated staging-zone design only; no aircraft is moved."""
    try:
        return ground_operations.update_staging_zone(staging_zone_id, payload)
    except GroundOperationError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.post("/ground/aircraft/stage")
async def api_stage_ground_aircraft(payload: StageAircraftRequest):
    try:
        return ground_operations.stage_aircraft(payload)
    except GroundOperationError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.post("/ground/aircraft/engage-command")
async def api_engage_ground_command(payload: GroundEngageCommandRequest):
    """UI/simulation lifecycle bridge. It does not send anything to a vehicle."""
    try:
        return {"aircraft": ground_operations.engage_command(payload)}
    except GroundOperationError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

class SimulationFleetPayload(BaseModel):
    aircraft: list[dict[str, Any]] = []


@app.put("/simulation/fleet")
async def api_simulation_fleet(payload: SimulationFleetPayload):
    """Register map/fleet entities with the digital twin; no physical transport."""
    try:
        return {"aircraft": simulation_twin.register(payload.aircraft)}
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid simulation fleet: {exc}") from exc


@app.get("/simulation/state")
async def api_simulation_state():
    """Authoritative command-route/state projection consumed by map and fleet UI."""
    return {**simulation_twin.snapshot(), "purge_generation": simulation_purge_generation}


@app.post("/simulation/fault/{aircraft_id}")
async def api_simulation_fault(aircraft_id: str, payload: dict):
    try:
        simulation_twin.set_fault(aircraft_id, payload.get("fault"))
        return {**simulation_twin.snapshot(), "purge_generation": simulation_purge_generation}
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.post("/simulation/reset")
async def api_simulation_reset(payload: dict):
    """Clear only volatile simulation state. Airport/runway/staging geometry survives."""
    if payload.get("confirm") is not True:
        raise HTTPException(status_code=400, detail="RESET_CONFIRMATION_REQUIRED")
    global active_missions, swarm_registry, ground_operations, command_service
    active_missions.clear(); mission_statuses.clear(); mission_swarm_ids.clear()
    mission_route_packets.clear(); mission_followed_route_packets.clear(); mission_requests.clear()
    mission_failure_geometry.clear(); mission_terminal_states.clear(); mission_ws_connections.clear()
    simulation_twin.reset()
    swarm_registry = SwarmRegistry()
    ground_operations = GroundOperationsService()
    command_service = CommandService(sim_time=lambda: current_sim_time(), swarm_member_resolver=lambda swarm_id: swarm_registry.get(swarm_id).member_ids)
    return {"reset": True, "aircraft": 0, "swarms": 0, "commands": 0}

@app.post("/simulation/purge")
async def api_simulation_purge(payload: dict):
    """Irreversibly remove every loaded digital-twin and ground-system record."""
    if payload.get("confirm") is not True:
        raise HTTPException(status_code=400, detail="PURGE_CONFIRMATION_REQUIRED")
    global active_missions, swarm_registry, ground_operations, command_service, simulation_purge_generation
    active_missions.clear(); mission_statuses.clear(); mission_swarm_ids.clear()
    mission_route_packets.clear(); mission_followed_route_packets.clear(); mission_requests.clear()
    mission_failure_geometry.clear(); mission_terminal_states.clear(); mission_ws_connections.clear()
    simulation_twin.reset()
    simulation_purge_generation += 1
    swarm_registry = SwarmRegistry()
    ground_operations = GroundOperationsService(sites=[])
    command_service = CommandService(sim_time=lambda: current_sim_time(), swarm_member_resolver=lambda swarm_id: swarm_registry.get(swarm_id).member_ids)
    return {"purged": True, "aircraft": 0, "swarms": 0, "commands": 0, "ground_sites": 0}

@app.post("/commands", status_code=202)
async def api_submit_command(payload: CommandCreateRequest):
    """Create a backend-authoritative command envelope."""
    try:
        return command_service.submit(payload)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except CommandStateVersionConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except CommandConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.get("/commands/timeline")
async def api_command_timeline(after_event_id: int = 0):
    """Global replay, including commands that do not yet own a mission."""
    return {
        "events": command_service.events(after_event_id=after_event_id),
        "state_version": command_service.state_version(),
        "sim_time": current_sim_time(),
    }


@app.patch("/commands/{command_id}")
async def api_reschedule_command(command_id: str, payload: CommandRescheduleRequest):
    try:
        return command_service.reschedule(command_id, payload)
    except CommandNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"Command {exc} was not found.") from exc
    except CommandConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.get("/commands/{command_id}")
async def api_get_command(command_id: str):
    try:
        return command_service.get(command_id)
    except CommandNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"Command {exc} was not found.") from exc


@app.post("/commands/{command_id}/cancel")
async def api_cancel_command(command_id: str):
    try:
        # Timeline route cancellation must stop both backend layers. The
        # operation service returns the aircraft to a fixed loiter; the twin
        # clears its geometry so polling cannot redraw a cancelled route.
        twin_aircraft_ids = simulation_twin.cancel_command(command_id)
        if twin_aircraft_ids:
            ground_operations.abort_airborne_command(
                command_id, twin_aircraft_ids, current_sim_time(), "COMMAND_CANCELLED",
            )
        ground_events = ground_operations.cancel_command(command_id)
        for ground_event in ground_events:
            command_service.phase(
                ground_event.command_id, ground_event.phase.value,
                aircraft_id=ground_event.aircraft_id,
                runway_id=ground_event.runway_id,
                reason="COMMAND_CANCELLED",
            )
        return command_service.cancel(command_id)
    except CommandNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"Command {exc} was not found.") from exc
    except (CommandConflictError, GroundOperationError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.get("/missions/{mission_id}/timeline")
async def api_mission_timeline(mission_id: str, after_event_id: int = 0):
    return {"mission_id": mission_id, "events": command_service.events(mission_id, after_event_id)}
@app.post("/plan")
async def api_plan(payload: MissionPayload, request: Request, bg_tasks: BackgroundTasks):
    """Yeni bir mission kaydeder ve HEMEN döner: asıl SkyPath planlaması
    `bg_tasks` ile arka planda (`plan_mission_task`) çalışır — istemci
    `GET /plan/status/{mission_id}`'i pollayarak ilerlemeyi izler. Payload
    `validate_mission_payload`'dan geçemezse mission REJECTED olarak
    işaretlenir ve 400 döner."""
    raw_body = await request.body()
    mission_id = str(uuid.uuid4())[:8] # Örn: 'a1b2c3d4'
    _record_mission_request(mission_id, payload, len(raw_body))
    try:
        validate_mission_payload(payload)
    except ValueError as e:
        rejected_status = f"REJECTED: {e}"
        _mark_mission_terminal(mission_id, "rejected", rejected_status)
        raise HTTPException(status_code=400, detail=str(e))
    validate_swarm_plan_binding(payload)
    if payload.swarm_id is not None:
        try:
            swarm_registry.bind_mission(payload.swarm_id, mission_id)
            mission_swarm_ids[mission_id] = payload.swarm_id
        except SwarmNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except SwarmConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
    mission_statuses[mission_id] = "ACCEPTED"
    bg_tasks.add_task(plan_mission_task, mission_id, payload)
    return {"mission_id": mission_id, "status": "ACCEPTED", "swarm_id": payload.swarm_id}


@app.post("/plan/{mission_id}/cancel")
async def api_cancel_plan(mission_id: str):
    """Cancel an active or queued mission and reclaim its live simulation state."""
    try:
        evicted = _cancel_mission(mission_id)
        return {"mission_id": mission_id, "status": "CANCELLED", "evicted": evicted}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Mission bulunamadi.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.post("/plan/reform/{mission_id}")
async def api_reform_remaining(mission_id: str, payload: ReformPayload):
    """Bir split sonrasinda kaynak mission'in kalanlarini yeniden diz.

    ``aircraft_ids`` mission-inci 1-tabanli sysid'lerdir. Telemetri sysid
    eslemesi degismez; sadece bu id'lerin formasyon slot hedefleri degisir.
    Boylece frontend'in mevcut originalAircraft eslemesi bozulmadan kalan
    grup kendi rotasinda yeni, daha kucuk formasyona yumusakca toplanir.
    """
    swarm = active_missions.get(mission_id)
    if swarm is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadi veya henuz hazir degil.")
    try:
        swarm.reform_remaining(payload.aircraft_ids, payload.formation)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {
        "mission_id": mission_id,
        "formation": swarm.formation_name,
        "aircraft_ids": [i + 1 for i in swarm.active_uav_indices],
    }


@app.post("/swarms/membership-transfer")
async def api_transfer_swarm_member(payload: TransferSwarmMemberRequest):
    """Move an aircraft between two idle swarms as one backend transaction."""
    try:
        source, target = swarm_registry.transfer_member(payload)
        return {"source": source, "target": target}
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (SwarmConflictError, SwarmStateVersionConflict) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

@app.post("/swarms", response_model=SwarmRecord, status_code=201)
async def api_create_swarm(payload: CreateSwarmRequest):
    """Manuel sürü oluşturma. Üyelik backend registry'sinde atomik tutulur."""
    try:
        return swarm_registry.create_manual(payload)
    except SwarmConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.get("/swarms", response_model=list[SwarmRecord])
async def api_list_swarms():
    return swarm_registry.list()


@app.get("/swarms/{swarm_id}", response_model=SwarmRecord)
async def api_get_swarm(swarm_id: str):
    try:
        return swarm_registry.get(swarm_id)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.put("/swarms/{swarm_id}/members", response_model=SwarmRecord)
async def api_replace_swarm_members(swarm_id: str, payload: ReplaceSwarmMembersRequest):
    """Atomically replace an idle swarm's complete membership."""
    try:
        return swarm_registry.replace_members(swarm_id, payload)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (SwarmConflictError, SwarmStateVersionConflict) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

@app.get("/swarms/{swarm_id}/telemetry")
async def api_swarm_telemetry(swarm_id: str):
    """Authoritative swarm identity plus the latest simulated telemetry snapshot."""
    try:
        record = swarm_registry.get(swarm_id)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    mission_id = record.active_mission_id
    mission = active_missions.get(mission_id) if mission_id else None
    rows = mission.telemetry_rows() if mission is not None else []
    telemetry = [
        {"aircraft_id": aircraft_id, "sample": row}
        for aircraft_id, row in zip(record.member_ids, rows)
    ]
    return {
        "swarm_id": record.swarm_id,
        "mission_id": mission_id,
        "lifecycle_state": record.lifecycle_state,
        "leader_id": record.leader_id,
        "telemetry": telemetry,
    }

@app.patch("/swarms/{swarm_id}", response_model=SwarmRecord)
async def api_update_swarm(swarm_id: str, payload: UpdateSwarmRequest):
    try:
        return swarm_registry.update(swarm_id, payload)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (SwarmConflictError, SwarmStateVersionConflict) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.delete("/swarms/{swarm_id}", response_model=SwarmRecord)
async def api_disband_swarm(swarm_id: str, expected_state_version: int | None = None):
    try:
        return swarm_registry.disband(swarm_id, expected_state_version)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except SwarmStateVersionConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

@app.post("/plan/prefetch-zones")
async def api_plan_prefetch_zones(payload: dict):
    """Haritaya NFZ eklendiginde ilgili bolgeyi planlama oncesi isit."""
    features = payload.get("restricted_areas") or []
    if not isinstance(features, list):
        raise HTTPException(status_code=400, detail="restricted_areas liste olmali")
    threading.Thread(
        target=skypath_adapter.prefetch_restricted_areas, args=(features, planning_lock),
        name="skypath-zone-prefetch", daemon=True,
    ).start()
    return {"status": "ok", "zones": len(features)}


@app.get("/sim/time")
async def api_sim_time_get():
    """Global simülasyon saatinin o anki durumunu döner: {scale, paused}
    (bkz. `set_sim_clock`/`simulation_loop`)."""
    return dict(sim_clock)


@app.post("/sim/time")
async def api_sim_time_set(payload: dict):
    """Sim hız çarpanı (0.1x-50x) ve pause kontrolü — bkz. simulation_loop.
    Örn: {"scale": 20} veya {"paused": true}. Tüm mission'ları etkiler."""
    try:
        return set_sim_clock(payload.get("scale"), payload.get("paused"))
    except (TypeError, ValueError) as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/debug/inject/{mission_id}")
async def api_debug_inject(mission_id: str, payload: dict):
    """Demo arıza enjeksiyonu — bkz. SwarmEngine.inject_fault. Body:
    {"aircraft_id": 2, "failure": "MOTOR_FAILURE" | "GPS_LOSS" |
     "BATTERY_DROP" | "CLEAR", "value": 12.0 (ops., BATTERY_DROP yüzdesi)}.
    Alarm sistemi (alarms/) enjekte edilen arızayı GERÇEK telemetri
    sinyalleri üzerinden kendisi tespit eder — alarm burada elle üretilmez."""
    swarm = active_missions.get(mission_id)
    if swarm is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadi veya henuz hazir degil.")
    try:
        swarm.inject_fault(
            int(payload.get("aircraft_id", 0)),
            str(payload.get("failure", "")),
            payload.get("value"),
        )
    except (TypeError, ValueError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {
        "mission_id": mission_id,
        "aircraft_id": int(payload.get("aircraft_id", 0)),
        "failure": payload.get("failure"),
        "status": "injected",
    }


@app.get("/health")
async def api_health():
    """Sağlık kontrolü: build tag'i (bkz. `BACKEND_BUILD`, hangi kodun
    çalıştığını ayırt eder), aktif mission sayısı, ve SkyPath planlayıcısının
    ısınma/profil/store/DEM durumu (`skypath_adapter.WARM_STATE` vb.)."""
    with mission_state_lock:
        retention = {
            "terminal_retained_missions": len(mission_terminal_states),
            "telemetry_ws_by_mission": dict(mission_ws_connections),
            "telemetry_ws_connections": sum(mission_ws_connections.values()),
            "terminal_cached_packet_bytes": _terminal_cached_packet_bytes(),
            "terminal_memory_budget_bytes": MISSION_TERMINAL_MEMORY_BUDGET_BYTES,
            "retention_seconds": MISSION_RETENTION_S,
            "evicted_missions": dict(mission_eviction_stats),
            "expired_tombstones": len(mission_expired_tombstones),
        }
    return {
        "status": "ok",
        "build": BACKEND_BUILD,
        "active_missions": len(active_missions),
        "route_packets": len(mission_route_packets),
        "mission_retention": retention,
        "global_planner": {
            "enabled": True,
            "engine": "skypath",
            "warm": dict(skypath_adapter.WARM_STATE),
            "worker_warm": dict(PLANNER_WORKER_WARM_STATE),
            "profile": skypath_adapter.PLANNER_PROFILE,
            "store": str(skypath_adapter.STORE_PATH),
            "store_exists": skypath_adapter.STORE_PATH.exists(),
            "dem_dir": str(skypath_adapter.DEM_DIR),
            "dem_exists": skypath_adapter.DEM_DIR.exists(),
        },
    }

@app.get("/plan/status/{mission_id}")
async def api_status(mission_id: str):
    """Mission durumunu döner: ACCEPTED → BUILDING_ENVIRONMENT →
    PLANNING_GLOBAL_PATH → READY / FAILED:... / REJECTED:... — frontend
    `/plan`'dan dönen mission_id ile bunu pollar."""
    with mission_state_lock:
        status = mission_statuses.get(mission_id)
        timing = mission_planning_metrics.get(mission_id)
        tombstone = mission_expired_tombstones.get(mission_id)
    if status is None:
        status = "EXPIRED" if tombstone is not None else "NOT_FOUND"
    return {"mission_id": mission_id, "status": status, "timing": timing}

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


def _physics_snapshot(uav: 'CoordinatedUAVEngine') -> dict:
    """MAVLink telemetrisinin (ve /debug/missions/{id}/packets'in) hiç
    göstermediği ARA fizik durumu — mentör geri bildirimi ("debug eksik",
    "neye göre yükseliyor", "kinematikte neden pitch yok") üzerine eklendi.
    Roll/pitch/gamma/alpha ayrı ayrı görülebildiği için pitch'in artık gamma
    ile AYNI ŞEY olmadığı (bkz. angle_of_attack_rad) burada doğrudan
    doğrulanabilir."""
    return {
        "speed_mps": round(float(uav.speed), 3),
        "altitude_m": round(float(uav.z), 2),
        "vz_mps": round(float(uav.vz_mps), 3),
        "roll_deg": round(math.degrees(uav.roll), 3),
        "pitch_deg": round(math.degrees(uav.pitch), 3),
        "flight_path_angle_deg": round(math.degrees(uav.flight_path_angle), 3),
        "angle_of_attack_deg": round(math.degrees(uav.angle_of_attack), 3),
        "yaw_deg": round(math.degrees(uav.yaw), 3),
        "yaw_rate_deg_s": round(math.degrees(uav.yaw_rate), 3),
        "path_curvature_ahead_rad_m": round(float(uav.path_curvature_ahead), 6),
        "propulsion_power_w": round(propulsion_power_w(uav.speed, uav.vz_mps, uav.roll), 1),
        "fuel_rate_pct_s": round(float(uav.fuel_rate_pct_s), 5),
        "motor_rpm": round(float(uav.motor_rpm), 0),
        "battery_pct": round(float(uav.battery), 2),
        "fuel_pct": round(float(uav.fuel), 2),
        "status": uav.status,
    }


@app.get("/debug/missions/{mission_id}/physics")
async def api_debug_mission_physics(mission_id: str):
    """O anki lider + tüm İHA'ların ara kinematik/enerji durumu — SADECE
    teşhis amaçlı, hiçbir uçuş/planlama mantığını etkilemez (bkz.
    _physics_snapshot). Aktif olmayan mission_id için boş/None döner."""
    swarm = active_missions.get(mission_id)
    if swarm is None:
        return {"mission_id": mission_id, "error": "aktif mission bulunamadi"}
    return {
        "mission_id": mission_id,
        "t": time.time(),
        "leader": _physics_snapshot(swarm.center_uav),
        "aircraft": [
            {"aircraftId": i + 1, **_physics_snapshot(uav)}
            for i, uav in enumerate(swarm.uavs)
        ],
    }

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
    command_records = [record.model_dump(mode="json") for record in command_service.records()]
    command_events = [event.model_dump(mode="json") for event in command_service.events()][-500:]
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
            "planning_seconds": mission_planning_seconds.get(mission_id),
            "planning_timing": mission_planning_metrics.get(mission_id),
        })
    rows.reverse()  # en yeni mission en üstte
    return {
        "missions": rows,
        "commands": command_records,
        "command_events": command_events,
        "command_state_version": command_service.state_version(),
    }


@app.get("/debug/mission", include_in_schema=False)
@app.get("/debug/missions")
async def api_debug_missions_page():
    """Tam HTML debug paneli — `/debug/missions/data` (ham mission istekleri),
    `/debug/missions/{id}/packets` (MAVLink paket izleyici) ve
    `/debug/missions/{id}/physics` (fizik görüntüleyici) uç noktalarını,
    ve arıza-enjeksiyon (`/debug/inject`) butonlarını tek sayfada birleştiren
    kendi-kendine yeten (inline JS/CSS) bir teşhis arayüzü döner."""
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
  .pv-group { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .pv-group-label { color:#8a94a6; font-size:11px; text-transform:uppercase; letter-spacing:0.04em; margin-right:2px; }
  .pv select:disabled, .pv button:disabled { opacity:0.35; cursor:not-allowed; }
  .fault-btn { font-weight:700; }
  .fault-btn.motor { border-color:#f87171 !important; color:#f87171; }
  .fault-btn.gps { border-color:#facc15 !important; color:#facc15; }
  .fault-btn.battery { border-color:#f59e0b !important; color:#f59e0b; }
  .fault-btn.clear { border-color:#4ade80 !important; color:#4ade80; }
  .alarm-badges { display:flex; gap:6px; flex-wrap:wrap; margin-top:8px; min-height:20px; }
  .alarm-badge { padding:2px 8px; border-radius:10px; font-size:11px; font-weight:700; }
  .ab-INFO { background:#1a2a3a; color:#8ab4f8; }
  .ab-WARNING { background:#2a2a1e; color:#facc15; }
  .ab-ERROR { background:#3a2a1e; color:#fb923c; }
  .ab-CRITICAL { background:#3a1e1e; color:#f87171; }
  .ab-none { color:#4ade80; font-size:11px; }
  .command-row { border-top:1px solid #232838; padding:8px 0; }
  .command-row:first-child { border-top:0; padding-top:0; }
  .command-row summary { cursor:pointer; display:flex; align-items:center; flex-wrap:wrap; gap:7px; list-style:none; }
  .command-row summary::-webkit-details-marker { display:none; }
  .command-kind { color:#c4b5fd; font-size:12px; font-weight:700; }
  .command-target { color:#8a94a6; font-size:11px; }
  .command-events { margin:8px 0 0; padding-left:20px; color:#aab4c3; font-size:11px; }
  .command-events li { margin:3px 0; }
  .cmd-COMPLETED { background:#1e3a2a; color:#4ade80; }
  .cmd-FAILED, .cmd-CANCELLED { background:#3a1e1e; color:#f87171; }
  .cmd-EXECUTING { background:#1d3047; color:#93c5fd; }
  .cmd-SCHEDULED, .cmd-ACCEPTED { background:#2a2a1e; color:#facc15; }
</style></head>
<body>
<h1>/plan paket izleyici — frontend'den gelen ham istekler (en yeni üstte, otomatik yenilenir)</h1>
<div class="pv">
  <h2>Simülasyon Kontrolü — zaman çarpanı, pause ve arıza enjeksiyonu</h2>
  <div class="pv-controls">
    <span class="pv-counter">Sim hızı:</span>
    <button onclick="simSet(0.5)">0.5x</button>
    <button onclick="simSet(1)">1x</button>
    <button onclick="simSet(5)">5x</button>
    <button onclick="simSet(20)">20x</button>
    <button id="sim-pause" onclick="simPauseToggle()">Duraklat</button>
    <span class="pv-counter" id="sim-state">—</span>
  </div>
  <div class="pv-group">
    <span class="pv-group-label">1) Mission</span>
    <select id="inj-mission"><option value="">Mission seç…</option></select>
    <span class="pv-group-label">2) İHA</span>
    <select id="inj-ac" disabled><option value="">— önce mission seç —</option></select>
  </div>
  <div class="pv-group" style="margin-top:8px">
    <span class="pv-group-label">3) Arıza uygula</span>
    <button class="fault-btn motor" id="inj-btn-motor" onclick="inject('MOTOR_FAILURE')" disabled>⚠ Motor arızası</button>
    <button class="fault-btn gps" id="inj-btn-gps" onclick="inject('GPS_LOSS')" disabled>ğŸ“¡ GPS kaybı</button>
    <button class="fault-btn battery" id="inj-btn-battery" onclick="inject('BATTERY_DROP')" disabled>ğŸ”‹ Batarya %12</button>
    <button class="fault-btn clear" id="inj-btn-clear" onclick="inject('CLEAR')" disabled>✓ Temizle</button>
    <span class="pv-counter" id="inj-state"></span>
  </div>
  <div class="alarm-badges" id="inj-alarms"></div>
</div>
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
<div class="pv">
  <h2>Komut Kuyruğu — kabul edilen komutlar ve backend olay akışı</h2>
  <div id="command-list"><div id="empty">Henüz komut yok…</div></div>
</div>
<div id="list"><div id="empty">Henüz mission yok…</div></div>
<script>
// --- Simülasyon kontrolü: /sim/time (hız/pause) ve /debug/inject (arıza) ---
let simPaused = false;
async function simRefresh() {
  const d = await (await fetch("/sim/time")).json();
  simPaused = d.paused;
  document.getElementById("sim-state").textContent = `${d.scale}x${d.paused ? " · DURAKLATILDI" : ""}`;
  document.getElementById("sim-pause").textContent = d.paused ? "Devam et" : "Duraklat";
}
async function simSet(scale) {
  await fetch("/sim/time", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scale }) });
  simRefresh();
}
async function simPauseToggle() {
  await fetch("/sim/time", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paused: !simPaused }) });
  simRefresh();
}
// --- Arıza paneli: kendi mission/İHA seçicisi (paket izleyiciden BAĞIMSIZ) ---
const FAULT_LABELS = { MOTOR_FAILURE: "Motor arızası", GPS_LOSS: "GPS kaybı", BATTERY_DROP: "Batarya %12", CLEAR: "Temizle" };
let injMissionsById = {};  // mission_id -> mission satırı (N, status, formation)

function injSetControlsEnabled(missionOk, aircraftOk) {
  document.getElementById("inj-ac").disabled = !missionOk;
  for (const id of ["inj-btn-motor", "inj-btn-gps", "inj-btn-battery", "inj-btn-clear"]) {
    document.getElementById(id).disabled = !(missionOk && aircraftOk);
  }
}

function injSyncMissionOptions(missions) {
  injMissionsById = Object.fromEntries(missions.map(m => [m.mission_id, m]));
  const sel = document.getElementById("inj-mission");
  const current = sel.value;
  // Sadece aktif uçuşu OLABİLECEK mission'lar (READY/ACCEPTED gibi hazır olanlar)
  // — FAILED/REJECTED mission'a arıza göndermek zaten 404 döner, listeyi kirletmesin.
  const usable = missions.filter(m => !String(m.status || "").startsWith("FAILED") && !String(m.status || "").startsWith("REJECTED"));
  sel.innerHTML = '<option value="">Mission seç… (' + usable.length + ' uygun)</option>' + usable.map(m =>
    `<option value="${m.mission_id}">${m.mission_id} — ${m.status} · N=${m.N} · ${m.formation}</option>`
  ).join("");
  if (usable.some(m => m.mission_id === current)) {
    sel.value = current;
  } else if (current) {
    // Seçili mission listeden düştü (örn. artık FAILED) — seçimi ve İHA listesini temizle.
    document.getElementById("inj-state").textContent = "seçili mission artık uygun değil, yeniden seç";
    injPopulateAircraft();
  }
}

function injPopulateAircraft() {
  const missionId = document.getElementById("inj-mission").value;
  const acSel = document.getElementById("inj-ac");
  const currentAc = acSel.value;
  const mission = injMissionsById[missionId];
  if (!mission) {
    acSel.innerHTML = '<option value="">— önce mission seç —</option>';
    injSetControlsEnabled(false, false);
    return;
  }
  const n = mission.N || 1;
  acSel.innerHTML = Array.from({ length: n }, (_, i) => i + 1)
    .map(id => `<option value="${id}">İHA #${id}</option>`).join("");
  if (currentAc && Number(currentAc) <= n) acSel.value = currentAc;
  injSetControlsEnabled(true, true);
  injRefreshAlarms();
}

document.getElementById("inj-mission").addEventListener("change", injPopulateAircraft);
document.getElementById("inj-ac").addEventListener("change", injRefreshAlarms);

async function inject(failure) {
  const missionId = document.getElementById("inj-mission").value;
  const aircraftId = parseInt(document.getElementById("inj-ac").value, 10);
  const state = document.getElementById("inj-state");
  if (!missionId || !aircraftId) { state.textContent = "önce mission ve İHA seç"; return; }
  const res = await fetch(`/debug/inject/${missionId}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ aircraft_id: aircraftId, failure }),
  });
  if (res.ok) {
    state.textContent = `${FAULT_LABELS[failure] || failure} → İHA #${aircraftId} ✓`;
    injRefreshAlarms();
  } else {
    state.textContent = `HATA: ${(await res.json()).detail || res.status}`;
  }
}

async function injRefreshAlarms() {
  const missionId = document.getElementById("inj-mission").value;
  const aircraftId = parseInt(document.getElementById("inj-ac").value, 10);
  const box = document.getElementById("inj-alarms");
  if (!missionId || !aircraftId) { box.innerHTML = ""; return; }
  try {
    const res = await fetch(`/alarms/${missionId}`);
    if (!res.ok) { box.innerHTML = ""; return; }
    const data = await res.json();
    const mine = (data.alarms || []).filter(a => a.aircraftId === aircraftId);
    box.innerHTML = mine.length
      ? mine.map(a => `<span class="alarm-badge ab-${a.severity}">${a.code}</span>`).join("")
      : '<span class="ab-none">İHA #' + aircraftId + ' için aktif alarm yok</span>';
  } catch { /* mission WS henüz açılmamış olabilir — sessizce geç */ }
}

simRefresh();
setInterval(simRefresh, 3000);
setInterval(injRefreshAlarms, 1500);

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

function formatSeconds(n) {
  if (n == null) return null;
  return `${Number(n).toFixed(3)} sn`;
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

function debugEscape(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function renderCommandQueue(commands, events) {
  const list = document.getElementById("command-list");
  if (!commands.length) {
    list.innerHTML = '<div id="empty">Henüz komut yok…</div>';
    return;
  }
  const eventsByCommand = new Map();
  for (const event of events) {
    const current = eventsByCommand.get(event.command_id) || [];
    current.push(event);
    eventsByCommand.set(event.command_id, current);
  }
  list.innerHTML = commands.map(command => {
    const history = eventsByCommand.get(command.command_id) || [];
    const target = command.swarm_id ? `sürü: ${command.swarm_id}` : `uçak: ${(command.aircraft_ids || []).join(", ")}`;
    const time = command.updated_at ? new Date(command.updated_at).toLocaleTimeString("tr-TR", { hour12:false }) : "—";
    const items = history.map(event => {
      const phase = event.payload?.flight_phase ? ` · ${event.payload.flight_phase}` : "";
      const reason = event.payload?.reason ? ` · ${event.payload.reason}` : "";
      return `<li><b>${debugEscape(event.type)}</b>${debugEscape(phase + reason)} <span class="meta">${new Date(event.timestamp * 1000).toLocaleTimeString("tr-TR", { hour12:false })}</span></li>`;
    }).join("") || "<li>Henüz olay yok.</li>";
    return `<details class="command-row">
      <summary>
        <span class="command-kind">${debugEscape(command.type)}</span>
        <span class="status cmd-${debugEscape(command.status)}">${debugEscape(command.status)}</span>
        <span class="command-target">${debugEscape(target)} · ${debugEscape(command.command_id)} · ${debugEscape(time)}</span>
      </summary>
      <pre>${JSON.stringify(command, null, 2).replace(/</g, "&lt;")}</pre>
      <ol class="command-events">${items}</ol>
    </details>`;
  }).join("");
}async function refresh() {
  const res = await fetch("/debug/missions/data");
  const data = await res.json();
  renderCommandQueue(data.commands || [], data.command_events || []);
  pvSyncMissionOptions(data.missions);
  injSyncMissionOptions(data.missions);
  const list = document.getElementById("list");
  if (!data.missions.length) { list.innerHTML = '<div id="empty">Henüz mission yok…</div>'; return; }
  const openIds = new Set([...list.querySelectorAll("details[open]")].map(d => d.dataset.id));
  list.innerHTML = data.missions.map(m => {
    const t = new Date(m.received_at * 1000).toLocaleTimeString("tr-TR", { hour12: false });
    const openAttr = openIds.has(m.mission_id) ? "open" : "";
    const reqSize = formatBytes(m.request_bytes);
    const routeSize = formatBytes(m.route_packet_bytes);
    const planTime = formatSeconds(m.planning_seconds);
    return `<details class="mission" data-id="${m.mission_id}" ${openAttr}>
      <summary>
        <span class="id">${m.mission_id}</span>
        <span class="status ${statusClass(m.status)}">${m.status}</span>
        <span class="meta">${t} · N=${m.N} · ${m.formation} · wp=${m.waypoints.length}${m.restricted_areas ? " · yasak bölge=" + m.restricted_areas.length : ""}${m.orbit_center ? " · ÇEMBER r=" + m.orbit_radius_m + "m" : ""} · istek=${reqSize}${routeSize ? " · rota paketi=" + routeSize : ""}${planTime ? " · plan=" + planTime : ""}</span>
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
    """Planlanmış rotanın ikili GPLN v1 paketini döner (bkz. `encode_route_packet`)
    — mission henüz READY değilse veya bulunamazsa 404."""
    packet = mission_route_packets.get(mission_id)
    if packet is None:
        raise HTTPException(status_code=404, detail="Rota paketi bulunamadi veya gorev henuz hazir degil.")
    return Response(content=packet, media_type="application/octet-stream")

@app.get("/plan/followed-path-bytes/{mission_id}")
async def api_followed_path_bytes(mission_id: str):
    """Follower-model prediction; not an observed telemetry trail."""
    packet = mission_followed_route_packets.get(mission_id)
    if packet is None:
        raise HTTPException(status_code=404, detail="Takip izi henuz hazir degil.")
    return Response(content=packet, media_type="application/octet-stream")

@app.get("/debug/performance")
async def api_debug_performance():
    """Son bellek-içi simülasyon ve MAVLink yayın metriklerini döner."""
    return performance_snapshot()
@app.websocket("/ws/telemetry/{mission_id}")
async def websocket_telemetry(websocket: WebSocket, mission_id: str):
    """10 Hz ikili MAVLink v2 telemetri akışı — bağlantı kabul edilir edilmez
    `swarm.start_flight()` tetiklenir (uçuş burada BAŞLAR). Her tick
    `encode_swarm_mavlink_batch` ile üretilen batch gönderilir ve debug
    paket-izleyici için `capture_swarm_packet_snapshot`e yakalanır. Bağlantı
    koptuğunda uçuş profilini dışa aktarma (bkz. `_export_flight_profile_if_ready`)
    için yedek bir tetik çalışır."""
    await websocket.accept()
    swarm = _open_mission_stream(mission_id)
    if swarm is None:
        await websocket.close(code=1008)
        return
        
    logger.info("Sürü istemcisi %s icin baglandi. Ucus basliyor!", mission_id)
    swarm.start_flight()
    last_sent_at: float | None = None
    next_deadline = time.perf_counter()

    try:
        while True:
            with mission_state_lock:
                terminal = mission_terminal_states.get(mission_id)
            if terminal is not None:
                await websocket.close(code=1000, reason=f"Mission {terminal['reason']}")
                break
            if _mission_retention_expired(mission_id):
                await websocket.close(code=1001, reason="Mission retention expired")
                break
            cycle_started = time.perf_counter()
            batch = encode_swarm_mavlink_batch(swarm)
            encoded_at = time.perf_counter()
            await websocket.send_bytes(batch)
            sent_at = time.perf_counter()
            _record_performance_metric("telemetry_encode_ms", (encoded_at - cycle_started) * 1000)
            _record_performance_metric("telemetry_send_ms", (sent_at - encoded_at) * 1000)
            _record_performance_metric("telemetry_cycle_ms", (sent_at - cycle_started) * 1000)
            _record_performance_metric("telemetry_frame_bytes", len(batch))
            if last_sent_at is not None:
                _record_performance_metric("telemetry_interval_ms", (sent_at - last_sent_at) * 1000)
            last_sent_at = sent_at
            if DEBUG_PACKET_CAPTURE_ENABLED:
                capture_swarm_packet_snapshot(mission_id, swarm, len(batch))
            next_deadline, missed_periods = next_periodic_deadline(next_deadline, sent_at, TELEMETRY_UI_TICK_S)
            _record_performance_metric(
                "telemetry_schedule_lag_ms", max(0.0, sent_at - (next_deadline - TELEMETRY_UI_TICK_S)) * 1000,
            )
            _record_performance_metric("telemetry_missed_periods", missed_periods)
            await asyncio.sleep(max(0.0, next_deadline - time.perf_counter()))

    except WebSocketDisconnect:
        logger.info("%s istemcisi ayrildi.", mission_id)
        _export_flight_profile_if_ready(mission_id, swarm)
    finally:
        _close_mission_stream(mission_id)

@app.websocket("/ws/telemetry-json/{mission_id}")
async def websocket_telemetry_json(websocket: WebSocket, mission_id: str):
    """10 Hz JSON telemetri akışı — ikili `/ws/telemetry`'nin insan-okunabilir
    alternatifi (bkz. `SwarmEngine.telemetry_rows`). Aynı şekilde bağlantı
    kabul edilir edilmez uçuşu başlatır ve kopuşta uçuş profili dışa aktarımını
    tetikler."""
    await websocket.accept()
    swarm = _open_mission_stream(mission_id)
    if swarm is None:
        await websocket.close(code=1008)
        return

    logger.info("JSON istemcisi %s icin baglandi. Ucus basliyor!", mission_id)
    swarm.start_flight()
    next_deadline = time.perf_counter()

    try:
        while True:
            with mission_state_lock:
                terminal = mission_terminal_states.get(mission_id)
            if terminal is not None:
                await websocket.close(code=1000, reason=f"Mission {terminal['reason']}")
                break
            if _mission_retention_expired(mission_id):
                await websocket.close(code=1001, reason="Mission retention expired")
                break
            await websocket.send_text(json.dumps(swarm.telemetry_rows()))
            next_deadline, _ = next_periodic_deadline(next_deadline, time.perf_counter(), TELEMETRY_UI_TICK_S)
            await asyncio.sleep(max(0.0, next_deadline - time.perf_counter()))
    except WebSocketDisconnect:
        logger.info("JSON %s istemcisi ayrildi.", mission_id)
        _export_flight_profile_if_ready(mission_id, swarm)
    finally:
        _close_mission_stream(mission_id)

# ==============================================================================
# 6. ANA DÖNGÜ (Tüm Sürülere Hayat Verir)
# ==============================================================================
# --- Simülasyon saati ---
# scale: sim-zamanı/gerçek-zaman çarpanı (1.0 = gerçek zamanlı). Sunumda uzun
# görevleri hızlı izlemek (20x) veya bir anı yavaşlatıp incelemek (0.5x) için.
# paused: True iken sim zamanı akmaz ama WS telemetri akışı sürer (uçaklar
# havada asılı görünür) — bağlantı kopmuş gibi olmaz.
SIM_TICK_S = 0.02          # döngü uyanma periyodu (50 Hz)
SIM_MAX_SUBSTEP_S = 0.05   # kontrolcü kararlılığı için tek entegrasyon adımı üst sınırı
SIM_TIME_SCALE_MIN = 0.1
SIM_TIME_SCALE_MAX = 50.0
# Command scheduling uses this clock, never wall time. It advances only while
# the simulation advances, so pause and scale controls affect the timeline too.
sim_clock_lock = threading.RLock()
sim_clock = {"scale": 1.0, "paused": False, "time": time.time()}


def current_sim_time() -> float:
    with sim_clock_lock:
        return float(sim_clock["time"])


def set_sim_clock(scale: float | None = None, paused: bool | None = None) -> dict:
    """Sim saat ayarı — /sim/time endpoint'inin tek giriş noktası."""
    with sim_clock_lock:
        if scale is not None:
            scale = float(scale)
            if not math.isfinite(scale) or scale <= 0:
                raise ValueError("scale pozitif sonlu bir sayi olmali.")
            sim_clock["scale"] = min(max(scale, SIM_TIME_SCALE_MIN), SIM_TIME_SCALE_MAX)
        if paused is not None:
            sim_clock["paused"] = bool(paused)
        return dict(sim_clock)
def _simulation_runway_target(airport_id: str, runway_id: str) -> dict[str, float] | None:
    """Resolve a usable static runway endpoint for the digital twin only."""
    status = next((item for item in ground_operations.runway_statuses()
                   if item.airport_id == airport_id and item.runway_id == runway_id and item.available), None)
    if status is None:
        return None
    for site in ground_operations.infrastructure():
        if site.airport_id != airport_id:
            continue
        runway = next((item for item in site.runways if item.runway_id == runway_id), None)
        if runway is not None:
            return runway.threshold_a.model_dump()
    return None

async def simulation_loop():
    # Sabit asyncio.sleep(dt) gerçek zamanla DRIFT eder (uyku + iş süresi >
    # dt). Artık her uyanışta GERÇEKTEN geçen duvar-saati süresi ölçülür ve
    # sim saat çarpanıyla (sim_clock.scale) sim-zamanına çevrilir; 1x'te sim
    # duvar saatini birebir izler. Büyük dt'ler (yük/hızlandırma) kontrolcü
    # kararlılığı için SIM_MAX_SUBSTEP_S'lik alt adımlara bölünerek entegre
    # edilir — 20x hızda bile fizik 50 ms'lik adımlarla çözülür.
    last = time.perf_counter()
    while True:
        # A takeoff explicitly placed after a taxi on the Timeline must wait
        # for that taxi to reach hold-short. It stays editable/cancellable
        # instead of failing because both commands are already due.
        def command_can_start(command):
            predecessor = (
                CommandType.TAXI if command.type == CommandType.TAKEOFF
                else CommandType.TAKEOFF if command.type == CommandType.CLIMB
                else None
            )
            return predecessor is None or not command_service.has_pending_predecessor(command, predecessor)

        for started_command in command_service.process_due(command_can_start):
            try:
                if started_command.type.value == "TAXI":
                    parameters = started_command.parameters
                    ground_events = ground_operations.start_taxi(
                        started_command.command_id, started_command.aircraft_ids,
                        airport_id=parameters["airport_id"],
                        start_node_id=parameters.get("start_node_id"),
                        waypoint_node_ids=parameters.get("waypoint_node_ids"),
                        destination_node_id=parameters["destination_node_id"],
                        max_speed_mps=parameters["max_ground_speed_mps"],
                        hold_short=parameters.get("hold_short", True),
                        now=current_sim_time(),
                    )
                elif started_command.type.value == "TAKEOFF":
                    parameters = started_command.parameters
                    ground_events = ground_operations.start_takeoff(
                        started_command.command_id, started_command.aircraft_ids,
                        airport_id=parameters["airport_id"],
                        runway_id=parameters["runway_id"],
                        target_altitude_msl=parameters["target_altitude_msl"],
                        separation_seconds=parameters["separation_seconds"],
                        now=current_sim_time(),
                    )
                elif started_command.type.value == "CLIMB":
                    parameters = started_command.parameters
                    ground_events = ground_operations.start_climb(
                        started_command.command_id, started_command.aircraft_ids,
                        target_altitude_msl=parameters["target_altitude_msl"],
                        rate_limit_mps=parameters["rate_limit_mps"],
                        now=current_sim_time(),
                    )
                elif started_command.type in {
                    CommandType.FOLLOW_ROUTE, CommandType.JOIN_SWARM, CommandType.LEAVE_SWARM,
                    CommandType.GO_TO_POINT, CommandType.GO_TO_TARGET, CommandType.DIVE_NOW,
                    CommandType.RETURN_TO_RUNWAY,
                }:
                    route_command = started_command.type in {
                        CommandType.FOLLOW_ROUTE, CommandType.GO_TO_POINT, CommandType.GO_TO_TARGET,
                        CommandType.DIVE_NOW, CommandType.RETURN_TO_RUNWAY, CommandType.LEAVE_SWARM,
                    }
                    swarm_context = None
                    if started_command.swarm_id:
                        record = swarm_registry.get(started_command.swarm_id)
                        swarm_context = {
                            "leader_id": record.leader_id, "member_ids": record.member_ids,
                            "formation_type": record.formation_type, "formation_spacing_m": record.formation_spacing_m,
                        }

                    # A Timeline command has no browser-origin coordinate. For a
                    # route-capable command, the ground/twin bridge selects only
                    # aircraft that are really airborne and starts them from the
                    # latest backend loiter position. A swarm whose leader is
                    # unavailable is deliberately rejected rather than silently
                    # electing a new leader mid-command.
                    handoff_outcomes: dict[str, str] = {}
                    eligible_aircraft_ids = list(started_command.aircraft_ids)
                    if route_command and started_command.parameters.get("replan_policy", "SAFE_REPLACE") == "SAFE_REPLACE":
                        replaced: dict[str, list[str]] = {}
                        for aircraft_id in started_command.aircraft_ids:
                            previous = ground_operations.aircraft_state(aircraft_id)
                            if previous is None or previous.phase.value != "EXECUTING_COMMAND":
                                continue
                            if previous.active_command_id and previous.active_command_id != started_command.command_id:
                                replaced.setdefault(previous.active_command_id, []).append(aircraft_id)
                        for previous_command_id, aircraft_ids in replaced.items():
                            # A replacement never leaves an obsolete route on
                            # the map. All members of that old route are
                            # stopped together so follower state cannot remain
                            # attached to a replaced leader route.
                            cancelled_ids = simulation_twin.cancel_command(previous_command_id)
                            ground_operations.abort_airborne_command(
                                previous_command_id, cancelled_ids or aircraft_ids,
                                current_sim_time(), "ROUTE_REPLACED",
                            )
                            try:
                                command_service.cancel(previous_command_id)
                            except (CommandNotFoundError, CommandConflictError):
                                pass
                    if route_command:
                        airborne_states = ground_operations.begin_airborne_command(
                            started_command.command_id, started_command.aircraft_ids, started_command.type.value,
                        )
                        handoff_outcomes = ground_operations.command_outcomes(started_command.command_id)
                        eligible_aircraft_ids = [state.aircraft_id for state in airborne_states]
                        if swarm_context and str(swarm_context["leader_id"]) not in eligible_aircraft_ids:
                            ground_operations.abort_airborne_command(
                                started_command.command_id, eligible_aircraft_ids, current_sim_time(), "LEADER_UNAVAILABLE",
                            )
                            for aircraft_id in eligible_aircraft_ids:
                                handoff_outcomes[aircraft_id] = "REJECTED: LEADER_NOT_AIRBORNE"
                            eligible_aircraft_ids = []
                        if eligible_aircraft_ids:
                            simulation_twin.register([
                                {"aircraft_id": state.aircraft_id, "position": state.position.model_dump(), "state": state.phase.value}
                                for state in airborne_states
                                if state.aircraft_id in eligible_aircraft_ids
                            ])

                    if route_command and not eligible_aircraft_ids:
                        outcomes = handoff_outcomes or {
                            aircraft_id: "REJECTED: NO_AIRBORNE_UAV_AVAILABLE"
                            for aircraft_id in started_command.aircraft_ids
                        }
                    else:
                        twin_outcomes = simulation_twin.apply(
                            started_command.command_id, started_command.type.value,
                            eligible_aircraft_ids if route_command else started_command.aircraft_ids,
                            started_command.parameters, swarm_id=started_command.swarm_id, swarm_context=swarm_context,
                            runway_lookup=_simulation_runway_target,
                            join=swarm_registry.simulation_join_member,
                            leave=swarm_registry.simulation_leave_member,
                        )
                        outcomes = {**handoff_outcomes, **twin_outcomes}
                        if route_command:
                            rejected_aircraft_ids = [
                                aircraft_id for aircraft_id in eligible_aircraft_ids
                                if not outcomes.get(aircraft_id, "").startswith("APPLIED")
                            ]
                            if rejected_aircraft_ids:
                                ground_operations.abort_airborne_command(
                                    started_command.command_id, rejected_aircraft_ids, current_sim_time(), "ROUTE_COMMAND_REJECTED",
                                )
                    command_service.outcomes(started_command.command_id, outcomes)
                    twin_rows = {
                        str(item.get("aircraft_id")): item
                        for item in simulation_twin.snapshot()["aircraft"]
                    }
                    for aircraft_id, outcome in outcomes.items():
                        twin_row = twin_rows.get(str(aircraft_id), {})
                        command_service.phase(
                            started_command.command_id,
                            "SIMULATION_APPLIED" if outcome.startswith("APPLIED") else "SIMULATION_REJECTED",
                            aircraft_id=aircraft_id, outcome=outcome,
                            route_waypoint_count=len(twin_row.get("route") or []),
                            active_waypoint_index=twin_row.get("active_waypoint_index"),
                            backend_state=twin_row.get("state"),
                        )
                    if not any(outcome.startswith("APPLIED") for outcome in outcomes.values()):
                        command_service.fail(
                            started_command.command_id,
                            "; ".join(f"{aircraft_id}: {reason}" for aircraft_id, reason in outcomes.items()),
                        )
                    elif started_command.type in {CommandType.JOIN_SWARM, CommandType.LEAVE_SWARM}:
                        command_service.complete(started_command.command_id)
                    continue
                else:
                    command_service.fail(started_command.command_id, f"{started_command.type.value} has no simulator execution adapter.")
                    continue
                if started_command.swarm_id:
                    ground_operations.set_command_swarm(started_command.aircraft_ids, started_command.swarm_id)
                ground_outcomes = ground_operations.command_outcomes(started_command.command_id)
                if ground_outcomes:
                    command_service.outcomes(started_command.command_id, ground_outcomes)
                    for aircraft_id, outcome in ground_outcomes.items():
                        command_service.phase(
                            started_command.command_id,
                            "GROUND_OPERATION_ACCEPTED" if outcome == "APPLIED" else "GROUND_OPERATION_REJECTED",
                            aircraft_id=aircraft_id, outcome=outcome,
                        )
                    if not any(outcome == "APPLIED" for outcome in ground_outcomes.values()):
                        command_service.fail(started_command.command_id, "; ".join(
                            f"{aircraft_id}: {outcome}" for aircraft_id, outcome in ground_outcomes.items()
                        ))
                        continue
                for ground_event in ground_events:
                    ground_state = ground_operations.aircraft_state(ground_event.aircraft_id)
                    command_service.phase(
                        ground_event.command_id, ground_event.phase.value,
                        aircraft_id=ground_event.aircraft_id, runway_id=ground_event.runway_id,
                        airport_id=ground_state.airport_id if ground_state else None,
                        staging_zone_id=ground_state.staging_zone_id if ground_state else None,
                        active_waypoint_node_id=ground_state.active_waypoint_node_id if ground_state else None,
                        remaining_waypoint_count=len(ground_state.remaining_route) if ground_state else 0,
                        wait_reason=ground_state.wait_reason if ground_state else None,
                    )
            except (GroundOperationError, SwarmNotFoundError, SwarmConflictError) as exc:
                command_service.fail(started_command.command_id, str(exc))
        await asyncio.sleep(SIM_TICK_S)
        now = time.perf_counter()
        raw_elapsed = now - last
        _record_performance_metric("sim_tick_wall_ms", raw_elapsed * 1000)
        _record_performance_metric("sim_tick_lag_ms", max(0.0, raw_elapsed - SIM_TICK_S) * 1000)
        # GC/duraksama/uyandırma gecikmesi tek adımda dev bir zaman sıçraması
        # yaratmasın — 0.25 sn üstü gerçek boşluklar kırpılır.
        elapsed = min(raw_elapsed, 0.25)
        last = now
        with sim_clock_lock:
            clock_paused = bool(sim_clock["paused"])
            clock_scale = float(sim_clock["scale"])
        if clock_paused or elapsed <= 0.0:
            # Duraklatma "telemetri kesintisi" DEĞİLDİR — last_ok_update_ts
            # tazelenmezse ConnectionLostRule 3 sn'lik pause'u bağlantı kaybı
            # sanıp devam edişte sahte CONNECTION_LOST alarmı üretir.
            if clock_paused:
                now_mono = time.monotonic()
                for swarm in list(active_missions.values()):
                    swarm.center_uav.last_ok_update_ts = now_mono
                    for uav in swarm.uavs:
                        uav.last_ok_update_ts = now_mono
            _cleanup_retained_missions()
            continue
        dt_sim = elapsed * clock_scale
        with sim_clock_lock:
            sim_clock["time"] += dt_sim
        for completed_command_id in simulation_twin.tick(dt_sim):
            command_service.complete(completed_command_id)
        # The twin's route state feeds the same backend-owned operational
        # snapshot that drives ground/taxi/loiter rendering; no browser
        # position is used during a handoff or after route completion.
        ground_operations.sync_twin_aircraft(simulation_twin.snapshot()["aircraft"], current_sim_time())
        for ground_event in ground_operations.tick(current_sim_time()):
            ground_state = ground_operations.aircraft_state(ground_event.aircraft_id)
            command_service.phase(
                ground_event.command_id, ground_event.phase.value,
                aircraft_id=ground_event.aircraft_id, runway_id=ground_event.runway_id,
                airport_id=ground_state.airport_id if ground_state else None,
                staging_zone_id=ground_state.staging_zone_id if ground_state else None,
                active_waypoint_node_id=ground_state.active_waypoint_node_id if ground_state else None,
                remaining_waypoint_count=len(ground_state.remaining_route) if ground_state else 0,
                wait_reason=ground_state.wait_reason if ground_state else None,
            )
            if ground_event.completed and ground_operations.command_complete(ground_event.command_id):
                command_service.complete(ground_event.command_id)
        steps = max(1, math.ceil(dt_sim / SIM_MAX_SUBSTEP_S))
        h = dt_sim / steps
        # Aktif olan tüm sürüler için zamanı akıt. SwarmEngine.update() artık
        # kendi içinde uçak-uçak izole (bkz. o metodun try/except'leri) — bu
        # dıştaki try/except, teorik olarak bambaşka bir mission'ın TAMAMEN
        # beklenmedik bir şekilde patlaması ihtimaline karşı SON bir güvenlik
        # ağı: tek bir mission'ın çökmesi asla bu paylaşılan döngüyü (ve
        # dolayısıyla TÜM diğer mission'ların telemetrisini) durdurmasın.
        update_started = time.perf_counter()
        for mission_id, swarm in list(active_missions.items()):
            with mission_state_lock:
                if mission_id in mission_terminal_states:
                    continue
            try:
                for _ in range(steps):
                    swarm.update(h)
                # Lider hedefe ulaştıysa (orbit hariç) uçuş profilini burada
                # dışa aktar — bkz. _export_flight_profile_if_ready dosya
                # başı yorumu (WS kopması TETİKLEYİCİSİYLE aynı, idempotent).
                if swarm.is_finished():
                    _export_flight_profile_if_ready(mission_id, swarm, release_samples=True)
                    _mark_mission_terminal(mission_id, "finished", "FINISHED")
            except Exception as e:
                logger.error("Mission %s güncellemesi başarısız — SADECE bu mission durduruldu: %s", mission_id, e, exc_info=True)
                _mark_mission_terminal(mission_id, "runtime_error", f"FAILED: {type(e).__name__}: {e}")
        _record_performance_metric("sim_update_ms", (time.perf_counter() - update_started) * 1000)
        _cleanup_retained_missions()

@app.on_event("startup")
async def start_simulation():
    asyncio.create_task(simulation_loop())
    # R3: varsayilan bolgeyi (SkyPath_WARM_BBOX, vars. Marmara) arka planda isit —
    # planning_lock ALTINDA kosar (gorevlerle yaris yok), best-effort.
    threading.Thread(
        target=skypath_adapter.warm_region, args=(planning_lock,),
        name="skypath-warm", daemon=True,
    ).start()
    # Planlama process-havuzunu burada (acilista) kur, ilk /plan istegi
    # gelene kadar bekleme — worker'in kendi JIT/servis isitmasi (bkz.
    # _pool_worker_init) arka planda, ana sureci bloklamadan olur.
    _get_planner_pool()
    asyncio.create_task(warm_planner_worker_after_main_warmup())


@app.on_event("shutdown")
async def _stop_planner_pool():
    if _PLANNER_POOL is not None:
        _PLANNER_POOL.shutdown(wait=False, cancel_futures=True)












