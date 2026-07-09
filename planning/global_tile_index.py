from __future__ import annotations

import json
import math
from dataclasses import asdict, dataclass
from pathlib import Path

import rasterio
from pyproj import CRS, Transformer


RASTER_SUFFIXES = {".tif", ".tiff"}


@dataclass(frozen=True)
class RasterTileMetadata:
    """A lightweight catalog row for one DEM raster tile."""

    path: str
    tile_id: str
    west: float
    south: float
    east: float
    north: float
    width: int
    height: int
    crs: str
    resolution_x: float
    resolution_y: float
    size_bytes: int
    mtime_ns: int

    def intersects_bounds(self, west: float, south: float, east: float, north: float) -> bool:
        return self.west < east and self.east > west and self.south < north and self.north > south

    def contains_lonlat(self, lon: float, lat: float) -> bool:
        return self.west <= lon <= self.east and self.south <= lat <= self.north


def _bounds_to_wgs84(src) -> tuple[float, float, float, float]:
    source_crs = CRS.from_user_input(src.crs)
    bounds = src.bounds
    if source_crs.is_geographic:
        return float(bounds.left), float(bounds.bottom), float(bounds.right), float(bounds.top)

    transformer = Transformer.from_crs(source_crs, CRS.from_epsg(4326), always_xy=True)
    corners = [
        transformer.transform(bounds.left, bounds.bottom),
        transformer.transform(bounds.left, bounds.top),
        transformer.transform(bounds.right, bounds.bottom),
        transformer.transform(bounds.right, bounds.top),
    ]
    xs = [float(point[0]) for point in corners]
    ys = [float(point[1]) for point in corners]
    return min(xs), min(ys), max(xs), max(ys)


def _tile_id_from_bounds(path: Path, west: float, south: float, east: float, north: float) -> str:
    """Return a stable, human-readable id.

    For 1x1 degree DEM pieces this becomes e.g. N39E032. If a tile is not aligned
    to whole degrees, include the filename stem to keep the id unique and honest.
    """

    lat0 = math.floor(float(south))
    lon0 = math.floor(float(west))
    lat1 = math.ceil(float(north))
    lon1 = math.ceil(float(east))
    aligned_1x1 = (
        abs(float(south) - lat0) < 1e-6
        and abs(float(west) - lon0) < 1e-6
        and abs(float(north) - (lat0 + 1)) < 1e-6
        and abs(float(east) - (lon0 + 1)) < 1e-6
    )

    ns = "N" if lat0 >= 0 else "S"
    ew = "E" if lon0 >= 0 else "W"
    base = f"{ns}{abs(lat0):02d}{ew}{abs(lon0):03d}"
    if aligned_1x1:
        return base
    return f"{base}_{lat1 - lat0}x{lon1 - lon0}_{path.stem}"


def read_raster_tile_metadata(path: str | Path, root: str | Path | None = None) -> RasterTileMetadata:
    path = Path(path)
    stat = path.stat()
    with rasterio.open(path) as src:
        west, south, east, north = _bounds_to_wgs84(src)
        crs = str(src.crs)
        res_x, res_y = src.res
        width = int(src.width)
        height = int(src.height)

    stored_path = path.resolve()
    if root is not None:
        try:
            stored_path = stored_path.relative_to(Path(root).resolve())
        except ValueError:
            pass

    return RasterTileMetadata(
        path=str(stored_path),
        tile_id=_tile_id_from_bounds(path, west, south, east, north),
        west=float(west),
        south=float(south),
        east=float(east),
        north=float(north),
        width=width,
        height=height,
        crs=crs,
        resolution_x=float(res_x),
        resolution_y=float(res_y),
        size_bytes=int(stat.st_size),
        mtime_ns=int(stat.st_mtime_ns),
    )


class GlobalTileIndex:
    def __init__(self, tiles: list[RasterTileMetadata], root: str | Path | None = None):
        self.tiles = list(tiles)
        self.root = None if root is None else str(Path(root).resolve())
        self.by_id = {tile.tile_id: tile for tile in self.tiles}

    @classmethod
    def scan(cls, raster_dir: str | Path, recursive: bool = True) -> "GlobalTileIndex":
        raster_dir = Path(raster_dir)
        pattern = "**/*" if recursive else "*"
        paths = sorted(
            path for path in raster_dir.glob(pattern)
            if path.is_file() and path.suffix.lower() in RASTER_SUFFIXES
        )
        tiles = [read_raster_tile_metadata(path, root=raster_dir) for path in paths]
        return cls(tiles, root=raster_dir)

    @classmethod
    def load(cls, path: str | Path) -> "GlobalTileIndex":
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        tiles = [RasterTileMetadata(**item) for item in data.get("tiles", [])]
        return cls(tiles, root=data.get("root"))

    def save(self, path: str | Path) -> None:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        data = {
            "version": 1,
            "root": self.root,
            "tile_count": len(self.tiles),
            "tiles": [asdict(tile) for tile in self.tiles],
        }
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, sort_keys=True)

    def resolve_path(self, tile: RasterTileMetadata) -> Path:
        path = Path(tile.path)
        if path.is_absolute() or self.root is None:
            return path
        return Path(self.root) / path

    def tiles_for_bounds(
        self,
        west: float,
        south: float,
        east: float,
        north: float,
    ) -> list[RasterTileMetadata]:
        return [
            tile for tile in self.tiles
            if tile.intersects_bounds(float(west), float(south), float(east), float(north))
        ]

    def tiles_for_lonlat(self, lon: float, lat: float) -> list[RasterTileMetadata]:
        return [tile for tile in self.tiles if tile.contains_lonlat(float(lon), float(lat))]

    def coverage_bounds(self) -> tuple[float, float, float, float] | None:
        if not self.tiles:
            return None
        return (
            min(tile.west for tile in self.tiles),
            min(tile.south for tile in self.tiles),
            max(tile.east for tile in self.tiles),
            max(tile.north for tile in self.tiles),
        )

    def summary(self) -> dict:
        bounds = self.coverage_bounds()
        return {
            "tile_count": len(self.tiles),
            "root": self.root,
            "coverage_bounds": bounds,
            "total_size_bytes": sum(tile.size_bytes for tile in self.tiles),
        }


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description="Index a directory of GeoTIFF DEM tiles.")
    parser.add_argument("raster_dir", help="Directory containing .tif/.tiff DEM tiles")
    parser.add_argument("--output", default="global_tile_index.json", help="Output JSON index path")
    parser.add_argument("--flat", action="store_true", help="Do not scan subdirectories")
    args = parser.parse_args()

    index = GlobalTileIndex.scan(args.raster_dir, recursive=not args.flat)
    index.save(args.output)
    summary = index.summary()
    print(f"[GLOBAL INDEX] {summary['tile_count']} raster tile indexed -> {args.output}")
    if summary["coverage_bounds"] is not None:
        west, south, east, north = summary["coverage_bounds"]
        print(f"coverage lon/lat: west={west:.6f}, south={south:.6f}, east={east:.6f}, north={north:.6f}")
    print(f"total size: {summary['total_size_bytes'] / (1024 ** 3):.3f} GiB")


if __name__ == "__main__":
    main()
