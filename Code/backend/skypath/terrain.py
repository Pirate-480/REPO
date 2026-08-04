"""DEM yukleme + metrik projeksiyon + bilinear arazi orneklemesi.

Kaynak: Copernicus GLO-90 1x1 derece GeoTIFF tile'lari (WGS84).
Tum planlama metrik CRS'te (PlannerConfig.metric_crs) yapilir; DEM once bu
uzaya reprojekte edilir (belge §2).
"""
from __future__ import annotations

import math
import os
import re
import threading
from collections import OrderedDict
from pathlib import Path

import numpy as np
from pyproj import Transformer

from .config import PlannerConfig

_TILE_RE = re.compile(
    r"Copernicus_DSM_\d+_([NS])(\d+)_00_([EW])(\d+)_00_DEM\.tif$", re.IGNORECASE
)


class TerrainGrid:
    """Metrik uzayda duzenli heightmap.

    z[iy, ix] degeri (x0 + ix*res, y0 + iy*res) noktasindaki arazi yuksekligi
    (MSL, metre). Deniz / veri yok = 0.
    """

    def __init__(self, x0: float, y0: float, res_m: float, z: np.ndarray):
        self.x0 = float(x0)
        self.y0 = float(y0)
        self.res = float(res_m)
        self.z = np.ascontiguousarray(z, dtype=np.float32)
        self.ny, self.nx = self.z.shape

    @property
    def x1(self) -> float:
        return self.x0 + (self.nx - 1) * self.res

    @property
    def y1(self) -> float:
        return self.y0 + (self.ny - 1) * self.res

    def sample(self, xs, ys) -> np.ndarray:
        """Bilinear arazi orneklemesi. Grid disina tasan sorgular kenara kirpilir."""
        xs = np.asarray(xs, dtype=np.float64)
        ys = np.asarray(ys, dtype=np.float64)
        fx = np.clip((xs - self.x0) / self.res, 0.0, self.nx - 1.000001)
        fy = np.clip((ys - self.y0) / self.res, 0.0, self.ny - 1.000001)
        ix = fx.astype(np.int64)
        iy = fy.astype(np.int64)
        tx = fx - ix
        ty = fy - iy
        z00 = self.z[iy, ix]
        z10 = self.z[iy, ix + 1]
        z01 = self.z[iy + 1, ix]
        z11 = self.z[iy + 1, ix + 1]
        return (
            z00 * (1 - tx) * (1 - ty)
            + z10 * tx * (1 - ty)
            + z01 * (1 - tx) * ty
            + z11 * tx * ty
        ).astype(np.float64)

    def sample_one(self, x: float, y: float) -> float:
        """`sample()`'in tek-nokta kolaylik sarmalayicisi (skalar sonuc doner)."""
        return float(self.sample(np.array([x]), np.array([y]))[0])

    def in_bounds(self, xs, ys, tol_cells: float = 1.0) -> np.ndarray:
        """xs,ys grid'in GERCEKTEN kapsadigi alanin icinde mi (kucuk bir
        hucre-toleransiyla, kayan nokta/kenar orneklemesi icin).

        `sample()` kapsam disi sorgulari sessizce kenara kirpar (yukarida
        belgelendi) — bu, offline/ic hesaplarda faydali bir sayisal
        yakinsatma olsa da, guvenlik kontrolleri (Validator) kapsam disi bir
        noktayi/segmenti asla "guvenli" saymamalidir: kirpilan deger o
        konumun GERCEK arazi yuksekligi degildir. Cagiran taraf bu metodu
        `sample()`'dan ONCE kontrol etmelidir.
        """
        xs = np.asarray(xs, dtype=np.float64)
        ys = np.asarray(ys, dtype=np.float64)
        fx = (xs - self.x0) / self.res
        fy = (ys - self.y0) / self.res
        return (
            (fx >= -tol_cells) & (fx <= (self.nx - 1) + tol_cells)
            & (fy >= -tol_cells) & (fy <= (self.ny - 1) + tol_cells)
        )


class CanonicalTerrainGrid:
    """Onceden uretilmis canonical terrain mosaic'ini kopyasiz okuyan grid.

    `TerrainGrid` ile ayni sample sozlesmesini saglar; farki `z` dizisinin
    memory-map olmasi ve constructor'in bu 1+ GiB diziyi kopyalamamasidir.
    """

    def __init__(self, binary_path: str | Path, manifest_path: str | Path):
        import json

        self.binary_path = Path(binary_path)
        self.manifest_path = Path(manifest_path)
        manifest = json.loads(self.manifest_path.read_text(encoding="utf-8"))
        if manifest.get("schema") != "canonical-terrain-mosaic-v1":
            raise ValueError("desteklenmeyen canonical terrain manifest")
        if self.binary_path.stat().st_size != int(manifest["binary_bytes"]):
            raise ValueError("canonical terrain binary boyutu manifest ile uyusmuyor")
        self.x0 = float(manifest["x0"])
        self.y0 = float(manifest["y0"])
        self.res = float(manifest["res_m"])
        self.nx = int(manifest["nx"])
        self.ny = int(manifest["ny"])
        self.z = np.memmap(self.binary_path, mode="r", dtype=np.float32, shape=(self.ny, self.nx))

    @property
    def x1(self) -> float:
        return self.x0 + (self.nx - 1) * self.res

    @property
    def y1(self) -> float:
        return self.y0 + (self.ny - 1) * self.res

    def sample(self, xs, ys) -> np.ndarray:
        """Bilinear arazi orneklemesi; bkz. `TerrainGrid.sample` (ayni sozlesme, mmap kaynak)."""
        xs = np.asarray(xs, dtype=np.float64)
        ys = np.asarray(ys, dtype=np.float64)
        fx = np.clip((xs - self.x0) / self.res, 0.0, self.nx - 1.000001)
        fy = np.clip((ys - self.y0) / self.res, 0.0, self.ny - 1.000001)
        ix, iy = fx.astype(np.int64), fy.astype(np.int64)
        tx, ty = fx - ix, fy - iy
        z00 = self.z[iy, ix]
        z10 = self.z[iy, ix + 1]
        z01 = self.z[iy + 1, ix]
        z11 = self.z[iy + 1, ix + 1]
        return (
            z00 * (1 - tx) * (1 - ty) + z10 * tx * (1 - ty)
            + z01 * (1 - tx) * ty + z11 * tx * ty
        ).astype(np.float64)

    def sample_one(self, x: float, y: float) -> float:
        """`sample()`'in tek-nokta kolaylik sarmalayicisi (skalar sonuc doner)."""
        return float(self.sample(np.array([x]), np.array([y]))[0])

    def in_bounds(self, xs, ys, tol_cells: float = 1.0) -> np.ndarray:
        """Bkz. `TerrainGrid.in_bounds` — ayni sozlesme."""
        xs = np.asarray(xs, dtype=np.float64)
        ys = np.asarray(ys, dtype=np.float64)
        fx = (xs - self.x0) / self.res
        fy = (ys - self.y0) / self.res
        return (
            (fx >= -tol_cells) & (fx <= (self.nx - 1) + tol_cells)
            & (fy >= -tol_cells) & (fy <= (self.ny - 1) + tol_cells)
        )


def make_canonical_terrain_fn(binary_path: str | Path, manifest_path: str | Path):
    """PlannerService icin tek, onceden isinmis canonical terrain fonksiyonu."""
    terrain = CanonicalTerrainGrid(binary_path, manifest_path)

    def fn(_bbox):
        return terrain

    return fn


def find_dem_tiles(dem_dir: str | Path) -> dict[tuple[int, int], Path]:
    """Dizindeki Copernicus tile'larini (lat, lon) -> path haritasina cikarir."""
    tiles: dict[tuple[int, int], Path] = {}
    for p in Path(dem_dir).glob("*.tif"):
        m = _TILE_RE.search(p.name)
        if not m:
            continue
        lat = int(m.group(2)) * (1 if m.group(1).upper() == "N" else -1)
        lon = int(m.group(4)) * (1 if m.group(3).upper() == "E" else -1)
        tiles[(lat, lon)] = p
    return tiles


# P0 enstrumantasyonu: "GeoTIFF'ler her sorguda yeniden mi decode ediliyor?"
# teshisini dogrulamak icin sayaclar (bkz. HIZLANDIRMA_PLANI.md).
LOAD_STATS = {
    "loads": 0, "geotiff_opens": 0,
    "chunk_hits": 0, "chunk_misses": 0, "chunk_evictions": 0,
}

# 90 m DEM'de 1024x1024 hucre = 92.16 km. Boyut resolution'in tam kati oldugu
# icin tum chunk'lar tek, global metrik kafeste kusursuz birlesir. 512'lik
# chunk uzun koridorda ayni kaynak GeoTIFF'leri cok fazla tekrar aciyordu;
# bu boyut kaynak/projeksiyon sayisini azaltirken tek chunk'i ~4 MiB tutar.
_TERRAIN_CHUNK_CELLS = 1024
# Buyuk-olcek calisma icin genisletildi (bkz. proje hafizasi "Large-scale
# roadmap" — binlerce ucak/cok sayida eszamanli mission hedefi): daha fazla
# Eszamanli planlama ayni chunk'lari tekrar tekrar diskten/GeoTIFF'ten
# okumak yerine sicak tutar; 64 giris worker basina yaklasik 256 MiB'dir.
# Config-centralization pass: env-driven, no key-alignment implication (pure
# LRU eviction ceiling) — unlike _TERRAIN_CHUNK_CELLS above, which stays a
# hardcoded constant because changing it breaks cache-key alignment with
# already-cached chunks. Self-contained env read, same pattern as
# resident.py's UAV_RESIDENT_DERIVED_CACHE_BYTES; mirrored (read-only, for
# review) in Code/backend/config.py's UavEngineConfig.
_TERRAIN_CHUNK_CACHE_MAX = int(os.environ.get("UAV_TERRAIN_CHUNK_CACHE_MAX_ENTRIES", "64"))  # ~256 MiB terrain dizisi tavani.
_terrain_chunk_cache: OrderedDict[tuple, TerrainGrid] = OrderedDict()
_terrain_cache_lock = threading.RLock()
_DEM_SOURCE_CACHE_MAX = int(os.environ.get("UAV_TERRAIN_DEM_SOURCE_CACHE_MAX", "32"))
_dem_source_cache: OrderedDict[str, object] = OrderedDict()


def aligned_terrain_bounds(
    bbox_metric: tuple[float, float, float, float], res_m: float,
) -> tuple[float, float, float, float]:
    """BBox'i metrik CRS'te sabit DEM ornekleme kafesine genislet.

    Offline tile build ile runtime koridoru farkli bbox'lar ister. Ornekleme
    kafesi bbox'a gore kayarsa ayni (x, y) icin iki farkli bilinear yukseklik
    uretilir; statik olarak guvenli bir grid node'u raw gate'te reddedilebilir.
    Kafesi (0, 0) metrik orijinine sabitlemek, ortusen her terrain yuklemesinin
    ayni noktalarda ayni raster degerini tasimasini saglar.
    """
    if res_m <= 0:
        raise ValueError("terrain grid resolution pozitif olmali")
    xmin, ymin, xmax, ymax = map(float, bbox_metric)
    if xmax < xmin or ymax < ymin:
        raise ValueError("terrain bbox sirasi gecersiz")
    return (
        math.floor(xmin / res_m) * res_m,
        math.floor(ymin / res_m) * res_m,
        math.ceil(xmax / res_m) * res_m,
        math.ceil(ymax / res_m) * res_m,
    )


def _cached_dem_source(rasterio, path: Path):
    """Ayni uzun koridorda tekrar eden GeoTIFF acilislarini sinirla.

    Bu fonksiyon terrain-cache kilidi altinda cagrilir. Dataset handle'lari
    LRU'dan cikarken kapatilir; boylece cache hem dosya tanimlayici hem RAM
    acisindan sinirlidir.
    """
    key = str(path.resolve())
    cached = _dem_source_cache.get(key)
    if cached is not None:
        _dem_source_cache.move_to_end(key)
        return cached
    source = rasterio.open(path)
    LOAD_STATS["geotiff_opens"] += 1
    _dem_source_cache[key] = source
    while len(_dem_source_cache) > _DEM_SOURCE_CACHE_MAX:
        _, old = _dem_source_cache.popitem(last=False)
        old.close()
    return source


def clear_terrain_caches() -> None:
    with _terrain_cache_lock:
        _terrain_chunk_cache.clear()
        while _dem_source_cache:
            _, source = _dem_source_cache.popitem(last=False)
            source.close()


def _load_aligned_terrain(
    bbox_metric: tuple[float, float, float, float],
    cfg: PlannerConfig,
    dem_dir: str | Path,
    res_m: float = 90.0,
) -> TerrainGrid:
    """bbox (xmin, ymin, xmax, ymax, metrik) icin DEM'i metrik grid'e reprojekte eder.

    Eksik tile (deniz) ve nodata -> 0 m.
    """
    import rasterio
    from rasterio.warp import Resampling, reproject
    from rasterio.transform import from_origin

    xmin, ymin, xmax, ymax = aligned_terrain_bounds(bbox_metric, res_m)
    to_wgs = Transformer.from_crs(cfg.metric_crs, "EPSG:4326", always_xy=True)

    # bbox kenarlarini ornekleyerek WGS84 zarfini bul (kose-donusumu yetmez, LCC egri)
    xs = np.linspace(xmin, xmax, 32)
    ys = np.linspace(ymin, ymax, 32)
    bx = np.concatenate([xs, xs, np.full(32, xmin), np.full(32, xmax)])
    by = np.concatenate([np.full(32, ymin), np.full(32, ymax), ys, ys])
    lons, lats = to_wgs.transform(bx, by)
    lon0, lon1 = math.floor(min(lons)), math.floor(max(lons))
    lat0, lat1 = math.floor(min(lats)), math.floor(max(lats))

    LOAD_STATS["loads"] += 1
    tiles = find_dem_tiles(dem_dir)
    src_paths = []
    for lat in range(lat0, lat1 + 1):
        for lon in range(lon0, lon1 + 1):
            p = tiles.get((lat, lon))
            if p is not None:
                src_paths.append(p)
    if not src_paths:
        # tamamen deniz / veri disi bolge: duz 0 arazi
        nx = max(2, int(round((xmax - xmin) / res_m)) + 1)
        ny = max(2, int(round((ymax - ymin) / res_m)) + 1)
        return TerrainGrid(xmin, ymin, res_m, np.zeros((ny, nx), np.float32))

    nx = max(2, int(round((xmax - xmin) / res_m)) + 1)
    ny = max(2, int(round((ymax - ymin) / res_m)) + 1)
    # rasterio north-up bekler: dst satir 0 = ymax
    dst = np.zeros((ny, nx), np.float32)
    dst_transform = from_origin(xmin - res_m / 2, ymax + res_m / 2, res_m, res_m)
    # Kaynaklari once bbox'a bagli bir mozaikte birlestirmek ayni metrik
    # noktada farkli bilinear sonuc uretebiliyordu. Her GeoTIFF'i sabit hedef
    # kafese dogrudan reprojekte ediyoruz; bu nedenle source zarfina/eklenen
    # komsu karo sayisina bakmaksizin ortak noktanin yukseltisi aynidir.
    for path in src_paths:
        warped = np.full((ny, nx), np.nan, dtype=np.float32)
        src = _cached_dem_source(rasterio, path)
        reproject(
            source=rasterio.band(src, 1),
            destination=warped,
            src_transform=src.transform,
            src_crs=src.crs,
            dst_transform=dst_transform,
            dst_crs=cfg.metric_crs,
            resampling=Resampling.bilinear,
            src_nodata=src.nodata,
            dst_nodata=np.nan,
            init_dest_nodata=True,
        )
        valid = np.isfinite(warped)
        # DEM karolari yalniz sinirda overlap eder; olasi bir overlap'te daha
        # yuksek zemin secmek emniyet acisindan muhafazakardir.
        dst[valid] = np.maximum(dst[valid], warped[valid])
    dst[~np.isfinite(dst)] = 0.0
    np.maximum(dst, 0.0, out=dst)  # deniz alti/nodata negatiflerini 0'a sabitle
    return TerrainGrid(xmin, ymin, res_m, dst[::-1].copy())  # satir 0 = ymin


def _terrain_chunk_key(
    dem_dir: str | Path, cfg: PlannerConfig, res_m: float, cx: int, cy: int,
) -> tuple:
    return (str(Path(dem_dir).resolve()), cfg.metric_crs, float(res_m), int(cx), int(cy))


def _load_terrain_chunk(
    dem_dir: str | Path, cfg: PlannerConfig, res_m: float, cx: int, cy: int,
) -> TerrainGrid:
    """Sabit kimlikli bir terrain chunk'ini LRU'dan al ya da ayni kafeste kur."""
    key = _terrain_chunk_key(dem_dir, cfg, res_m, cx, cy)
    with _terrain_cache_lock:
        cached = _terrain_chunk_cache.get(key)
        if cached is not None:
            _terrain_chunk_cache.move_to_end(key)
            LOAD_STATS["chunk_hits"] += 1
            return cached

        # Kilit altinda kurulum: ayni chunk'in iki paralel istekte farkli
        # array olarak uretilmesini ve LRU hesaplarinin yarismasini engeller.
        span = _TERRAIN_CHUNK_CELLS * res_m
        bbox = (cx * span, cy * span, (cx + 1) * span, (cy + 1) * span)
        chunk = _load_aligned_terrain(bbox, cfg, dem_dir, res_m)
        LOAD_STATS["chunk_misses"] += 1
        _terrain_chunk_cache[key] = chunk
        while len(_terrain_chunk_cache) > _TERRAIN_CHUNK_CACHE_MAX:
            _terrain_chunk_cache.popitem(last=False)
            LOAD_STATS["chunk_evictions"] += 1
        return chunk


def load_terrain(
    bbox_metric: tuple[float, float, float, float],
    cfg: PlannerConfig,
    dem_dir: str | Path,
    res_m: float = 90.0,
) -> TerrainGrid:
    """İstenen alanı sabit-hizalı, LRU-cache'li terrain chunk'larından birleştir.

    Aynı metrik nokta hangi offline tile veya runtime koridor zarfından istenirse
    istensin, aynı kanonik chunk'tan gelir. Bu, statik graph doğrulamasıyla raw
    gate'in DEM yüzeyini bit-eşdeğer yapar.
    """
    xmin, ymin, xmax, ymax = aligned_terrain_bounds(bbox_metric, res_m)
    span = _TERRAIN_CHUNK_CELLS * res_m
    cx0, cy0 = math.floor(xmin / span), math.floor(ymin / span)
    # xmax/ymax tam chunk sinirindaysa bir sonraki chunk'a gerek yoktur.
    cx1 = math.floor((xmax - 1e-9) / span)
    cy1 = math.floor((ymax - 1e-9) / span)
    out_x0, out_y0 = cx0 * span, cy0 * span
    out_x1, out_y1 = (cx1 + 1) * span, (cy1 + 1) * span
    width = (cx1 - cx0) * _TERRAIN_CHUNK_CELLS + _TERRAIN_CHUNK_CELLS + 1
    height = (cy1 - cy0) * _TERRAIN_CHUNK_CELLS + _TERRAIN_CHUNK_CELLS + 1
    z = np.zeros((height, width), dtype=np.float32)
    for cx in range(cx0, cx1 + 1):
        for cy in range(cy0, cy1 + 1):
            chunk = _load_terrain_chunk(dem_dir, cfg, res_m, cx, cy)
            ix = (cx - cx0) * _TERRAIN_CHUNK_CELLS
            iy = (cy - cy0) * _TERRAIN_CHUNK_CELLS
            z[iy:iy + _TERRAIN_CHUNK_CELLS + 1, ix:ix + _TERRAIN_CHUNK_CELLS + 1] = chunk.z
    return TerrainGrid(out_x0, out_y0, res_m, z)


def wgs84_to_metric(cfg: PlannerConfig):
    """WGS84 (lon, lat) -> `cfg.metric_crs` donusturucusu (always_xy sirasiyla)."""
    return Transformer.from_crs("EPSG:4326", cfg.metric_crs, always_xy=True)


def metric_to_wgs84(cfg: PlannerConfig):
    """`cfg.metric_crs` -> WGS84 (lon, lat) donusturucusu (always_xy sirasiyla)."""
    return Transformer.from_crs(cfg.metric_crs, "EPSG:4326", always_xy=True)
