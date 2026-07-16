"""Generates quantized-mesh terrain tiles for the whole Turkey bounding box
from the raw Copernicus GLO-30 tiles downloaded by download_turkey_dem.py
(simülasyon-backend/dem_turkey_raw/*.tif) into public/assets/terrain/.

Same tiling scheme/output format as generate_local_terrain.py (single-file
version), but generalized to sample across many source rasters and
vectorized with numpy — the original per-point Python loop does not scale
to country-sized coverage.

Resumable: tiles already written on disk are skipped, so an interrupted run
can just be re-launched.
"""
import math
import re
from collections import OrderedDict
from pathlib import Path

import numpy as np
import rasterio
from quantized_mesh_encoder import encode

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "simülasyon-backend" / "dem_turkey_raw"
OUT_DIR = ROOT / "public" / "assets" / "terrain"

MIN_Z = 0
MAX_Z = 10
GRID_SIZE = 33  # 32x32 cells, same as generate_local_terrain.py

TILE_NAME_RE = re.compile(r"Copernicus_DSM_COG_10_([NS])(\d{2})_00_([EW])(\d{3})_00_DEM\.tif")

_CACHE_MAX = 24
_source_cache: "OrderedDict[tuple[int, int], object]" = OrderedDict()


def discover_source_cells():
    """Returns {(lat, lon): path} for every successfully downloaded raw tile."""
    cells = {}
    for path in SRC_DIR.glob("*.tif"):
        m = TILE_NAME_RE.match(path.name)
        if not m:
            continue
        lat = int(m.group(2)) * (1 if m.group(1) == "N" else -1)
        lon = int(m.group(4)) * (1 if m.group(3) == "E" else -1)
        cells[(lat, lon)] = path
    return cells


def _load_source(lat, lon, cells):
    key = (lat, lon)
    if key in _source_cache:
        _source_cache.move_to_end(key)
        return _source_cache[key]
    path = cells.get(key)
    if path is None:
        _source_cache[key] = None
        return None
    with rasterio.open(path) as ds:
        arr = ds.read(1).astype(np.float32)
        transform = ds.transform
    _source_cache[key] = (arr, transform)
    if len(_source_cache) > _CACHE_MAX:
        _source_cache.popitem(last=False)
    return _source_cache[key]


def sample_grid(xs, ys, cells):
    """xs (lon, len N), ys (lat, len M) -> (M, N) elevation grid, vectorized
    per covering 1x1deg source cell (usually 1-4 cells per output tile)."""
    lon_grid, lat_grid = np.meshgrid(xs, ys)  # shape (M, N)
    heights = np.zeros_like(lon_grid, dtype=np.float32)
    lat_floor = np.floor(lat_grid).astype(int)
    lon_floor = np.floor(lon_grid).astype(int)
    unique_cells = {(int(a), int(b)) for a, b in zip(lat_floor.ravel(), lon_floor.ravel())}
    for lat_c, lon_c in unique_cells:
        src = _load_source(lat_c, lon_c, cells)
        if src is None:
            continue  # no data (open sea / outside dataset) -> stays 0
        arr, transform = src
        mask = (lat_floor == lat_c) & (lon_floor == lon_c)
        col = (lon_grid[mask] - transform.c) / transform.a
        row = (lat_grid[mask] - transform.f) / transform.e
        col_i = np.clip(np.round(col).astype(np.int64), 0, arr.shape[1] - 1)
        row_i = np.clip(np.round(row).astype(np.int64), 0, arr.shape[0] - 1)
        vals = arr[row_i, col_i]
        heights[mask] = np.where(np.isfinite(vals), vals, 0.0)
    return heights


def geographic_tile_bounds(z, x, y):
    tile_width = 180.0 / (2**z)
    minx = -180.0 + x * tile_width
    maxx = minx + tile_width
    maxy = 90.0 - y * tile_width
    miny = maxy - tile_width
    return minx, miny, maxx, maxy


def geographic_tile_index(z, lon, lat):
    tile_width = 180.0 / (2**z)
    x = int(math.floor((lon + 180.0) / tile_width))
    y = int(math.floor((90.0 - lat) / tile_width))
    x = max(0, min(x, 2 ** (z + 1) - 1))
    y = max(0, min(y, 2**z - 1))
    return x, y


def tms_y(z, cesium_y):
    return (2**z - 1) - cesium_y


def intersects(bounds_a, bounds_b):
    minx_a, miny_a, maxx_a, maxy_a = bounds_a
    minx_b, miny_b, maxx_b, maxy_b = bounds_b
    return not (maxx_a <= minx_b or minx_a >= maxx_b or maxy_a <= miny_b or miny_a >= maxy_b)


def build_mesh_for_tile(tile_bounds, cells):
    minx, miny, maxx, maxy = tile_bounds
    xs = np.linspace(minx, maxx, GRID_SIZE)
    ys = np.linspace(maxy, miny, GRID_SIZE)  # row 0 = north edge, matches idx = iy*GRID_SIZE+ix below
    heights = sample_grid(xs, ys, cells)

    lon_grid, lat_grid = np.meshgrid(xs, ys)
    positions = np.stack([lon_grid.ravel(), lat_grid.ravel(), heights.ravel()], axis=1).astype(np.float32)

    iy, ix = np.meshgrid(np.arange(GRID_SIZE - 1), np.arange(GRID_SIZE - 1), indexing="ij")
    tl = (iy * GRID_SIZE + ix).ravel()
    tr = tl + 1
    bl = ((iy + 1) * GRID_SIZE + ix).ravel()
    br = bl + 1
    triangles = np.empty((tl.size * 2, 3), dtype=np.int32)
    triangles[0::2] = np.stack([tl, bl, tr], axis=1)
    triangles[1::2] = np.stack([tr, bl, br], axis=1)
    return positions, triangles


def write_tile(z, x, cesium_y, positions, indices, bounds):
    tile_path = OUT_DIR / str(z) / str(x)
    tile_path.mkdir(parents=True, exist_ok=True)
    out_path = tile_path / f"{cesium_y}.terrain"
    with open(out_path, "wb") as f:
        encode(f, positions, indices, bounds=bounds)
    return out_path


def main():
    cells = discover_source_cells()
    if not cells:
        raise FileNotFoundError(
            f"Ham DEM karosu bulunamadı: {SRC_DIR} — önce scripts/download_turkey_dem.py çalıştırılmalı."
        )
    lats = [lat for lat, _ in cells]
    lons = [lon for _, lon in cells]
    # +1 çünkü Copernicus hücre adı, hücrenin GÜNEY-BATI köşesini adlandırır.
    dem_bounds_left, dem_bounds_right = min(lons), max(lons) + 1
    dem_bounds_bottom, dem_bounds_top = min(lats), max(lats) + 1
    dem_bounds = (dem_bounds_left, dem_bounds_bottom, dem_bounds_right, dem_bounds_top)
    print(f"{len(cells)} kaynak karo bulundu. Kapsama: {dem_bounds}")

    OUT_DIR.mkdir(parents=True, exist_ok=True)

    written = 0
    skipped_existing = 0
    for z in range(MIN_Z, MAX_Z + 1):
        min_x, min_y = geographic_tile_index(z, dem_bounds[0], dem_bounds[3])
        max_x, max_y = geographic_tile_index(z, dem_bounds[2], dem_bounds[1])
        min_x = max(min_x, 0)
        max_x = min(max_x, 2 ** (z + 1) - 1)
        min_y = max(min_y, 0)
        max_y = min(max_y, 2**z - 1)

        if z == 0:
            min_x = max_x = 1
            min_y = max_y = 0

        tile_count_at_z = 0
        for x in range(min_x, max_x + 1):
            for y in range(min_y, max_y + 1):
                tile_bounds = geographic_tile_bounds(z, x, y)
                if z != 0 and not intersects(tile_bounds, dem_bounds):
                    continue
                cesium_y = tms_y(z, y)
                out_path = OUT_DIR / str(z) / str(x) / f"{cesium_y}.terrain"
                if out_path.exists():
                    skipped_existing += 1
                    tile_count_at_z += 1
                    continue
                positions, indices = build_mesh_for_tile(tile_bounds, cells)
                write_tile(z, x, cesium_y, positions, indices, bounds=tile_bounds)
                written += 1
                tile_count_at_z += 1
        print(f"z={z}: {tile_count_at_z} karo (bu oturumda yazılan toplam: {written}, atlanan: {skipped_existing})", flush=True)

    available = []
    for z in range(MIN_Z, MAX_Z + 1):
        if z == 0:
            available.append([{"startX": 1, "startY": 0, "endX": 1, "endY": 0}])
            continue
        min_x = geographic_tile_index(z, dem_bounds[0], dem_bounds[3])[0]
        max_x = geographic_tile_index(z, dem_bounds[2], dem_bounds[1])[0]
        min_y = geographic_tile_index(z, dem_bounds[2], dem_bounds[1])[1]
        max_y = geographic_tile_index(z, dem_bounds[0], dem_bounds[3])[1]
        available.append([{"startX": min_x, "startY": min_y, "endX": max_x, "endY": max_y}])

    layer_json = {
        "tilejson": "2.2.0",
        "format": "quantized-mesh-1.0",
        "version": "1.0.0",
        "scheme": "tms",
        "projection": "EPSG:4326",
        "bounds": [-180.0, -90.0, 180.0, 90.0],
        "minzoom": MIN_Z,
        "maxzoom": MAX_Z,
        "tiles": ["{z}/{x}/{y}.terrain"],
        "available": available,
    }
    import json

    with open(OUT_DIR / "layer.json", "w", encoding="utf-8") as f:
        json.dump(layer_json, f, indent=2)
    print(f"\nTamamlandı. Yazılan: {written}, atlanan (zaten vardı): {skipped_existing}")
    print(f"Wrote {OUT_DIR.relative_to(ROOT) / 'layer.json'}")


if __name__ == "__main__":
    main()
