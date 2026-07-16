"""Generates FLAT (zero-elevation) quantized-mesh placeholder tiles for the
Western Hemisphere (x=0 side of the TMS/geographic tiling scheme) into
public/assets/terrain/.

Why this exists: generate_turkey_terrain.py HARDCODES level 0 to only ever
write tile x=1 (see its `if z == 0: min_x = max_x = 1` branch) — since there is
no real DEM source for the Americas, x=0 was never written at any zoom level.
Cesium's terrain quadtree expects BOTH level-0 sibling tiles (x=0 and x=1) to
exist; with one missing entirely, the LOD/quadtree traversal breaks and
produces a torn/stretched mesh once the camera is far enough back to need
that tile (confirmed live: zoomed-out view showed a warped comet-tail shape
instead of a normal globe).

This script does NOT download or need any real elevation data — the whole
Western Hemisphere has no source DEM in this repo, so every sample is simply
0.0 (sea-level flat), same convention generate_turkey_terrain.py already uses
for any query point with no covering source raster. Only shallow zoom levels
are generated (MAX_Z below) since there is no real detail to show closer in
and no operational need for it in this Turkey-focused app — this only exists
so panning/zooming near that side of the globe renders a plain flat surface
instead of a rendering artifact.

Resumable (skips tiles already on disk) and updates layer.json's `available`
array to include the newly-written x=0 ranges alongside the existing x=1
(Turkey) ranges — does not touch or regenerate anything under x=1.
"""
import json
from pathlib import Path

import numpy as np
from quantized_mesh_encoder import encode

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "public" / "assets" / "terrain"
LAYER_JSON = OUT_DIR / "layer.json"

# Gercek veri yok, sadece "delik olmasin" diye duz bir yer tutucu -- z=10'a
# kadar cikmanin hicbir faydasi yok (goruntulenecek gercek detay yok), birkac
# sig seviye (kameranin o tarafa yaklastiginda bile duzgun bir yuzey gormesi
# icin) yeterli.
MIN_Z = 0
MAX_Z = 4
GRID_SIZE = 33  # generate_turkey_terrain.py ile AYNI (tutarli LOD gecisi icin)


def geographic_tile_bounds(z, x, y):
    tile_width = 180.0 / (2**z)
    minx = -180.0 + x * tile_width
    maxx = minx + tile_width
    maxy = 90.0 - y * tile_width
    miny = maxy - tile_width
    return minx, miny, maxx, maxy


def tms_y(z, cesium_y):
    return (2**z - 1) - cesium_y


def build_flat_mesh_for_tile(tile_bounds):
    minx, miny, maxx, maxy = tile_bounds
    xs = np.linspace(minx, maxx, GRID_SIZE)
    ys = np.linspace(maxy, miny, GRID_SIZE)
    lon_grid, lat_grid = np.meshgrid(xs, ys)
    heights = np.zeros_like(lon_grid, dtype=np.float32)  # tek veri kaynagi: yok -> hep 0.0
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
    if not LAYER_JSON.exists():
        raise FileNotFoundError(f"{LAYER_JSON} bulunamadi — once generate_turkey_terrain.py calistirilmis olmali.")
    with open(LAYER_JSON, encoding="utf-8") as f:
        layer = json.load(f)

    written = 0
    skipped = 0
    west_available = []
    for z in range(MIN_Z, MAX_Z + 1):
        # Bu semada z seviyesinde x, [0, 2^(z+1)-1] araligindadir; bati
        # yarikure HER ZAMAN alt yari: x in [0, 2^z - 1].
        max_x_west = 2**z - 1
        max_y = 2**z - 1
        tile_count = 0
        for x in range(0, max_x_west + 1):
            for y in range(0, max_y + 1):
                tile_bounds = geographic_tile_bounds(z, x, y)
                cesium_y = tms_y(z, y)
                out_path = OUT_DIR / str(z) / str(x) / f"{cesium_y}.terrain"
                if out_path.exists():
                    skipped += 1
                    tile_count += 1
                    continue
                positions, indices = build_flat_mesh_for_tile(tile_bounds)
                write_tile(z, x, cesium_y, positions, indices, bounds=tile_bounds)
                written += 1
                tile_count += 1
        west_available.append({"startX": 0, "startY": 0, "endX": max_x_west, "endY": max_y})
        print(f"z={z}: {tile_count} karo (bati yarikure, toplam yazilan: {written}, atlanan: {skipped})", flush=True)

    # available[z]'e bati (x=0 tarafi) araligini, MEVCUT dogu (x=1, Turkiye)
    # aralarigina DOKUNMADAN ekle.
    for z in range(MIN_Z, MAX_Z + 1):
        layer["available"][z] = [west_available[z], *layer["available"][z]]
    # MAX_Z'nin ustundeki (5-10) seviyelerde bati tarafi icin hicbir karo
    # yazilmadi -- onlarin available girisleri (sadece dogu/Turkiye) AYNEN kalir.

    with open(LAYER_JSON, "w", encoding="utf-8") as f:
        json.dump(layer, f, indent=2)

    print(f"\nTamamlandi. Yazilan: {written}, atlanan (zaten vardi): {skipped}")
    print(f"Guncellendi: {LAYER_JSON.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
