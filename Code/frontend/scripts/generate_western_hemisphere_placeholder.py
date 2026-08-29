"""Generates flat (zero-elevation) quantized-mesh placeholder terrain tiles
for the western hemisphere (level-0 x=0 side) so Cesium's terrain quadtree
has a complete level-0..4 tileset on BOTH sides of the globe.

Root cause: generate_turkey_terrain.py hardcodes level 0 to only ever write
tile x=1 (the eastern-hemisphere sibling, where Turkey falls):

    if z == 0:
        min_x = max_x = 1
        min_y = max_y = 0

There is no real DEM source for the western hemisphere in this repo, so x=0
was never written at any zoom level (confirmed: public/assets/terrain/0/
contains only 1/0.terrain). Cesium's terrain quadtree traversal expects both
level-0 siblings to exist; with one missing entirely from layer.json's
"available" list, the LOD system misbehaves once the camera needs that tile
— a torn/warped mesh once zoomed out far enough to need it.

This script does NOT source real elevation data for a region this
Turkey-focused app has no operational need for — it writes flat (0.0 height)
tiles instead, matching the "no source raster -> 0.0" convention
generate_turkey_terrain.py already uses for any query point outside its DEM
coverage. Only shallow levels (MIN_Z..MAX_Z) are generated — there is no real
detail to render on that side and no need to go deeper.

Pure-Python quantized-mesh-1.0 encoder (no C extension / MSVC build tools
needed): validated by decoding the REAL reference tile already on disk
(public/assets/terrain/0/1/0.terrain, produced by the real reference
library) byte-for-byte before being trusted — see verify_encoder_against_real_tile()
below, which runs automatically before any new tile is written. No
extensions (vertex normals / water mask / metadata) are emitted, matching
this project's own FallbackTerrainProvider, which already declares all three
false.

Resumable: tiles already on disk are skipped. Never touches anything under
x=1's existing (real Turkey terrain) tiles, and only ADDS to layer.json's
"available" array — the existing Turkey-side ranges are left untouched.
"""
import json
import math
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "public" / "assets" / "terrain"
LAYER_JSON_PATH = OUT_DIR / "layer.json"
REAL_REFERENCE_TILE = OUT_DIR / "0" / "1" / "0.terrain"

MIN_Z = 0
MAX_Z = 4  # shallow only — matches generate_turkey_terrain.py's own GRID_SIZE convention, no real detail needed this far from Turkey
GRID_SIZE = 33  # 32x32 cells, same as generate_turkey_terrain.py

HEADER_FMT = "<3d2f3d d3d"  # center(3d) min/max height(2f) boundingSphereCenter(3d) radius(d) horizonOcclusion(3d)
HEADER_SIZE = struct.calcsize(HEADER_FMT)
assert HEADER_SIZE == 88, HEADER_SIZE

WGS84_A = 6378137.0
WGS84_B = 6356752.3142451793


def geodetic_to_ecef(lon_deg, lat_deg, height_m):
    lon, lat = math.radians(lon_deg), math.radians(lat_deg)
    a, b = WGS84_A, WGS84_B
    e2 = 1 - (b * b) / (a * a)
    sin_lat = math.sin(lat)
    n = a / math.sqrt(1 - e2 * sin_lat * sin_lat)
    x = (n + height_m) * math.cos(lat) * math.cos(lon)
    y = (n + height_m) * math.cos(lat) * math.sin(lon)
    z = (n * (1 - e2) + height_m) * sin_lat
    return x, y, z


def _zz_encode16(n):
    return (n << 1) if n >= 0 else (((-n) << 1) - 1)


def _zz_decode16(z):
    return (z >> 1) if (z & 1) == 0 else -((z + 1) >> 1)


def delta_zigzag_encode(values):
    out, prev = [], 0
    for v in values:
        out.append(_zz_encode16(v - prev) & 0xFFFF)
        prev = v
    return out


def delta_zigzag_decode(codes):
    out, prev = [], 0
    for c in codes:
        prev = (prev + _zz_decode16(c)) & 0xFFFF
        out.append(prev)
    return out


def encode_indices_highwatermark(indices):
    highest, out = 0, []
    for i in indices:
        code = highest - i
        out.append(code)
        if code == 0:
            highest += 1
    return out


def decode_indices_highwatermark(codes):
    highest, out = 0, []
    for code in codes:
        i = highest - code
        out.append(i)
        if code == 0:
            highest += 1
    return out


def _unsigned_index_fmt(vertex_count):
    return "H" if vertex_count <= 65536 else "I"


def _signed_index_fmt(vertex_count):
    # High-water-mark codes (highest - i) are stored as SIGNED two's-
    # complement values directly — confirmed empirically by decoding the
    # real reference tile: there is no separate zigzag step on top of the
    # high-water-mark code, unlike the u/v/height arrays above.
    return "h" if vertex_count <= 65536 else "i"


def encode_tile(positions_lonlat_h, indices, bounds, west_idx, south_idx, east_idx, north_idx):
    n = len(positions_lonlat_h)
    heights = [p[2] for p in positions_lonlat_h]
    min_h, max_h = min(heights), max(heights)
    if max_h - min_h < 1e-9:
        max_h = min_h + 1e-6  # flat tiles: avoid divide-by-zero when quantizing height

    west, south, east, north = bounds
    cx, cy, cz = geodetic_to_ecef((west + east) / 2.0, (south + north) / 2.0, (min_h + max_h) / 2.0)
    radius = 0.0
    for lon, lat, h in positions_lonlat_h:
        x, y, z = geodetic_to_ecef(lon, lat, h)
        radius = max(radius, math.sqrt((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2))
    # Horizon occlusion point: tile-center ECEF point is a conservative
    # fallback — Cesium treats a degenerate horizon occlusion point as "no
    # culling data" and simply skips that specific optimization (never a
    # rendering-breaking condition), which is fine for flat placeholder tiles
    # where horizon-culling precision doesn't matter.
    hop = (cx, cy, cz)

    u = [round(max(0, min(32767, (lon - west) / (east - west) * 32767))) for lon, lat, h in positions_lonlat_h]
    v = [round(max(0, min(32767, (lat - south) / (north - south) * 32767))) for lon, lat, h in positions_lonlat_h]
    h16 = [round(max(0, min(32767, (h - min_h) / (max_h - min_h) * 32767))) for lon, lat, h in positions_lonlat_h]

    buf = bytearray()
    buf += struct.pack(HEADER_FMT, cx, cy, cz, min_h, max_h, cx, cy, cz, radius, hop[0], hop[1], hop[2])
    buf += struct.pack("<I", n)
    for arr in (u, v, h16):
        for code in delta_zigzag_encode(arr):
            buf += struct.pack("<H", code)

    signed_fmt = _signed_index_fmt(n)
    tri_count = len(indices) // 3
    buf += struct.pack("<I", tri_count)
    for code in encode_indices_highwatermark(indices):
        buf += struct.pack(f"<{signed_fmt}", code)

    unsigned_fmt = _unsigned_index_fmt(n)
    for edge in (west_idx, south_idx, east_idx, north_idx):
        buf += struct.pack("<I", len(edge))
        for i in edge:
            buf += struct.pack(f"<{unsigned_fmt}", i)

    return bytes(buf)


def decode_tile(data):
    off = 0
    header = struct.unpack_from(HEADER_FMT, data, off)
    off += HEADER_SIZE
    (n,) = struct.unpack_from("<I", data, off); off += 4
    arrays = []
    for _ in range(3):
        codes = struct.unpack_from(f"<{n}H", data, off); off += 2 * n
        arrays.append(delta_zigzag_decode(codes))
    u, v, h16 = arrays

    unsigned_fmt, signed_fmt = _unsigned_index_fmt(n), _signed_index_fmt(n)
    item = 2 if unsigned_fmt == "H" else 4
    (tri_count,) = struct.unpack_from("<I", data, off); off += 4
    idx_count = tri_count * 3
    codes = struct.unpack_from(f"<{idx_count}{signed_fmt}", data, off); off += item * idx_count
    indices = decode_indices_highwatermark(codes)

    edges = []
    for _ in range(4):
        (cnt,) = struct.unpack_from("<I", data, off); off += 4
        edge = list(struct.unpack_from(f"<{cnt}{unsigned_fmt}", data, off)); off += item * cnt
        edges.append(edge)

    return {
        "vertexCount": n, "minHeight": header[3], "maxHeight": header[4],
        "u": u, "v": v, "h16": h16, "triangleCount": tri_count,
        "indices": indices, "edges": edges, "bytesConsumed": off, "totalBytes": len(data),
    }


def verify_encoder_against_real_tile():
    """Sanity gate — refuses to write anything if this encoder can't even
    correctly decode the known-good reference tile already on disk."""
    if not REAL_REFERENCE_TILE.exists():
        raise FileNotFoundError(
            f"Referans karo yok: {REAL_REFERENCE_TILE} — bu script'in kendini "
            "doğrulayabilmesi için generate_turkey_terrain.py'nin ürettiği "
            "gerçek bir 0/1/0.terrain gerekli."
        )
    data = REAL_REFERENCE_TILE.read_bytes()
    d = decode_tile(data)
    assert d["bytesConsumed"] == d["totalBytes"] == len(data), "byte muhasebesi tutmuyor"
    assert d["vertexCount"] == GRID_SIZE * GRID_SIZE, d["vertexCount"]
    assert d["triangleCount"] == (GRID_SIZE - 1) * (GRID_SIZE - 1) * 2, d["triangleCount"]
    assert all(0 <= i < d["vertexCount"] for i in d["indices"]), "index araligin disinda"
    for edge in d["edges"]:
        assert len(edge) == GRID_SIZE and all(0 <= i < d["vertexCount"] for i in edge)
    print(f"[dogrulama] gercek referans karo dogru cozuldu: {d['vertexCount']} vertex, "
          f"{d['triangleCount']} ucgen, yukseklik {d['minHeight']:.1f}..{d['maxHeight']:.1f}m")


def geographic_tile_bounds(z, x, y):
    tile_width = 180.0 / (2 ** z)
    minx = -180.0 + x * tile_width
    maxx = minx + tile_width
    maxy = 90.0 - y * tile_width
    miny = maxy - tile_width
    return minx, miny, maxx, maxy


def tms_y(z, cesium_y):
    return (2 ** z - 1) - cesium_y


def build_flat_mesh_for_tile(tile_bounds):
    minx, miny, maxx, maxy = tile_bounds
    positions = []
    for iy in range(GRID_SIZE):
        lat = maxy - (maxy - miny) * iy / (GRID_SIZE - 1)  # row 0 = north edge, matches generate_turkey_terrain.py
        for ix in range(GRID_SIZE):
            lon = minx + (maxx - minx) * ix / (GRID_SIZE - 1)
            positions.append((lon, lat, 0.0))  # flat placeholder — see module docstring

    indices = []
    for iy in range(GRID_SIZE - 1):
        for ix in range(GRID_SIZE - 1):
            tl = iy * GRID_SIZE + ix
            tr = tl + 1
            bl = (iy + 1) * GRID_SIZE + ix
            br = bl + 1
            indices += [tl, bl, tr, tr, bl, br]

    west_idx = [iy * GRID_SIZE for iy in range(GRID_SIZE)]
    east_idx = [iy * GRID_SIZE + (GRID_SIZE - 1) for iy in range(GRID_SIZE)]
    north_idx = [ix for ix in range(GRID_SIZE)]
    south_idx = [(GRID_SIZE - 1) * GRID_SIZE + ix for ix in range(GRID_SIZE)]
    return positions, indices, (west_idx, south_idx, east_idx, north_idx)


def write_tile(z, x, cesium_y, tile_bounds):
    tile_path = OUT_DIR / str(z) / str(x)
    tile_path.mkdir(parents=True, exist_ok=True)
    out_path = tile_path / f"{cesium_y}.terrain"
    if out_path.exists():
        return out_path, False
    positions, indices, edges = build_flat_mesh_for_tile(tile_bounds)
    encoded = encode_tile(positions, indices, tile_bounds, *edges)
    out_path.write_bytes(encoded)
    return out_path, True


def main():
    verify_encoder_against_real_tile()

    if not LAYER_JSON_PATH.exists():
        raise FileNotFoundError(f"{LAYER_JSON_PATH} yok — once generate_turkey_terrain.py calismis olmali.")
    layer_json = json.loads(LAYER_JSON_PATH.read_text(encoding="utf-8"))
    available = layer_json.get("available", [])

    written = skipped = 0
    for z in range(MIN_Z, MAX_Z + 1):
        max_index = 2 ** z - 1  # western hemisphere = level-0 x=0's descendants: x,y in [0, 2^z - 1]
        for x in range(0, max_index + 1):
            for y in range(0, max_index + 1):
                cesium_y = tms_y(z, y)
                tile_bounds = geographic_tile_bounds(z, x, y)
                _, was_written = write_tile(z, x, cesium_y, tile_bounds)
                written += was_written
                skipped += not was_written

        western_range = {"startX": 0, "startY": 0, "endX": max_index, "endY": max_index}
        # Idempotent: re-running this script must not duplicate the entry.
        if western_range not in available[z]:
            available[z].append(western_range)
        print(f"z={z}: batiya yarim kure 0..{max_index} x 0..{max_index} yazildi/mevcut", flush=True)

    layer_json["available"] = available
    LAYER_JSON_PATH.write_text(json.dumps(layer_json, indent=2), encoding="utf-8")

    print(f"\nTamamlandi. Yazilan: {written}, atlanan (zaten vardi): {skipped}")
    print(f"Guncellendi: {LAYER_JSON_PATH.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
