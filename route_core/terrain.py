"""DEM yukleme + metrik projeksiyon + bilinear arazi orneklemesi.

Kaynak: Copernicus GLO-90 1x1 derece GeoTIFF tile'lari (WGS84).
Tum planlama metrik CRS'te (PlannerConfig.metric_crs) yapilir; DEM once bu
uzaya reprojekte edilir (belge §2).
"""
from __future__ import annotations

import math
import re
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
        return float(self.sample(np.array([x]), np.array([y]))[0])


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


def load_terrain(
    bbox_metric: tuple[float, float, float, float],
    cfg: PlannerConfig,
    dem_dir: str | Path,
    res_m: float = 90.0,
) -> TerrainGrid:
    """bbox (xmin, ymin, xmax, ymax, metrik) icin DEM'i metrik grid'e reprojekte eder.

    Eksik tile (deniz) ve nodata -> 0 m.
    """
    import rasterio
    from rasterio.merge import merge as rio_merge
    from rasterio.warp import Resampling, reproject
    from rasterio.transform import from_origin

    xmin, ymin, xmax, ymax = bbox_metric
    to_wgs = Transformer.from_crs(cfg.metric_crs, "EPSG:4326", always_xy=True)

    # bbox kenarlarini ornekleyerek WGS84 zarfini bul (kose-donusumu yetmez, LCC egri)
    xs = np.linspace(xmin, xmax, 32)
    ys = np.linspace(ymin, ymax, 32)
    bx = np.concatenate([xs, xs, np.full(32, xmin), np.full(32, xmax)])
    by = np.concatenate([np.full(32, ymin), np.full(32, ymax), ys, ys])
    lons, lats = to_wgs.transform(bx, by)
    lon0, lon1 = math.floor(min(lons)), math.floor(max(lons))
    lat0, lat1 = math.floor(min(lats)), math.floor(max(lats))

    tiles = find_dem_tiles(dem_dir)
    srcs = []
    for lat in range(lat0, lat1 + 1):
        for lon in range(lon0, lon1 + 1):
            p = tiles.get((lat, lon))
            if p is not None:
                srcs.append(rasterio.open(p))
    if not srcs:
        # tamamen deniz / veri disi bolge: duz 0 arazi
        nx = max(2, int(round((xmax - xmin) / res_m)) + 1)
        ny = max(2, int(round((ymax - ymin) / res_m)) + 1)
        return TerrainGrid(xmin, ymin, res_m, np.zeros((ny, nx), np.float32))

    try:
        mosaic, src_transform = rio_merge(srcs, nodata=0.0)
        src_crs = srcs[0].crs
    finally:
        for s in srcs:
            s.close()
    src_arr = mosaic[0].astype(np.float32)
    src_arr[~np.isfinite(src_arr)] = 0.0

    nx = max(2, int(round((xmax - xmin) / res_m)) + 1)
    ny = max(2, int(round((ymax - ymin) / res_m)) + 1)
    # rasterio north-up bekler: dst satir 0 = ymax
    dst = np.zeros((ny, nx), np.float32)
    dst_transform = from_origin(xmin - res_m / 2, ymax + res_m / 2, res_m, res_m)
    reproject(
        source=src_arr,
        destination=dst,
        src_transform=src_transform,
        src_crs=src_crs,
        dst_transform=dst_transform,
        dst_crs=cfg.metric_crs,
        resampling=Resampling.bilinear,
        src_nodata=None,
        dst_nodata=0.0,
    )
    dst[~np.isfinite(dst)] = 0.0
    np.maximum(dst, 0.0, out=dst)  # deniz alti/nodata negatiflerini 0'a sabitle
    return TerrainGrid(xmin, ymin, res_m, dst[::-1].copy())  # satir 0 = ymin


def wgs84_to_metric(cfg: PlannerConfig):
    return Transformer.from_crs("EPSG:4326", cfg.metric_crs, always_xy=True)


def metric_to_wgs84(cfg: PlannerConfig):
    return Transformer.from_crs(cfg.metric_crs, "EPSG:4326", always_xy=True)
