from __future__ import annotations

import math
from collections import OrderedDict
from collections.abc import Callable
from typing import Any

import numpy as np
import rasterio
from pyproj import CRS, Transformer
from rasterio.coords import BoundingBox
from rasterio.windows import Window, bounds as window_bounds, from_bounds

from TerrainMap3D import TerrainMap3D
from tiling import neighbor_tile_ids, tile_bounds_latlon


def global_metric_crs_for_lonlat_bounds(west: float, south: float, east: float, north: float) -> CRS:
    lon_center = (float(west) + float(east)) / 2.0
    lat_center = (float(south) + float(north)) / 2.0
    utm_zone = int((lon_center + 180) / 6) + 1
    return CRS.from_epsg((32600 if lat_center >= 0 else 32700) + utm_zone)


def global_metric_crs_for_raster(tiff_path) -> CRS:
    with rasterio.open(tiff_path) as src:
        source_crs = CRS.from_user_input(src.crs)
        if not source_crs.is_geographic:
            return source_crs
        bounds = src.bounds
        return global_metric_crs_for_lonlat_bounds(bounds.left, bounds.bottom, bounds.right, bounds.top)


class WindowedTerrainMap3D(TerrainMap3D):
    """TerrainMap3D-compatible view backed by a single raster window."""

    def __init__(
        self,
        tiff_path,
        tile: tuple[int, int],
        tile_size_deg: float,
        clearance_margin=5.0,
        gamma_max_deg=20.0,
        horizontal_safety_distance=50.0,
        restricted_geojson_path=None,
        restricted_area_height=None,
        global_crs=None,
    ):
        self.tile = tile
        self.tile_size_deg = tile_size_deg
        self.global_crs = CRS.from_user_input(global_crs) if global_crs is not None else global_metric_crs_for_raster(tiff_path)
        super().__init__(
            tiff_path,
            clearance_margin=clearance_margin,
            gamma_max_deg=gamma_max_deg,
            horizontal_safety_distance=horizontal_safety_distance,
            restricted_geojson_path=restricted_geojson_path,
            restricted_area_height=restricted_area_height,
        )

    def _load_terrain(self):
        with rasterio.open(self.tiff_path) as src:
            source_crs = CRS.from_user_input(src.crs)
            west, south, east, north = tile_bounds_latlon(self.tile, self.tile_size_deg)
            read_bounds = _tile_bounds_in_source_crs((west, south, east, north), source_crs)
            clipped_bounds = _intersect_bounds(read_bounds, src.bounds)
            if clipped_bounds is None:
                raise ValueError(f"Tile {self.tile} does not intersect raster bounds")

            window = _safe_window_from_bounds(clipped_bounds, src)
            if window.width <= 0 or window.height <= 0:
                raise ValueError(f"Tile {self.tile} resolves to an empty raster window")

            self.z_matrix = np.copy(src.read(1, window=window)).astype(float)
            self.raw_z_matrix = np.copy(self.z_matrix)
            self.transform = src.window_transform(window)
            self.crs = src.crs
            self.width = int(self.z_matrix.shape[1])
            self.height = int(self.z_matrix.shape[0])
            left, bottom, right, top = window_bounds(window, src.transform)
            self.bounds = BoundingBox(left=left, bottom=bottom, right=right, top=top)
            src_res = src.res

        print(f"[Arazi Tile Yuklendi] Tile: {self.tile}, Cozunurluk: {self.width}x{self.height}")

        source_crs = CRS.from_user_input(self.crs)
        self.src_crs = source_crs
        self.dst_crs = self.global_crs
        self.transformer = Transformer.from_crs(self.src_crs, self.dst_crs, always_xy=True)
        self._global_to_source_transformer = Transformer.from_crs(self.dst_crs, self.src_crs, always_xy=True)

        if self.crs.is_geographic:
            print("-> Cografi koordinat sistemi algilandi (Derece). UTM Projeksiyonuna donusturuluyor...")
            lon_center = (self.bounds.left + self.bounds.right) / 2.0
            lat_center = (self.bounds.bottom + self.bounds.top) / 2.0
            utm_zone = int((lon_center + 180) / 6) + 1

            epsg = (32600 if lat_center >= 0 else 32700) + utm_zone
            self._local_crs = CRS.from_epsg(epsg)
            self._source_to_local_transformer = Transformer.from_crs(self.src_crs, self._local_crs, always_xy=True)
            self._local_to_source_transformer = Transformer.from_crs(self._local_crs, self.src_crs, always_xy=True)
        else:
            print("-> Harita zaten metrik/iz dusurulmus (Projected) yapida.")
            self._local_crs = source_crs
            self._source_to_local_transformer = Transformer.from_crs(self.src_crs, self._local_crs, always_xy=True)
            self._local_to_source_transformer = Transformer.from_crs(self._local_crs, self.src_crs, always_xy=True)

        self._set_local_and_global_bounds(src_res)

        from scipy.ndimage import maximum_filter

        pixel_radius = int(np.ceil(self.horizontal_safety_distance / self._local_res_x))
        if pixel_radius > 0:
            print(
                f"-> Daglar yatayda {self.horizontal_safety_distance} metre "
                f"({pixel_radius} piksel) sisiriliyor..."
            )
            y, x = np.ogrid[-pixel_radius:pixel_radius + 1, -pixel_radius:pixel_radius + 1]
            mask = x**2 + y**2 <= pixel_radius**2
            self.z_matrix = maximum_filter(self.z_matrix, footprint=mask)
            print("-> Sisirme islemi basariyla tamamlandi.")

        external_state = self._use_local_frame_temporarily()
        self._apply_restricted_geojson()
        self._restore_external_frame(external_state)

    def _bounds_in_crs(self, transformer):
        corners = [
            transformer.transform(self.bounds.left, self.bounds.bottom),
            transformer.transform(self.bounds.left, self.bounds.top),
            transformer.transform(self.bounds.right, self.bounds.bottom),
            transformer.transform(self.bounds.right, self.bounds.top),
        ]
        xs = [point[0] for point in corners]
        ys = [point[1] for point in corners]
        return min(xs), min(ys), max(xs), max(ys)

    def _set_local_and_global_bounds(self, src_res):
        (
            self._local_left,
            self._local_bottom,
            self._local_right,
            self._local_top,
        ) = self._bounds_in_crs(self._source_to_local_transformer)
        (
            self.utm_left,
            self.utm_bottom,
            self.utm_right,
            self.utm_top,
        ) = self._bounds_in_crs(self.transformer)

        self._local_res_x = abs(self._local_right - self._local_left) / self.width
        self._local_res_y = abs(self._local_top - self._local_bottom) / self.height
        self.res_x = abs(self.utm_right - self.utm_left) / self.width
        self.res_y = abs(self.utm_top - self.utm_bottom) / self.height

    def _use_local_frame_temporarily(self):
        state = {
            "dst_crs": self.dst_crs,
            "utm_left": self.utm_left,
            "utm_bottom": self.utm_bottom,
            "utm_right": self.utm_right,
            "utm_top": self.utm_top,
            "res_x": self.res_x,
            "res_y": self.res_y,
        }
        self.dst_crs = self._local_crs
        self.utm_left = self._local_left
        self.utm_bottom = self._local_bottom
        self.utm_right = self._local_right
        self.utm_top = self._local_top
        self.res_x = self._local_res_x
        self.res_y = self._local_res_y
        return state

    def _restore_external_frame(self, state):
        self.dst_crs = state["dst_crs"]
        self.utm_left = state["utm_left"]
        self.utm_bottom = state["utm_bottom"]
        self.utm_right = state["utm_right"]
        self.utm_top = state["utm_top"]
        self.res_x = state["res_x"]
        self.res_y = state["res_y"]

    def _global_to_local_xy(self, x, y):
        source_x, source_y = self._global_to_source_transformer.transform(float(x), float(y))
        return self._source_to_local_transformer.transform(source_x, source_y)

    def contains_global_xy(self, x, y):
        return (
            self.utm_left <= float(x) <= self.utm_right
            and self.utm_bottom <= float(y) <= self.utm_top
        )

    def get_height(self, x, y):
        local_x, local_y = self._global_to_local_xy(x, y)
        if not (self._local_left <= local_x <= self._local_right and self._local_bottom <= local_y <= self._local_top):
            return float("inf")
        col = int((local_x - self._local_left) / self._local_res_x)
        row = int((self._local_top - local_y) / self._local_res_y)
        col = max(0, min(col, self.width - 1))
        row = max(0, min(row, self.height - 1))
        val = self.z_matrix[row, col]
        return 0.0 if math.isnan(val) else val

    def is_colliding(self, x, y, z):
        if self.altitude_ceiling is not None and z > self.altitude_ceiling:
            return True
        terrain_z = self.get_height(x, y)
        if terrain_z == float("inf") or z <= (terrain_z + self.clearance_margin):
            return True
        return False

    def line_of_sight_3d(self, c1, c2, step_size=None):
        p1 = np.asarray(c1, dtype=float)
        p2 = np.asarray(c2, dtype=float)
        dist = np.linalg.norm(p2 - p1)
        if dist < 1e-3:
            return True

        if step_size is None:
            step_size = max(5.0, min(abs(self.res_x), abs(self.res_y)) * 0.5)

        if self.altitude_ceiling is not None:
            if p1[2] > self.altitude_ceiling or p2[2] > self.altitude_ceiling:
                return False

        if (
            self.safe_cruise_ceiling is not None
            and p1[2] > self.safe_cruise_ceiling
            and p2[2] > self.safe_cruise_ceiling
            and not self._has_restricted_obstacles
        ):
            return True

        steps = max(1, int(dist / step_size))
        t = np.linspace(0.0, 1.0, steps + 1)[:, None]
        pts = p1 + t * (p2 - p1)

        out_of_bounds = (
            (pts[:, 0] < self.utm_left) | (pts[:, 0] > self.utm_right) |
            (pts[:, 1] < self.utm_bottom) | (pts[:, 1] > self.utm_top)
        )
        if np.any(out_of_bounds):
            return False

        source_x, source_y = self._global_to_source_transformer.transform(pts[:, 0], pts[:, 1])
        local_x, local_y = self._source_to_local_transformer.transform(source_x, source_y)
        cols = np.clip(((local_x - self._local_left) / self._local_res_x).astype(int), 0, self.width - 1)
        rows = np.clip(((self._local_top - local_y) / self._local_res_y).astype(int), 0, self.height - 1)

        terrain_z = self.z_matrix[rows, cols]
        terrain_z = np.where(np.isnan(terrain_z), 0.0, terrain_z)
        colliding = pts[:, 2] <= (terrain_z + self.clearance_margin)
        return not np.any(colliding)


class TileTerrainCache:
    """LRU cache for lazily loaded terrain tiles."""

    def __init__(
        self,
        config,
        terrain_factory: Callable[..., Any] = WindowedTerrainMap3D,
    ):
        self.config = config
        self.terrain_factory = terrain_factory
        self.cache_size = max(1, int(config.tile_cache_size))
        self._cache: OrderedDict[tuple[int, int], Any] = OrderedDict()

    def get(self, tile: tuple[int, int]):
        terrain = self._get_or_load(tile, protected=tile)
        self.warm_neighbors(tile)
        if tile in self._cache:
            self._cache.move_to_end(tile)
            terrain = self._cache[tile]
        return terrain

    def get_many_protected(self, tiles):
        protected = {tuple(tile) for tile in tiles}
        loaded = {}
        for tile in protected:
            loaded[tile] = self._get_or_load(tile, protected=protected)
        for tile in protected:
            self.warm_neighbors(tile, protected=protected)
        self._trim(protected=protected)
        return loaded

    def warm_neighbors(self, tile: tuple[int, int], protected=None):
        for neighbor in neighbor_tile_ids(tile):
            try:
                self._get_or_load(neighbor, protected=protected or tile)
            except ValueError:
                continue

    def clear(self):
        self._cache.clear()

    def keys(self):
        return list(self._cache.keys())

    def _get_or_load(self, tile: tuple[int, int], protected=None):
        tile = tuple(tile)
        if tile in self._cache:
            self._cache.move_to_end(tile)
            return self._cache[tile]

        terrain = self.terrain_factory(
            self.config.map_path,
            tile,
            self.config.tile_size_deg,
            clearance_margin=self.config.clearance_margin,
            gamma_max_deg=self.config.gamma_max_deg,
            horizontal_safety_distance=self.config.horizontal_safety_distance,
            restricted_geojson_path=self.config.restricted_geojson_path,
            restricted_area_height=(
                self.config.absolute_altitude_ceiling_msl + self.config.restricted_area_height_buffer
                if getattr(self.config, "absolute_altitude_ceiling_msl", None) is not None
                else None
            ),
        )
        self._cache[tile] = terrain
        self._trim(protected=protected)
        return terrain

    def _protected_set(self, protected):
        if protected is None:
            return set()
        if isinstance(protected, tuple) and len(protected) == 2 and all(isinstance(v, int) for v in protected):
            return {protected}
        return {tuple(tile) for tile in protected}

    def _trim(self, protected=None):
        protected_tiles = self._protected_set(protected)
        while len(self._cache) > self.cache_size:
            evicted = False
            for key in list(self._cache.keys()):
                if key in protected_tiles:
                    continue
                self._cache.pop(key)
                evicted = True
                break
            if not evicted:
                break


def _tile_bounds_in_source_crs(
    lonlat_bounds: tuple[float, float, float, float],
    source_crs: CRS,
) -> tuple[float, float, float, float]:
    west, south, east, north = lonlat_bounds
    if source_crs.is_geographic:
        return west, south, east, north

    transformer = Transformer.from_crs(CRS.from_epsg(4326), source_crs, always_xy=True)
    corners = [
        transformer.transform(west, south),
        transformer.transform(west, north),
        transformer.transform(east, south),
        transformer.transform(east, north),
    ]
    xs = [point[0] for point in corners]
    ys = [point[1] for point in corners]
    return min(xs), min(ys), max(xs), max(ys)


def _intersect_bounds(
    bounds_a: tuple[float, float, float, float],
    bounds_b,
) -> tuple[float, float, float, float] | None:
    left = max(bounds_a[0], bounds_b.left)
    bottom = max(bounds_a[1], bounds_b.bottom)
    right = min(bounds_a[2], bounds_b.right)
    top = min(bounds_a[3], bounds_b.top)
    if left >= right or bottom >= top:
        return None
    return left, bottom, right, top


def _safe_window_from_bounds(
    read_bounds: tuple[float, float, float, float],
    src,
) -> Window:
    window = from_bounds(*read_bounds, transform=src.transform)
    col_start = max(0, int(math.floor(window.col_off)))
    row_start = max(0, int(math.floor(window.row_off)))
    col_stop = min(src.width, int(math.ceil(window.col_off + window.width)))
    row_stop = min(src.height, int(math.ceil(window.row_off + window.height)))
    if col_stop <= col_start or row_stop <= row_start:
        raise ValueError("Tile resolves to an empty raster window")
    return Window(col_start, row_start, col_stop - col_start, row_stop - row_start)
