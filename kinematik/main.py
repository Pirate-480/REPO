import asyncio
import math
import random
import struct
import time
import uuid
import json
import threading
import os
import sys
import pandas as pd
from typing import List, Optional, Dict, Any
from pathlib import Path
from pyproj import Transformer
from pydantic import BaseModel
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, BackgroundTasks, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from dataclasses import replace
import numpy as np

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


def _mission_restricted_geojson(payload: MissionPayload):
    if not payload.restricted_areas:
        return None
    return {"type": "FeatureCollection", "features": payload.restricted_areas}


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
        "restricted_geojson_path": restricted_for_request,
    }
    with open(request_path, "w", encoding="utf-8") as f:
        json.dump(request, f, ensure_ascii=False, indent=2)

    # 1. Update config dynamically in-process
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
    )
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config

    # 2. Reuse or Initialize GlobalTerrainMosaic (RAM Cache for TIFF maps)
    if (GLOBAL_TERRAIN_MOSAIC is None or 
        GLOBAL_TERRAIN_STORE_PATH != store_path or
        GLOBAL_TERRAIN_MOSAIC.clearance_margin != config.clearance_margin):
        
        print("[TERRAIN] Yeni GlobalTerrainMosaic baslatiliyor...")
        GLOBAL_TERRAIN_MOSAIC = GlobalTerrainMosaic(
            str(store_path),
            clearance_margin=config.clearance_margin,
            gamma_max_deg=config.gamma_max_deg,
            horizontal_safety_distance=config.horizontal_safety_distance,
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

    start = _coord_from_lonlat_local(request["start"])
    goal = _coord_from_lonlat_local(request["goal"])
    collision_fn = lambda p: terrain.is_colliding(p[0], p[1], p[2])

    # 3. Calculate path in-process (allowing RAM cache reuse)
    smoothed, raw = fast_create_path.get_path_in_milliseconds(start, goal, terrain, collision_fn)
    if not fast_create_path.validate_path_against_terrain(smoothed, terrain, label="Simulator global path"):
        raise RuntimeError("Simulator icin guvenli global rota uretilemedi.")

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
        "profile": fast_create_path.get_last_query_profile(),
        "store": str(store_path.resolve()),
        "validate_edges": GLOBAL_VALIDATE_EDGES,
    }
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    mission_route_packets[mission_id] = encode_route_packet(latlon_df.to_dict("records"))
    return meta

# ==============================================================================
# 3. KİNEMATİK MOTORLAR
# ==============================================================================
# Yakıt tüketimi — mevcut "battery" (avionik/sistem bataryası) alanından
# BAĞIMSIZ, telemetri/risk skoru için izlenen ayrı bir kaynak. Uçuş fiziğini
# (x/y/z/hız integrasyonu) ETKİLEMEZ, sadece hıza+tırmanışa bağlı ek bir sayaç.
FUEL_CAPACITY = 100.0
FUEL_BASE_BURN_PCT_S = 0.05
FUEL_SPEED_COEFF = 0.02
FUEL_CLIMB_COEFF = 0.4

# Risk eşiği alarm algoritması eşikleri
RISK_LOW_FUEL_PCT = 20.0
RISK_LOW_BATTERY_PCT = 20.0
RISK_MIN_SEPARATION_M = 15.0
RISK_WARNING_SCORE = 50.0
RISK_ALARM_SCORE = 80.0

# Rüzgar — sadece telemetri/görüntü amaçlı yavaş bir salınım, uçuş dinamiğini ETKİLEMEZ.
WIND_SPEED_MPS = 12.0
WIND_DIRECTION_DEG = 270.0  # meteorolojik: rüzgarın estiği yön
WIND_VARIABILITY = 0.2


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
        self.fuel = FUEL_CAPACITY
        self.risk_score = 0.0

        self.V_max = 25.0
        self.gamma_max = math.radians(15)
        self.roll_max = math.radians(30)
        self.g = 9.81
        self.look_ahead_distance = 12.0

    def _consume_fuel(self, vx: float, vy: float, vz: float, dt: float):
        speed_mag = math.hypot(vx, vy, vz)
        burn_rate = FUEL_BASE_BURN_PCT_S + FUEL_SPEED_COEFF * speed_mag + FUEL_CLIMB_COEFF * max(0.0, vz)
        self.fuel = max(0.0, self.fuel - burn_rate * dt)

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
        self._consume_fuel(vx, vy, vz, dt)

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
        self.wind_dir_deg = WIND_DIRECTION_DEG
        self.wind_speed_mps = WIND_SPEED_MPS
        self._wind_t0 = time.monotonic()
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

    def _update_wind(self):
        # Sadece telemetri/görüntü amaçlı yavaş bir salınım — uçuş dinamiğini etkilemez.
        elapsed = time.monotonic() - self._wind_t0
        amp = WIND_VARIABILITY
        self.wind_dir_deg = (
            WIND_DIRECTION_DEG
            + 25.0 * amp * math.sin(elapsed / 47.0)
            + random.uniform(-1.0, 1.0) * amp * 5.0
        ) % 360.0
        self.wind_speed_mps = max(
            0.0,
            WIND_SPEED_MPS
            + 3.0 * amp * math.sin(elapsed / 29.0 + 1.3)
            + random.uniform(-0.3, 0.3) * amp,
        )

    def _compute_risk(self, uav, peers):
        fuel_ratio = max(0.0, (RISK_LOW_FUEL_PCT - uav.fuel) / max(RISK_LOW_FUEL_PCT, 1e-6))
        battery_ratio = max(0.0, (RISK_LOW_BATTERY_PCT - uav.battery) / max(RISK_LOW_BATTERY_PCT, 1e-6))

        nearest_dist = None
        for other in peers:
            if other is uav:
                continue
            d = math.hypot(other.x - uav.x, other.y - uav.y, other.z - uav.z)
            if nearest_dist is None or d < nearest_dist:
                nearest_dist = d
        if nearest_dist is not None and RISK_MIN_SEPARATION_M > 0:
            separation_ratio = max(0.0, (RISK_MIN_SEPARATION_M - nearest_dist) / RISK_MIN_SEPARATION_M)
        else:
            separation_ratio = 0.0

        worst = max(fuel_ratio, battery_ratio, separation_ratio)
        return round(min(100.0, worst * 100.0), 1)

    def update(self, dt: float):
        if self.center_uav.status != "FLYING":
            return

        self._update_wind()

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

        for uav in self.uavs:
            uav.risk_score = self._compute_risk(uav, self.uavs)

    def _fly_towards(self, uav, tx, ty, tz, dt):
        dx, dy, dz = tx - uav.x, ty - uav.y, tz - uav.z
        distance = math.sqrt(dx**2 + dy**2 + dz**2)

        if distance < 0.1:
            uav.battery = max(0.0, uav.battery - 0.01 * dt)
            uav._consume_fuel(0.0, 0.0, 0.0, dt)
            return

        speed = min(uav.V_max, distance / dt)
        vx = (dx / distance) * speed
        vy = (dy / distance) * speed
        vz = (dz / distance) * speed

        uav.x += vx * dt
        uav.y += vy * dt
        uav.z += vz * dt
        uav.battery = max(0.0, uav.battery - 0.01 * dt)
        uav._consume_fuel(vx, vy, vz, dt)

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
                float(round(uav.fuel, 1)),
                float(getattr(uav, "risk_score", 0.0)),
            ])
        return rows

    def environment_payload(self):
        if self.uavs:
            cx = sum(u.x for u in self.uavs) / len(self.uavs)
            cy = sum(u.y for u in self.uavs) / len(self.uavs)
            cz = sum(u.z for u in self.uavs) / len(self.uavs)
        else:
            cx, cy, cz = self.center_uav.x, self.center_uav.y, self.center_uav.z
        lon, lat = self.geo_transformer.transform(float(cx), float(cy))
        return {
            "wind": {
                "direction_deg": round(self.wind_dir_deg, 1),
                "speed_mps": round(self.wind_speed_mps, 1),
            },
            "center_of_mass": {
                "lat": float(lat),
                "lon": float(lon),
                "alt": float(cz),
            },
        }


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
            base_clearance = 5.0
            form_radius = formation_bounding_radius(payload.formation, payload.N, 15.0)
            clearance_margin = base_clearance + form_radius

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
            packet_header = struct.pack('<3sH', b'SWM', swarm.N)
            payload = bytearray(packet_header)
            
            for i, uav in enumerate(swarm.uavs):
                uav_data = struct.pack(
                    '<Bfffffff', 
                    i, 
                    float(uav.x), float(uav.y), float(uav.z), 
                    float(math.degrees(uav.roll)), float(math.degrees(uav.pitch)), float(math.degrees(uav.yaw)), 
                    float(uav.battery)
                )
                payload.extend(uav_data)
                
            payload.extend(struct.pack('<2s', b'OK'))
            await websocket.send_bytes(bytes(payload))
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
            frame = {"rows": swarm.telemetry_rows(), **swarm.environment_payload()}
            await websocket.send_text(json.dumps(frame))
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
