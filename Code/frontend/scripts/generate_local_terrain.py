import math
from pathlib import Path

import numpy as np
import rasterio
from quantized_mesh_encoder import encode
from rasterio.enums import Resampling

ROOT = Path(__file__).resolve().parent.parent
SRC_TIF = ROOT / "simülasyon-backend" / "terrain.tif"
OUT_DIR = ROOT / "public" / "assets" / "terrain"

# Tile grid settings. Generate a full fallback root tile for 0..180° and
# higher-resolution tiles only where the DEM is present.
MIN_Z = 0
MAX_Z = 10
GRID_SIZE = 33  # 32x32 cells


def geographic_tile_bounds(z, x, y):
    tile_width = 180.0 / (2**z)
    tile_height = 180.0 / (2**z)
    minx = -180.0 + x * tile_width
    maxx = minx + tile_width
    maxy = 90.0 - y * tile_height
    miny = maxy - tile_height
    return minx, miny, maxx, maxy


def geographic_tile_index(z, lon, lat):
    tile_width = 180.0 / (2**z)
    x = int(math.floor((lon + 180.0) / tile_width))
    y = int(math.floor((90.0 - lat) / tile_width))
    x = max(0, min(x, 2**(z + 1) - 1))
    y = max(0, min(y, 2**z - 1))
    return x, y


def tms_y(z, cesium_y):
    return (2**z - 1) - cesium_y


def intersects(bounds_a, bounds_b):
    minx_a, miny_a, maxx_a, maxy_a = bounds_a
    minx_b, miny_b, maxx_b, maxy_b = bounds_b
    return not (maxx_a <= minx_b or minx_a >= maxx_b or maxy_a <= miny_b or miny_a >= maxy_b)


def build_mesh_for_tile(tile_bounds, dem_data, dem_transform, dem_shape):
    minx, miny, maxx, maxy = tile_bounds
    xs = np.linspace(minx, maxx, GRID_SIZE)
    ys = np.linspace(maxy, miny, GRID_SIZE)

    heights = np.zeros((GRID_SIZE, GRID_SIZE), dtype=np.float32)

    for iy, lat in enumerate(ys):
        for ix, lon in enumerate(xs):
            try:
                row, col = rasterio.transform.rowcol(dem_transform, lon, lat)
            except Exception:
                row, col = -1, -1
            if 0 <= row < dem_shape[0] and 0 <= col < dem_shape[1]:
                heights[iy, ix] = dem_data[row, col]
            else:
                heights[iy, ix] = 0.0

    positions = np.empty((GRID_SIZE * GRID_SIZE, 3), dtype=np.float32)
    triangles = []
    idx = 0
    for iy, lat in enumerate(ys):
        for ix, lon in enumerate(xs):
            positions[idx, 0] = lon
            positions[idx, 1] = lat
            positions[idx, 2] = float(heights[iy, ix])
            idx += 1

    for iy in range(GRID_SIZE - 1):
        for ix in range(GRID_SIZE - 1):
            tl = iy * GRID_SIZE + ix
            tr = tl + 1
            bl = (iy + 1) * GRID_SIZE + ix
            br = bl + 1
            triangles.append([tl, bl, tr])
            triangles.append([tr, bl, br])

    indices = np.array(triangles, dtype=np.int32)
    return positions, indices


def write_tile(z, x, cesium_y, positions, indices, bounds):
    tile_path = OUT_DIR / str(z) / str(x)
    tile_path.mkdir(parents=True, exist_ok=True)
    out_path = tile_path / f"{cesium_y}.terrain"
    with open(out_path, "wb") as f:
        encode(f, positions, indices, bounds=bounds)
    print(f"Wrote {out_path.relative_to(ROOT)}")


def main():
    if not SRC_TIF.exists():
        raise FileNotFoundError(f"Source DEM not found: {SRC_TIF}")

    with rasterio.open(SRC_TIF) as ds:
        dem_data = ds.read(1, out_shape=(ds.height, ds.width), resampling=Resampling.bilinear)
        dem_transform = ds.transform
        dem_shape = dem_data.shape
        dem_bounds = ds.bounds

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for z in range(MIN_Z, MAX_Z + 1):
        tile_width = 180.0 / (2**z)
        min_x, min_y = geographic_tile_index(z, dem_bounds.left, dem_bounds.top)
        max_x, max_y = geographic_tile_index(z, dem_bounds.right, dem_bounds.bottom)
        min_x = max(min_x, 0)
        max_x = min(max_x, 2**(z + 1) - 1)
        min_y = max(min_y, 0)
        max_y = min(max_y, 2**z - 1)

        if z == 0:
            min_x = max_x = 1
            min_y = max_y = 0

        for x in range(min_x, max_x + 1):
            for y in range(min_y, max_y + 1):
                tile_bounds = geographic_tile_bounds(z, x, y)
                if z != 0 and not intersects(tile_bounds, dem_bounds):
                    continue
                positions, indices = build_mesh_for_tile(tile_bounds, dem_data, dem_transform, dem_shape)
                cesium_y = tms_y(z, y)
                write_tile(z, x, cesium_y, positions, indices, bounds=tile_bounds)

    available = []
    for z in range(MIN_Z, MAX_Z + 1):
        if z == 0:
            available.append([{"startX": 1, "startY": 0, "endX": 1, "endY": 0}])
            continue
        min_x = geographic_tile_index(z, dem_bounds.left, dem_bounds.top)[0]
        max_x = geographic_tile_index(z, dem_bounds.right, dem_bounds.bottom)[0]
        min_y = geographic_tile_index(z, dem_bounds.right, dem_bounds.bottom)[1]
        max_y = geographic_tile_index(z, dem_bounds.left, dem_bounds.top)[1]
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
    print(f"Wrote {OUT_DIR.relative_to(ROOT) / 'layer.json'}")


if __name__ == "__main__":
    main()
