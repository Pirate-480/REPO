"""Fills gaps in simülasyon-backend/dem_turkey_raw/ where the Copernicus
GLO-30 AWS mirror is missing a 1x1deg cell (confirmed via direct S3
ListBucketResult query — e.g. Copernicus_DSM_COG_10_N39_00_E044_00_DEM,
which covers Ağrı Dağı/Mount Ararat, simply doesn't exist in that bucket).

Fallback source: AWS's public "elevation-tiles-prod" bucket, Terrarium-encoded
PNG tiles (Web Mercator slippy-tile scheme, no auth). For each missing 1x1deg
cell this downloads the covering Terrarium tiles at ZOOM, decodes elevation,
resamples into a north-up EPSG:4326 grid, and writes a GeoTIFF using the same
naming convention as the Copernicus tiles so generate_turkey_terrain.py picks
it up automatically with no further changes.
"""
import io
import math
import re
import urllib.request
from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import Affine

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "simülasyon-backend" / "dem_turkey_raw"
TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"

ZOOM = 11
TARGET_SIZE = 1200  # output raster pixels per degree (~93m/px at these latitudes)

LON_MIN, LON_MAX = 25, 45
LAT_MIN, LAT_MAX = 35, 43


def tile_name(lat, lon):
    ns = "N" if lat >= 0 else "S"
    ew = "E" if lon >= 0 else "W"
    return f"Copernicus_DSM_COG_10_{ns}{abs(lat):02d}_00_{ew}{abs(lon):03d}_00_DEM"


def find_missing_cells():
    missing = []
    for lat in range(LAT_MIN, LAT_MAX):
        for lon in range(LON_MIN, LON_MAX):
            path = OUT_DIR / f"{tile_name(lat, lon)}.tif"
            if not path.exists():
                missing.append((lat, lon))
    return missing


def lonlat_to_merc_px(lon, lat, z):
    world = 256 * (2**z)
    x = (lon + 180.0) / 360.0 * world
    lat_rad = math.radians(lat)
    y = (0.5 - math.log(math.tan(math.pi / 4 + lat_rad / 2)) / (2 * math.pi)) * world
    return x, y


def download_tile(z, x, y):
    n = 2**z
    if x < 0 or x >= n or y < 0 or y >= n:
        return None
    url = TERRARIUM_URL.format(z=z, x=x, y=y)
    try:
        with urllib.request.urlopen(url, timeout=20) as resp:
            data = resp.read()
    except Exception:
        return None
    with rasterio.io.MemoryFile(data) as mem:
        with mem.open() as ds:
            r = ds.read(1).astype(np.float64)
            g = ds.read(2).astype(np.float64)
            b = ds.read(3).astype(np.float64)
    return r * 256 + g + b / 256 - 32768


def build_mosaic(lat0, lon0, z):
    # padded by half a tile on each side so bilinear sampling near the cell
    # edges never falls outside the mosaic
    x0, y0 = lonlat_to_merc_px(lon0, lat0 + 1, z)  # NW corner (top-left)
    x1, y1 = lonlat_to_merc_px(lon0 + 1, lat0, z)  # SE corner (bottom-right)
    tx0, ty0 = int(x0 // 256) - 1, int(y0 // 256) - 1
    tx1, ty1 = int(x1 // 256) + 1, int(y1 // 256) + 1

    cols = tx1 - tx0 + 1
    rows = ty1 - ty0 + 1
    mosaic = np.zeros((rows * 256, cols * 256), dtype=np.float64)
    any_tile = False
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            elev = download_tile(z, tx, ty)
            if elev is None:
                continue
            any_tile = True
            r0 = (ty - ty0) * 256
            c0 = (tx - tx0) * 256
            mosaic[r0:r0 + 256, c0:c0 + 256] = elev
    if not any_tile:
        return None
    return mosaic, tx0, ty0


def fill_cell(lat0, lon0):
    result = build_mosaic(lat0, lon0, ZOOM)
    if result is None:
        print(f"  {tile_name(lat0, lon0)}: terrarium tarafında da veri yok, atlanıyor")
        return False
    mosaic, tx0, ty0 = result

    # target north-up EPSG:4326 grid for this 1x1deg cell
    n = TARGET_SIZE
    lons = np.linspace(lon0, lon0 + 1, n, endpoint=False) + 0.5 / n
    lats = np.linspace(lat0 + 1, lat0, n, endpoint=False) - 0.5 / n
    lon_grid, lat_grid = np.meshgrid(lons, lats)

    world = 256 * (2**ZOOM)
    px = (lon_grid + 180.0) / 360.0 * world - tx0 * 256
    lat_rad = np.radians(lat_grid)
    py = (0.5 - np.log(np.tan(np.pi / 4 + lat_rad / 2)) / (2 * np.pi)) * world - ty0 * 256

    rows, cols = mosaic.shape
    px = np.clip(px, 0, cols - 1.001)
    py = np.clip(py, 0, rows - 1.001)
    x0i = px.astype(np.int64)
    y0i = py.astype(np.int64)
    fx = px - x0i
    fy = py - y0i
    v00 = mosaic[y0i, x0i]
    v01 = mosaic[y0i, x0i + 1]
    v10 = mosaic[y0i + 1, x0i]
    v11 = mosaic[y0i + 1, x0i + 1]
    elevation = (v00 * (1 - fx) * (1 - fy) + v01 * fx * (1 - fy) +
                 v10 * (1 - fx) * fy + v11 * fx * fy).astype(np.float32)

    transform = Affine(1.0 / n, 0, lon0, 0, -1.0 / n, lat0 + 1)
    out_path = OUT_DIR / f"{tile_name(lat0, lon0)}.tif"
    with rasterio.open(
        out_path, "w", driver="GTiff", height=n, width=n, count=1,
        dtype=np.float32, crs="EPSG:4326", transform=transform,
    ) as dst:
        dst.write(elevation, 1)
    print(f"  {tile_name(lat0, lon0)}: terrarium'dan dolduruldu (min={elevation.min():.0f}m max={elevation.max():.0f}m)")
    return True


def main():
    missing = find_missing_cells()
    print(f"{len(missing)} eksik hücre bulundu.")
    filled = 0
    for lat, lon in missing:
        if fill_cell(lat, lon):
            filled += 1
    print(f"\nTamamlandı. {filled}/{len(missing)} hücre terrarium'dan dolduruldu.")


if __name__ == "__main__":
    main()
