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
  UAV_ROOT         — uav paketinin kok dizini (vars: bu reponun koku — uav/
                    kinematik/'in KARDESI olarak dogrudan repo kokune vendor
                    edildi; upstream'deki (suru_cc-proto-1.1.0/kinematik/)
                    bir kat daha derin ic ice yerlesimin AKSINE, burada
                    _PROJECT_ROOT = parents[1] zaten dogru kok — ekstra
                    .parent YOK).
  UAV_STORE        — lazy CSR store yolu (vars: <UAV_ROOT>/uav_turkey_lazy.db)
  UAV_DEM_DIR      — Copernicus GeoTIFF klasoru (vars: <UAV_ROOT>/COP90_hh_subset_34N_43N_24E_45E)
  UAV_PROFILE      — "global" (vars.), "turkey" (eski tek-bolge geri donusu),
                    "resident_demo", ya da HERHANGI bir bolge
                    id'si. "turkey" disindaki bir profil icin CRS, UAV_REGION_BBOX'tan
                    turetilir; prebuild edilmis artifact'lar varsa
                    <UAV_ARTIFACT_DIR>/<UAV_PROFILE>/ altindan otomatik yuklenir, yoksa
                    (hata VERMEDEN) SQLite + lazy-DEM yoluna dusulur — bkz.
                    scripts/prebuild_area.py.
  UAV_REGION_BBOX  — "west,south,east,north" (WGS84) — yalniz UAV_PROFILE
                    "turkey"/"resident_demo" disindaysa gerekli; bolgeye ozel
                    dusuk-distorsiyonlu CRS bunlardan turetilir (bkz.
                    uav.config.PlannerConfig.for_bbox_wgs84).
"""
from __future__ import annotations

import math
import os
import sys
import threading
import hashlib
import json
from collections import OrderedDict
from pathlib import Path

import numpy as np
from pyproj import Transformer
from shapely.geometry import MultiPolygon
from shapely.geometry import shape as shapely_shape
from shapely.ops import transform as shapely_transform, unary_union

_PROJECT_ROOT = Path(__file__).resolve().parents[1]
# NOTE: this UAV_ROOT/sys.path.insert pair is DELIBERATELY still a raw
# os.environ.get() call, not routed through config.py, and must stay the
# very first thing this module does after its stdlib/numpy/pyproj/shapely
# imports. It is what puts Code/backend (where config.py lives) on
# sys.path in the first place when this module is the first thing imported
# in a freshly spawned planning-pool worker process (see
# worker_lifecycle.py's own comment on this same hazard) — importing
# config.py any earlier than this line would ModuleNotFoundError in that
# context. Every OTHER env-var default below this point is safe to source
# from config.py, because by then this sys.path.insert has already run.
UAV_ROOT = Path(os.environ.get("UAV_ROOT", _PROJECT_ROOT))
sys.path.insert(0, str(UAV_ROOT))

from uav.config import PlannerConfig                      # noqa: E402
from uav.errors import UAVError, NoPathError               # noqa: E402
from uav.offline import build_store, make_dem_terrain_fn  # noqa: E402
from uav.postprocess import ArcSeg, LineSeg, _ARC_SAMPLE_M # noqa: E402
from uav.resident import ResidentTileProvider              # noqa: E402
from uav.precomputed_csr import PrecomputedCSRCatalog, PrecomputedCSRProvider  # noqa: E402
from uav.service import PlannerService                    # noqa: E402
from uav.store import CSRStore                            # noqa: E402
from uav.terrain import clear_terrain_caches, make_canonical_terrain_fn  # noqa: E402
from uav.tileprovider import SQLiteTileProvider           # noqa: E402
from uav.zones import NoFlyZone                           # noqa: E402
from formation import line as line_formation              # noqa: E402
from config import get_backend_config                      # noqa: E402 - safe here, see note above
from console_logging import console_event_line, emit_console_line, log_event  # noqa: E402

_CONFIG = get_backend_config()
UAV_PATHS = _CONFIG.uav_paths

STORE_PATH = Path(UAV_PATHS.store_path)
DEM_DIR = Path(UAV_PATHS.dem_dir)
PLANNER_PROFILE = UAV_PATHS.profile
RESIDENT_BINARY = Path(UAV_PATHS.resident_binary)
RESIDENT_MANIFEST = Path(UAV_PATHS.resident_manifest)
RESIDENT_LOWER_BOUND = Path(UAV_PATHS.resident_lower_bound)
CANONICAL_TERRAIN_BINARY = Path(UAV_PATHS.canonical_terrain_binary)
CANONICAL_TERRAIN_MANIFEST = Path(UAV_PATHS.canonical_terrain_manifest)

# "turkey"/"resident_demo" disinda bir profil icin CRS UAV_REGION_BBOX'tan
# turetilir (bkz. _resolve_cfg_and_transformers, _new_service icinde cagrilir —
# ilk servis olusana kadar CFG/_TO_METRIC/_TO_WGS84 Turkiye varsayilanidir).
CFG = PlannerConfig()
_TO_METRIC = Transformer.from_crs("EPSG:4326", CFG.metric_crs, always_xy=True)
_TO_WGS84 = Transformer.from_crs(CFG.metric_crs, "EPSG:4326", always_xy=True)
_cfg_resolved = False


def _resolve_cfg_and_transformers() -> None:
    """PLANNER_PROFILE 'turkey'/'resident_demo' disindaysa (rastgele bolge
    id'si), UAV_REGION_BBOX='west,south,east,north' ortam degiskeninden bolgeye
    ozel dusuk-distorsiyonlu bir CRS turetir ve CFG/_TO_METRIC/_TO_WGS84'u buna
    gore gunceller. Aksi halde davranis degismez (Turkiye varsayilani korunur —
    mevcut Turkiye dagitimini ETKILEMEZ). Bir kez calisir (ilk _new_service)."""
    global CFG, _TO_METRIC, _TO_WGS84, _cfg_resolved
    if _cfg_resolved or PLANNER_PROFILE in ("turkey", "resident_demo"):
        _cfg_resolved = True
        return
    bbox_spec = UAV_PATHS.region_bbox
    if not bbox_spec:
        raise ValueError(
            f"UAV_PROFILE={PLANNER_PROFILE!r} icin UAV_REGION_BBOX='west,south,east,north' "
            "ortam degiskeni gerekli (WGS84)"
        )
    west, south, east, north = (float(v) for v in bbox_spec.split(","))
    CFG = PlannerConfig.for_bbox_wgs84(west, south, east, north)
    _TO_METRIC = Transformer.from_crs("EPSG:4326", CFG.metric_crs, always_xy=True)
    _TO_WGS84 = Transformer.from_crs(CFG.metric_crs, "EPSG:4326", always_xy=True)
    _cfg_resolved = True


def _region_artifact_dir() -> Path:
    return Path(UAV_PATHS.artifact_dir) / PLANNER_PROFILE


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
        self._cached = SQLiteTileProvider(
            db_path,
            cfg.tile_cache_budget_bytes,
            cfg.graph_cache_budget_bytes,
        )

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
                    log_event(
                        "INFO",
                        "routing",
                        "tile_build.started",
                        "A missing routing tile is being built from the DEM.",
                        tile_x=tx,
                        tile_y=ty,
                        database_path=self.db_path,
                        bounds_metric=core,
                    )
                    # build_store tek tile'lik bbox ile cagrildiginda tam o
                    # tile'i insa edip ayni db'ye INSERT OR REPLACE eder.
                    build_store(
                        core, self.cfg, self.db_path,
                        terrain_fn=self.terrain_fn, origin_xy=(0.0, 0.0),
                        progress=lambda progress_message: log_event(
                            "INFO",
                            "routing",
                            "tile_build.progress",
                            "Routing tile build progress was reported.",
                            progress=progress_message,
                            database_path=self.db_path,
                        ),
                        format_version=1,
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

    def close(self) -> None:
        self._cached.close()
        self.store.close()


_service: PlannerService | None = None


def _new_service() -> PlannerService:
    _resolve_cfg_and_transformers()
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
        return _new_generic_region_service()
    # R2 (HIZLANDIRMA_YOL_HARITASI_v2): Turkiye resident mmap koprusu varsa
    # koridor birlestirme zstd cozmeden mmap dilimlerinden yapilir (merge
    # ~3 sn -> beklenen <1 sn). Artifact yoksa/uyumsuzsa loglu SQLite dususu —
    # SQLite yolu dogrulanmis oldugundan turkey profilinde sert hata YOK.
    tk_bin = Path(UAV_PATHS.turkey_resident_binary)
    tk_man = Path(UAV_PATHS.turkey_resident_manifest)
    tk_lb = Path(UAV_PATHS.turkey_resident_lower_bound)
    provider = None
    if tk_bin.exists() and tk_man.exists():
        try:
            provider = ResidentTileProvider(
                tk_bin, tk_man, STORE_PATH,
                lower_bound=tk_lb if tk_lb.exists() else None,
            )
            # disk-ALT landmark tablosu (v4 Bolum 5) — varsa yuklenir (mmap;
            # RAM'e pinlenmez), yoksa sessizce ALT'siz devam (loglu).
            from uav.alt_disk import alt_paths
            alt_tab, alt_man = alt_paths(
                UAV_ROOT / "artifacts" / "turkey_alt_landmarks.npy",
                UAV_ROOT / "artifacts" / "turkey_alt_landmarks.manifest.json",
            )
            if alt_tab.exists() and alt_man.exists():
                from uav.alt_disk import DiskALT
                try:
                    provider.disk_alt = DiskALT(alt_tab, alt_man)
                    log_event(
                        "INFO",
                        "routing",
                        "alt_landmarks.loaded",
                        "Disk-backed ALT landmarks were memory-mapped.",
                        planner_profile=PLANNER_PROFILE,
                        landmark_count=provider.disk_alt.manifest["n_landmarks"],
                        landmark_table=alt_tab,
                    )
                except Exception as error:
                    log_event(
                        "WARNING",
                        "routing",
                        "alt_landmarks.load_failed",
                        "Disk-backed ALT landmarks could not be loaded; routing continues without ALT acceleration.",
                        planner_profile=PLANNER_PROFILE,
                        landmark_table=alt_tab,
                        error=error,
                    )
            else:
                log_event(
                    "WARNING",
                    "routing",
                    "alt_landmarks.unavailable",
                    "No disk-backed ALT landmark table is available; routing continues without ALT acceleration.",
                    planner_profile=PLANNER_PROFILE,
                    landmark_table=alt_tab,
                )
            precomputed_dir = UAV_PATHS.precomputed_csr_dir
            if precomputed_dir:
                catalog = PrecomputedCSRCatalog(
                    precomputed_dir, max_open_artifacts=UAV_PATHS.precomputed_csr_max_open_artifacts,
                )
                provider = PrecomputedCSRProvider(catalog, provider)
                log_event(
                    "INFO",
                    "routing",
                    "precomputed_csr.loaded",
                    "The precomputed CSR artifact catalog was loaded.",
                    planner_profile=PLANNER_PROFILE,
                    artifact_directory=precomputed_dir,
                    artifact_count=len(catalog.entries),
                )
            log_event(
                "INFO",
                "routing",
                "graph_source.selected",
                "The resident memory-mapped graph source was selected.",
                planner_profile=PLANNER_PROFILE,
                graph_source=tk_bin,
                lower_bound_source="sidecar" if tk_lb.exists() else "unavailable",
            )
        except Exception as error:
            log_event(
                "WARNING",
                "routing",
                "resident_graph.fallback",
                "The resident graph could not be opened; routing is falling back to SQLite.",
                planner_profile=PLANNER_PROFILE,
                graph_source=tk_bin,
                fallback_database=STORE_PATH,
                error=error,
            )
            provider = None
    if provider is None:
        log_event(
            "INFO",
            "routing",
            "graph_source.selected",
            "The SQLite graph with lazy DEM tile construction was selected.",
            planner_profile=PLANNER_PROFILE,
            database_path=STORE_PATH,
            dem_directory=DEM_DIR,
        )
        provider = LazyDEMTileProvider(STORE_PATH, CFG, DEM_DIR)
    # Canonical terrain mozaigi varsa runtime GeoTIFF/reproject maliyeti sifir
    # (S2 kabulu: canonical chunk'larla fark ~1e-10 m). Artifact yoksa eski
    # chunk'li DEM yolu — sessiz degil, loglu dusus.
    if CANONICAL_TERRAIN_BINARY.exists() and CANONICAL_TERRAIN_MANIFEST.exists():
        log_event(
            "INFO",
            "routing",
            "terrain_source.selected",
            "The canonical terrain mosaic was selected.",
            planner_profile=PLANNER_PROFILE,
            terrain_binary=CANONICAL_TERRAIN_BINARY,
            terrain_manifest=CANONICAL_TERRAIN_MANIFEST,
        )
        terrain_fn = make_canonical_terrain_fn(CANONICAL_TERRAIN_BINARY, CANONICAL_TERRAIN_MANIFEST)
    else:
        log_event(
            "WARNING",
            "routing",
            "terrain_source.fallback",
            "The canonical terrain mosaic is unavailable; runtime DEM chunks will be used.",
            planner_profile=PLANNER_PROFILE,
            dem_directory=DEM_DIR,
        )
        terrain_fn = make_dem_terrain_fn(DEM_DIR, CFG)
    return PlannerService(provider, terrain_fn, CFG)


def _new_generic_region_service() -> PlannerService:
    """UAV_PROFILE 'turkey'/'resident_demo' disinda HERHANGI bir bolge id'si
    oldugunda kullanilir (bkz. scripts/prebuild_area.py). Sozlesme sabit bir
    dizin duzeni: artifacts/<UAV_PROFILE>/{resident.bin, resident.manifest.json,
    resident_c_shaped.json, canonical_terrain.bin, canonical_terrain.manifest.json,
    alt_landmarks.npy, alt_landmarks.manifest.json}. Hicbiri yoksa (bolge henuz
    prebuild edilmemis) hata VERMEZ — LazyDEMTileProvider ile SQLite+lazy-DEM
    yoluna duser (UAV_DEM_DIR'den bolgeye ozel Copernicus tile'lari beklenir,
    bkz. scripts/fetch_copernicus_dem.py); boylece "operasyon bolgesi belirle,
    prebuild olmadan da calissin" garantisi korunur."""
    region_dir = _region_artifact_dir()
    resident_bin = region_dir / "resident.bin"
    resident_man = region_dir / "resident.manifest.json"
    resident_lb = region_dir / "resident_c_shaped.json"
    terrain_bin = region_dir / "canonical_terrain.bin"
    terrain_man = region_dir / "canonical_terrain.manifest.json"
    alt_tab = region_dir / "alt_landmarks.npy"
    alt_man = region_dir / "alt_landmarks.manifest.json"

    provider = None
    if resident_bin.exists() and resident_man.exists():
        try:
            provider = ResidentTileProvider(
                resident_bin, resident_man, STORE_PATH,
                lower_bound=resident_lb if resident_lb.exists() else None,
            )
            if alt_tab.exists() and alt_man.exists():
                from uav.alt_disk import DiskALT
                try:
                    provider.disk_alt = DiskALT(alt_tab, alt_man)
                    log_event(
                        "INFO",
                        "routing",
                        "alt_landmarks.loaded",
                        "Disk-backed ALT landmarks were memory-mapped.",
                        planner_profile=PLANNER_PROFILE,
                        landmark_count=provider.disk_alt.manifest["n_landmarks"],
                        landmark_table=alt_tab,
                    )
                except Exception as error:
                    log_event(
                        "WARNING",
                        "routing",
                        "alt_landmarks.load_failed",
                        "Disk-backed ALT landmarks could not be loaded; routing continues without ALT acceleration.",
                        planner_profile=PLANNER_PROFILE,
                        landmark_table=alt_tab,
                        error=error,
                    )
            log_event(
                "INFO",
                "routing",
                "graph_source.selected",
                "The resident memory-mapped graph source was selected.",
                planner_profile=PLANNER_PROFILE,
                graph_source=resident_bin,
                lower_bound_source=resident_lb if resident_lb.exists() else None,
            )
        except Exception as error:
            log_event(
                "WARNING",
                "routing",
                "resident_graph.fallback",
                "The resident graph could not be opened; routing is falling back to SQLite with lazy DEM loading.",
                planner_profile=PLANNER_PROFILE,
                graph_source=resident_bin,
                fallback_database=STORE_PATH,
                error=error,
            )
            provider = None
    if provider is None:
        log_event(
            "INFO",
            "routing",
            "graph_source.selected",
            "No prebuilt resident graph is available; SQLite with lazy DEM tile construction was selected.",
            planner_profile=PLANNER_PROFILE,
            database_path=STORE_PATH,
            dem_directory=DEM_DIR,
        )
        provider = LazyDEMTileProvider(STORE_PATH, CFG, DEM_DIR)

    if terrain_bin.exists() and terrain_man.exists():
        log_event(
            "INFO",
            "routing",
            "terrain_source.selected",
            "The canonical terrain mosaic was selected.",
            planner_profile=PLANNER_PROFILE,
            terrain_binary=terrain_bin,
            terrain_manifest=terrain_man,
        )
        terrain_fn = make_canonical_terrain_fn(terrain_bin, terrain_man)
    else:
        log_event(
            "WARNING",
            "routing",
            "terrain_source.fallback",
            "The canonical terrain mosaic is unavailable; runtime DEM chunks will be used.",
            planner_profile=PLANNER_PROFILE,
            dem_directory=DEM_DIR,
        )
        terrain_fn = make_dem_terrain_fn(DEM_DIR, CFG)
    return PlannerService(provider, terrain_fn, CFG)


# R3 isitma durumu — /health'te raporlanir (main.py okur)
WARM_STATE = {"state": "IDLE", "tiles": 0, "seconds": None, "bbox": None}

# Ayni rota/NFZ/formasyon istegi tekrarlandiginda A* + smoothing'i atla.
# Rota dizileri buyuk olabildigi icin LRU hem adet hem bellek butcesiyle
# sinirlanir; cache yalniz process omru boyunca gecerlidir.
_ROUTE_CACHE: OrderedDict[str, dict] = OrderedDict()
_ROUTE_CACHE_BYTES = 0
_ROUTE_CACHE_MAX_BYTES = UAV_PATHS.route_cache_max_bytes
_ROUTE_CACHE_MAX_ITEMS = UAV_PATHS.route_cache_max_items


def _route_cache_key(request: dict) -> str:
    canonical = json.dumps(
        {"profile": PLANNER_PROFILE, "metric_crs": CFG.metric_crs, "request": request},
        sort_keys=True, separators=(",", ":"), ensure_ascii=True,
    )
    return hashlib.blake2b(canonical.encode("utf-8"), digest_size=16).hexdigest()


def _write_route_csv(csv_path: str, arr: np.ndarray) -> None:
    out = Path(csv_path).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "w", encoding="utf-8", newline="") as f:
        f.write("x,y,z\n")
        for x, y, z in arr:
            f.write(f"{x:.3f},{y:.3f},{z:.3f}\n")


def _route_cache_put(key: str, arr: np.ndarray, meta: dict) -> None:
    global _ROUTE_CACHE_BYTES
    stored = np.ascontiguousarray(arr, dtype=np.float64).copy()
    entry = {"arr": stored, "meta": dict(meta), "bytes": int(stored.nbytes)}
    old = _ROUTE_CACHE.pop(key, None)
    if old is not None:
        _ROUTE_CACHE_BYTES -= old["bytes"]
    _ROUTE_CACHE[key] = entry
    _ROUTE_CACHE_BYTES += entry["bytes"]
    while _ROUTE_CACHE and (
        len(_ROUTE_CACHE) > _ROUTE_CACHE_MAX_ITEMS or _ROUTE_CACHE_BYTES > _ROUTE_CACHE_MAX_BYTES
    ):
        _, evicted = _ROUTE_CACHE.popitem(last=False)
        _ROUTE_CACHE_BYTES -= evicted["bytes"]


def _route_cache_get(key: str):
    entry = _ROUTE_CACHE.get(key)
    if entry is not None:
        _ROUTE_CACHE.move_to_end(key)
    return entry


def warm_region(lock) -> None:
    """Acilista varsayilan bolgeyi (UAV_WARM_BBOX='latmin,lonmin,latmax,lonmax';
    vars. Marmara) planlayici onbellegine yukler. Kilit, ayni surecte calisan
    baska bir isin servis durumunu eszamanli degistirmesini engeller."""
    import time as _t
    # Varsayilan: Istanbul cevresi (~12-16 karo). Buyuk bolge isitmak cazip
    # gorunse de yuklu graf buyudukce HER sorgunun H on-hesabi/dizi tahsisi
    # O(N) buyur (192 karoluk denemede gorev basina +2-3 sn) — dar tut.
    spec = UAV_PATHS.warm_bbox
    try:
        lat0, lon0, lat1, lon1 = (float(x) for x in spec.split(","))
    except ValueError:
        log_event(
            "WARNING",
            "routing",
            "warmup.skipped",
            "Planner warmup was skipped because the configured bounding box is invalid.",
            configured_bbox=spec,
            expected_format="lat_min,lon_min,lat_max,lon_max",
        )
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
        log_event(
            "INFO",
            "routing",
            "warmup.jit_ready",
            "The planner JIT search kernel was compiled.",
            elapsed_seconds=round(_t.time() - t0, 3),
            planner_profile=PLANNER_PROFILE,
        )
        with lock:
            svc = _service_for(None)
            x0, y0 = _TO_METRIC.transform(lon0, lat0)
            x1, y1 = _TO_METRIC.transform(lon1, lat1)
            svc.ensure_corridor(
                np.array([x0, y0, 0.0]), np.array([x1, y1, 0.0]),
                max(abs(x1 - x0), abs(y1 - y0)) / 2.0 + CFG.load_margin_m,
            )
            tiles = len(svc._corridor_tiles or ())
            # Yukaridaki sentetik GridGraph yalniz merged A*'yi derler.
            # Canli backend tile-native kullandiginda ilk GERCEK gorevin
            # 5-10 sn Numba bedeli odememesi icin resident cekirdegi de
            # burada derle. `plan()` cagrisi bazi DEM/koridorlarda widening
            # zincirine girebildigi icin kullanilmaz; tek tile'da 1-expansion
            # butceli cekirdek cagrisi rota aramadan JIT'i tetikler.
            if svc.search_mode == "tile_native":
                from uav.resident import tile_native_search_compiled
                tile_lookup = getattr(svc.provider, "_tile", None)
                for tx, ty in sorted(svc._corridor_tiles or ()):
                    if tile_lookup is None:
                        break  # SQLite fallback'te tile-native resident cekirdek yok
                    tile = tile_lookup((tx, ty))
                    if tile is None or len(tile["keys"]) == 0:
                        continue
                    try:
                        tile_native_search_compiled(
                            svc.provider, CFG, [(tx, ty)],
                            (tx, ty, 0), (tx, ty, len(tile["keys"]) - 1),
                            max_expanded=1,
                        )
                    except RuntimeError:
                        # Butce asimi/hedefe ulasamama beklenen sonuc: cekirdek
                        # calisti ve JIT cache hazirlandi.
                        pass
                    break
            WARM_STATE.update(state="READY", tiles=tiles, seconds=round(_t.time() - t0, 2))
        log_event(
            "INFO",
            "routing",
            "warmup.completed",
            "Planner warmup completed.",
            planner_profile=PLANNER_PROFILE,
            warmed_tile_count=tiles,
            elapsed_seconds=WARM_STATE["seconds"],
            configured_bbox=spec,
        )
    except Exception as error:  # isitma best-effort: hata gorev akisini etkilemez
        WARM_STATE.update(state=f"FAILED: {error}", seconds=round(_t.time() - t0, 2))
        log_event(
            "WARNING",
            "routing",
            "warmup.failed",
            "Planner warmup failed; mission planning remains available on the cold path.",
            planner_profile=PLANNER_PROFILE,
            configured_bbox=spec,
            elapsed_seconds=WARM_STATE["seconds"],
            error=error,
        )


# P5 prefetch tekillestirmesi: ayni ~1 km'lik hucreye ust uste istek no-op
_PREFETCH_LAST: dict = {"key": None}
_ZONE_PREFETCH_LAST: dict = {"key": None}
# Consolidated: this and _ROUTE_PREFETCH_MAX_AREA_M2 below were the same
# literal (2,500,000,000 m^2) — same concept ("arka plan icin ust butce"),
# same value, same file — now both reference config.py's single
# UavPathsConfig.prefetch_max_area_m2 field.
_ZONE_PREFETCH_MAX_AREA_M2 = UAV_PATHS.prefetch_max_area_m2  # 2,500 km2: arka plan icin ust butce
_ROUTE_PREFETCH_LAST: dict = {"key": None}
_ROUTE_PREFETCH_MAX_AREA_M2 = UAV_PATHS.prefetch_max_area_m2  # 2,500 km2: arka plan icin ust butce


def prefetch_point(lat: float, lon: float, lock) -> None:
    """UI niyet on-yuklemesi: kullanici ucak sectiginde start cevresini isitir.
    Planlayici process pool'unda best-effort kosar; hata mission akisini
    etkilemez."""
    key = (round(lat, 2), round(lon, 2))
    if _PREFETCH_LAST["key"] == key:
        return
    _PREFETCH_LAST["key"] = key
    try:
        with lock:
            svc = _service_for(None)  # CFG/_TO_METRIC bolgeye gore burada cozulur
            x, y = _TO_METRIC.transform(lon, lat)
            svc.ensure_corridor(
                np.array([x, y, 0.0]), np.array([x + 1_000.0, y + 1_000.0, 0.0]),
                CFG.corridor_half_width_m,
            )
    except Exception as error:
        log_event(
            "WARNING",
            "routing",
            "point_prefetch.failed",
            "Point prefetch failed; normal mission planning will load the required data.",
            latitude=lat,
            longitude=lon,
            error=error,
        )


def prefetch_restricted_areas(features: list[dict], lock) -> None:
    """NFZ cizilir cizilmez ilgili terrain/tile ve node-mask baglamini isit.

    Formasyon yaricapi komut aninda belli oldugu icin burada ham NFZ isitilir;
    bu, tile/DEM ve geometri maliyetini one ceker. Gercek plan kendi formasyon
    tamponuyla maskeyi yeniden kurar ve guvenlik kurali degismez.
    """
    if not features:
        return
    key = hashlib.blake2b(
        json.dumps(features, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("utf-8"),
        digest_size=12,
    ).hexdigest()
    if _ZONE_PREFETCH_LAST["key"] == key:
        return
    _ZONE_PREFETCH_LAST["key"] = key
    try:
        zones = _zones_from_geojson(features, 0.0)
        if not zones:
            return
        bounds = unary_union([z.polygon for z in zones]).bounds
        width, height = bounds[2] - bounds[0], bounds[3] - bounds[1]
        if width * height > _ZONE_PREFETCH_MAX_AREA_M2:
            log_event(
                "INFO",
                "routing",
                "restricted_area_prefetch.skipped",
                "Restricted-area prefetch was skipped because the area exceeds the background budget.",
                area_square_meters=width * height,
                area_limit_square_meters=_ZONE_PREFETCH_MAX_AREA_M2,
                restricted_area_count=len(zones),
            )
            return
        # Prefetch ASLA gercek planlamayi kuyrukta bekletmez. Kilit mesgulse
        # sessizce atlanir; normal plan yine kendi guvenli maskesini kurar.
        if not lock.acquire(blocking=False):
            log_event(
                "INFO",
                "routing",
                "restricted_area_prefetch.skipped",
                "Restricted-area prefetch was skipped because the planner is busy.",
                reason="planner_lock_busy",
                restricted_area_count=len(zones),
            )
            return
        try:
            svc = _service_for(None)
            # Zone etrafinda en az bir normal koridorluk alan yukle; uzak
            # hedef daha sonra secilse bile NFZ'nin kendi tile'lari sicaktir.
            cx, cy = (bounds[0] + bounds[2]) / 2.0, (bounds[1] + bounds[3]) / 2.0
            half = max(CFG.corridor_half_width_m, (bounds[2] - bounds[0]) / 2.0 + CFG.load_margin_m,
                       (bounds[3] - bounds[1]) / 2.0 + CFG.load_margin_m)
            svc.ensure_corridor(
                np.array([cx - 1.0, cy - 1.0, 0.0]), np.array([cx + 1.0, cy + 1.0, 0.0]), half,
            )
            # ZoneMaskManager'in node taramasi da bu arka plan adiminda yapilir.
            added = [z.zone_id for z in zones if svc.add_zone(z)]
            for zone_id in added:
                svc.remove_zone(zone_id)
        finally:
            lock.release()
        log_event(
            "INFO",
            "routing",
            "restricted_area_prefetch.completed",
            "Restricted-area planner data was prefetched.",
            restricted_area_count=len(zones),
            bounds_metric=bounds,
        )
    except Exception as error:
        log_event(
            "WARNING",
            "routing",
            "restricted_area_prefetch.failed",
            "Restricted-area prefetch failed; normal mission planning will load the required data.",
            restricted_feature_count=len(features),
            error=error,
        )


def prefetch_route(points_latlon: list[tuple[float, float]], lock) -> None:
    """Kullanici bir rota cizip bitirdiginde (henuz "Send Route" basmadan),
    o rotanin tum kapsadigi bolgeyi (start..waypoint'ler..goal) planlama
    oncesi isitir. Gercek plan istegi geldiginde (kullanici genelde birkac
    saniye sonra gonderir) tile/terrain corridor'u zaten sicak olur ve
    A* cok daha hizli doner — sunulan rota HER ZAMAN gercek istegin tam
    kendisi icin yeniden hesaplanir, burada hicbir onbellek/kisayol rota
    sonucunu etkilemez; yalniz I/O onceden isinir.

    Best-effort: kilit mesgulse ya da bolge cok buyukse sessizce atlanir,
    gercek planlamayi ASLA bekletmez (bkz. prefetch_restricted_areas).
    """
    pts = [(float(lat), float(lon)) for lat, lon in points_latlon]
    if len(pts) < 2:
        return
    key = hashlib.blake2b(
        json.dumps(pts, sort_keys=False, separators=(",", ":")).encode("utf-8"),
        digest_size=12,
    ).hexdigest()
    if _ROUTE_PREFETCH_LAST["key"] == key:
        return
    _ROUTE_PREFETCH_LAST["key"] = key
    try:
        xs, ys = [], []
        for lat, lon in pts:
            x, y = _TO_METRIC.transform(lon, lat)
            xs.append(x)
            ys.append(y)
        minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
        width, height = maxx - minx, maxy - miny
        if width * height > _ROUTE_PREFETCH_MAX_AREA_M2:
            log_event(
                "INFO",
                "routing",
                "route_prefetch.skipped",
                "Route prefetch was skipped because the area exceeds the background budget.",
                area_square_meters=width * height,
                area_limit_square_meters=_ROUTE_PREFETCH_MAX_AREA_M2,
                route_point_count=len(pts),
            )
            return
        if not lock.acquire(blocking=False):
            log_event(
                "INFO",
                "routing",
                "route_prefetch.skipped",
                "Route prefetch was skipped because the planner is busy.",
                reason="planner_lock_busy",
                route_point_count=len(pts),
            )
            return
        try:
            svc = _service_for(None)
            cx, cy = (minx + maxx) / 2.0, (miny + maxy) / 2.0
            half = max(CFG.corridor_half_width_m, width / 2.0 + CFG.load_margin_m,
                       height / 2.0 + CFG.load_margin_m)
            svc.ensure_corridor(
                np.array([cx - 1.0, cy - 1.0, 0.0]), np.array([cx + 1.0, cy + 1.0, 0.0]), half,
            )
        finally:
            lock.release()
        log_event(
            "INFO",
            "routing",
            "route_prefetch.completed",
            "Route planner data was prefetched.",
            route_point_count=len(pts),
            bounds_metric=(minx, miny, maxx, maxy),
        )
    except Exception as error:
        log_event(
            "WARNING",
            "routing",
            "route_prefetch.failed",
            "Route prefetch failed; normal mission planning will load the required data.",
            route_point_count=len(pts),
            error=error,
        )


def _service_for(bbox) -> PlannerService:
    """Koridor/LRU provider tile'lari ayri tuttugu icin uzak gorevde servis yenilenmez."""
    global _service
    if _service is None:
        _service = _new_service()
        return _service
    return _service


def close_service() -> None:
    global _service, _ROUTE_CACHE_BYTES
    service = _service
    _service = None
    if service is not None:
        service.close()
    _ROUTE_CACHE.clear()
    _ROUTE_CACHE_BYTES = 0
    clear_terrain_caches()


def route_cache_stats() -> dict | None:
    """Aktif PlannerService'in tile-blob + assembled-graph LRU cache
    istatistikleri (bkz. uav/tileprovider.py#SQLiteTileProvider) — /health'te
    raporlanir. Servis henuz kurulmadiysa (ilk /plan cagrisindan once) veya
    aktif profil ResidentTileProvider mmap koprusunu kullaniyorsa (bu yolun
    SQLiteTileProvider tabanli bir LRU'su yok) None doner."""
    svc = _service
    if svc is None:
        return None
    provider = svc.provider
    resident_stats = getattr(provider, "derived_cache_stats", None)
    if resident_stats is not None:
        return {"resident_derived_cache": resident_stats()}
    sqlite_provider = getattr(provider, "_cached", provider)
    cache_stats = getattr(sqlite_provider, "cache_stats", None)
    graph_cache_stats = getattr(sqlite_provider, "graph_cache_stats", None)
    if cache_stats is None or graph_cache_stats is None:
        return None
    return {"tile_blob_cache": cache_stats(), "assembled_graph_cache": graph_cache_stats()}


def _to_metric_point(p: dict) -> tuple[float, float, float]:
    x, y = _TO_METRIC.transform(float(p["lon"]), float(p["lat"]))
    if not (math.isfinite(x) and math.isfinite(y)):
        raise ValueError(f"Koordinat donusumu gecersiz: lat={p['lat']}, lon={p['lon']}")
    return x, y, float(p["alt"])


# Taxi VE Takeoff (bkz. _clamp_alt'in ground_hugging parametresi) — ucak
# GERCEKTEN yerde kalmali: Taxi'nin butun rotasi, Takeoff'un ise start
# (pist esigi) VE goal (kalkis/liftoff noktasi) ucu bir yer manevrasidir
# (bkz. docs/MISSION_COMMAND_CONTRACT.md'nin KALKIS satiri). Sifir DEGIL
# (tam zemin yuksekligi z-fighting/dejenere geometriye yol acabilir), ama
# normal ucus icin var olan PlannerConfig.vertical_clearance_m (100m!) ile
# KIYASLANAMAYACAK kadar kucuk.
GROUND_HUGGING_CLEARANCE_M = 2.0


def _clamp_alt(
    svc: PlannerService,
    x: float,
    y: float,
    requested: float,
    label: str,
    is_via: bool = False,
    alt_reference: str = "MSL",
    ceiling_m: float | None = None,
    ground_hugging: bool = False,
) -> float:
    """alt_reference "AGL" ise `requested` bu noktanin zemininden itibaren bir
    yukseklik sayilir (backend'in KENDI terrain modeliyle cozulur — frontend'in
    ayri Cesium terrain kaynagiyla olasi datum uyusmazligini onler); "MSL"
    (varsayilan, geriye donuk uyumlu) ise `requested` dogrudan mutlak MSL
    deger sayilir. Her iki durumda da ayni guvenlik clamp'i (zemin+clearance
    altina asla inme) sonradan uygulanir — AGL bir istek bile zemine cok
    yakinsa hala yukari kirpilir.

    ground_hugging=True (Taxi'nin TUM rotasi VE Takeoff'un start/goal ucu,
    bkz. uav_bridge.py#plan'in command_type'i buraya tasima nedeni): normal
    ucus icin var olan iki mekanizma BILEREK atlanir — (1) vertical_clearance_m
    (100m) + 5m emniyet payi YERINE cok daha kucuk GROUND_HUGGING_CLEARANCE_M
    kullanilir, (2) ara noktalarin en yakin guvenli irtifa KATMANINA
    (alt_layers_m, 1500m+!) yukseltilmesi TAMAMEN devre disi birakilir. Ikisi
    de GERCEK UCUS icin var (terrain carpismasini onleme, irtifa ayrimi) — bir
    yer manevrasina uygulanirsa ucagi "taksi"/"kalkis" sirasinda
    yuzlerce/binlerce metre havaya kaldirirlardi (bu fonksiyonun bu davranisi
    TAM OLARAK ureten onceki hali icin bkz. docs/WEEK4_GAP_ANALYSIS.md'nin
    taxi-irtifa notu)."""
    if not bool(svc.terrain.in_bounds(np.array([x]), np.array([y]))[0]):
        raise ValueError(f"{label}: koordinat DEM kapsami disinda")
    ground = float(svc.terrain.sample(np.array([x]), np.array([y]))[0])
    if not math.isfinite(ground):
        raise ValueError(f"{label}: zemin yuksekligi okunamadi (DEM kapsami disi?)")
    requested = ground + float(requested) if alt_reference == "AGL" else float(requested)
    cfg = svc.cfg
    effective_ceiling = min(cfg.ceiling_m, ceiling_m) if ceiling_m is not None else cfg.ceiling_m
    if ground_hugging:
        min_alt = ground + GROUND_HUGGING_CLEARANCE_M
        alt = max(float(requested), min_alt)
    else:
        min_alt = ground + cfg.vertical_clearance_m + 5.0
        alt = max(float(requested), min_alt)
        if is_via:
            # Ara nokta: en yakin guvenli grid katmanina yukselt — aksi halde
            # (frontend alt=0 gonderir) rota her ara noktada seyir katmanindan
            # yere inip tekrar tirmanir (yo-yo). Start/goal'de dokunulmaz
            # (kalkis/inis noktasi gercekten alcak olabilir).
            for layer in cfg.alt_layers_m:
                if layer >= min_alt:
                    alt = max(alt, layer)
                    break
    alt = min(alt, effective_ceiling - 1.0)
    if alt < min_alt:
        raise ValueError(
            f"{label}: guvenli irtifa araligi bos "
            f"(zemin={ground:.0f}m, tavan={effective_ceiling:.0f}m)"
        )
    return alt


def _zones_from_geojson(features: list[dict], lateral_radius_m: float) -> list[NoFlyZone]:
    """Frontend'in restricted_areas GeoJSON feature'larini metrik NoFlyZone'lara
    cevirir. Rota eksenine dik formasyon yaricapi yatay tampon olarak eklenir;
    UAV'nin aircraft/konum-belirsizligi tamponu buna ayrica eklenir. LINE'in
    boyuna uzunlugu, takipciler ayni merkezi hatti zaman kaymali izledigi
    icin dar koridor genisligini yapay olarak buyutmez."""
    zones = []
    for i, feat in enumerate(features or []):
        geom = (feat or {}).get("geometry")
        if not geom:
            continue
        g = shapely_shape(geom)
        g_metric = shapely_transform(_TO_METRIC.transform, g)
        if lateral_radius_m > 0:
            g_metric = g_metric.buffer(lateral_radius_m)
        name = (feat or {}).get("properties", {}).get("name") or f"zone-{i}"
        # BUG FIX: g_metric CAN come back as a MultiPolygon here even though
        # the frontend only ever sends a single-ring "Polygon" GeoJSON
        # feature (bkz. routes.py'nin zoneToRestrictedFeature yorumu) —
        # buffering a SELF-INTERSECTING/bowtie zone (a degenerate shape the
        # zone-drawing tool doesn't currently reject at draw/save time) is a
        # well-known way for GEOS to return a valid geometry as several
        # disjoint pieces instead of one. `NoFlyZone.__init__` (uav/zones.py)
        # only accepts a real `Polygon` — passing it a MultiPolygon used to
        # fall into `Polygon(polygon_xy)`, and Shapely 2.x's Polygon
        # constructor tries to iterate that argument as a coordinate
        # sequence, crashing with "'MultiPolygon' object is not iterable"
        # (confirmed: this is EXACTLY the error users hit sending a mission
        # through a bowtie-shaped restricted zone). Splitting into one
        # NoFlyZone per sub-polygon (rather than a convex hull or picking
        # just one piece) is the only option that neither under- nor
        # over-blocks a safety constraint's actual footprint.
        polys = list(g_metric.geoms) if isinstance(g_metric, MultiPolygon) else [g_metric]
        for j, poly in enumerate(polys):
            if poly.is_empty:
                continue
            suffix = f"-{j}" if len(polys) > 1 else ""
            zones.append(NoFlyZone(zone_id=f"mission-{name}-{i}{suffix}", polygon_xy=poly,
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
            # Duz bacaklari da yaylar gibi sik ornekle. Aksi halde birkac
            # kilometrelik bacak sadece iki waypoint olur ve simulatordeki
            # lider son noktaya bakarak rota ekseninden paralel uzaklasabilir.
            length = max(
                float(np.linalg.norm(seg.p1[:2] - seg.p0[:2])),
                abs(float(seg.p1[2] - seg.p0[2])),
            )
            steps = max(1, int(math.ceil(length / 20.0)))
            push(np.linspace(seg.p0, seg.p1, steps + 1))
        else:
            arc = ArcSeg(
                center_xy=np.asarray(s["center"], np.float64),
                radius=float(s["radius"]), a0=float(s["start_angle"]),
                a1=float(s["end_angle"]), z=float(s["z"]),
            )
            push(arc.sample())
    return np.asarray(pts)


TAKEOFF_LINE_SWITCH_M = UAV_PATHS.takeoff_line_switch_m
TERMINAL_LINE_SWITCH_M = UAV_PATHS.terminal_line_switch_m


def _formation_phase_offsets(
    points: list[np.ndarray], cruise_offsets: np.ndarray, line_offsets: np.ndarray,
    takeoff_m: float = TAKEOFF_LINE_SWITCH_M,
    terminal_m: float = TERMINAL_LINE_SWITCH_M,
) -> np.ndarray:
    """Kalkış/inişte LINE, seyirde seçili formasyon için slot dizisi."""
    path = np.asarray(points, dtype=np.float64)
    cruise = np.asarray(cruise_offsets, dtype=np.float64)
    line = np.asarray(line_offsets, dtype=np.float64)
    if len(path) == 0:
        return np.empty((0, len(cruise), 3), dtype=np.float64)
    if cruise.shape != line.shape:
        raise ValueError("seyir ve LINE slot sayilari ayni olmali")
    out = np.broadcast_to(cruise, (len(path),) + cruise.shape).copy()
    if len(path) < 2:
        out[:] = line
        return out
    dxy = np.diff(path[:, :2], axis=0)
    cumulative = np.r_[0.0, np.cumsum(np.hypot(dxy[:, 0], dxy[:, 1]))]
    total = float(cumulative[-1])
    line_phase = (cumulative <= float(takeoff_m)) | ((total - cumulative) <= float(terminal_m))
    out[line_phase] = line
    return out


def _formation_slot_paths(points: list[np.ndarray], offsets: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Rota basina gore dondurulmus tum formasyon slotlarini uret."""
    path = np.asarray(points, dtype=np.float64)
    offsets = np.asarray(offsets, dtype=np.float64)
    if len(path) < 2 or len(offsets) == 0:
        return path, np.empty((0, 3), dtype=np.float64)
    if offsets.ndim == 2:
        offset_path = np.broadcast_to(offsets, (len(path),) + offsets.shape)
    elif offsets.ndim == 3 and offsets.shape[0] == len(path):
        offset_path = offsets
    else:
        raise ValueError("formasyon slotlari Nx3 veya rota_noktasi x Nx3 olmali")
    dxy = np.empty((len(path), 2), dtype=np.float64)
    dxy[0] = path[1, :2] - path[0, :2]
    dxy[-1] = path[-1, :2] - path[-2, :2]
    if len(path) > 2:
        dxy[1:-1] = path[2:, :2] - path[:-2, :2]
    yaw = np.arctan2(dxy[:, 1], dxy[:, 0])
    for i in range(1, len(yaw)):
        if math.hypot(*dxy[i]) < 1e-9:
            yaw[i] = yaw[i - 1]

    ox = offset_path[:, :, 0]
    oy = offset_path[:, :, 1]
    oz = offset_path[:, :, 2]
    cos_yaw, sin_yaw = np.cos(yaw)[:, None], np.sin(yaw)[:, None]
    # formation.rotate_offset ile AYNI yerel->global donusum.
    xs = path[:, 0:1] + oy * cos_yaw + ox * sin_yaw
    ys = path[:, 1:2] + oy * sin_yaw - ox * cos_yaw

    # z'yi rota indeksine gore degil, her slotun kendi yatay mesafesine gore
    # ata. Donusun ic tarafindaki slot ayni iki indeks arasinda merkezi kisa
    # kesebilir; z'yi indeks-eslemeli kopyalamak bu slotta yapay bir sekilde
    # daha dik tirmanis/alcalis acisi uretiyordu. Merkezin z(s) profilini
    # slotun kendi kumulatif yatay mesafesinde orneklemek, her slotun egimini
    # merkezinkiyle sinirli tutar ve seviyeli donusleri seviyeli birakir.
    center_step = np.hypot(np.diff(path[:, 0]), np.diff(path[:, 1]))
    center_cum = np.concatenate([[0.0], np.cumsum(center_step)])
    slot_step_x = np.diff(xs, axis=0)
    slot_step_y = np.diff(ys, axis=0)
    slot_cum = np.concatenate(
        [np.zeros((1, xs.shape[1])), np.cumsum(np.hypot(slot_step_x, slot_step_y), axis=0)], axis=0
    )
    zs = np.empty_like(xs)
    for k in range(xs.shape[1]):
        zs[:, k] = np.interp(slot_cum[:, k], center_cum, path[:, 2])
    zs = zs + oz
    return path, np.column_stack((xs.ravel(), ys.ravel(), zs.ravel()))


def _formation_offsets_from_request(
    request: dict,
) -> tuple[np.ndarray, np.ndarray, float]:
    """Normalize the shared single- and multi-region formation envelope."""
    envelope = request.get("formation_envelope") or {}
    formation_offsets = np.asarray(
        envelope.get("active_offsets_m")
        or envelope.get("centered_offsets_m")
        or [[0.0, 0.0, 0.0]],
        dtype=np.float64,
    )
    if (
        formation_offsets.ndim != 2
        or formation_offsets.shape[1] != 3
        or not np.all(np.isfinite(formation_offsets))
    ):
        raise ValueError("formation_envelope.centered_offsets_m Nx3 sonlu sayilardan olusmali")
    declared_zone_radius_m = float(
        envelope.get(
            "zone_radius_m",
            envelope.get("lateral_radius_m", request.get("formation_radius_m") or 0.0),
        )
    )
    declared_turn_radius_m = float(envelope.get("turn_radius_m", 0.0))
    if (
        not math.isfinite(declared_zone_radius_m)
        or declared_zone_radius_m < 0
        or not math.isfinite(declared_turn_radius_m)
        or declared_turn_radius_m < 0
    ):
        raise ValueError("formation_envelope yaricaplari negatif olmayan sonlu sayilar olmali")
    offset_turn_radius_m = float(
        np.max(np.hypot(formation_offsets[:, 0], formation_offsets[:, 1]))
    )
    line_offsets = np.asarray(
        line_formation(len(formation_offsets), 15.0), dtype=np.float64
    )
    if request.get("center_formation_on_route"):
        line_offsets -= np.mean(line_offsets, axis=0, keepdims=True)
    return (
        formation_offsets,
        line_offsets,
        max(declared_zone_radius_m, declared_turn_radius_m, offset_turn_radius_m),
    )


def _formation_altitude_raise(points: list[np.ndarray], offsets: np.ndarray, svc: PlannerService) -> float:
    """Tum slotlar icin gereken tekdüze MSL yukselme payini bul.

    Yatay rota zarf icin uygun olsa da dis kanat altinda arazi daha yuksek
    olabilir. Tum rotayi ayni pay kadar kaldirmak, UAV'nin zaten dogrulanmis
    yatay geometrisini ve gamma sinirlarini koruyarak formasyonu guvenli hale
    getirir.
    """
    _, slots = _formation_slot_paths(points, offsets)
    if len(slots) == 0:
        return 0.0
    required_raise = 0.0
    for start in range(0, len(slots), 50_000):
        chunk = slots[start:start + 50_000]
        terrain = svc.terrain.sample(chunk[:, 0], chunk[:, 1])
        required_raise = max(
            required_raise,
            float(np.max(terrain + svc.validator.cfg.vertical_clearance_m - chunk[:, 2])),
        )
    return max(0.0, required_raise)


def _validate_formation_sweep(
    points: list[np.ndarray], offsets: np.ndarray, svc: PlannerService, sweep_zones
) -> None:
    """Rota boyunca her formasyon slotunun arazi acikligini dogrula.

    Merkez hatti tek basina guvenli olsa bile V'nin dis kanadi veya WALL'in
    ucu yuksek arazi ustune gelebilir. Her rota orneginde formasyon, o
    kesitin basiyla dondurulur ve tum gercek slotlar terrain'e karsi topluca
    sinanir. Zone gecisi de gercek slot konumlariyla tekrar denetlenir; bu
    ozellikle uzun LINE'in dar bir donuste disari acilmasini yakalar.
    """
    path, slots = _formation_slot_paths(points, offsets)
    if len(slots) == 0:
        return
    slot_count = int(np.asarray(offsets).shape[-2])

    # Terrain providerlari vektorize sorgu destekler; cok buyuk surulerde de
    # bellek tepesini sinirlamak icin parcalara bol.
    for start in range(0, len(slots), 50_000):
        chunk = slots[start:start + 50_000]
        terrain = svc.terrain.sample(chunk[:, 0], chunk[:, 1])
        unsafe = np.nonzero(
            chunk[:, 2] < terrain + svc.validator.cfg.vertical_clearance_m - 1e-9
        )[0]
        if len(unsafe):
            flat_idx = start + int(unsafe[0])
            route_idx, slot_idx = divmod(flat_idx, slot_count)
            raise NoPathError(
                f"formasyon zarfı araziye guvenli degil: rota noktasi {route_idx}, "
                f"UAV slotu {slot_idx + 1}"
            )
        if np.any(chunk[:, 2] > svc.validator.cfg.ceiling_m):
            raise NoPathError("formasyon zarfı servis tavanini asiyor")

        for zone in sweep_zones:
            blocked = np.nonzero(zone.blocks_nodes(chunk))[0]
            if len(blocked):
                flat_idx = start + int(blocked[0])
                route_idx, slot_idx = divmod(flat_idx, slot_count)
                raise NoPathError(
                    f"formasyon zarfi yasak bolgeye giriyor: rota noktasi {route_idx}, "
                    f"UAV slotu {slot_idx + 1}"
                )

    # 20 m rota ornekleri arasinda, dis kanattaki slot daha uzun bir yay
    # cizebilir. Arazi/gamma icin vektorize LoS; zone icin yalnizca bounding
    # box'a aday olan kisa segmentlerde kesin geometri sorgusu yapilir.
    slot_paths = slots.reshape(len(path), slot_count, 3)
    p0 = slot_paths[:-1].reshape(-1, 3)
    p1 = slot_paths[1:].reshape(-1, 3)
    seg_ok = svc.validator.segments_ok(
        p0, p1,
    )
    if not np.all(seg_ok):
        bad = int(np.nonzero(~seg_ok)[0][0])
        route_idx, slot_idx = divmod(bad, slot_count)
        # Hatanin arazi mi yoksa ucus zarfi mi oldugunu ayir. Bu bilgi hem
        # operatora dogru nedeni verir hem de arazi kaynakliysa asagidaki
        # otomatik irtifa telafisinin hangi tarafa genisletilecegini netler.
        p0_bad, p1_bad = p0[bad], p1[bad]
        delta = p1_bad - p0_bad
        length = float(np.linalg.norm(delta))
        gamma_deg = math.degrees(math.asin(min(1.0, abs(float(delta[2])) / max(length, 1e-9))))
        max_gamma_deg = math.degrees(float(svc.validator.cfg.max_gamma_rad))
        if gamma_deg > max_gamma_deg + 1e-9:
            detail = f"tirmanis/alis acisi {gamma_deg:.1f}° > {max_gamma_deg:.1f}°"
        elif max(float(p0_bad[2]), float(p1_bad[2])) > svc.validator.cfg.ceiling_m + 1e-9:
            detail = f"servis tavani asildi ({max(float(p0_bad[2]), float(p1_bad[2])):.1f} m MSL)"
        else:
            detail = "iki rota noktasi arasinda arazi acikligi yetersiz"
        raise NoPathError(
            f"formasyon zarfi arazi/gecis icin guvenli degil: rota kesiti {route_idx}, "
            f"UAV slotu {slot_idx + 1} ({detail})"
        )
    for zone in sweep_zones:
        minx, miny, maxx, maxy = zone.bounds
        candidates = np.nonzero(
            (np.maximum(p0[:, 0], p1[:, 0]) >= minx)
            & (np.minimum(p0[:, 0], p1[:, 0]) <= maxx)
            & (np.maximum(p0[:, 1], p1[:, 1]) >= miny)
            & (np.minimum(p0[:, 1], p1[:, 1]) <= maxy)
        )[0]
        for flat_idx in candidates:
            if zone.blocks_segment(p0[flat_idx], p1[flat_idx]):
                route_idx, slot_idx = divmod(int(flat_idx), slot_count)
                raise NoPathError(
                    f"formasyon zarfi yasak bolgeyi kesiyor: rota kesiti {route_idx}, "
                    f"UAV slotu {slot_idx + 1}"
                )


def _circle_points(cx, cy, radius_m, start_x, start_y, z, sides=None):
    # Formasyon-sweep dogrulamasinda her slotun yayi da en fazla ~20 m
    # ornek araligiyla gorunsun. Kucuk cemberlerde eski 36 kenar korunur.
    if sides is None:
        sides = max(36, int(math.ceil(2.0 * math.pi * radius_m / 20.0)))
    start_theta = math.atan2(start_y - cy, start_x - cx)
    return [
        [cx + radius_m * math.cos(start_theta + 2 * math.pi * i / sides),
         cy + radius_m * math.sin(start_theta + 2 * math.pi * i / sides),
         z]
        for i in range(sides)
    ]


def _walk_route_distance(points: np.ndarray, start: int, direction: int, distance_m: float, limit: int) -> int | None:
    """``start``tan rota boyunca ``distance_m`` kadar ilerideki indeks.

    Waypoint bacaklari ~20 m ile orneklenir. Fillet'i yalniz komsu iki
    ornege sigdirmaya calismak yerine, gerekli teget mesafesini rota boyunca
    toplar; ``limit`` komsu checkpoint'in alanina tasmayi onler.
    """
    covered = 0.0
    i = start
    while True:
        j = i + direction
        if j < limit if direction < 0 else j > limit:
            return None
        covered += float(np.linalg.norm(points[j, :2] - points[i, :2]))
        i = j
        if covered + 1e-6 >= distance_m:
            return i


def _build_checkpoint_fillet(p_prev, p, p_next, r, step_m=_ARC_SAMPLE_M):
    """Checkpoint donusu icin yatay fillet yayi kurar; teget noktalari
    farkli irtifadaysa (kose bir tirmanis/alcalis gecisinin ustune
    denk gelirse) z, yay boyunca dogrusal enterpole edilir.

    `uav.postprocess._build_fillet`'in aksine sabit-z sartini aramaz:
    tirmanisli donusun fiziksel olarak gecerli olup olmadigina bu fonksiyon
    degil, ciktiyi tekrar arazi/zone/gamma icin sinayan `svc.validator.path_ok`
    cagrisi karar verir. Boylece checkpoint tam da bir irtifa gecisinin
    ustune denk geldiginde rota gereksiz yere reddedilmez.
    """
    u3 = p - p_prev
    w3 = p_next - p
    lu, lw = np.linalg.norm(u3), np.linalg.norm(w3)
    if lu < 1e-9 or lw < 1e-9:
        return None
    u = u3[:2] / max(np.linalg.norm(u3[:2]), 1e-12)
    w = w3[:2] / max(np.linalg.norm(w3[:2]), 1e-12)
    cross = u[0] * w[1] - u[1] * w[0]
    dot = float(np.clip(u @ w, -1.0, 1.0))
    theta = math.acos(dot)
    if theta < math.radians(1.0) or theta > math.radians(175.0):
        return None                 # duz ya da neredeyse geri donus: yay anlamsiz
    d = r * math.tan(theta / 2.0)
    if d > 0.5 * lu or d > 0.5 * lw:
        return None                 # komsu segmentlere sigmiyor
    t1 = p - u3 * (d / lu)
    t2 = p + w3 * (d / lw)
    side = 1.0 if cross > 0 else -1.0
    n1 = np.array([-u[1], u[0]]) * side
    center = t1[:2] + n1 * r
    a0 = math.atan2(t1[1] - center[1], t1[0] - center[0])
    a1 = math.atan2(t2[1] - center[1], t2[0] - center[0])
    sweep = a1 - a0
    if side > 0 and sweep < 0:
        sweep += 2 * math.pi
    if side < 0 and sweep > 0:
        sweep -= 2 * math.pi
    arclen = abs(sweep) * r
    n = max(3, int(math.ceil(arclen / step_m)) + 1)
    a = np.linspace(a0, a0 + sweep, n)
    z = np.linspace(float(t1[2]), float(t2[2]), n)
    return np.column_stack([
        center[0] + r * np.cos(a),
        center[1] + r * np.sin(a),
        z,
    ])


_STRAIGHT_JUNCTION_TOLERANCE_DEG = 2.0


def _soften_waypoint_junctions(
    points: np.ndarray,
    junction_indices: list[int],
    svc: PlannerService,
    capture_radius_m: float,
):
    """Checkpoint kavsaklarini rota boyunca yeterli mesafe bularak fillet'le.

    Her checkpoint sert bir "mutlaka kosede don" emri degil, bir capture
    yaricapi icindeki gecis hedefidir. Yay, hem yeni kisa baglanti
    segmentleriyle hem de aktif arazi/zone dogrulamasiyla sinanir.
    """
    out = np.asarray(points, np.float64)
    details = []
    shift = 0
    originals = list(junction_indices)
    for junction_no, original in enumerate(originals, start=1):
        i = original + shift
        lower = (originals[junction_no - 2] + shift + 1) if junction_no > 1 else 0
        upper = (originals[junction_no] + shift - 1) if junction_no < len(originals) else len(out) - 1
        detail = {"checkpoint": junction_no, "route_index": int(i), "status": "SKIPPED"}
        if i <= lower or i >= upper:
            detail["reason"] = "komsu checkpointler arasinda yaklasma mesafesi yok"
            details.append(detail)
            continue

        corner = out[i]
        # ONEMLI (BUG FIX): u/w'yi HEMEN komsu ornekten (out[i-1]/out[i+1])
        # DEGIL, en az ucagin kendi minimum donus yaricapi kadar (r_min_m,
        # tipik olarak ~200 m) uzaktaki bir noktadan olcuyoruz. Duz bacaklar
        # artik ~20 m araliklarla yogun ornekleniyor (bkz. _route_to_polyline)
        # — bu yuzden HEMEN komsu ornek, ucagin gercekte onemsemedigi bir
        # olcekte (attach/A*'nin waypoint'e tam oturmak icin yaptigi bir
        # piksel-duzeyi kivrilma gibi) kucuk bir yerel gurultuyu, gercekte
        # var olmayan neredeyse tam bir U-donusu (straight_angle ~170°) gibi
        # OLCUYORDU — canli testte dogrulandi: gercekte duz olan 3+ ara
        # noktali rotalar bu yuzden "checkpoint fiziksel donuse uygun degil"
        # ile HAKSIZ YERE reddediliyordu. _walk_route_distance ile asagidaki
        # fillet tanjant hesabinin KENDISI de ayni mesafe olcegini kullanir;
        # burada da ayni olcek kullanilarak tutarlilik saglanir.
        angle_sample_m = max(100.0, float(svc.cfg.r_min_m))
        prev_idx = _walk_route_distance(out, i, -1, angle_sample_m, lower)
        next_idx = _walk_route_distance(out, i, +1, angle_sample_m, upper)
        if prev_idx is None:
            prev_idx = lower
        if next_idx is None:
            next_idx = upper
        u = corner[:2] - out[prev_idx, :2]
        w = out[next_idx, :2] - corner[:2]
        nu, nw = np.linalg.norm(u), np.linalg.norm(w)
        if nu < 1e-6 or nw < 1e-6:
            detail["reason"] = "sifir uzunluklu rota parcasi"
            details.append(detail)
            continue
        straight_angle = math.degrees(math.acos(float(np.clip(np.dot(u, w) / (nu * nw), -1.0, 1.0))))
        detail.update(straight_angle_deg=round(straight_angle, 3), turn_angle_deg=round(180.0 - straight_angle, 3))
        if straight_angle < _STRAIGHT_JUNCTION_TOLERANCE_DEG:
            detail.update(status="STRAIGHT", achieved_capture_m=0.0)
            details.append(detail)
            continue

        applied = None
        min_capture = math.inf
        failure_reason = "minimum donus yaricapi icin yeterli yaklasma mesafesi yok"
        for radius in (CFG.r_min_m, CFG.r_min_at_vmin_m):
            # tangent_m, _build_checkpoint_fillet'in kullandigi ayni yon-sapma
            # acisiyla (straight_angle, 0=duz - 180=tam geri donus) hesaplanir.
            # Daha once buradaki "turn_angle" (=180-straight_angle, ic aci)
            # kullaniliyordu; bu iki aci yalnizca tam 90 derecede eslesir, 90
            # dereceden keskin donuslerde gereken teget mesafesini oldugundan
            # kucuk tahmin edip fillet'i imkansiz kiliyordu.
            tangent_m = radius * math.tan(math.radians(straight_angle) / 2.0)
            # _build_checkpoint_fillet teget mesafesinin segmentin yarisini
            # asmamasini ister; bu nedenle virtual prev/next en az 2*tangent
            # uzakta olur.
            prev_idx = _walk_route_distance(out, i, -1, 2.0 * tangent_m, lower)
            next_idx = _walk_route_distance(out, i, +1, 2.0 * tangent_m, upper)
            if prev_idx is None or next_idx is None:
                continue
            sampled = _build_checkpoint_fillet(out[prev_idx], corner, out[next_idx], radius)
            if sampled is None:
                failure_reason = "checkpoint cevresindeki yatay geometri fillet'e izin vermiyor"
                continue
            achieved_capture = float(np.min(np.linalg.norm(sampled[:, :2] - corner[:2], axis=1)))
            min_capture = min(min_capture, achieved_capture)
            if achieved_capture > capture_radius_m + 1e-6:
                failure_reason = f"gereken capture yaricapi en az {achieved_capture:.1f} m"
                continue
            candidate_path = np.vstack((out[:prev_idx + 1], sampled, out[next_idx:]))
            ok, why = svc.validator.path_ok(candidate_path, svc.zones.active_zones)
            if not ok:
                failure_reason = f"fillet arazi/zone dogrulamasindan gecmedi: {why}"
                continue
            applied = (prev_idx, next_idx, sampled, achieved_capture, radius)
            break

        if applied is None:
            detail["reason"] = failure_reason
            if math.isfinite(min_capture):
                detail["required_capture_m"] = round(min_capture, 3)
            details.append(detail)
            continue

        prev_idx, next_idx, sampled, achieved_capture, radius = applied
        removed = next_idx - prev_idx - 1
        out = np.vstack((out[:prev_idx + 1], sampled, out[next_idx:]))
        shift += len(sampled) - removed
        detail.update(
            status="APPLIED",
            radius_m=round(float(radius), 3),
            achieved_capture_m=round(float(achieved_capture), 3),
        )
        details.append(detail)
    return out, details


def plan_uav_mission(mission_id: str, request: dict, csv_path: str) -> dict:
    """request: {start, goal, waypoints:[...], restricted_features:[...],
    orbit_center, orbit_radius_m, formation_envelope, initial_heading_deg,
    hold_altitude_msl} — start/goal/waypoint'ler
    {lat, lon, alt} dict'leri. CSV'yi yazar, meta dondurur.

    Donus meta: dst_crs, waypoints, raw_waypoints, via_points,
    orbit_loop_start_idx, restricted_geometry (shapely, metrik CRS),
    latlon_rows ([{latitude, longitude, altitude_msl}]), store.
    """
    # Eski kaydedilmis rotalar veya cift-tiklama iki ardışık aynı koordinatı
    # tasiyabilir. Sifir uzunluklu bacak yaratmak yerine tek checkpoint say.
    leg_points = []
    for point in [request["start"], *(request.get("waypoints") or []), request["goal"]]:
        if (leg_points
                and abs(float(point["lat"]) - float(leg_points[-1]["lat"])) < 1e-10
                and abs(float(point["lon"]) - float(leg_points[-1]["lon"])) < 1e-10):
            continue
        leg_points.append(point)
    checkpoint_mode = str(request.get("checkpoint_mode") or "PASS_THROUGH").upper()
    if checkpoint_mode != "PASS_THROUGH":
        raise ValueError("checkpoint_mode yalnizca PASS_THROUGH olabilir")
    checkpoint_capture_radius_m = float(
        request.get("checkpoint_capture_radius_m", _CONFIG.validation_limits.default_checkpoint_capture_radius_m)
    )
    if not math.isfinite(checkpoint_capture_radius_m) or checkpoint_capture_radius_m < 0:
        raise ValueError("checkpoint_capture_radius_m negatif olmayan sonlu bir sayi olmali")
    mission_ceiling_msl = request.get("mission_ceiling_msl")
    if mission_ceiling_msl is not None:
        mission_ceiling_msl = float(mission_ceiling_msl)
        if not math.isfinite(mission_ceiling_msl) or mission_ceiling_msl <= 0.0:
            raise ValueError("mission_ceiling_msl pozitif ve sonlu bir sayi olmali")
        if mission_ceiling_msl > CFG.ceiling_m + 1e-9:
            raise ValueError(
                f"mission ceiling {mission_ceiling_msl:.1f} m aircraft service ceiling "
                f"{CFG.ceiling_m:.1f} m ustunde"
            )
    effective_ceiling_m = min(CFG.ceiling_m, mission_ceiling_msl or CFG.ceiling_m)
    hold_altitude_msl = request.get("hold_altitude_msl")
    if hold_altitude_msl is not None:
        hold_altitude_msl = float(hold_altitude_msl)
        if not math.isfinite(hold_altitude_msl):
            raise ValueError("hold_altitude_msl sonlu bir sayi olmali")
        if hold_altitude_msl > effective_ceiling_m + 1e-9:
            raise NoPathError(
                "mevcut irtifa mission irtifa tavaninin ustunde; "
                "tavan havadaki araca aniden uygulanamaz"
            )
    metric_pts = [_to_metric_point(p) for p in leg_points]
    orbit_center = request.get("orbit_center")
    if orbit_center is not None:
        metric_pts.append(_to_metric_point(orbit_center))

    xs = [p[0] for p in metric_pts]
    ys = [p[1] for p in metric_pts]
    m = CFG.load_margin_m
    bbox = (min(xs) - m, min(ys) - m, max(xs) + m, max(ys) + m)
    svc = _service_for(bbox)
    if svc.search_mode == "tile_native":
        # S3-Lite: arama kendi hafif koridor baglamini kurar (service.
        # _tile_native_points); merged ensure_corridor burada yalniz olu vergiydi
        # (56-karolik Istanbul->Van'da ~4.7 sn, union butcesi asildigi icin her
        # uzak gorevde yeniden). Plan oncesi irtifa kirpma / orbit sondaji icin
        # hafif arazi mozaigi yeterli; zone'lu/istisnali gorevlerde plan() zaten
        # kendi icinde merged ensure'a duser.
        svc.terrain = svc.terrain_fn(bbox)
    else:
        svc.ensure_corridor(metric_pts[0], metric_pts[-1], CFG.corridor_half_width_m)

    # Gorev bazli no-fly zone'lari ekle (finally'de kaldirilir — refcount idempotent)
    # Yeni istemci, formasyon tipine gore merkezlenmis enine zarfi gonderir.
    # Eski artefaktlar icin eski yari-cap anahtari daha tutucu fallback'tir.
    formation_offsets, line_offsets, zone_radius_m = _formation_offsets_from_request(request)
    # Duz bacakta lateral yaricap yeterli gorunse de formasyon donuste hem
    # boyuna hem enine acilir. Planlayici zone'u gerçek slot donus yaricapiyla
    # inflate etmezse merkez rota guvenli olup sweep'te formasyon reddedilir.
    # Aktif slotlardan tekrar hesaplama, eski/eksik frontend payload'larinda da
    # guvenli alt siniri korur.
    restricted_features = request.get("restricted_features") or []
    # Arama, formasyonun enine zarfiyla genisletilmis zone'larda yapilir.
    # Sonraki sweep denetimi ise yalniz temel emniyet tamponlu ham zone'lara
    # tum slotlari uygular; aksi halde enine pay iki kez sayilirdi.
    base_zones = _zones_from_geojson(restricted_features, 0.0)
    zones = _zones_from_geojson(restricted_features, zone_radius_m)
    sweep_zones = [zone.inflated(CFG) for zone in base_zones]
    cache_key = _route_cache_key(request)
    cached = _route_cache_get(cache_key)
    if cached is not None:
        arr = cached["arr"]
        _write_route_csv(csv_path, arr)
        lons, lats = _TO_WGS84.transform(arr[:, 0], arr[:, 1])
        cached_meta = dict(cached["meta"])
        cached_meta.update({
            "latlon_rows": [
                {"latitude": float(la), "longitude": float(lo), "altitude_msl": float(z)}
                for la, lo, z in zip(lats, lons, arr[:, 2])
            ],
            "restricted_geometry": unary_union([z.polygon for z in zones]) if zones else None,
            "cache_hit": True,
        })
        log_event(
            "INFO",
            "routing",
            "route_cache.hit",
            "Mission planning reused a cached route.",
            mission_id=mission_id,
            route_point_count=len(arr),
            cache_entry_count=len(_ROUTE_CACHE),
            cache_bytes=_ROUTE_CACHE_BYTES,
        )
        return cached_meta
    added_ids = []
    hold_altitude_applied = False
    hold_altitude_reason = None
    formation_altitude_raise_m = 0.0
    try:
        for z in zones:
            svc.add_zone(z)
            added_ids.append(z.zone_id)

        # Endpoint irtifalarini guvenli aralige oturt (frontend alt=0 gonderir)
        # ground_hugging_points[i]: coords[i]'de _clamp_alt HANGI dikey emniyet
        # payini uygulamali — bkz. _clamp_alt'in dosya basi yorumu. TAXI'de
        # HEPSI True (tum rota bir yer manevrasidir). TAKEOFF'ta operatorun
        # PER-WAYPOINT isaretledigi "GROUND"/"CLIMB" asamasini izler (bkz.
        # models.py'nin takeoff_waypoint_stages yorumu) — start HER ZAMAN
        # True (ucagin GERCEK o anki yerdeki konumu), goal normalde False
        # ("seyir irtifasina ulasilan nokta"dir, GERCEK bir tirmanisla
        # ulasilir) — takeoff_emergency_landing=True ISE True'ya doner (goal
        # ARTIK "acil inisle yere donulen nokta"dir, bkz. models.py'nin
        # takeoff_emergency_landing yorumu). bypass_leg_start_points ise AYRI bir kaygi: HANGI
        # bacagin A*'i (asagidaki bacak dongusu) bypass edip DOGRUDAN/gamma-
        # kirpmali kurulacagi — TAKEOFF'ta operatorun CLIMB isaretledigi ara
        # noktalar bile A*'i bypass etmeye DEVAM eder (asagidaki bacak
        # dongusunun yorumuna bkz.: kisa/sentetik bir kalkis manevrasi icin
        # A* corridor aramasi yerine dogrudan gamma-kirpmali bacak HER ZAMAN
        # tercih edilir) — ground_hugging_points'ten kasitli olarak AYRILIR.
        command_type = request.get("command_type")
        if command_type == "TAXI":
            ground_hugging_points = [True] * len(leg_points)
            bypass_leg_start_points = ground_hugging_points
        elif command_type == "TAKEOFF":
            takeoff_stages = request.get("takeoff_waypoint_stages") or ["GROUND"] * (len(leg_points) - 2)
            # takeoff_emergency_landing: True ise goal ARTIK "seyir irtifasina
            # ulasilan nokta" DEGIL, "acil inisle yere donulen nokta"dir —
            # goal'un ground_hugging'i de (normalde HER ZAMAN False) buna gore
            # True'ya doner (bkz. models.py'nin takeoff_emergency_landing
            # yorumu, validation.py'nin en az bir "CLIMB" sarti).
            emergency_landing = bool(request.get("takeoff_emergency_landing"))
            ground_hugging_points = [True] + [s == "GROUND" for s in takeoff_stages] + [emergency_landing]
            bypass_leg_start_points = [True] * (len(leg_points) - 1) + [False]
        elif command_type == "LANDING":
            # TAKEOFF'un TAM AYNASI (bkz. o dalin yorumu), ters yonde: start
            # HER ZAMAN havada (False), goal HER ZAMAN yerde/inis noktasi
            # (True) — TAKEOFF'ta start'in HER ZAMAN yerde/goal'un HER ZAMAN
            # havada olmasinin tersi. bypass_leg_start_points AYNI mantikla
            # HER bacagi A*'i bypass edip dogrudan/gamma-kirpmali kurar
            # (kisa/sentetik bir inis manevrasi icin A* corridor aramasi
            # yerine HER ZAMAN bu tercih edilir, TAKEOFF'ta oldugu gibi).
            landing_stages = request.get("landing_waypoint_stages") or ["APPROACH"] * (len(leg_points) - 2)
            ground_hugging_points = [False] + [s == "GROUND" for s in landing_stages] + [True]
            bypass_leg_start_points = [True] * (len(leg_points) - 1) + [False]
        else:
            ground_hugging_points = [False] * len(leg_points)
            bypass_leg_start_points = ground_hugging_points
        # ground_hugging: rotanin fillet/donus-yumusatma atlanmasi gereken
        # (asagida) genel gorev turu — TAKEOFF/LANDING'te bile True: HER
        # gecis noktasi (yer<->tirmanis/alcalis VEYA kontrol noktalari arasi)
        # fiziksel olarak SERT bir kose olmasi BEKLENEN bir andir, yumusatma
        # aranmaz.
        ground_hugging = command_type in ("TAXI", "TAKEOFF", "LANDING")
        coords = []
        last_i = len(leg_points) - 1
        for i, (p, (x, y, alt_req)) in enumerate(zip(leg_points, metric_pts[: len(leg_points)])):
            alt = _clamp_alt(svc, x, y, alt_req, f"({p['lat']:.4f},{p['lon']:.4f})",
                             is_via=(0 < i < last_i),
                             alt_reference=p.get("alt_reference") or "MSL",
                             ceiling_m=effective_ceiling_m,
                             ground_hugging=ground_hugging_points[i])
            coords.append((x, y, alt))

        if command_type in ("TAKEOFF", "LANDING") and len(coords) >= 2:
            # HER tirmanis/alcalis bacagi (varis VEYA baslangic noktasindan
            # SADECE biri ground_hugging olan) A*'i bypass eder (bkz. asagidaki
            # bacak dongusunun yorumu — bacagin BASLANGICI bir ground_hugging
            # nokta ise attach_endpoints bunu HER ZAMAN reddeder) — bu yuzden
            # gamma fizibilitesi burada MANUEL kontrol/kirpilir, HER bacak icin
            # ayri ayri, SOLDAN SAGA (bir onceki bacaktaki kirpma varsa
            # sonrakinin "via" irtifasina zaten yansimis olur): operator iki
            # ardisik noktayi birbirine COK yakin cizerse, o bacaga
            # _clamp_alt'in urettigi irtifa aradaki yatay mesafeye gore
            # imkansiz dik bir tirmanis/alcalis TALEP edebilir. Reddetmek
            # yerine (hold_altitude_msl'in "guvenli degilse gecis ekle"
            # felsefesiyle AYNI ruhta) varis irtifasi bu mesafede ULASILABILIR
            # olacak sekilde kirpilir — gamma_max'in KUCUK bir payla altinda
            # tutulur (tam sinirda kayan-noktali yuvarlama reddini onlemek icin).
            for i in range(len(coords) - 1):
                arriving_ground = ground_hugging_points[i + 1]
                departing_ground = ground_hugging_points[i]
                if arriving_ground and departing_ground:
                    continue  # ikisi de yerde (GROUND->GROUND) — irtifa kaygisi yok
                via_x, via_y, via_z = coords[i]
                dest_x, dest_y, dest_z = coords[i + 1]
                horizontal_m = math.hypot(dest_x - via_x, dest_y - via_y)
                if horizontal_m < 1e-6:
                    raise NoPathError(f"{command_type.title()}'un {i}. bacaginin yatay mesafesi sifir olamaz")
                if not arriving_ground:
                    # Tirmanis (GROUND/CLIMB -> CLIMB, ya da normal goal).
                    max_feasible_z = via_z + horizontal_m * math.tan(CFG.max_gamma_rad * 0.9)
                    if dest_z > max_feasible_z:
                        coords[i + 1] = (dest_x, dest_y, max_feasible_z)
                else:
                    # Alcalis (CLIMB -> GROUND/acil inis goal'u) — SIMETRIK
                    # kirpma: via_z'den bu mesafede ULASILABILIR olacak kadar
                    # ASAGI inilebilir, daha fazlasi degil (asagi kirpmak
                    # YERINE varis irtifasini YUKARI kirpar — cok dik bir
                    # dalis TALEP edilmis olur).
                    min_feasible_z = via_z - horizontal_m * math.tan(CFG.max_gamma_rad * 0.9)
                    if dest_z < min_feasible_z:
                        coords[i + 1] = (dest_x, dest_y, min_feasible_z)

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
            # Sabit irtifa istegi ancak tum rota dogrulandiktan sonra uygulanir.
            # Burada once UAV'nin guvenli orbit irtifasiyla planla; sabit irtifa
            # uygunsa asagida circle da o irtifada ayrica dogrulanir.
            z_orbit = min(
                max(galt, ground_max + CFG.vertical_clearance_m + 5.0),
                effective_ceiling_m - 1.0,
            )
            coords[-1] = (gx, gy, z_orbit)

        # Bacak bacak planla, tek polyline'da birlestir. incoming_heading: bir
        # onceki bacagin GERCEK varis yonu — sonraki bacagin baslangic donusunu
        # bu yonle r_min-uyumlu olacak sekilde sinirlar (bkz. uav/attach.py).
        # Bagimsiz planlanan bacaklarin, aktif bir no-fly zone yuzunden bir
        # onceki bacaktan geldigi yola ~180 derece geri donerek devam etmesini
        # engeller (UAV_sifirdan_kurulum_promptu.md §12'nin isaret ettigi bacak-
        # sinirinda zigzag/geri-donus bug sinifi).
        # smoothed onceden coords[0] ile tohumlanir — asagidaki HER bacak
        # (ground_hugging bypass DAHIL) sadece kendi VARIS noktasini ekler,
        # ayni "her zaman leg[1:]" kuralini butun bacak turleri icin tek
        # bicimli kilar (eskiden SADECE i==0 A*-bacaginda smoothed bos
        # basladigi icin leg[0] dahil edilirdi — davranis AYNI, kod tek bir
        # dongude birlesti).
        smoothed: list[np.ndarray] = [np.asarray(coords[0], np.float64)]
        junction_indices: list[int] = []
        raw_count = 1
        # PlannerService.plan()'in her bacak icin dondurdugu stats.corridor_
        # widening_count (bkz. uav/service.py — A* NoPathError verirse
        # koridor W,2W,4W,8W genisletilerek yeniden dener) — SADECE gozlem
        # icin toplanir (mission_route_cache_stats ile ayni ruhta, bkz.
        # o alanin state.py yorumu): hangi mission'larin ne siklikta ve kac
        # adim genisletmeye ihtiyac duydugunu /debug/missions'ta gormek,
        # corridor_half_width_m/corridor_max_expansions varsayilanlarini
        # KORNER veriyle (rastgele degil) ayarlamayi mumkun kilar.
        widening_legs = 0
        widening_steps_total = 0
        widening_max = 0
        # Havada rota degistiren bir grubun ilk bacagi, son telemetriden gelen
        # bas vektoruyle attach edilir. UAV metrik CRS'lerinde x=Dogı/y=Kuzey
        # oldugu icin pusula derecesi (0=Kuzey, saat yonu) bu vektore dogrudan
        # donusebilir. Vektor uzunlugu, mevcut hizdaki (en az cruise emniyet
        # zarfindaki) donus yaricapinin iki katidir; attach bu sanal gelen
        # bacakla r_min-uyumlu bir baslangic donusu arar. Yuksek hizda yaricap
        # buyur, dusuk hizda cruise zarfinin altina inilmez.
        initial_heading_deg = request.get("initial_heading_deg")
        incoming_heading = None
        if initial_heading_deg is not None:
            heading_rad = math.radians(float(initial_heading_deg) % 360.0)
            initial_speed_mps = float(request.get("initial_speed_mps") or 0.0)
            turn_speed_mps = max(CFG.v_cruise_mps, initial_speed_mps)
            turn_radius_m = turn_speed_mps ** 2 / (9.80665 * math.tan(math.radians(CFG.max_bank_deg)))
            inbound_leg_m = 2.0 * turn_radius_m
            incoming_heading = np.asarray([
                inbound_leg_m * math.sin(heading_rad), inbound_leg_m * math.cos(heading_rad), 0.0,
            ], dtype=np.float64)
        # Bacak bacak: HER bacak KENDI BASLANGICININ (coords[i]) bypass_leg_
        # start_points'e gore karar verir — bitisin (coords[i+1]) DEGIL:
        # uav/attach.py#attach_endpoints HEM start HEM goal'u point_ok ile
        # dogrular (ikisi de terrain-koridoru grafinin +100m tabanina gore),
        # yani bacagin BASLANGICI zeminden sadece birkac metre yukselen bir
        # ground_hugging nokta ise A* bu bacagi HER ZAMAN reddeder — VARIS
        # noktasi yuksek olsa BILE. Bu yuzden TAKEOFF'ta HER bacak (yer
        # bacaklari VE operatorun CLIMB isaretledigi tirmanis bacaklari)
        # bypass EDILIR — A* DEGIL, yukaridaki gamma-fizibilite kirpmasiyla
        # dogrudan kurulur (kisa/sentetik bir kalkis manevrasi icin bu, A*
        # corridor aramasindan daha guvenilir — bkz. bypass_leg_start_
        # points'in yukaridaki yorumu). Taxi'de HER bacak zaten bypass'tir.
        for i in range(len(coords) - 1):
            if bypass_leg_start_points[i]:
                end = np.asarray(coords[i + 1], np.float64)
                smoothed.append(end)
                raw_count += 1
                incoming_heading = end - np.asarray(coords[i], np.float64)
                continue
            r = svc.plan(coords[i], coords[i + 1], mission_id=f"{mission_id}-leg{i}",
                        incoming_heading=incoming_heading,
                        mission_ceiling_m=mission_ceiling_msl)
            log_event(
                "INFO",
                "routing",
                "mission_leg.completed",
                "A mission route leg completed planner processing.",
                mission_id=mission_id,
                leg_index=i,
                leg_count=len(coords) - 1,
                planner_state=r["state"],
                timings_seconds=r["stats"].get("timings"),
                graph_load=r["stats"].get("load_breakdown"),
                expanded_nodes=r["stats"].get("expanded_nodes"),
            )
            leg_widening = r["stats"].get("corridor_widening_count") or 0
            if leg_widening:
                widening_legs += 1
                widening_steps_total += leg_widening
                widening_max = max(widening_max, leg_widening)
                log_event(
                    "INFO",
                    "routing",
                    "mission_leg.corridor_widened",
                    "The route corridor was widened before a path was found.",
                    mission_id=mission_id,
                    leg_index=i,
                    widening_count=leg_widening,
                    final_corridor_width_m=r["stats"].get("corridor_width_m"),
                )
            if r["state"] != "READY":
                # corridor_widening_count HALA burada bulunur (bkz. service.py'nin
                # FAILED dalina eklenen alan) — genisletme tukendigi icin mi yoksa
                # HIC denenmeden mi basarisiz oldugu, bu metin olmadan
                # mission_statuses'ta ayirt edilemezdi (istisna, r["stats"]'i
                # tasimaz — sadece bu metin tasir).
                widening_note = (
                    f" (corridor widened {leg_widening}x to {r['stats'].get('corridor_width_m')}m, still no path)"
                    if leg_widening else ""
                )
                raise NoPathError(f"bacak {i + 1}/{len(coords) - 1}: {r['error_details']}{widening_note}")
            leg = _route_to_polyline(r["route"])
            raw_count += r["stats"]["n_segments"]
            if i > 0:
                junction_indices.append(len(smoothed) - 1)
            smoothed.extend(leg[1:])
            incoming_heading = (leg[-1] - leg[-2]) if len(leg) >= 2 else None

        if ground_hugging:
            # Taxi/Takeoff icin fillet/donus-yumusatma atlanir — Taxi'nin
            # HER bacagi zaten dogrudan; Takeoff'un TEK gecis noktasi
            # (liftoff) fiziksel olarak SERT bir kose olmasi BEKLENEN bir
            # andir (tekerlekler yerden kesildigi an), yumusatma ARANMAZ
            # (Taxi'de TAXI_ROLL_MAX_DEG, Takeoff'ta normal roll_max zaten
            # SwarmEngine'de uygulanir, bkz. physics.py#_fly_towards).
            checkpoint_junctions = []
        else:
            smoothed_arr, checkpoint_junctions = _soften_waypoint_junctions(
                np.asarray(smoothed, np.float64), junction_indices, svc, checkpoint_capture_radius_m
            )
            # ONEMLI (BUG FIX): SKIPPED bir checkpoint burada goreve TUM olarak
            # reddetmek yerine sadece LOGLANIR — _soften_waypoint_junctions zaten
            # fillet uygulanamayan bir kosede orijinal SERT koseyi (out'u
            # degistirmeden) birakip devam eder (eski, swap-oncesi davranisla
            # AYNI). Canli testte dogrulandi: ardisik bacaklarin BAGIMSIZ A*
            # aramalari (her biri sadece kendi start/goal'una gore en ucuz yolu
            # bulur, komsu bacagin gidis yonunu bilmez) ayni geometrik olarak
            # duz gorunen rotalarda bile varis/kalkis yonlerinde gercek bir
            # uyusmazlik uretebiliyor (bkz. CHANGELOG — 3+ ara noktali rotalarin
            # "checkpoint fiziksel donuse uygun degil" ile HER ZAMAN reddedildigi
            # bulundu). Sert bir kose gercek bir guvenlik sorunu DEGIL — SwarmEngine
            # zaten kendi donus hizi/hiz limitleriyle yumusatir (bkz. physics.py#
            # _fly_towards) — ama gorevi TAMAMEN reddetmek (ucak hic hareket
            # etmez) bundan CIDDI olarak daha kotu.
            rejected = [j for j in checkpoint_junctions if j["status"] == "SKIPPED"]
            if rejected:
                log_event(
                    "WARNING",
                    "routing",
                    "checkpoint_fillet.skipped",
                    "Some checkpoint turns could not be filleted; their original hard corners were preserved.",
                    mission_id=mission_id,
                    skipped_checkpoint_count=len(rejected),
                    checkpoint_indices=[junction["checkpoint"] for junction in rejected],
                    capture_radius_m=checkpoint_capture_radius_m,
                )
            smoothed = list(smoothed_arr)

        # Canli yeniden hedeflemede once mevcut MSL irtifasini korumayi dene.
        # Bu irtifa tum koridor boyunca emniyetliyse rota tamamen sabit kalir.
        # Degilse route'u reddetmek yerine, mevcut konumdan UAV'nin arazi-guvenli
        # rotasina bir tirmanis gecisi ekle. Boylece arac ne aniden yukariya
        # isinlanir ne de daha once calisan rota gereksiz yere kaybolur.
        if hold_altitude_msl is not None:
            held = np.asarray(smoothed, np.float64).copy()
            held[:, 2] = hold_altitude_msl
            ok, why = svc.validator.path_ok(held, svc.zones.active_zones)
            if ok:
                smoothed = list(held)
                hold_altitude_applied = True
            else:
                hold_altitude_reason = str(why)
                live_start = np.asarray([metric_pts[0][0], metric_pts[0][1], hold_altitude_msl], np.float64)
                if np.linalg.norm(np.asarray(smoothed[0]) - live_start) > 1e-6:
                    smoothed.insert(0, live_start)
                log_event(
                    "WARNING",
                    "routing",
                    "altitude_hold.transition_added",
                    "The current MSL altitude was unsafe across the corridor; a gradual transition to the safe route altitude was added.",
                    mission_id=mission_id,
                    requested_hold_altitude_msl=hold_altitude_msl,
                    transition_inserted=True,
                )

        # Enine acilimi olan formasyonlarda dis slotlar, merkez hattindan
        # farkli arazi yuksekliklerinin ustunden ucar. Yatay zarf uygunsa
        # ilk tercih rotayi reddetmek degil, UAV'nin dogrulanmis z profilini
        # tekduze yukselterek tum slotlara clearance vermektir. Tekduze pay
        # gamma'yi bozmaz. Canli redirect'te ise arac mevcut MSL'den aniden
        # yukseltilmez; o senaryoda mevcut climb gecisi korunur ve gerekirse
        # guvenli rota bulunamadigi belirtilir.
        phase_offsets = _formation_phase_offsets(smoothed, formation_offsets, line_offsets)
        has_lateral_formation_extent = np.any(np.abs(phase_offsets[:, :, 0]) > 1e-9)
        if has_lateral_formation_extent:
            formation_altitude_raise_m = _formation_altitude_raise(smoothed, phase_offsets, svc)
            if formation_altitude_raise_m > 1e-6:
                if hold_altitude_msl is not None:
                    raise NoPathError(
                        "mevcut irtifada formasyon zarfi araziye guvenli degil; "
                        "bu canli yeniden yonlendirme icin emniyetli tirmanis profili yok"
                    )
                elevated = np.asarray(smoothed, np.float64).copy()
                elevated[:, 2] += formation_altitude_raise_m
                if float(np.max(elevated[:, 2])) > effective_ceiling_m:
                    raise NoPathError(
                        f"formasyon zarfi icin gereken +{formation_altitude_raise_m:.1f} m "
                        "irtifa servis tavanini asiyor"
                    )
                smoothed = list(elevated)
                phase_offsets = _formation_phase_offsets(smoothed, formation_offsets, line_offsets)
                log_event(
                    "INFO",
                    "routing",
                    "formation_clearance.route_elevated",
                    "The route altitude was raised to provide terrain clearance for the formation envelope.",
                    mission_id=mission_id,
                    altitude_raise_m=formation_altitude_raise_m,
                    mission_ceiling_msl=mission_ceiling_msl,
                )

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
            # ONEMLI (BUG FIX): phase_offsets yukarida (formation_altitude_
            # raise blogundan once/sonra) hep cemberin EKLENMESINDEN ONCEKI
            # smoothed uzunluguna gore hesaplanmisti. Cember buraya eklendikten
            # sonra smoothed uzadigi icin, phase_offsets'i yeniden hesaplamadan
            # asagidaki sweep dogrulamasina gecmek "formasyon slotlari Nx3 ...
            # olmali" hatasiyla PATLAR (offsets.shape[0] artik len(path)'e
            # esit degil) — canli testte dogrulandi: N>1 + enine acilimi olan
            # HERHANGI bir formasyonla YAPILAN HER cember gorevi (orbit_center
            # verilen HER istek) bu yuzden reddediliyordu.
            if has_lateral_formation_extent:
                phase_offsets = _formation_phase_offsets(smoothed, formation_offsets, line_offsets)

        # Tek UAV ve LINE icin rota merkezi, ucaklarin paylastigi koridordur:
        # LINE'daki takipciler bu hatti zaman kaymali izler. Boyuna mesafeyi
        # ayri bir yanal arazi rotasi gibi taramak, tek ucagin gectigi yere
        # LINE'in girememesine yol aciyordu. Yalniz enine acilimi olan V,
        # WALL, echelon ve Turan formasyonlarinda her slot icin sweep gerekir.
        if has_lateral_formation_extent:
            _validate_formation_sweep(smoothed, phase_offsets, svc, sweep_zones)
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

    result = {
        "dst_crs": CFG.metric_crs,
        "waypoints": int(len(arr)),
        "raw_waypoints": int(raw_count),
        "via_points": max(0, len(leg_points) - 2),
        "checkpoint_mode": checkpoint_mode,
        "checkpoint_capture_radius_m": round(checkpoint_capture_radius_m, 3),
        "checkpoint_junctions": checkpoint_junctions,
        "waypoint_junction_angles_deg": [j.get("straight_angle_deg") for j in checkpoint_junctions],
        "orbit_loop_start_idx": orbit_loop_start_idx,
        "hold_altitude_msl": hold_altitude_msl,
        "hold_altitude_applied": hold_altitude_applied,
        "hold_altitude_reason": hold_altitude_reason,
        "mission_ceiling_msl": mission_ceiling_msl,
        "formation_altitude_raise_m": round(float(formation_altitude_raise_m), 3),
        "takeoff_line_switch_m": TAKEOFF_LINE_SWITCH_M,
        "terminal_line_switch_m": TERMINAL_LINE_SWITCH_M,
        "restricted_geometry": restricted_geometry,
        "latlon_rows": latlon_rows,
        "store": str(STORE_PATH),
        "planner_profile": PLANNER_PROFILE,
        "cache_hit": False,
        # bkz. yukaridaki widening_legs/widening_steps_total/widening_max
        # yorumu — 0 legs_widened, HICBIR bacagin A* icin koridoru
        # genisletmesi gerekmedigi (yaygin/hizli yol) anlamina gelir.
        "corridor_widening": {
            "legs_widened": widening_legs,
            "total_legs": len(coords) - 1,
            "widening_steps_total": widening_steps_total,
            "max_widening_count": widening_max,
        },
    }
    # Shapely geometri ve lat/lon satirlari her mission icin yeniden uretilir;
    # cache'de yalniz rota dizisi ve JSON-benzeri sabit meta tutulur.
    cache_meta = {k: v for k, v in result.items() if k not in ("latlon_rows", "restricted_geometry")}
    _route_cache_put(cache_key, arr, cache_meta)
    return result


_region_catalog = None
_region_pool = None


def _global_catalog_and_pool():
    global _region_catalog, _region_pool
    if _region_catalog is None:
        from uav.region_catalog import RegionCatalog
        from uav.region_pool import RegionServicePool

        artifact_dir = Path(UAV_PATHS.artifact_dir)
        _region_catalog = RegionCatalog(artifact_dir)
        max_open = UAV_PATHS.region_pool_max_open
        _region_pool = RegionServicePool(_region_catalog, max_open=max_open)
    return _region_catalog, _region_pool


def _activate_region_runtime(runtime) -> None:
    global CFG, _TO_METRIC, _TO_WGS84, _service, _cfg_resolved
    CFG = runtime.cfg
    _TO_METRIC = runtime.to_metric
    _TO_WGS84 = runtime.to_wgs84
    _service = runtime.service
    _cfg_resolved = True


def global_routing_status() -> dict:
    if PLANNER_PROFILE != "global":
        return {"enabled": False, "profile": PLANNER_PROFILE}
    catalog, pool = _global_catalog_and_pool()
    from uav.region_pool import missing_bundle_artifacts

    missing_artifacts = {}
    for manifest in catalog.all_regions():
        missing_paths = missing_bundle_artifacts(manifest)
        if missing_paths:
            missing_artifacts[manifest.region_id] = missing_paths
    return {
        "enabled": True,
        "artifact_dir": str(Path(UAV_PATHS.artifact_dir)),
        "regions": len(catalog),
        "load_errors": catalog.load_errors(),
        "missing_artifacts": missing_artifacts,
        "open_regions": pool.open_region_ids(),
    }


def ensure_global_routing_ready() -> None:
    routing_status = global_routing_status()
    if not routing_status["enabled"]:
        return
    readiness_failures = []
    if routing_status["regions"] == 0:
        readiness_failures.append(
            f"no regional manifests found under {routing_status['artifact_dir']}"
        )
    if routing_status["load_errors"]:
        readiness_failures.append(f"invalid manifests: {routing_status['load_errors']}")
    if routing_status["missing_artifacts"]:
        readiness_failures.append(
            f"incomplete regional bundles: {routing_status['missing_artifacts']}"
        )
    if readiness_failures:
        raise RuntimeError(
            "Global routing data is not ready: " + "; ".join(readiness_failures)
        )


def _database_file_context(database_path: Path) -> dict:
    resolved_path = database_path.expanduser().resolve()
    try:
        size_bytes = resolved_path.stat().st_size
    except OSError as exc:
        return {"path": resolved_path, "available": False, "error": exc}
    return {
        "path": resolved_path,
        "available": True,
        "size_bytes": size_bytes,
        "size_mib": round(size_bytes / (1024 * 1024), 1),
    }


def routing_database_report_lines() -> list[str]:
    """Describe configured planner databases without opening their graphs."""
    if PLANNER_PROFILE != "global":
        return [
            console_event_line(
                "INFO",
                "database",
                "routing_profile.active",
                "The legacy single-database routing profile is active.",
                active_profile=PLANNER_PROFILE,
                routing_mode="legacy_single_database",
            ),
            console_event_line(
                "INFO",
                "database",
                "planner_database.configured",
                "The active planner database is configured for on-demand access.",
                status="ACTIVE_ON_DEMAND",
                profile=PLANNER_PROFILE,
                engine="sqlite",
                **_database_file_context(STORE_PATH),
            ),
            console_event_line(
                "INFO",
                "database",
                "regional_catalog.inactive",
                "The regional routing database catalog is inactive.",
                path=Path(UAV_PATHS.artifact_dir).expanduser().resolve(),
            ),
        ]

    catalog, pool = _global_catalog_and_pool()
    open_region_ids = set(pool.open_region_ids())
    report_lines = [
        console_event_line(
            "INFO",
            "database",
            "routing_profile.active",
            "The global regional-database routing profile is active.",
            active_profile="global",
            routing_mode="regional_database_catalog",
            catalog_path=Path(UAV_PATHS.artifact_dir).expanduser().resolve(),
            configured_region_count=len(catalog),
            resident_runtime_limit=pool.max_open,
        )
    ]
    for manifest in sorted(catalog.all_regions(), key=lambda region: region.region_id):
        database_status = (
            "METADATA_SOURCE_FOR_ACTIVE_RUNTIME"
            if manifest.region_id in open_region_ids
            else "CONFIGURED_ON_DEMAND"
        )
        report_lines.append(
            console_event_line(
                "INFO",
                "database",
                "planner_database.configured",
                "A regional planner metadata database is configured.",
                status=database_status,
                region_id=manifest.region_id,
                engine="sqlite",
                usage="runtime_metadata",
                graph_source=manifest.artifact_dir / "resident.bin",
                graph_format_version=manifest.graph_format_version,
                region_build_id=manifest.region_build_id or "unspecified",
                metric_crs=manifest.metric_crs,
                bbox_wgs84=manifest.bbox_wgs84,
                **_database_file_context(manifest.artifact_dir / "store_v2.db"),
            )
        )
    report_lines.append(
        console_event_line(
            "INFO",
            "database",
            "planner_database.inactive",
            "The legacy Turkey planner database is available only as an explicit rollback profile.",
            status="LEGACY_INACTIVE",
            profile="turkey",
            engine="sqlite",
            **_database_file_context(STORE_PATH),
        )
    )
    return report_lines


def print_routing_database_report() -> None:
    for report_line in routing_database_report_lines():
        emit_console_line(report_line)


def plan_uav_mission_auto(mission_id: str, request: dict, csv_path: str) -> dict:
    """Dispatch to one regional runtime or the cross-region coordinator.

    Legacy/custom profiles remain on the established single-region path.
    The default ``UAV_PROFILE=global`` selects the regional catalog.
    """
    if PLANNER_PROFILE != "global":
        log_event(
            "INFO",
            "routing",
            "mission.database_selected",
            "The legacy planner database was selected for mission planning.",
            mission_id=mission_id,
            routing_mode="legacy_single_database",
            planner_profile=PLANNER_PROFILE,
            database_path=STORE_PATH.expanduser().resolve(),
        )
        return plan_uav_mission(mission_id, request, csv_path)

    catalog, pool = _global_catalog_and_pool()
    start = request["start"]
    goal = request["goal"]
    start_region = catalog.best_region_for_point(
        float(start["lon"]), float(start["lat"])
    )
    goal_region = catalog.best_region_for_point(
        float(goal["lon"]), float(goal["lat"])
    )
    if start_region.region_id == goal_region.region_id:
        region_database = start_region.artifact_dir / "store_v2.db"
        log_event(
            "INFO",
            "routing",
            "mission.database_selected",
            "A single regional planner database was selected for mission planning.",
            mission_id=mission_id,
            routing_mode="GLOBAL_SINGLE_REGION",
            region_ids=[start_region.region_id],
            metadata_database_paths=[region_database],
        )
        runtime = pool.acquire(start_region.region_id)
        try:
            _activate_region_runtime(runtime)
            result = plan_uav_mission(mission_id, request, csv_path)
            result["planner_profile"] = start_region.region_id
            result["store"] = str(runtime.manifest.artifact_dir / "store_v2.db")
            result["global"] = {
                "planner_mode": "GLOBAL_SINGLE_REGION",
                "regions": [start_region.region_id],
                "hops": 0,
                "portals_wgs84": [],
            }
            return result
        finally:
            pool.release(start_region.region_id)

    unsupported = []
    if request.get("waypoints"):
        unsupported.append("waypoints")
    if request.get("restricted_features"):
        unsupported.append("restricted_features (NFZ)")
    if request.get("orbit_center") is not None:
        unsupported.append("orbit_center")
    if request.get("hold_altitude_msl") is not None:
        unsupported.append("hold_altitude_msl")
    for label in ("start", "goal"):
        if str(request[label].get("alt_reference") or "MSL").upper() != "MSL":
            unsupported.append(f"{label}.alt_reference")
    if unsupported:
        raise ValueError(
            "sinir gecisli rotalar simdilik su alanlari desteklemiyor: "
            + ", ".join(unsupported)
        )

    formation_offsets, line_offsets, _ = _formation_offsets_from_request(request)
    from global_route import GlobalRegionCoordinator

    return GlobalRegionCoordinator(catalog, pool).plan(
        mission_id,
        start,
        goal,
        csv_path,
        mission_ceiling_msl=request.get("mission_ceiling_msl"),
        formation_offsets=formation_offsets,
        line_offsets=line_offsets,
    )


__all__ = [
    "plan_uav_mission",
    "plan_uav_mission_auto",
    "global_routing_status",
    "ensure_global_routing_ready",
    "routing_database_report_lines",
    "print_routing_database_report",
    "route_cache_stats",
    "UAVError",
    "NoPathError",
    "STORE_PATH",
    "DEM_DIR",
    "CFG",
    "PLANNER_PROFILE",
]
