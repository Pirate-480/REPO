import asyncio
import math
import struct
import time
import uuid
import json
import threading
import os
import subprocess
import sys
import pandas as pd
from typing import List, Optional, Dict, Any
from pathlib import Path
from pyproj import Transformer
from pydantic import BaseModel
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, BackgroundTasks, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
import numpy as np
from pymavlink.dialects.v20 import common as mavlink2

# Modüllerin
from formation import FORMATIONS, rotate_offset, formation_bounding_radius
from pipeline_config import CONFIG
import build_roadmap
import fast_create_path
from TerrainMap3D import TerrainMap3D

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


def validate_mission_payload(payload: MissionPayload):
    if payload.formation not in FORMATIONS:
        allowed = ", ".join(sorted(FORMATIONS))
        raise ValueError(f"Gecersiz formasyon: {payload.formation}. Izin verilenler: {allowed}")
    if payload.N < 1:
        raise ValueError("N en az 1 olmali.")
    if payload.N > 50:
        raise ValueError("Prototip backend icin N en fazla 50 olmali.")
    for label, point in (("baslangic", payload.start), ("hedef", payload.goal)):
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
# Global CONFIG ve PRM yapısını ezerken race-condition olmaması için kilit
planning_lock = threading.Lock()

PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_GLOBAL_STORE = PROJECT_ROOT / os.environ.get("GLOBAL_ROADMAP_STORE", "global_region_7x7.sqlite")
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


def _mission_restricted_geojson(payload: MissionPayload):
    if not payload.restricted_areas:
        return None
    return {"type": "FeatureCollection", "features": payload.restricted_areas}


def _point_payload(point: GeoPoint):
    return point.model_dump() if hasattr(point, "model_dump") else point.dict()


def _run_global_planner_subprocess(mission_id: str, payload: MissionPayload, csv_path: str):
    if not DEFAULT_GLOBAL_STORE.exists():
        raise FileNotFoundError(f"Global roadmap store bulunamadi: {DEFAULT_GLOBAL_STORE}")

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
        "restricted_geojson_path": restricted_for_request,
    }
    with open(request_path, "w", encoding="utf-8") as f:
        json.dump(request, f, ensure_ascii=False, indent=2)

    cmd = [
        sys.executable,
        "-B",
        str(PROJECT_ROOT / "plan_path_for_sim.py"),
        "--request",
        str(request_path),
        "--store",
        str(DEFAULT_GLOBAL_STORE),
        "--output-csv",
        str(Path(csv_path).resolve()),
        "--output-latlon-csv",
        str(latlon_csv),
        "--output-meta",
        str(meta_path),
    ]
    if GLOBAL_VALIDATE_EDGES:
        cmd.append("--validate-edges")

    completed = subprocess.run(
        cmd,
        cwd=str(PROJECT_ROOT),
        text=True,
        capture_output=True,
        timeout=float(os.environ.get("GLOBAL_PLAN_TIMEOUT_S", "240")),
    )
    if completed.returncode != 0:
        raise RuntimeError(
            "Global planner basarisiz oldu.\n"
            f"STDOUT:\n{completed.stdout[-3000:]}\nSTDERR:\n{completed.stderr[-3000:]}"
        )

    with open(meta_path, "r", encoding="utf-8") as f:
        meta = json.load(f)
    latlon_df = pd.read_csv(latlon_csv)
    mission_route_packets[mission_id] = encode_route_packet(latlon_df.to_dict("records"))
    return meta

# ==============================================================================
# 3. KİNEMATİK MOTORLAR
# ==============================================================================
class CoordinatedUAVEngine:
    def __init__(self, utm_csv_path: str):
        self.df_utm = pd.read_csv(utm_csv_path)
        self.total_points = len(self.df_utm)
        
        self.x = self.df_utm.iloc[0]['x']
        self.y = self.df_utm.iloc[0]['y']
        self.z = self.df_utm.iloc[0]['z']
        
        self.roll, self.pitch, self.yaw = 0.0, 0.0, 0.0
        self.yaw_rate = 0.0
        
        self.current_idx = 0
        self.status = "READY"
        self.battery = 100.0
        
        self.V_max = 25.0                 
        self.gamma_max = math.radians(15) 
        self.roll_max = math.radians(30)  
        self.g = 9.81                     
        self.look_ahead_distance = 12.0 

    def update(self, dt: float):
        if self.status != "FLYING" or self.current_idx >= self.total_points:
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

        vx = (dx / distance) * self.V_max
        vy = (dy / distance) * self.V_max
        vz = (dz / distance) * self.V_max
        
        actual_gamma = math.asin(vz / self.V_max)
        if abs(actual_gamma) > self.gamma_max:
            actual_gamma = math.copysign(self.gamma_max, actual_gamma)
            vz = self.V_max * math.sin(actual_gamma)
            v_xy_mag = self.V_max * math.cos(actual_gamma)
            old_v_xy_mag = math.sqrt(vx**2 + vy**2)
            if old_v_xy_mag > 0:
                vx = (vx / old_v_xy_mag) * v_xy_mag
                vy = (vy / old_v_xy_mag) * v_xy_mag

        self.x += vx * dt
        self.y += vy * dt
        self.z += vz * dt
        self.battery = max(0.0, self.battery - 0.01 * dt)

        if math.fabs(vx) > 0.01 or math.fabs(vy) > 0.01:
            old_yaw = self.yaw
            self.yaw = math.atan2(vy, vx)
            self.yaw_rate = (self.yaw - old_yaw) / dt
            
            calculated_roll = math.atan2(self.yaw_rate * self.V_max, self.g)
            self.roll = max(-self.roll_max, min(self.roll_max, calculated_roll))
            
        self.pitch = actual_gamma


class SwarmEngine:
    def __init__(self, utm_csv_path: str, N: int, formation_name: str, d: float, crs):
        self.N = N
        self.d = d
        self.center_uav = CoordinatedUAVEngine(utm_csv_path)
        self.uavs = [CoordinatedUAVEngine(utm_csv_path) for _ in range(N)]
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

        self.center_uav.update(dt)
        self.center_uav.V_max = original_v_max

        for i in range(self.N):
            target_offset = rotate_offset(self.offsets[i], self.center_uav.yaw)
            target_x = self.center_uav.x + target_offset[0]
            target_y = self.center_uav.y + target_offset[1]
            target_z = self.center_uav.z + target_offset[2]
            self._fly_towards(self.uavs[i], target_x, target_y, target_z, dt)

    def _fly_towards(self, uav, tx, ty, tz, dt):
        dx, dy, dz = tx - uav.x, ty - uav.y, tz - uav.z
        distance = math.sqrt(dx**2 + dy**2 + dz**2)
        
        if distance < 0.1: 
            uav.battery = max(0.0, uav.battery - 0.01 * dt)
            return

        speed = min(uav.V_max, distance / dt)
        vx = (dx / distance) * speed
        vy = (dy / distance) * speed
        vz = (dz / distance) * speed
        
        uav.x += vx * dt
        uav.y += vy * dt
        uav.z += vz * dt
        uav.battery = max(0.0, uav.battery - 0.01 * dt)

        if abs(vx) > 0.01 or abs(vy) > 0.01:
            uav.yaw = math.atan2(vy, vx)
            uav.pitch = math.asin(vz / speed) if speed > 0 else 0.0
            uav.roll = 0.0

    def telemetry_rows(self):
        rows = []
        for i, uav in enumerate(self.uavs):
            lon, lat = self.geo_transformer.transform(float(uav.x), float(uav.y))
            rows.append([
                i + 1,
                self.formation_name,
                float(lat),
                float(lon),
                float(uav.z),
                float(math.degrees(uav.yaw)),
                float(uav.V_max if uav.status == "FLYING" else 0.0),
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
                CONFIG.restricted_geojson_path = geojson_path
            else:
                CONFIG.restricted_geojson_path = None
            
            # Göreve özel dosya yolları
            CONFIG.roadmap_path = f"roadmap_{mission_id}.pkl"
            csv_path = f"path_{mission_id}.csv"
            CONFIG.smoothed_csv = csv_path
            
            # 2. Formasyona Özel Güvenlik Çemberi
            base_clearance = 5.0
            form_radius = formation_bounding_radius(payload.formation, payload.N, 15.0)
            CONFIG.clearance_margin = base_clearance + form_radius

            if USE_GLOBAL_PLANNER:
                mission_statuses[mission_id] = "PLANNING_GLOBAL_PATH"
                meta = _run_global_planner_subprocess(mission_id, payload, csv_path)
                active_missions[mission_id] = SwarmEngine(
                    csv_path,
                    N=payload.N,
                    formation_name=payload.formation,
                    d=15.0,
                    crs=meta["dst_crs"],
                )
                mission_statuses[mission_id] = "READY"
                print(
                    f"[BASARILI] Global gorev {mission_id} planlandi: "
                    f"{meta.get('waypoints')} waypoint, packet={len(mission_route_packets.get(mission_id, b''))} byte."
                )
                return
            
            # 3. Haritayı Yükle ve CRS Çözümle
            terrain_map = TerrainMap3D(
                tiff_path=CONFIG.map_path,
                clearance_margin=CONFIG.clearance_margin,
                gamma_max_deg=CONFIG.gamma_max_deg,
                horizontal_safety_distance=CONFIG.horizontal_safety_distance,
                restricted_geojson_path=CONFIG.restricted_geojson_path,
                restricted_area_height=(CONFIG.absolute_altitude_ceiling_msl + CONFIG.restricted_area_height_buffer if CONFIG.absolute_altitude_ceiling_msl else None)
            )
            terrain_map.altitude_ceiling = CONFIG.absolute_altitude_ceiling_msl
            
            # --- KRİTİK DÜZELTME: CRS String Çözümleme Güvencesi ---
            # Eğer terrain_map.crs karmaşık bir nesneyse, pyproj'un anlayacağı string veya EPSG formatına zorluyoruz.
            fwd_transformer = Transformer.from_crs("EPSG:4326", terrain_map.dst_crs, always_xy=True)
            sx, sy = fwd_transformer.transform(payload.start.lon, payload.start.lat)
            gx, gy = fwd_transformer.transform(payload.goal.lon, payload.goal.lat)
            
            if not (math.isfinite(sx) and math.isfinite(sy) and math.isfinite(gx) and math.isfinite(gy)):
                raise ValueError("Koordinat donusumu gecersiz sonuc uretti.")

            if not point_in_map_bounds(terrain_map, sx, sy):
                raise ValueError("Baslangic noktasi terrain.tif sinirlari disinda.")
            if not point_in_map_bounds(terrain_map, gx, gy):
                raise ValueError("Hedef noktasi terrain.tif sinirlari disinda.")

            # 4. İrtifa Emniyet Kontrolleri
            ground_start = terrain_map.get_height(sx, sy)
            ground_goal = terrain_map.get_height(gx, gy)
            
            if ground_start is None or np.isnan(ground_start) or np.isinf(ground_start):
                raise ValueError("Baslangic zemin yuksekligi okunamadi.")
            if ground_goal is None or np.isnan(ground_goal) or np.isinf(ground_goal):
                raise ValueError("Hedef zemin yuksekligi okunamadi.")

            min_allowed_start_z = ground_start + CONFIG.clearance_margin + 5.0
            min_allowed_goal_z = ground_goal + CONFIG.clearance_margin + 5.0
            
            final_start_alt = max(payload.start.alt, min_allowed_start_z)
            final_goal_alt = max(payload.goal.alt, min_allowed_goal_z)
            
            start_coord = [float(sx), float(sy), float(final_start_alt)]
            goal_coord = [float(gx), float(gy), float(final_goal_alt)]
            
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
            
        except Exception as e:
            mission_statuses[mission_id] = f"FAILED: {str(e)}"
            print(f"[HATA] Görev planlama yarıda kaldı: {e}")
# ==============================================================================
# 5. FASTAPI ENDPOINT'LERİ (Faz E ve F)
# ==============================================================================
@app.post("/plan")
async def api_plan(payload: MissionPayload, bg_tasks: BackgroundTasks):
    try:
        validate_mission_payload(payload)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    mission_id = str(uuid.uuid4())[:8] # Örn: 'a1b2c3d4'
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
            "enabled": USE_GLOBAL_PLANNER,
            "store": str(DEFAULT_GLOBAL_STORE),
            "store_exists": DEFAULT_GLOBAL_STORE.exists(),
            "validate_edges": GLOBAL_VALIDATE_EDGES,
        },
    }

@app.get("/plan/status/{mission_id}")
async def api_status(mission_id: str):
    status = mission_statuses.get(mission_id, "NOT_FOUND")
    return {"mission_id": mission_id, "status": status}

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
        
    print(f"[SOKET] MAVLink istemcisi {mission_id} icin baglandi. Ucus basliyor!")
    swarm = active_missions[mission_id]
    swarm.start_flight()

    # Gerçek MAVLink v2 kodlayıcı — frontend'in src/services/mavlinkDecoder.js'i
    # bunu bekliyor (bkz. simülasyon-backend/main.py'deki aynı desen; bu
    # backend orijinalde kendi "SWM" binary formatını gönderiyordu, frontend'in
    # zaten kurulu MAVLink adaptörüyle (backendMissionClient.js) doğrudan
    # konuşabilsin diye buraya taşındı).
    mav = mavlink2.MAVLink(None, srcSystem=1, srcComponent=1)
    mav.robust_parsing = True
    seq_counter = 0
    heartbeat_tick = 0

    def next_seq():
        nonlocal seq_counter
        seq_counter = (seq_counter + 1) % 256
        return seq_counter

    try:
        while True:
            payload = bytearray()
            send_heartbeat = (heartbeat_tick % 50) == 0
            heartbeat_tick += 1

            for i, uav in enumerate(swarm.uavs):
                sysid = i + 1
                mav.srcSystem = sysid
                lon, lat = swarm.geo_transformer.transform(float(uav.x), float(uav.y))

                if send_heartbeat:
                    mav.seq = next_seq()
                    hb = mav.heartbeat_encode(
                        mavlink2.MAV_TYPE_FIXED_WING, mavlink2.MAV_AUTOPILOT_GENERIC,
                        0, 0, mavlink2.MAV_STATE_ACTIVE if uav.status == "FLYING" else mavlink2.MAV_STATE_STANDBY,
                    )
                    payload.extend(hb.pack(mav))

                speed = uav.V_max if uav.status == "FLYING" else 0.0
                mav.seq = next_seq()
                gpi = mav.global_position_int_encode(
                    int(time.monotonic() * 1000) & 0xFFFFFFFF,
                    int(lat * 1e7), int(lon * 1e7),
                    int(uav.z * 1000), int(uav.z * 1000),
                    int(math.cos(uav.yaw) * speed * 100), int(math.sin(uav.yaw) * speed * 100), 0,
                    int((math.degrees(uav.yaw) % 360) * 100),
                )
                payload.extend(gpi.pack(mav))

                mav.seq = next_seq()
                att = mav.attitude_encode(
                    int(time.monotonic() * 1000) & 0xFFFFFFFF,
                    float(uav.roll), float(uav.pitch), float(uav.yaw), 0.0, 0.0, 0.0,
                )
                payload.extend(att.pack(mav))

            await websocket.send_bytes(bytes(payload))
            await asyncio.sleep(0.05)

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
        # Aktif olan tüm sürüler için zamanı akıt
        for mission_id, swarm in list(active_missions.items()):
            swarm.update(dt)
        await asyncio.sleep(dt)

@app.on_event("startup")
async def start_simulation():
    asyncio.create_task(simulation_loop())
