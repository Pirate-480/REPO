from __future__ import annotations

import json
import math
import sqlite3
from collections import OrderedDict
from contextlib import closing
from pathlib import Path

import numpy as np
from pyproj import CRS, Transformer

from TerrainMap3D import TerrainMap3D


class GlobalTerrainMosaic:
    """TerrainMap3D-compatible view over many DEM raster tiles.

    Coordinates exposed by this class use one coverage-centered azimuthal
    equidistant CRS. Internally, each DEM tile keeps its own TerrainMap3D
    projection and is loaded lazily.
    """

    def __init__(
        self,
        store_path,
        clearance_margin=5.0,
        gamma_max_deg=20.0,
        horizontal_safety_distance=50.0,
        restricted_geojson_path=None,
        restricted_area_height=None,
        cache_size=6,
    ):
        self.store_path = Path(store_path)
        self.clearance_margin = float(clearance_margin)
        self.gamma_max = math.radians(float(gamma_max_deg))
        self.gamma_max_deg = float(gamma_max_deg)
        self.horizontal_safety_distance = float(horizontal_safety_distance)
        self.restricted_geojson_path = restricted_geojson_path
        self.restricted_area_height = restricted_area_height
        self.cache_size = max(1, int(cache_size))
        self.altitude_ceiling = None
        self.safe_cruise_ceiling = None
        self._has_restricted_obstacles = bool(restricted_geojson_path)
        self._tile_cache = OrderedDict()
        self._mission_safe_tile_ids: set[str] = set()

        self._load_catalog()
        self.src_crs = CRS.from_epsg(4326)
        west, south, east, north = self.lonlat_bounds
        self.dst_crs = CRS.from_proj4(
            f"+proj=aeqd +lat_0={(south + north) / 2.0} "
            f"+lon_0={(west + east) / 2.0} +datum=WGS84 +units=m +no_defs"
        )
        self.transformer = Transformer.from_crs(self.src_crs, self.dst_crs, always_xy=True)
        self._to_lonlat = Transformer.from_crs(self.dst_crs, self.src_crs, always_xy=True)

        corners = [
            self.transformer.transform(west, south),
            self.transformer.transform(west, north),
            self.transformer.transform(east, south),
            self.transformer.transform(east, north),
        ]
        xs = [point[0] for point in corners]
        ys = [point[1] for point in corners]
        self.utm_left = float(min(xs))
        self.utm_right = float(max(xs))
        self.utm_bottom = float(min(ys))
        self.utm_top = float(max(ys))
        self.width = 1
        self.height = 1
        self.res_x = 250.0
        self.res_y = 250.0
        self.z_matrix = np.asarray([[0.0]], dtype=float)
        self.raw_z_matrix = self.z_matrix
        width_m = max(abs(self.utm_right - self.utm_left), 1.0)
        height_m = max(abs(self.utm_top - self.utm_bottom), 1.0)
        self._pipeline_terrain_stats_cache = {
            "min_z": 0.0,
            "max_z": 0.0,
            "width_m": width_m,
            "height_m": height_m,
            "area_m2": width_m * height_m,
            "diagonal_m": math.hypot(width_m, height_m),
            "mean_resolution_m": 250.0,
        }

        print(
            f"[Global Terrain Mosaic] tiles={len(self.tiles)} "
            f"coverage=({west:.6f},{south:.6f})-({east:.6f},{north:.6f})"
        )

    def _load_catalog(self):
        if not self.store_path.exists():
            raise FileNotFoundError(f"Global roadmap store bulunamadi: {self.store_path}")
        with closing(sqlite3.connect(self.store_path)) as conn:
            rows = conn.execute(
                """
                SELECT tile_id, path, west, south, east, north
                FROM raster_tiles
                ORDER BY tile_id
                """
            ).fetchall()
            meta_rows = conn.execute("SELECT key, value FROM metadata").fetchall()

        if not rows:
            raise ValueError(f"Global roadmap store icinde raster_tiles yok: {self.store_path}")

        metadata = {}
        for key, value in meta_rows:
            try:
                metadata[key] = json.loads(value)
            except (TypeError, json.JSONDecodeError):
                metadata[key] = value
        root_value = metadata.get("tile_index_root")
        if root_value:
            self.tile_root = Path(root_value)
        else:
            self.tile_root = self.store_path.parent

        self.tiles = []
        for tile_id, path, west, south, east, north in rows:
            self.tiles.append({
                "tile_id": str(tile_id),
                "path": str(path),
                "west": float(west),
                "south": float(south),
                "east": float(east),
                "north": float(north),
            })
        self.lonlat_bounds = (
            min(tile["west"] for tile in self.tiles),
            min(tile["south"] for tile in self.tiles),
            max(tile["east"] for tile in self.tiles),
            max(tile["north"] for tile in self.tiles),
        )

    def _resolve_tile_path(self, tile):
        path = Path(tile["path"])
        if path.is_absolute():
            return path
        return self.tile_root / path

    def _tiles_for_lonlat(self, lon, lat):
        lon = float(lon)
        lat = float(lat)
        eps = 1e-9
        return [
            tile for tile in self.tiles
            if tile["west"] - eps <= lon <= tile["east"] + eps
            and tile["south"] - eps <= lat <= tile["north"] + eps
        ]

    def _load_tile(self, tile):
        tile_id = tile["tile_id"]
        if tile_id in self._tile_cache:
            terrain = self._tile_cache.pop(tile_id)
            self._tile_cache[tile_id] = terrain
            return terrain

        path = self._resolve_tile_path(tile)
        terrain = TerrainMap3D(
            str(path),
            clearance_margin=self.clearance_margin,
            gamma_max_deg=self.gamma_max_deg,
            horizontal_safety_distance=self.horizontal_safety_distance,
            restricted_geojson_path=self.restricted_geojson_path,
            restricted_area_height=self.restricted_area_height,
        )
        terrain.altitude_ceiling = self.altitude_ceiling
        self._tile_cache[tile_id] = terrain
        while len(self._tile_cache) > self.cache_size:
            self._tile_cache.popitem(last=False)
        return terrain

    def clear_mission_safe_cruise_ceiling(self):
        self.safe_cruise_ceiling = None
        self._mission_safe_tile_ids.clear()

    def configure_mission_safe_cruise_ceiling(self, tile_ids):
        """Derive a query-scoped LoS bypass ceiling from real active DEM tiles."""
        selected = {str(tile_id) for tile_id in tile_ids}
        heights = []
        for tile in self.tiles:
            if tile["tile_id"] not in selected:
                continue
            terrain = self._load_tile(tile)
            values = np.asarray(terrain.raw_z_matrix, dtype=float)
            finite = values[np.isfinite(values)]
            if len(finite):
                heights.append(float(np.max(finite)))
        if not heights:
            self.clear_mission_safe_cruise_ceiling()
            return None
        ceiling = max(heights) + self.clearance_margin
        if self.altitude_ceiling is not None:
            ceiling = min(ceiling, float(self.altitude_ceiling))
        self.safe_cruise_ceiling = float(ceiling)
        self._mission_safe_tile_ids = selected
        return self.safe_cruise_ceiling

    def _segment_covered_by_mission_tiles(self, p1, p2, step_size):
        if not self._mission_safe_tile_ids:
            return False
        distance = float(np.linalg.norm(p2 - p1))
        steps = max(1, int(distance / float(step_size)))
        for index in range(steps + 1):
            point = p1 + (index / steps) * (p2 - p1)
            lon, lat = self._xy_to_lonlat(point[0], point[1])
            tiles = self._tiles_for_lonlat(lon, lat)
            if not any(tile["tile_id"] in self._mission_safe_tile_ids for tile in tiles):
                return False
        return True

    def _xy_to_lonlat(self, x, y):
        lon, lat = self._to_lonlat.transform(float(x), float(y))
        return float(lon), float(lat)

    def _height_from_tile(self, terrain, lon, lat):
        transformer = getattr(terrain, "_global_mosaic_from_lonlat", None)
        if transformer is None:
            transformer = Transformer.from_crs(CRS.from_epsg(4326), CRS.from_user_input(terrain.dst_crs), always_xy=True)
            terrain._global_mosaic_from_lonlat = transformer
        x, y = transformer.transform(float(lon), float(lat))
        return float(terrain.get_height(x, y))

    def contains_global_xy(self, x, y):
        lon, lat = self._xy_to_lonlat(x, y)
        west, south, east, north = self.lonlat_bounds
        return west <= lon <= east and south <= lat <= north

    def get_height(self, x, y):
        lon, lat = self._xy_to_lonlat(x, y)
        candidates = self._tiles_for_lonlat(lon, lat)
        if not candidates:
            return float("inf")
        heights = []
        for tile in candidates:
            terrain = self._load_tile(tile)
            height = self._height_from_tile(terrain, lon, lat)
            if math.isfinite(height):
                heights.append(height)
        if not heights:
            return float("inf")
        return max(heights)

    def is_colliding(self, x, y, z):
        if self.altitude_ceiling is not None and float(z) > self.altitude_ceiling:
            return True
        terrain_z = self.get_height(x, y)
        if terrain_z == float("inf") or float(z) <= terrain_z + self.clearance_margin:
            return True
        return False

    def check_climb_rate(self, node_start, node_end):
        dx = float(node_end[0]) - float(node_start[0])
        dy = float(node_end[1]) - float(node_start[1])
        dz = float(node_end[2]) - float(node_start[2])
        horizontal_dist = math.hypot(dx, dy)
        if horizontal_dist < 1e-6:
            return abs(dz) <= 1e-6
        gamma = math.atan2(dz, horizontal_dist)
        return abs(gamma) <= self.gamma_max

    def line_of_sight_3d(self, c1, c2, step_size=None):
        p1 = np.asarray(c1, dtype=float)
        p2 = np.asarray(c2, dtype=float)
        dist = float(np.linalg.norm(p2 - p1))
        if dist < 1e-3:
            return True
        if step_size is None:
            step_size = 250.0
        if self.altitude_ceiling is not None:
            if p1[2] > self.altitude_ceiling or p2[2] > self.altitude_ceiling:
                return False
        if (
            self.safe_cruise_ceiling is not None
            and p1[2] > self.safe_cruise_ceiling
            and p2[2] > self.safe_cruise_ceiling
            and not self._has_restricted_obstacles
            and self._segment_covered_by_mission_tiles(p1, p2, step_size)
        ):
            return True
        steps = max(1, int(dist / float(step_size)))
        for i in range(steps + 1):
            t = i / steps
            point = p1 + t * (p2 - p1)
            if self.is_colliding(point[0], point[1], point[2]):
                return False
        return True
