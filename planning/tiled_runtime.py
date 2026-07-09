from __future__ import annotations

import math
import pickle
from collections import OrderedDict

import networkx as nx
import numpy as np
import rasterio
from pyproj import CRS, Transformer

from roadmap_store import load_roadmap_payload, unpack_roadmap_payload
from tiled_terrain import TileTerrainCache, global_metric_crs_for_raster
from tiling import tile_id


class RasterTerrainReference:
    """Lightweight terrain metadata view; does not read the raster band."""

    def __init__(self, tiff_path, clearance_margin=5.0, gamma_max_deg=20.0):
        self.tiff_path = tiff_path
        self.clearance_margin = float(clearance_margin)
        self.gamma_max = math.radians(float(gamma_max_deg))
        self.altitude_ceiling = None
        self.safe_cruise_ceiling = None
        with rasterio.open(tiff_path) as src:
            self.crs = src.crs
            self.width = src.width
            self.height = src.height
            self.bounds = src.bounds

        self.src_crs = CRS.from_user_input(self.crs)
        self.dst_crs = global_metric_crs_for_raster(tiff_path)
        self.transformer = Transformer.from_crs(self.src_crs, self.dst_crs, always_xy=True)
        self._global_to_lonlat_transformer = Transformer.from_crs(self.dst_crs, CRS.from_epsg(4326), always_xy=True)
        self.utm_left, self.utm_bottom, self.utm_right, self.utm_top = self._global_bounds()
        self.res_x = abs(self.utm_right - self.utm_left) / self.width
        self.res_y = abs(self.utm_top - self.utm_bottom) / self.height
        self.z_matrix = np.zeros((1, 1), dtype=float)

    def _global_bounds(self):
        corners = [
            self.transformer.transform(self.bounds.left, self.bounds.bottom),
            self.transformer.transform(self.bounds.left, self.bounds.top),
            self.transformer.transform(self.bounds.right, self.bounds.bottom),
            self.transformer.transform(self.bounds.right, self.bounds.top),
        ]
        xs = [point[0] for point in corners]
        ys = [point[1] for point in corners]
        return min(xs), min(ys), max(xs), max(ys)


class TileRoadmapCache:
    """LRU cache for SQLite-backed roadmap tile payloads."""

    def __init__(self, config):
        self.config = config
        self.cache_size = max(1, int(config.tile_roadmap_cache_size))
        self._cache: OrderedDict[tuple[int, int], dict] = OrderedDict()

    def get(self, tile: tuple[int, int]):
        tile = tuple(tile)
        if tile in self._cache:
            self._cache.move_to_end(tile)
            return self._cache[tile]

        payload = load_roadmap_payload(self.config.roadmap_path, tile_id=tile)
        nodes, graph, metadata, macro_roadmap = unpack_roadmap_payload(payload)
        if nodes is None or graph is None:
            raise ValueError(f"Invalid roadmap tile payload: {tile}")
        roadmap = {
            "tile_id": tile,
            "nodes": nodes,
            "graph": graph,
            "metadata": metadata,
            "macro_roadmap": macro_roadmap,
        }
        self._cache[tile] = roadmap
        while len(self._cache) > self.cache_size:
            self._cache.popitem(last=False)
        return roadmap

    def keys(self):
        return list(self._cache.keys())


class CompositeTerrainView:
    """TerrainMap3D-compatible view that dispatches calls to loaded terrain tiles."""

    def __init__(self, config, terrain_cache: TileTerrainCache, reference_terrain=None):
        self.config = config
        self.terrain_cache = terrain_cache
        self.reference_terrain = reference_terrain
        self.clearance_margin = float(config.clearance_margin)
        self.gamma_max = math.radians(float(config.gamma_max_deg))
        self.altitude_ceiling = config.absolute_altitude_ceiling_msl
        self.safe_cruise_ceiling = None
        self._has_restricted_geojson = bool(getattr(config, "restricted_geojson_path", None))

        if reference_terrain is not None:
            self.src_crs = reference_terrain.src_crs
            self.dst_crs = reference_terrain.dst_crs
            self.transformer = getattr(reference_terrain, "transformer", None)
            self.utm_left = reference_terrain.utm_left
            self.utm_right = reference_terrain.utm_right
            self.utm_bottom = reference_terrain.utm_bottom
            self.utm_top = reference_terrain.utm_top
            self.res_x = reference_terrain.res_x
            self.res_y = reference_terrain.res_y
            self.z_matrix = reference_terrain.z_matrix
        else:
            self.src_crs = CRS.from_epsg(4326)
            self.dst_crs = CRS.from_epsg(4326)
            self.transformer = None
            self.utm_left = self.utm_bottom = -float("inf")
            self.utm_right = self.utm_top = float("inf")
            self.res_x = self.res_y = 1.0
            self.z_matrix = np.zeros((1, 1), dtype=float)

    def tile_for_lonlat(self, lat: float, lon: float):
        return tile_id(lat, lon, self.config.tile_size_deg)

    def set_safe_cruise_ceiling(self, value):
        self.safe_cruise_ceiling = None if value is None else float(value)

    def tile_for_xy(self, x: float, y: float):
        terrain = self._terrain_for_xy(x, y, load_missing=False)
        if terrain is not None:
            return terrain.tile
        if self.reference_terrain is not None:
            lon, lat = self.reference_terrain._global_to_lonlat_transformer.transform(x, y)
            return self.tile_for_lonlat(lat, lon)
        return None

    def get_height(self, x, y):
        terrain = self._terrain_for_xy(x, y)
        if terrain is None:
            return float("inf")
        return terrain.get_height(x, y)

    def is_colliding(self, x, y, z):
        if self.altitude_ceiling is not None and z > self.altitude_ceiling:
            return True
        terrain = self._terrain_for_xy(x, y)
        if terrain is None:
            return True
        return terrain.is_colliding(x, y, z)

    def check_climb_rate(self, node_start, node_end):
        dx = node_end[0] - node_start[0]
        dy = node_end[1] - node_start[1]
        dz = node_end[2] - node_start[2]
        horizontal_dist = math.hypot(dx, dy)
        if horizontal_dist < 1e-6:
            return abs(dz) <= 1e-6
        gamma = math.atan2(dz, horizontal_dist)
        return abs(gamma) <= self.gamma_max

    def line_of_sight_3d(self, c1, c2, step_size=None):
        p1 = np.asarray(c1, dtype=float)
        p2 = np.asarray(c2, dtype=float)
        dist = np.linalg.norm(p2 - p1)
        if dist < 1e-3:
            return True
        if self.altitude_ceiling is not None and (p1[2] > self.altitude_ceiling or p2[2] > self.altitude_ceiling):
            return False
        if (
            self.safe_cruise_ceiling is not None
            and p1[2] > self.safe_cruise_ceiling
            and p2[2] > self.safe_cruise_ceiling
            and not self._has_restricted_geojson
        ):
            return True
        if step_size is None:
            step_size = max(5.0, min(abs(self.res_x), abs(self.res_y)) * 0.5)
        steps = max(1, int(dist / step_size))
        for t in np.linspace(0.0, 1.0, steps + 1):
            point = p1 + t * (p2 - p1)
            if self.is_colliding(point[0], point[1], point[2]):
                return False
        return True

    def _terrain_for_xy(self, x, y, load_missing=True):
        for terrain in reversed(self.terrain_cache._cache.values()):
            if terrain.contains_global_xy(x, y):
                return terrain
        if not load_missing:
            return None
        tile = None
        if self.reference_terrain is not None:
            lon, lat = self.reference_terrain._global_to_lonlat_transformer.transform(x, y)
            tile = self.tile_for_lonlat(lat, lon)
        if tile is None:
            return None
        try:
            return self.terrain_cache.get(tile)
        except (KeyError, ValueError):
            return None


def load_global_overlay(path):
    with open(path, "rb") as f:
        return pickle.load(f)


def aggregate_corridor_metadata(tile_roadmaps):
    metadata_items = [
        roadmap.get("metadata")
        for roadmap in tile_roadmaps
        if roadmap.get("metadata")
    ]
    if not metadata_items:
        return None

    aggregate = dict(metadata_items[0])
    settings = dict(aggregate.get("settings", {}))
    safe_values = []
    max_z_values = []
    z_ceil_values = []
    for metadata in metadata_items:
        tile_settings = metadata.get("settings", {})
        if "safe_cruise_ceiling" in tile_settings:
            safe_values.append(float(tile_settings["safe_cruise_ceiling"]))
        elif "max_z" in tile_settings:
            clearance = metadata.get("config", {}).get("clearance_margin", 0.0)
            safe_values.append(float(tile_settings["max_z"]) + float(clearance))
        if "max_z" in tile_settings:
            max_z_values.append(float(tile_settings["max_z"]))
        if "z_ceil" in tile_settings:
            z_ceil_values.append(float(tile_settings["z_ceil"]))

    if safe_values:
        settings["safe_cruise_ceiling"] = max(safe_values)
    if max_z_values:
        settings["max_z"] = max(max_z_values)
    if z_ceil_values:
        settings["z_ceil"] = max(z_ceil_values)
    aggregate["settings"] = settings
    aggregate["tile_ids"] = [tuple(metadata.get("tile_id")) for metadata in metadata_items if metadata.get("tile_id") is not None]
    return aggregate


def nearest_overlay_node(global_overlay, tile: tuple[int, int], coord):
    graph = global_overlay["graph"]
    best_node = None
    best_dist = float("inf")
    coord = np.asarray(coord, dtype=float)
    for node, data in graph.nodes(data=True):
        if tuple(data.get("tile_id", ())) != tuple(tile):
            continue
        node_coord = np.asarray(data["coords"], dtype=float)
        dist = float(np.linalg.norm(node_coord - coord))
        if dist < best_dist:
            best_node = node
            best_dist = dist
    return best_node


def tile_corridor_from_overlay_path(overlay_path, extra_tiles=()):
    tiles = [tuple(node[0]) for node in overlay_path]
    for tile in extra_tiles:
        if tile is not None:
            tiles.append(tuple(tile))
    return list(dict.fromkeys(tiles))


def merge_tile_roadmaps(tile_roadmaps, global_overlay=None, overlay_path=None):
    merged_graph = nx.Graph()
    merged_nodes = []
    local_to_merged = {}

    for roadmap in tile_roadmaps:
        tile = tuple(roadmap["tile_id"])
        nodes = roadmap["nodes"]
        graph = roadmap["graph"]
        for local_id, coord in enumerate(nodes):
            merged_id = len(merged_nodes)
            local_to_merged[(tile, int(local_id))] = merged_id
            merged_nodes.append([float(v) for v in coord])
            attrs = dict(graph.nodes[local_id]) if graph.has_node(local_id) else {}
            attrs["tile_id"] = tile
            attrs["local_node_id"] = int(local_id)
            merged_graph.add_node(merged_id, **attrs)

        for u, v, data in graph.edges(data=True):
            key_u = (tile, int(u))
            key_v = (tile, int(v))
            if key_u in local_to_merged and key_v in local_to_merged:
                merged_graph.add_edge(local_to_merged[key_u], local_to_merged[key_v], **dict(data))

    if global_overlay is not None:
        overlay_graph = global_overlay["graph"]
        for u, v, data in overlay_graph.edges(data=True):
            key_u = (tuple(u[0]), int(u[1]))
            key_v = (tuple(v[0]), int(v[1]))
            if key_u in local_to_merged and key_v in local_to_merged:
                merged_graph.add_edge(
                    local_to_merged[key_u],
                    local_to_merged[key_v],
                    weight=float(data.get("weight", 1.0)),
                    overlay_kind=data.get("kind"),
                )

    return merged_nodes, merged_graph, local_to_merged
