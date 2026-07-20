"""UAV planlayici adaptoru — eski planning/ paketinin yerine gecer.

main.py'nin ihtiyaci olan tek yuzey: plan_uav_mission(mission_id, payload_dict,
csv_path) -> meta. Icerde d:/pathplanning'deki uav paketini (PlannerService)
kullanir:
  - LazyDEMTileProvider: istenen bbox'in eksik CSR tile'larini Copernicus
    DEM'den ANINDA insa edip SQLite store'a kalici yazar (bolge basina bir
    kez, sonraki gorevler sicak/hizli).
  - Gorev bazli no-fly zone'lar PlannerService.add_zone/remove_zone ile
    (idempotent refcount) sadece o gorev suresince maskelenir.
  - Ara noktalar (waypoints) bacak bacak planlanip tek rotada birlestirilir;
    "Cember At" (orbit) kuyrugu UAV validator'undan gecirilerek eklenir.

Ortam degiskenleri:
  UAV_ROOT     — uav paketinin kok dizini (vars: bu reponun koku — uav/
                kinematik/'in KARDESI olarak dogrudan repo kokune vendor
                edildi, bkz. CHANGELOG.md "uav motoru entegrasyonu" girdisi)
  UAV_STORE    — lazy CSR store yolu (vars: <UAV_ROOT>/uav_turkey_lazy.db)
  UAV_DEM_DIR  — Copernicus GeoTIFF klasoru (vars: <UAV_ROOT>/COP90_hh_subset_34N_43N_24E_45E)
"""
from __future__ import annotations

import math
import os
import sys
import threading
from pathlib import Path

import numpy as np
from pyproj import Transformer
from shapely.geometry import shape as shapely_shape
from shapely.ops import transform as shapely_transform, unary_union

# uav/ artik bu dosyayla AYNI dizinin (repo koku) icinde, kinematik/'in
# KARDESI olarak vendor edildigi icin kendi ebeveynimizin ebeveyni (parents[1])
# zaten dogru kok — eskiden (newest/suru_cc-proto-1.1.0/kinematik/'ten) BIR
# KAT DAHA yukari (.parent) cikmak gerekiyordu, o kat ARTIK YOK.
_PROJECT_ROOT = Path(__file__).resolve().parents[1]
UAV_ROOT = Path(os.environ.get("UAV_ROOT", _PROJECT_ROOT))
sys.path.insert(0, str(UAV_ROOT))

from uav.config import PlannerConfig                      # noqa: E402
from uav.errors import UAVError, NoPathError               # noqa: E402
from uav.offline import build_store, make_dem_terrain_fn  # noqa: E402
from uav.postprocess import ArcSeg, LineSeg, _build_fillet # noqa: E402
from uav.resident import ResidentTileProvider              # noqa: E402
from uav.precomputed_csr import PrecomputedCSRCatalog, PrecomputedCSRProvider  # noqa: E402
from uav.service import PlannerService                    # noqa: E402
from uav.store import CSRStore                            # noqa: E402
from uav.terrain import make_canonical_terrain_fn         # noqa: E402
from uav.tileprovider import SQLiteTileProvider           # noqa: E402
from uav.zones import NoFlyZone                           # noqa: E402

STORE_PATH = Path(os.environ.get("UAV_STORE", UAV_ROOT / "uav_turkey_lazy.db"))
DEM_DIR = Path(os.environ.get("UAV_DEM_DIR", UAV_ROOT / "COP90_hh_subset_34N_43N_24E_45E"))
PLANNER_PROFILE = os.environ.get("UAV_PROFILE", "turkey").strip().lower()
RESIDENT_BINARY = Path(os.environ.get("UAV_RESIDENT_BINARY", UAV_ROOT / "artifacts" / "demo_erciyes_resident.bin"))
RESIDENT_MANIFEST = Path(os.environ.get("UAV_RESIDENT_MANIFEST", UAV_ROOT / "artifacts" / "demo_erciyes_resident.manifest.json"))
RESIDENT_LOWER_BOUND = Path(os.environ.get("UAV_RESIDENT_LOWER_BOUND", UAV_ROOT / "artifacts" / "demo_erciyes_resident_c_shaped.json"))
CANONICAL_TERRAIN_BINARY = Path(os.environ.get("UAV_CANONICAL_TERRAIN_BINARY", UAV_ROOT / "artifacts" / "turkey_canonical_terrain_v1.bin"))
CANONICAL_TERRAIN_MANIFEST = Path(os.environ.get("UAV_CANONICAL_TERRAIN_MANIFEST", UAV_ROOT / "artifacts" / "turkey_canonical_terrain_v1.manifest.json"))

CFG = PlannerConfig()
_TO_METRIC = Transformer.from_crs("EPSG:4326", CFG.metric_crs, always_xy=True)
_TO_WGS84 = Transformer.from_crs(CFG.metric_crs, "EPSG:4326", always_xy=True)


class LazyDEMTileProvider:
    """SQLiteTileProvider + eksik tile'lari DEM'den aninda insa etme.

    Store origin'i SABIT (0,0) — tile indeksleri global olarak deterministik,
    ayni db farkli oturumlarda buyumeye devam edebilir.
    """

    def __init__(self, db_path: Path, cfg: PlannerConfig, dem_dir: Path):
        self.cfg = cfg
        self.db_path = db_path
        self.terrain_fn = make_dem_terrain_fn(dem_dir, cfg)
        self.store = CSRStore(db_path)
        self.store.init_schema(cfg, (0.0, 0.0))
        self._lock = threading.Lock()
        self._cached = SQLiteTileProvider(db_path, cfg.tile_cache_budget_bytes)

    def _existing_tiles(self) -> set[tuple[int, int]]:
        table = "tiles_v2" if self.store.read_meta()["format_version"] == 2 else "tiles"
        rows = self.store.conn.execute(f"SELECT tx, ty FROM {table}").fetchall()
        return {(int(tx), int(ty)) for tx, ty in rows}

    def _ensure_tiles(self, bbox):
        T = self.cfg.tile_size_m
        tx0 = int(math.floor(bbox[0] / T))
        tx1 = int(math.floor(bbox[2] / T))
        ty0 = int(math.floor(bbox[1] / T))
        ty1 = int(math.floor(bbox[3] / T))
        with self._lock:
            have = self._existing_tiles()
            for tx in range(tx0, tx1 + 1):
                for ty in range(ty0, ty1 + 1):
                    if (tx, ty) in have:
                        continue
                    core = (tx * T, ty * T, (tx + 1) * T, (ty + 1) * T)
                    print(f"[UAV] tile ({tx},{ty}) DEM'den insa ediliyor (bir kez)...")
                    # build_store tek tile'lik bbox ile cagrildiginda tam o
                    # tile'i insa edip ayni db'ye INSERT OR REPLACE eder.
                    build_store(
                        core, self.cfg, self.db_path,
                        terrain_fn=self.terrain_fn, origin_xy=(0.0, 0.0),
                        progress=lambda m: print(f"[UAV] {m}"), format_version=1,
                    )

    def get_tiles(self, bbox):
        self._ensure_tiles(bbox)
        return self._cached.get_tiles(bbox)

    def corridor_tile_coords(self, points_xy, half_width_m):
        return self._cached.corridor_tile_coords(points_xy, half_width_m)

    def get_tiles_for_corridor(self, points_xy, half_width_m):
        coords = self.corridor_tile_coords(points_xy, half_width_m)
        T = self.cfg.tile_size_m
        for tx, ty in coords:
            self._ensure_tiles((tx * T, ty * T, (tx + 1) * T, (ty + 1) * T))
        return self._cached.get_tiles_for_corridor(points_xy, half_width_m)

    def get_tiles_for_coords(self, coords, bbox):
        """PlannerService'in birlik (union) yuklemesi — bkz. service._graph_for_tiles.
        Bu delegasyon olmadan service, union setini KAYDEDIP koridor-fallback'ine
        dusuyordu: graf ile karo muhasebesi ayrisir, ust-kume yeniden kullanimi
        yanlis pozitif verebilirdi."""
        T = self.cfg.tile_size_m
        for tx, ty in coords:
            self._ensure_tiles((tx * T, ty * T, (tx + 1) * T, (ty + 1) * T))
        return self._cached.get_tiles_for_coords(coords, bbox)


_service: PlannerService | None = None


def _new_service() -> PlannerService:
    if PLANNER_PROFILE == "resident_demo":
        required = (
            STORE_PATH, RESIDENT_BINARY, RESIDENT_MANIFEST, RESIDENT_LOWER_BOUND,
            CANONICAL_TERRAIN_BINARY, CANONICAL_TERRAIN_MANIFEST,
        )
        missing = [str(path) for path in required if not path.exists()]
        if missing:
            raise FileNotFoundError("resident_demo artifact eksik: " + ", ".join(missing))
        provider = ResidentTileProvider(
            RESIDENT_BINARY, RESIDENT_MANIFEST, STORE_PATH,
            lower_bound=RESIDENT_LOWER_BOUND,
        )
        return PlannerService(
            provider,
            make_canonical_terrain_fn(CANONICAL_TERRAIN_BINARY, CANONICAL_TERRAIN_MANIFEST),
            CFG,
        )
    if PLANNER_PROFILE != "turkey":
        raise ValueError(f"desteklenmeyen UAV_PROFILE={PLANNER_PROFILE!r}; turkey veya resident_demo kullanin")
    # R2 (HIZLANDIRMA_YOL_HARITASI_v2): Turkiye resident mmap koprusu varsa
    # koridor birlestirme zstd cozmeden mmap dilimlerinden yapilir (merge
    # ~3 sn -> beklenen <1 sn). Artifact yoksa/uyumsuzsa loglu SQLite dususu —
    # SQLite yolu dogrulanmis oldugundan turkey profilinde sert hata YOK.
    tk_bin = Path(os.environ.get("UAV_TURKEY_RESIDENT_BINARY", UAV_ROOT / "artifacts" / "turkey_canonical_resident.bin"))
    tk_man = Path(os.environ.get("UAV_TURKEY_RESIDENT_MANIFEST", UAV_ROOT / "artifacts" / "turkey_canonical_resident.manifest.json"))
    tk_lb = Path(os.environ.get("UAV_TURKEY_RESIDENT_LOWER_BOUND", UAV_ROOT / "artifacts" / "turkey_canonical_resident_c_shaped.json"))
    provider = None
    if tk_bin.exists() and tk_man.exists():
        try:
            provider = ResidentTileProvider(
                tk_bin, tk_man, STORE_PATH,
                lower_bound=tk_lb if tk_lb.exists() else None,
            )
            precomputed_dir = os.environ.get("UAV_PRECOMPUTED_CSR_DIR", "").strip()
            if precomputed_dir:
                catalog = PrecomputedCSRCatalog(precomputed_dir)
                provider = PrecomputedCSRProvider(catalog, provider)
                print(f"[UAV] precomputed CSR katalog: {len(catalog.entries)} artifact")
            print(f"[UAV] graf: resident mmap koprusu ({tk_bin.name}, "
                  f"c_shaped={'sidecar' if tk_lb.exists() else 'yok'})")
        except Exception as e:
            print(f"[UAV] resident kopru acilamadi ({e}) — SQLite yoluna dusuluyor")
            provider = None
    if provider is None:
        print("[UAV] graf: SQLite + lazy DEM yolu")
        provider = LazyDEMTileProvider(STORE_PATH, CFG, DEM_DIR)
    # Canonical terrain mozaigi varsa runtime GeoTIFF/reproject maliyeti sifir
    # (S2 kabulu: canonical chunk'larla fark ~1e-10 m). Artifact yoksa eski
    # chunk'li DEM yolu — sessiz degil, loglu dusus.
    if CANONICAL_TERRAIN_BINARY.exists() and CANONICAL_TERRAIN_MANIFEST.exists():
        print(f"[UAV] terrain: canonical mozaik ({CANONICAL_TERRAIN_BINARY.name})")
        terrain_fn = make_canonical_terrain_fn(CANONICAL_TERRAIN_BINARY, CANONICAL_TERRAIN_MANIFEST)
    else:
        print("[UAV] terrain: canonical mozaik yok — runtime DEM chunk yolu kullaniliyor")
        terrain_fn = make_dem_terrain_fn(DEM_DIR, CFG)
    return PlannerService(provider, terrain_fn, CFG)


# R3 isitma durumu — /health'te raporlanir (main.py okur)
WARM_STATE = {"state": "IDLE", "tiles": 0, "seconds": None, "bbox": None}


def warm_region(lock) -> None:
    """Acilista varsayilan bolgeyi (UAV_WARM_BBOX='latmin,lonmin,latmax,lonmax';
    vars. Marmara) planlayici onbellegine yukler. Verilen kilit (main.planning_lock)
    ALTINDA kosar — gorevlerle veri yarisi yok; isitma bitene kadar gelen ilk
    gorev kilitte bekler (isitmanin kendisi görev-yolu maliyetinde, ~1-3 sn)."""
    import time as _t
    # Varsayilan: Istanbul cevresi (~12-16 karo). Buyuk bolge isitmak cazip
    # gorunse de yuklu graf buyudukce HER sorgunun H on-hesabi/dizi tahsisi
    # O(N) buyur (192 karoluk denemede gorev basina +2-3 sn) — dar tut.
    spec = os.environ.get("UAV_WARM_BBOX", "40.5,28.0,41.4,29.9")
    try:
        lat0, lon0, lat1, lon1 = (float(x) for x in spec.split(","))
    except ValueError:
        print(f"[UAV] isitma: gecersiz UAV_WARM_BBOX={spec!r} — atlandi")
        WARM_STATE.update(state="SKIPPED", bbox=spec)
        return
    WARM_STATE.update(state="WARMING", bbox=spec)
    t0 = _t.time()
    try:
        # Numba A* cekirdegini SENTETIK mini grafta derle (cache'e yazilir;
        # kod degistikce ilk cagri ~5-8 sn JIT oduyordu — o odeme artik
        # acilis isitmasinin icinde, ilk GERCEK gorevde degil).
        from uav.gridgraph import GridGraph
        from uav.search import astar as _astar
        _g = GridGraph(
            xyz=np.array([[0.0, 0.0, 1500.0], [500.0, 0.0, 1500.0]]),
            indptr=np.array([0, 1, 1], np.int64),
            indices=np.array([1], np.int64),
            weights=np.array([1.0]),
            keys=np.zeros((2, 3), np.int32),
        )
        _astar(_g, CFG, 0, 1)
        print(f"[UAV] JIT isinmasi tamam ({_t.time() - t0:.1f} sn)")
        with lock:
            svc = _service_for(None)
            x0, y0 = _TO_METRIC.transform(lon0, lat0)
            x1, y1 = _TO_METRIC.transform(lon1, lat1)
            svc.ensure_corridor(
                np.array([x0, y0, 0.0]), np.array([x1, y1, 0.0]),
                max(abs(x1 - x0), abs(y1 - y0)) / 2.0 + CFG.load_margin_m,
            )
            tiles = len(svc._corridor_tiles or ())
        WARM_STATE.update(state="READY", tiles=tiles, seconds=round(_t.time() - t0, 2))
        print(f"[UAV] isitma tamam: {tiles} karo, {WARM_STATE['seconds']} sn ({spec})")
    except Exception as e:  # isitma best-effort: hata gorev akisini etkilemez
        WARM_STATE.update(state=f"FAILED: {e}", seconds=round(_t.time() - t0, 2))
        print(f"[UAV] isitma basarisiz: {e}")


# P5 prefetch tekillestirmesi: ayni ~1 km'lik hucreye ust uste istek no-op
_PREFETCH_LAST: dict = {"key": None}


def prefetch_point(lat: float, lon: float, lock) -> None:
    """UI niyet on-yuklemesi: kullanici ucak sectiginde start cevresini isitir.
    planning_lock ALTINDA kosar (yaris yok); gercek planlama kilidi aldiginda
    prefetch zaten bitmis ya da kuyrukta — planlama ONCELIGI kilit sirasiyla
    korunur. Best-effort: hata yutulur, gorev akisi etkilenmez."""
    key = (round(lat, 2), round(lon, 2))
    if _PREFETCH_LAST["key"] == key:
        return
    _PREFETCH_LAST["key"] = key
    try:
        x, y = _TO_METRIC.transform(lon, lat)
        with lock:
            svc = _service_for(None)
            svc.ensure_corridor(
                np.array([x, y, 0.0]), np.array([x + 1_000.0, y + 1_000.0, 0.0]),
                CFG.corridor_half_width_m,
            )
    except Exception as e:
        print(f"[UAV] prefetch atlandi ({e})")


def _service_for(bbox) -> PlannerService:
    """Koridor/LRU provider tile'lari ayri tuttugu icin uzak gorevde servis yenilenmez."""
    global _service
    if _service is None:
        _service = _new_service()
        return _service
    return _service


def _to_metric_point(p: dict) -> tuple[float, float, float]:
    x, y = _TO_METRIC.transform(float(p["lon"]), float(p["lat"]))
    if not (math.isfinite(x) and math.isfinite(y)):
        raise ValueError(f"Koordinat donusumu gecersiz: lat={p['lat']}, lon={p['lon']}")
    return x, y, float(p["alt"])


def _clamp_alt(svc: PlannerService, x: float, y: float, requested: float, label: str,
               is_via: bool = False) -> float:
    ground = float(svc.terrain.sample(np.array([x]), np.array([y]))[0])
    if not math.isfinite(ground):
        raise ValueError(f"{label}: zemin yuksekligi okunamadi (DEM kapsami disi?)")
    min_alt = ground + CFG.vertical_clearance_m + 5.0
    alt = max(float(requested), min_alt)
    if is_via:
        # Ara nokta: en yakin guvenli grid katmanina yukselt — aksi halde
        # (frontend alt=0 gonderir) rota her ara noktada seyir katmanindan
        # yere inip tekrar tirmanir (yo-yo). Start/goal'de dokunulmaz
        # (kalkis/inis noktasi gercekten alcak olabilir).
        for layer in CFG.alt_layers_m:
            if layer >= min_alt:
                alt = max(alt, layer)
                break
    alt = min(alt, CFG.ceiling_m - 1.0)
    if alt < min_alt:
        raise ValueError(f"{label}: guvenli irtifa araligi bos (zemin={ground:.0f}m, tavan={CFG.ceiling_m:.0f}m)")
    return alt


def _zones_from_geojson(features: list[dict], form_radius_m: float) -> list[NoFlyZone]:
    """Frontend'in restricted_areas GeoJSON feature'larini metrik NoFlyZone'lara
    cevirir. Formasyon yaricapi YATAY tampon olarak polygona eklenir (UAV'nin
    kendi horizontal_buffer'i zone maskeleme sirasinda ayrica uygulanir)."""
    zones = []
    for i, feat in enumerate(features or []):
        geom = (feat or {}).get("geometry")
        if not geom:
            continue
        g = shapely_shape(geom)
        g_metric = shapely_transform(_TO_METRIC.transform, g)
        if form_radius_m > 0:
            g_metric = g_metric.buffer(form_radius_m)
        name = (feat or {}).get("properties", {}).get("name") or f"zone-{i}"
        zones.append(NoFlyZone(zone_id=f"mission-{name}-{i}", polygon_xy=g_metric,
                               zmin=-np.inf, zmax=np.inf))
    return zones


def _route_to_polyline(route_segs: list[dict]) -> np.ndarray:
    """svc.plan()'in line/arc segment dict'lerini metrik [x,y,z] polyline'a
    cevirir (yaylar ~20m adimla orneklenir — SwarmEngine nokta takip eder)."""
    pts: list[np.ndarray] = []

    def push(arr):
        for p in np.atleast_2d(arr):
            if not pts or np.linalg.norm(p - pts[-1]) > 1e-6:
                pts.append(np.asarray(p, np.float64))

    for s in route_segs:
        if s["type"] == "line":
            seg = LineSeg(np.asarray(s["from"], np.float64), np.asarray(s["to"], np.float64))
            push(seg.p0)
            push(seg.p1)
        else:
            arc = ArcSeg(
                center_xy=np.asarray(s["center"], np.float64),
                radius=float(s["radius"]), a0=float(s["start_angle"]),
                a1=float(s["end_angle"]), z=float(s["z"]),
            )
            push(arc.sample())
    return np.asarray(pts)


def _circle_points(cx, cy, radius_m, start_x, start_y, z, sides=36):
    start_theta = math.atan2(start_y - cy, start_x - cx)
    return [
        [cx + radius_m * math.cos(start_theta + 2 * math.pi * i / sides),
         cy + radius_m * math.sin(start_theta + 2 * math.pi * i / sides),
         z]
        for i in range(sides)
    ]


def _soften_waypoint_junctions(points: np.ndarray, junction_indices: list[int], svc: PlannerService):
    """Bacak-bacak planlanan rota icin waypoint kavsaklarini fiziksel fillet ile uzlastir."""
    out = np.asarray(points, np.float64)
    angles = []
    shift = 0
    for original in junction_indices:
        i = original + shift
        if i <= 0 or i >= len(out) - 1:
            continue
        prev, corner, nxt = out[i - 1], out[i], out[i + 1]
        u, w = corner[:2] - prev[:2], nxt[:2] - corner[:2]
        nu, nw = np.linalg.norm(u), np.linalg.norm(w)
        if nu < 1e-6 or nw < 1e-6:
            continue
        angle = math.degrees(math.acos(float(np.clip(np.dot(u, w) / (nu * nw), -1.0, 1.0))))
        angles.append(angle)
        arc = None
        for radius in (CFG.r_min_m, CFG.r_min_at_vmin_m):
            candidate = _build_fillet(prev, corner, nxt, radius)
            if candidate is not None and svc.validator.sampled_points_ok(candidate.sample(), svc.zones.active_zones):
                arc = candidate
                break
        if arc is None:
            continue  # dikey/semantik olarak sert waypoint: mevcut guvenli bacaklari koru
        sampled = arc.sample()
        out = np.vstack((out[:i], sampled, out[i + 1:]))
        shift += len(sampled) - 1
    return out, angles


def plan_uav_mission(mission_id: str, request: dict, csv_path: str) -> dict:
    """request: {start, goal, waypoints:[...], restricted_features:[...],
    orbit_center, orbit_radius_m, formation_radius_m} — start/goal/waypoint'ler
    {lat, lon, alt} dict'leri. CSV'yi yazar, meta dondurur.

    Donus meta: dst_crs, waypoints, raw_waypoints, via_points,
    orbit_loop_start_idx, restricted_geometry (shapely, metrik CRS),
    latlon_rows ([{latitude, longitude, altitude_msl}]), store.
    """
    leg_points = [request["start"], *(request.get("waypoints") or []), request["goal"]]
    metric_pts = [_to_metric_point(p) for p in leg_points]
    orbit_center = request.get("orbit_center")
    if orbit_center is not None:
        metric_pts.append(_to_metric_point(orbit_center))

    xs = [p[0] for p in metric_pts]
    ys = [p[1] for p in metric_pts]
    m = CFG.load_margin_m
    bbox = (min(xs) - m, min(ys) - m, max(xs) + m, max(ys) + m)
    svc = _service_for(bbox)
    svc.ensure_corridor(metric_pts[0], metric_pts[-1], CFG.corridor_half_width_m)

    # Gorev bazli no-fly zone'lari ekle (finally'de kaldirilir — refcount idempotent)
    zones = _zones_from_geojson(
        request.get("restricted_features") or [],
        float(request.get("formation_radius_m") or 0.0),
    )
    added_ids = []
    try:
        for z in zones:
            svc.add_zone(z)
            added_ids.append(z.zone_id)

        # Endpoint irtifalarini guvenli aralige oturt (frontend alt=0 gonderir)
        coords = []
        last_i = len(leg_points) - 1
        for i, (p, (x, y, alt_req)) in enumerate(zip(leg_points, metric_pts[: len(leg_points)])):
            alt = _clamp_alt(svc, x, y, alt_req, f"({p['lat']:.4f},{p['lon']:.4f})",
                             is_via=(0 < i < last_i))
            coords.append((x, y, alt))

        # "Cember At": cemberin ALTINDAKI araziye gore guvenli orbit irtifasini
        # onceden hesapla ve goal'u (cemberin kenar/yaklasim noktasi) o irtifaya
        # cek — aksi halde cember goal'un alcak (inis) irtifasinda kurulup
        # engebeli arazide "point unsafe" ile reddediliyordu.
        if orbit_center is not None:
            ocx, ocy, _ = metric_pts[len(leg_points)]
            gx, gy, galt = coords[-1]
            probe = np.asarray(
                _circle_points(ocx, ocy, float(request["orbit_radius_m"]), gx, gy, 0.0),
                np.float64,
            )
            ground_max = float(np.max(svc.terrain.sample(probe[:, 0], probe[:, 1])))
            z_orbit = min(max(galt, ground_max + CFG.vertical_clearance_m + 5.0),
                          CFG.ceiling_m - 1.0)
            coords[-1] = (gx, gy, z_orbit)

        # Bacak bacak planla, tek polyline'da birlestir
        smoothed: list[np.ndarray] = []
        junction_indices: list[int] = []
        raw_count = 0
        for i in range(len(coords) - 1):
            r = svc.plan(coords[i], coords[i + 1], mission_id=f"{mission_id}-leg{i}")
            print(f"[UAV-FAZ] {mission_id}-leg{i}: timings={r['stats'].get('timings')} "
                  f"load={r['stats'].get('load_breakdown')}", flush=True)
            if r["state"] != "READY":
                raise NoPathError(f"bacak {i + 1}/{len(coords) - 1}: {r['error_details']}")
            leg = _route_to_polyline(r["route"])
            raw_count += r["stats"]["n_segments"]
            if i > 0:
                junction_indices.append(len(smoothed) - 1)
            smoothed.extend(leg if i == 0 else leg[1:])

        smoothed_arr, junction_angles = _soften_waypoint_junctions(
            np.asarray(smoothed, np.float64), junction_indices, svc
        )
        smoothed = list(smoothed_arr)

        # "Cember At": goal'e varistan sonra sonsuz dairesel kuyruk
        orbit_loop_start_idx = None
        if orbit_center is not None:
            ocx, ocy, oc_alt_req = metric_pts[len(leg_points)]
            last = smoothed[-1]
            circle = _circle_points(
                ocx, ocy, float(request["orbit_radius_m"]), last[0], last[1], float(last[2])
            )
            closed = np.asarray(circle + [circle[0]], np.float64)
            ok, why = svc.validator.path_ok(closed, svc.zones.active_zones)
            if not ok:
                raise NoPathError(f"cember bu yaricap/irtifada guvenli degil: {why}")
            orbit_loop_start_idx = len(smoothed)
            smoothed.extend(np.asarray(circle, np.float64))
    finally:
        for zid in added_ids:
            svc.remove_zone(zid)

    arr = np.asarray(smoothed, np.float64)

    # CSV (SwarmEngine x,y,z okur — pandas'a gerek yok, ama format ayni)
    out = Path(csv_path).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "w", encoding="utf-8", newline="") as f:
        f.write("x,y,z\n")
        for x, y, z in arr:
            f.write(f"{x:.3f},{y:.3f},{z:.3f}\n")

    lons, lats = _TO_WGS84.transform(arr[:, 0], arr[:, 1])
    latlon_rows = [
        {"latitude": float(la), "longitude": float(lo), "altitude_msl": float(z)}
        for la, lo, z in zip(lats, lons, arr[:, 2])
    ]

    restricted_geometry = None
    if zones:
        restricted_geometry = unary_union([z.polygon for z in zones])

    return {
        "dst_crs": CFG.metric_crs,
        "waypoints": int(len(arr)),
        "raw_waypoints": int(raw_count),
        "via_points": len(request.get("waypoints") or []),
        "waypoint_junction_angles_deg": [round(float(a), 3) for a in junction_angles],
        "orbit_loop_start_idx": orbit_loop_start_idx,
        "restricted_geometry": restricted_geometry,
        "latlon_rows": latlon_rows,
        "store": str(STORE_PATH),
        "planner_profile": PLANNER_PROFILE,
    }


__all__ = ["plan_uav_mission", "UAVError", "NoPathError", "STORE_PATH", "DEM_DIR", "CFG", "PLANNER_PROFILE"]
