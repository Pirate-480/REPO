from __future__ import annotations

import heapq
import json
import math
import sqlite3
import threading
import time
from dataclasses import dataclass, field
from functools import wraps
from contextlib import closing
from pathlib import Path

import networkx as nx
import numpy as np
from pyproj import Transformer
from scipy.spatial import KDTree
from collections import OrderedDict
from shapely.geometry import LineString
from runtime_restricted_zones import RuntimeRestrictedZoneManager, geometry_from_geojson


def _tile_center(tile):
    return (
        (float(tile["west"]) + float(tile["east"])) / 2.0,
        (float(tile["south"]) + float(tile["north"])) / 2.0,
    )


def _tiles_touch(a, b, eps=1e-6):
    if str(a["tile_id"]) == str(b["tile_id"]):
        return False
    horizontal_touch = (
        abs(float(a["east"]) - float(b["west"])) <= eps
        or abs(float(b["east"]) - float(a["west"])) <= eps
    ) and float(a["south"]) < float(b["north"]) - eps and float(a["north"]) > float(b["south"]) + eps
    vertical_touch = (
        abs(float(a["north"]) - float(b["south"])) <= eps
        or abs(float(b["north"]) - float(a["south"])) <= eps
    ) and float(a["west"]) < float(b["east"]) - eps and float(a["east"]) > float(b["west"]) + eps
    overlap_touch = (
        float(a["west"]) < float(b["east"]) - eps
        and float(a["east"]) > float(b["west"]) + eps
        and float(a["south"]) < float(b["north"]) - eps
        and float(a["north"]) > float(b["south"]) + eps
    )
    return horizontal_touch or vertical_touch or overlap_touch


def _contains(tile, lon, lat):
    eps = 1e-9
    return (
        float(tile["west"]) - eps <= float(lon) <= float(tile["east"]) + eps
        and float(tile["south"]) - eps <= float(lat) <= float(tile["north"]) + eps
    )


def _load_built_tiles(store_path):
    with closing(sqlite3.connect(store_path)) as conn:
        rows = conn.execute(
            """
            SELECT tile_id, west, south, east, north, node_count, edge_count
            FROM raster_tiles
            WHERE status = 'built' AND node_count > 0
            ORDER BY tile_id
            """
        ).fetchall()
    return [
        {
            "tile_id": str(row[0]),
            "west": float(row[1]),
            "south": float(row[2]),
            "east": float(row[3]),
            "north": float(row[4]),
            "node_count": int(row[5]),
            "edge_count": int(row[6]),
        }
        for row in rows
    ]


def _require_validated_csr_store(store_path, config) -> None:
    """Reject legacy LoS-off CSR blobs when the production safety mode is enabled."""
    if not bool(getattr(config, "global_require_static_validated_csr", False)):
        return
    with closing(sqlite3.connect(store_path)) as conn:
        rows = conn.execute(
            "SELECT key, value FROM metadata WHERE key IN ('validated_static', 'csr_static_validated')"
        ).fetchall()
    metadata = {str(key): value for key, value in rows}
    try:
        validated = bool(json.loads(metadata.get("validated_static", "false")))
        csr_validated = bool(json.loads(metadata.get("csr_static_validated", "false")))
    except (TypeError, ValueError):
        validated = csr_validated = False
    if not (validated and csr_validated):
        raise RuntimeError(
            "Production safety mode requires a CSR store rebuilt after offline LoS validation. "
            "Run materialize_validated_global_store.py, then rebuild_validated_csr.py."
        )


def _load_tile_adjacency(store_path):
    with closing(sqlite3.connect(store_path)) as conn:
        rows = conn.execute(
            """
            SELECT ta.tile_a, ta.tile_b, ta.weight,
                   rta.west, rta.south, rta.east, rta.north,
                   rtb.west, rtb.south, rtb.east, rtb.north
            FROM tile_adjacency ta
            JOIN raster_tiles rta ON rta.tile_id = ta.tile_a
            JOIN raster_tiles rtb ON rtb.tile_id = ta.tile_b
            WHERE rta.status = 'built' AND rtb.status = 'built'
              AND rta.node_count > 0 AND rtb.node_count > 0
            """
        ).fetchall()
        
        center_rows = conn.execute(
            """
            SELECT tile_id, (west + east)/2.0, (south + north)/2.0
            FROM raster_tiles
            WHERE status = 'built' AND node_count > 0
            """
        ).fetchall()
        
    adjacency = {}
    for tile_a, tile_b, weight, aw, as_, ae, an, bw, bs, be, bn in rows:
        a = {"tile_id": tile_a, "west": aw, "south": as_, "east": ae, "north": an}
        b = {"tile_id": tile_b, "west": bw, "south": bs, "east": be, "north": bn}
        if not _tiles_touch(a, b):
            continue
        if tile_a not in adjacency:
            adjacency[tile_a] = []
        adjacency[tile_a].append((tile_b, float(weight)))
        
    centers = {tile_id: (float(x), float(y)) for tile_id, x, y in center_rows}
    for tile_id in centers:
        if tile_id not in adjacency:
            adjacency[tile_id] = []
            
    return adjacency, centers


def _nearest_tile(tiles, lon, lat):
    containing = [tile for tile in tiles if _contains(tile, lon, lat)]
    if containing:
        return min(containing, key=lambda tile: abs(_tile_center(tile)[0] - lon) + abs(_tile_center(tile)[1] - lat))
    return min(
        tiles,
        key=lambda tile: math.hypot(_tile_center(tile)[0] - float(lon), _tile_center(tile)[1] - float(lat)),
    )


def _tile_astar(start_tile_id, goal_tile_id, adjacency, centers):
    if start_tile_id not in adjacency or goal_tile_id not in adjacency:
        return None
    if start_tile_id == goal_tile_id:
        return [start_tile_id]

    def heuristic(tile_id):
        ax, ay = centers[tile_id]
        bx, by = centers[goal_tile_id]
        return math.hypot(float(bx) - float(ax), float(by) - float(ay))

    heap = [(heuristic(start_tile_id), 0.0, start_tile_id)]
    dist = {start_tile_id: 0.0}
    parent = {start_tile_id: None}
    while heap:
        _priority, cost, tile_id = heapq.heappop(heap)
        if cost != dist.get(tile_id):
            continue
        if tile_id == goal_tile_id:
            break
        for nbr, weight in adjacency[tile_id]:
            new_cost = cost + float(weight)
            if new_cost < dist.get(nbr, math.inf):
                dist[nbr] = new_cost
                parent[nbr] = tile_id
                heapq.heappush(heap, (new_cost + heuristic(nbr), new_cost, nbr))

    if goal_tile_id not in parent:
        return None
    path = []
    tile_id = goal_tile_id
    while tile_id is not None:
        path.append(tile_id)
        tile_id = parent[tile_id]
    path.reverse()
    return path


def _expand_tiles(seed_tile_ids, radius, adjacency):
    selected = set(str(tile_id) for tile_id in seed_tile_ids)
    if radius <= 0:
        return selected
    frontier = set(selected)
    for _ in range(int(radius)):
        new_frontier = set()
        for tile_id in frontier:
            for nbr, _weight in adjacency.get(tile_id, ()):
                if nbr not in selected:
                    selected.add(nbr)
                    new_frontier.add(nbr)
        frontier = new_frontier
        if not frontier:
            break
    return selected


def _restricted_geometry(path):
    if not path or not Path(path).exists():
        return None
    import json
    from shapely.geometry import shape
    from shapely.ops import unary_union

    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    if data.get("type") == "FeatureCollection":
        features = data.get("features", [])
    elif data.get("type") == "Feature":
        features = [data]
    else:
        features = [{"geometry": data}]
    geoms = []
    for feature in features:
        geom_data = feature.get("geometry")
        if geom_data:
            geom = shape(geom_data)
            if not geom.is_empty:
                geoms.append(geom)
    if not geoms:
        return None
    return unary_union(geoms)


# RAM caching mechanism at tile level
LOADED_TILES_CACHE = OrderedDict()
COMBINED_GRAPH_CACHE = None
MOVING_WINDOW_STATE = None
LOADED_TILES_STORE_PATH = None
RUNTIME_CACHE_LOCK = threading.RLock()
RUNTIME_RESTRICTED_ZONES = RuntimeRestrictedZoneManager()


def runtime_cache_synchronized(func):
    @wraps(func)
    def wrapped(*args, **kwargs):
        with RUNTIME_CACHE_LOCK:
            return func(*args, **kwargs)

    return wrapped


def add_runtime_restricted_zone(zone_id, geometry, graph=None, buffer_m=0.0):
    with RUNTIME_CACHE_LOCK:
        target_graph = graph
        if target_graph is None and COMBINED_GRAPH_CACHE is not None:
            target_graph = COMBINED_GRAPH_CACHE.get("data", {}).get("graph")
        return RUNTIME_RESTRICTED_ZONES.add(zone_id, geometry, target_graph, buffer_m=buffer_m)


def add_runtime_restricted_geojson(zone_id, path, terrain_map, graph=None, buffer_m=0.0):
    geometry = geometry_from_geojson(path, terrain_map.dst_crs)
    if geometry is None:
        raise ValueError("Restricted GeoJSON contains no usable geometry")
    return add_runtime_restricted_zone(zone_id, geometry, graph=graph, buffer_m=buffer_m)


def remove_runtime_restricted_zone(zone_id, graph=None):
    with RUNTIME_CACHE_LOCK:
        target_graph = graph
        if target_graph is None and COMBINED_GRAPH_CACHE is not None:
            target_graph = COMBINED_GRAPH_CACHE.get("data", {}).get("graph")
        return RUNTIME_RESTRICTED_ZONES.remove(zone_id, target_graph)


def clear_runtime_restricted_zones(graph=None):
    with RUNTIME_CACHE_LOCK:
        target_graph = graph
        if target_graph is None and COMBINED_GRAPH_CACHE is not None:
            target_graph = COMBINED_GRAPH_CACHE.get("data", {}).get("graph")
        return RUNTIME_RESTRICTED_ZONES.clear(target_graph)


def runtime_restricted_segment_intersects(a, b):
    with RUNTIME_CACHE_LOCK:
        return RUNTIME_RESTRICTED_ZONES.segment_intersects_active_zone(a, b)


def runtime_restricted_path_intersects(points):
    with RUNTIME_CACHE_LOCK:
        return RUNTIME_RESTRICTED_ZONES.path_intersects_active_zone(points)


def runtime_restricted_path_intersection_details(points, max_examples=12):
    """Return active-zone ids intersected by a path for failure diagnostics."""
    with RUNTIME_CACHE_LOCK:
        hits = []
        for segment_index, (a, b) in enumerate(zip(points[:-1], points[1:])):
            line = LineString([(float(a[0]), float(a[1])), (float(b[0]), float(b[1]))])
            zone_ids = [zone_id for zone_id, geometry in RUNTIME_RESTRICTED_ZONES.zones.items() if line.intersects(geometry)]
            if zone_ids:
                hits.append({"segment_index": int(segment_index), "zone_ids": zone_ids})
                if len(hits) >= int(max_examples):
                    break
        return {
            "intersects": bool(hits),
            "hit_segments": hits,
            "zone_ids": sorted({zone_id for hit in hits for zone_id in hit["zone_ids"]}),
        }


@dataclass
class MovingWindow:
    """Heading-aligned rectangular tile prefetch window in metric coordinates."""

    position_xy: tuple[float, float]
    heading_rad: float
    speed_mps: float
    lookahead_seconds: float = 1200.0
    lateral_margin_m: float = 20_000.0
    trailing_margin_m: float = 10_000.0
    min_lookahead_m: float = 20_000.0
    max_lookahead_m: float | None = None

    @property
    def lookahead_m(self) -> float:
        distance = max(float(self.min_lookahead_m), float(self.speed_mps) * float(self.lookahead_seconds))
        if self.max_lookahead_m is not None:
            distance = min(distance, float(self.max_lookahead_m))
        return distance

    @property
    def forward(self) -> np.ndarray:
        return np.asarray([math.cos(float(self.heading_rad)), math.sin(float(self.heading_rad))], dtype=float)

    @property
    def right(self) -> np.ndarray:
        fwd = self.forward
        return np.asarray([-fwd[1], fwd[0]], dtype=float)

    def corners(self) -> np.ndarray:
        origin = np.asarray(self.position_xy, dtype=float)
        fwd = self.forward
        right = self.right
        ahead = self.lookahead_m
        behind = float(self.trailing_margin_m)
        lateral = float(self.lateral_margin_m)
        return np.asarray(
            [
                origin - fwd * behind - right * lateral,
                origin + fwd * ahead - right * lateral,
                origin + fwd * ahead + right * lateral,
                origin - fwd * behind + right * lateral,
            ],
            dtype=float,
        )

    def contains_xy(self, xy) -> bool:
        delta = np.asarray(xy, dtype=float) - np.asarray(self.position_xy, dtype=float)
        along = float(np.dot(delta, self.forward))
        lateral = float(np.dot(delta, self.right))
        return (
            -float(self.trailing_margin_m) <= along <= self.lookahead_m
            and abs(lateral) <= float(self.lateral_margin_m)
        )


@dataclass
class MovingWindowState:
    pinned_tile_ids: set[str] = field(default_factory=set)
    last_window: MovingWindow | None = None
    update_count: int = 0

    def update(self, new_tile_ids: set[str], window: MovingWindow) -> dict:
        new_tile_ids = set(str(tile_id) for tile_id in new_tile_ids)
        to_pin = sorted(new_tile_ids - self.pinned_tile_ids)
        to_unpin = sorted(self.pinned_tile_ids - new_tile_ids)
        self.pinned_tile_ids = new_tile_ids
        self.last_window = window
        self.update_count += 1
        return {
            "to_pin": to_pin,
            "to_unpin": to_unpin,
            "pinned_tile_ids": sorted(self.pinned_tile_ids),
            "update_count": self.update_count,
        }


class CSRCorridorGraph:
    """Mock-NetworkX read-only graph interface for fast CSR A* searches."""
    def __init__(self, node_ids, coords, csr_offsets, csr_targets, csr_weights, lons, lats, spatial_index=None):
        self.node_ids = node_ids
        self.node_to_local = {i: i for i in range(len(node_ids))}
        self.coords = coords
        self.csr_offsets = csr_offsets
        self.csr_targets = csr_targets
        self.csr_weights = csr_weights
        self.lons = lons
        self.lats = lats
        self.spatial_index = spatial_index if spatial_index is not None else KDTree(coords.astype(float))
        
        # Mock-NetworkX virtual nodes and edges
        self.virtual_nodes = set()
        self.virtual_coords = {}
        self.virtual_adj = {} # node_id -> list of (neighbor_id, weight)
        self.edge_mask = None
        self.edge_restrict_refcount = None
        self.restricted_zone_edge_indexes = {}
        self.csr_sources = None
        self.node_tile_indices = None
        self.tile_metric_bounds = []

    @property
    def nodes(self):
        return list(range(len(self.node_ids))) + list(self.virtual_nodes)

    def add_node(self, node_id, coords=None):
        self.virtual_nodes.add(node_id)
        if coords is not None:
            self.virtual_coords[node_id] = coords

    def add_edge(self, u, v, weight=1.0, **kwargs):
        u_val = int(u) if isinstance(u, (int, np.integer)) else u
        v_val = int(v) if isinstance(v, (int, np.integer)) else v
        
        if u_val not in self.virtual_adj:
            self.virtual_adj[u_val] = []
        self.virtual_adj[u_val].append((v_val, float(weight)))
        
        if v_val not in self.virtual_adj:
            self.virtual_adj[v_val] = []
        self.virtual_adj[v_val].append((u_val, float(weight)))

    def has_node(self, node_id):
        if isinstance(node_id, (int, np.integer)):
            val = int(node_id)
            if 0 <= val < len(self.node_ids):
                return True
        return node_id in self.virtual_nodes

    def number_of_nodes(self):
        return len(self.node_ids) + len(self.virtual_nodes)

    def number_of_edges(self):
        num_virtual_edges = sum(len(neighbors) for neighbors in self.virtual_adj.values()) // 2
        return len(self.csr_targets) // 2 + num_virtual_edges

    def edges(self, data=True):
        for u_local in range(len(self.node_ids)):
            start_idx = self.csr_offsets[u_local]
            end_idx = self.csr_offsets[u_local + 1]
            for idx in range(start_idx, end_idx):
                v_local = int(self.csr_targets[idx])
                if u_local < v_local:
                    weight = float(self.csr_weights[idx])
                    if data:
                        yield u_local, v_local, {"weight": weight}
                    else:
                        yield u_local, v_local
        for u, neighbors in self.virtual_adj.items():
            for v, weight in neighbors:
                is_u_str = isinstance(u, str)
                is_v_str = isinstance(v, str)
                should_yield = False
                if is_u_str and not is_v_str:
                    should_yield = True
                elif not is_u_str and not is_v_str:
                    should_yield = u < v
                elif is_u_str and is_v_str:
                    should_yield = u < v
                if should_yield:
                    if data:
                        yield u, v, {"weight": weight}
                    else:
                        yield u, v

    def degree(self, node_id):
        deg = 0
        if isinstance(node_id, (int, np.integer)):
            val = int(node_id)
            if 0 <= val < len(self.node_ids):
                deg += self.csr_offsets[val + 1] - self.csr_offsets[val]
        if node_id in self.virtual_adj:
            deg += len(self.virtual_adj[node_id])
        return deg

    def neighbors(self, node_id):
        nbrs = []
        if isinstance(node_id, (int, np.integer)):
            val = int(node_id)
            if 0 <= val < len(self.node_ids):
                start_idx = self.csr_offsets[val]
                end_idx = self.csr_offsets[val + 1]
                for idx in range(start_idx, end_idx):
                    nbrs.append(int(self.csr_targets[idx]))
        if node_id in self.virtual_adj:
            for nbr_val, _ in self.virtual_adj[node_id]:
                nbrs.append(nbr_val)
        return nbrs

    def __getitem__(self, u):
        nbr_dict = {}
        if isinstance(u, (int, np.integer)):
            val = int(u)
            if 0 <= val < len(self.node_ids):
                start_idx = self.csr_offsets[val]
                end_idx = self.csr_offsets[val + 1]
                for idx in range(start_idx, end_idx):
                    v_local = int(self.csr_targets[idx])
                    nbr_dict[v_local] = {"weight": float(self.csr_weights[idx])}
        if u in self.virtual_adj:
            for v_val, weight in self.virtual_adj[u]:
                nbr_dict[v_val] = {"weight": weight}
        return nbr_dict

    def remove_nodes_from(self, nodes_list):
        for node in nodes_list:
            node_val = int(node) if isinstance(node, (int, np.integer)) else node
            self.virtual_nodes.discard(node_val)
            self.virtual_coords.pop(node_val, None)
            self.virtual_adj.pop(node_val, None)
            for k in list(self.virtual_adj.keys()):
                self.virtual_adj[k] = [item for item in self.virtual_adj[k] if item[0] != node_val]


def unpack_csr(blob):
    """Unpack binary buffer into NumPy array views (zero-copy) including border edges."""
    header = np.frombuffer(blob[:12], dtype=np.int32)
    N = header[0]
    E = header[1]
    B = header[2]
    
    offset = 12
    node_ids = np.frombuffer(blob[offset : offset + 4*N], dtype=np.int32)
    offset += 4*N
    
    node_coords = np.frombuffer(blob[offset : offset + 12*N], dtype=np.float32).reshape(N, 3)
    offset += 12*N
    
    node_lons = np.frombuffer(blob[offset : offset + 8*N], dtype=np.float64)
    offset += 8*N
    
    node_lats = np.frombuffer(blob[offset : offset + 8*N], dtype=np.float64)
    offset += 8*N
    
    csr_offsets = np.frombuffer(blob[offset : offset + 4*(N+1)], dtype=np.int32)
    offset += 4*(N+1)
    
    csr_targets = np.frombuffer(blob[offset : offset + 4*E], dtype=np.int32)
    offset += 4*E
    
    csr_weights = np.frombuffer(blob[offset : offset + 4*E], dtype=np.float32)
    offset += 4*E
    
    border_u = np.frombuffer(blob[offset : offset + 4*B], dtype=np.int32)
    offset += 4*B
    
    border_v = np.frombuffer(blob[offset : offset + 4*B], dtype=np.int32)
    offset += 4*B
    
    border_w = np.frombuffer(blob[offset : offset + 4*B], dtype=np.float32)
    
    return node_ids, node_coords, node_lons, node_lats, csr_offsets, csr_targets, csr_weights, border_u, border_v, border_w


def _compute_stitch_weight(a, b, config):
    dx = float(b[0]) - float(a[0])
    dy = float(b[1]) - float(a[1])
    dz = float(b[2]) - float(a[2])
    d3d = math.sqrt(dx*dx + dy*dy + dz*dz)
    if d3d < 1e-6:
        return 0.0
    d2d = math.hypot(dx, dy)
    v_cruise = float(getattr(config, "v_cruise", 40.0))
    t = d3d / v_cruise
    vh = d2d / t if t > 1e-9 else 0.0
    
    # INDUCED POWER PARAMETERS
    energy_c_induced = float(getattr(config, "energy_c_induced", 693.37))
    p_induced_min = energy_c_induced / max(vh, 0.5)
    return p_induced_min * t


def _heading_from_coords(start_coord, goal_coord) -> float:
    dx = float(goal_coord[0]) - float(start_coord[0])
    dy = float(goal_coord[1]) - float(start_coord[1])
    if abs(dx) < 1e-9 and abs(dy) < 1e-9:
        return 0.0
    return math.atan2(dy, dx)


def _polygon_axes(poly):
    axes = []
    for i in range(len(poly)):
        edge = poly[(i + 1) % len(poly)] - poly[i]
        norm = math.hypot(float(edge[0]), float(edge[1]))
        if norm < 1e-9:
            continue
        axes.append(np.asarray([-edge[1] / norm, edge[0] / norm], dtype=float))
    return axes


def _project_polygon(poly, axis):
    dots = poly @ axis
    return float(np.min(dots)), float(np.max(dots))


def _polygons_intersect(a, b) -> bool:
    for axis in _polygon_axes(a) + _polygon_axes(b):
        amin, amax = _project_polygon(a, axis)
        bmin, bmax = _project_polygon(b, axis)
        if amax < bmin or bmax < amin:
            return False
    return True


def _tile_metric_polygon(tile, to_metric: Transformer) -> np.ndarray:
    corners_lonlat = [
        (float(tile["west"]), float(tile["south"])),
        (float(tile["east"]), float(tile["south"])),
        (float(tile["east"]), float(tile["north"])),
        (float(tile["west"]), float(tile["north"])),
    ]
    points = []
    for lon, lat in corners_lonlat:
        x, y = to_metric.transform(lon, lat)
        points.append((float(x), float(y)))
    return np.asarray(points, dtype=float)


def tiles_for_moving_window(tiles, terrain_map, window: MovingWindow) -> list[str]:
    to_metric = Transformer.from_crs("EPSG:4326", terrain_map.dst_crs, always_xy=True)
    window_poly = window.corners()
    selected = []
    for tile in tiles:
        tile_poly = _tile_metric_polygon(tile, to_metric)
        if _polygons_intersect(window_poly, tile_poly):
            selected.append(str(tile["tile_id"]))
    return sorted(selected)


def make_moving_window(position_coord, heading_rad=None, goal_coord=None, speed_mps=None, config=None) -> MovingWindow:
    if heading_rad is None:
        if goal_coord is not None:
            heading_rad = _heading_from_coords(position_coord, goal_coord)
        else:
            heading_rad = 0.0
    if speed_mps is None:
        speed_mps = float(getattr(config, "v_cruise", 40.0)) if config is not None else 40.0
    return MovingWindow(
        position_xy=(float(position_coord[0]), float(position_coord[1])),
        heading_rad=float(heading_rad),
        speed_mps=float(speed_mps),
        lookahead_seconds=float(getattr(config, "moving_window_lookahead_seconds", 1200.0)),
        lateral_margin_m=float(getattr(config, "moving_window_lateral_margin_m", 20_000.0)),
        trailing_margin_m=float(getattr(config, "moving_window_trailing_margin_m", 10_000.0)),
        min_lookahead_m=float(getattr(config, "moving_window_min_lookahead_m", 20_000.0)),
        max_lookahead_m=getattr(config, "moving_window_max_lookahead_m", None),
    )


def reset_runtime_caches():
    global COMBINED_GRAPH_CACHE, MOVING_WINDOW_STATE, LOADED_TILES_STORE_PATH
    with RUNTIME_CACHE_LOCK:
        LOADED_TILES_CACHE.clear()
        COMBINED_GRAPH_CACHE = None
        MOVING_WINDOW_STATE = None
        LOADED_TILES_STORE_PATH = None


def tile_cache_stats():
    with RUNTIME_CACHE_LOCK:
        decoded_bytes = sum(int(item.get("decoded_bytes", 0)) for item in LOADED_TILES_CACHE.values())
        blob_bytes = sum(int(item.get("blob_bytes", 0)) for item in LOADED_TILES_CACHE.values())
        return {
            "cached_tiles": len(LOADED_TILES_CACHE),
            "decoded_bytes": decoded_bytes,
            "blob_bytes": blob_bytes,
            "tile_ids": list(LOADED_TILES_CACHE.keys()),
        }


def _load_tiles_into_cache(store_path, tile_ids):
    global COMBINED_GRAPH_CACHE, MOVING_WINDOW_STATE, LOADED_TILES_STORE_PATH
    resolved_store = str(Path(store_path).resolve())
    if LOADED_TILES_STORE_PATH is not None and LOADED_TILES_STORE_PATH != resolved_store:
        reset_runtime_caches()
    LOADED_TILES_STORE_PATH = resolved_store
    tile_ids = [str(tile_id) for tile_id in tile_ids]
    for tid in tile_ids:
        if tid in LOADED_TILES_CACHE:
            LOADED_TILES_CACHE.move_to_end(tid)

    missing_tile_ids = [tid for tid in tile_ids if tid not in LOADED_TILES_CACHE]
    if missing_tile_ids:
        print(f"[CACHE] {len(missing_tile_ids)} adet yeni tile SQLite'dan RAM onbellegine yukleniyor...")
        with closing(sqlite3.connect(store_path)) as conn:
            for tid in missing_tile_ids:
                row = conn.execute(
                    "SELECT tile_graph FROM tile_graphs WHERE tile_id = ?",
                    (tid,),
                ).fetchone()
                if not row:
                    raise ValueError(f"Tile {tid} graph BLOB not found in database.")
                node_ids, node_coords, node_lons, node_lats, csr_offsets, csr_targets, csr_weights, border_u, border_v, border_w = unpack_csr(row[0])
                decoded_bytes = sum(
                    int(value.nbytes)
                    for value in (
                        node_ids,
                        node_coords,
                        node_lons,
                        node_lats,
                        csr_offsets,
                        csr_targets,
                        csr_weights,
                        border_u,
                        border_v,
                        border_w,
                    )
                )
                LOADED_TILES_CACHE[tid] = {
                    "node_ids": node_ids,
                    "nodes": node_coords,
                    "lons": node_lons,
                    "lats": node_lats,
                    "csr_offsets": csr_offsets,
                    "csr_targets": csr_targets,
                    "csr_weights": csr_weights,
                    "border_u": border_u,
                    "border_v": border_v,
                    "border_w": border_w,
                    "blob_bytes": len(row[0]),
                    "decoded_bytes": decoded_bytes,
                }
    return missing_tile_ids


def _enforce_tile_cache_limit(active_tile_ids, config):
    active = set(str(tile_id) for tile_id in active_tile_ids)
    cache_limit = max(len(active), int(getattr(config, "tile_roadmap_cache_size", 12)))
    evicted_tile_ids = []
    while len(LOADED_TILES_CACHE) > cache_limit:
        evicted = False
        for key in list(LOADED_TILES_CACHE.keys()):
            if key not in active:
                LOADED_TILES_CACHE.pop(key)
                evicted_tile_ids.append(key)
                evicted = True
                break
        if not evicted:
            break
    return evicted_tile_ids


def _merge_cached_tiles(selected_tile_ids, tiles, config):
    selected_tile_ids = sorted(str(tile_id) for tile_id in selected_tile_ids)

    max_pinned = getattr(config, "moving_window_max_pinned_tiles", None)
    if max_pinned is not None and len(selected_tile_ids) > int(max_pinned):
        raise MemoryError(
            f"Moving window selected {len(selected_tile_ids)} tiles; configured limit is {int(max_pinned)}"
        )
    if not selected_tile_ids:
        raise ValueError("No selected tiles to merge.")
    tile_bounds = {str(t["tile_id"]): t for t in tiles}
    tile_data_list = [LOADED_TILES_CACHE[tid] for tid in selected_tile_ids]

    tile_node_counts = [len(t["node_ids"]) for t in tile_data_list]
    tile_offsets = np.zeros(len(tile_data_list) + 1, dtype=np.int32)
    np.cumsum(tile_node_counts, out=tile_offsets[1:])

    all_ids = np.concatenate([t["node_ids"] for t in tile_data_list])
    all_coords = np.vstack([t["nodes"] for t in tile_data_list])
    all_lons = np.concatenate([t["lons"] for t in tile_data_list])
    all_lats = np.concatenate([t["lats"] for t in tile_data_list])

    combined_node_ids = all_ids
    N_combined = len(combined_node_ids)
    combined_coords = all_coords
    combined_lons = all_lons
    combined_lats = all_lats

    all_edge_u_list = []
    all_edge_v_list = []
    all_edge_w_list = []

    for i, t in enumerate(tile_data_list):
        N_tile = len(t["node_ids"])
        offset = tile_offsets[i]
        tile_edge_u_local = np.repeat(np.arange(N_tile, dtype=np.int32), np.diff(t["csr_offsets"]))
        combined_u = tile_edge_u_local + offset
        combined_v = t["csr_targets"] + offset
        all_edge_u_list.append(combined_u)
        all_edge_v_list.append(combined_v)
        all_edge_w_list.append(t["csr_weights"])

        if len(t["border_u"]) > 0:
            b_u_local = np.searchsorted(combined_node_ids, t["border_u"])
            b_v_local = np.searchsorted(combined_node_ids, t["border_v"])
            valid_b = (b_u_local < N_combined) & (b_v_local < N_combined)
            if not np.all(valid_b):
                b_u_local = b_u_local[valid_b]
                b_v_local = b_v_local[valid_b]
                b_w = t["border_w"][valid_b]
                b_u_orig = t["border_u"][valid_b]
                b_v_orig = t["border_v"][valid_b]
            else:
                b_w = t["border_w"]
                b_u_orig = t["border_u"]
                b_v_orig = t["border_v"]
            valid_b2 = (combined_node_ids[b_u_local] == b_u_orig) & (combined_node_ids[b_v_local] == b_v_orig)
            b_u_local = b_u_local[valid_b2]
            b_v_local = b_v_local[valid_b2]
            b_w = b_w[valid_b2]
            if len(b_u_local) > 0:
                all_edge_u_list.append(b_u_local)
                all_edge_v_list.append(b_v_local)
                all_edge_w_list.append(b_w)
                all_edge_u_list.append(b_v_local)
                all_edge_v_list.append(b_u_local)
                all_edge_w_list.append(b_w)

    margin = 0.03
    stitch_u_list = []
    stitch_v_list = []
    stitch_w_list = []
    for i in range(len(selected_tile_ids)):
        tid1 = selected_tile_ids[i]
        t1 = LOADED_TILES_CACHE[tid1]
        bounds1 = tile_bounds[tid1]
        offset1 = tile_offsets[i]
        idx1 = np.where(
            (t1["lons"] < bounds1["west"] + margin)
            | (t1["lons"] > bounds1["east"] - margin)
            | (t1["lats"] < bounds1["south"] + margin)
            | (t1["lats"] > bounds1["north"] - margin)
        )[0]
        if len(idx1) == 0:
            continue
        tree1 = KDTree(t1["nodes"][idx1])
        for j in range(i + 1, len(selected_tile_ids)):
            tid2 = selected_tile_ids[j]
            t2 = LOADED_TILES_CACHE[tid2]
            bounds2 = tile_bounds[tid2]
            offset2 = tile_offsets[j]
            if not _tiles_touch(bounds1, bounds2):
                continue
            idx2 = np.where(
                (t2["lons"] < bounds2["west"] + margin)
                | (t2["lons"] > bounds2["east"] - margin)
                | (t2["lats"] < bounds2["south"] + margin)
                | (t2["lats"] > bounds2["north"] - margin)
            )[0]
            if len(idx2) == 0:
                continue
            tree2 = KDTree(t2["nodes"][idx2])
            pairs = tree1.query_ball_tree(tree2, r=2500.0)
            for u_idx, nbrs in enumerate(pairs):
                for v_idx in nbrs:
                    u_tile_local = idx1[u_idx]
                    v_tile_local = idx2[v_idx]
                    u_comb = u_tile_local + offset1
                    v_comb = v_tile_local + offset2
                    weight = _compute_stitch_weight(t1["nodes"][u_tile_local], t2["nodes"][v_tile_local], config)
                    stitch_u_list.extend([u_comb, v_comb])
                    stitch_v_list.extend([v_comb, u_comb])
                    stitch_w_list.extend([weight, weight])

    if stitch_u_list:
        all_edge_u_list.append(np.asarray(stitch_u_list, dtype=np.int32))
        all_edge_v_list.append(np.asarray(stitch_v_list, dtype=np.int32))
        all_edge_w_list.append(np.asarray(stitch_w_list, dtype=np.float32))

    all_edge_u = np.concatenate(all_edge_u_list)
    all_edge_v = np.concatenate(all_edge_v_list)
    all_edge_w = np.concatenate(all_edge_w_list)

    from scipy.sparse import coo_matrix

    csr = coo_matrix((all_edge_w, (all_edge_u, all_edge_v)), shape=(N_combined, N_combined)).tocsr()
    csr_cnt = coo_matrix((np.ones_like(all_edge_w), (all_edge_u, all_edge_v)), shape=(N_combined, N_combined)).tocsr()
    csr.data /= csr_cnt.data

    csr_offsets = csr.indptr
    csr_targets = csr.indices.astype(np.int32)
    csr_weights = csr.data.astype(np.float32)
    spatial_index = KDTree(combined_coords.astype(float))
    csr_graph = CSRCorridorGraph(
        node_ids=combined_node_ids,
        coords=combined_coords,
        csr_offsets=csr_offsets,
        csr_targets=csr_targets,
        csr_weights=csr_weights,
        lons=combined_lons,
        lats=combined_lats,
        spatial_index=spatial_index,
    )
    csr_graph.node_tile_indices = np.repeat(
        np.arange(len(tile_data_list), dtype=np.int16),
        np.asarray(tile_node_counts, dtype=np.int32),
    )
    csr_graph.csr_sources = np.repeat(
        np.arange(N_combined, dtype=np.int32),
        np.diff(csr_offsets),
    )
    csr_graph.tile_metric_bounds = [
        (
            float(np.min(tile["nodes"][:, 0])),
            float(np.min(tile["nodes"][:, 1])),
            float(np.max(tile["nodes"][:, 0])),
            float(np.max(tile["nodes"][:, 1])),
        )
        for tile in tile_data_list
    ]
    restriction_mask = RUNTIME_RESTRICTED_ZONES.apply_all(csr_graph)
    return {
        "nodes": combined_coords,
        "graph": csr_graph,
        "spatial_index": spatial_index,
        "stitch_edges": len(stitch_u_list) // 2,
        "restriction_mask": restriction_mask,
    }


@runtime_cache_synchronized
def load_corridor_graph(store_path, terrain_map, start_coord, goal_coord, config):
    """Load only a tile corridor from a global SQLite roadmap store, using a fast RAM tile cache."""
    global LOADED_TILES_CACHE, COMBINED_GRAPH_CACHE, LOADED_TILES_STORE_PATH

    t0 = time.perf_counter()
    store_path = str(Path(store_path).resolve())
    _require_validated_csr_store(store_path, config)
    if LOADED_TILES_STORE_PATH is not None and LOADED_TILES_STORE_PATH != store_path:
        reset_runtime_caches()
    LOADED_TILES_STORE_PATH = store_path
    tiles = _load_built_tiles(store_path)
    if not tiles:
        raise ValueError(f"Global roadmap store icinde built tile yok: {store_path}")

    to_lonlat = Transformer.from_crs(terrain_map.dst_crs, "EPSG:4326", always_xy=True)
    start_lon, start_lat = to_lonlat.transform(float(start_coord[0]), float(start_coord[1]))
    goal_lon, goal_lat = to_lonlat.transform(float(goal_coord[0]), float(goal_coord[1]))
    start_tile = _nearest_tile(tiles, start_lon, start_lat)
    goal_tile = _nearest_tile(tiles, goal_lon, goal_lat)
    adjacency, centers = _load_tile_adjacency(store_path)
    tile_path = _tile_astar(start_tile["tile_id"], goal_tile["tile_id"], adjacency, centers)
    if not tile_path:
        raise ValueError(f"Tile corridor bulunamadi: {start_tile['tile_id']} -> {goal_tile['tile_id']}")

    radius = int(getattr(config, "global_corridor_tile_radius", 1))
    selected_tile_ids = _expand_tiles(tile_path, radius=radius, adjacency=adjacency)
    selected_tile_ids = sorted(list(selected_tile_ids))

    # Check if the combined graph cache matches this exact set of selected tiles
    cache_key = tuple(selected_tile_ids)
    if COMBINED_GRAPH_CACHE is not None and COMBINED_GRAPH_CACHE.get("cache_key") == cache_key:
        print("[CACHE] Combined graph RAM onbelleginden dogrudan yukleniyor (0.0s)...")
        return COMBINED_GRAPH_CACHE["data"]

    # 1. Fetch missing tiles from SQLite and cache their node/edge representations in RAM
    for tid in selected_tile_ids:
        if tid in LOADED_TILES_CACHE:
            LOADED_TILES_CACHE.move_to_end(tid)
            
    missing_tile_ids = [tid for tid in selected_tile_ids if tid not in LOADED_TILES_CACHE]

    if missing_tile_ids:
        print(f"[CACHE] {len(missing_tile_ids)} adet yeni tile SQLite'dan RAM önbelleğine yükleniyor...")
        with closing(sqlite3.connect(store_path)) as conn:
            for tid in missing_tile_ids:
                row = conn.execute(
                    "SELECT tile_graph FROM tile_graphs WHERE tile_id = ?",
                    (tid,)
                ).fetchone()
                if not row:
                    raise ValueError(f"Tile {tid} graph BLOB not found in database.")
                blob = row[0]
                
                # Unpack CSR BLOB (pre-transformed global coordinates node_coords included, with border edges)
                node_ids, node_coords, node_lons, node_lats, csr_offsets, csr_targets, csr_weights, border_u, border_v, border_w = unpack_csr(blob)
                
                LOADED_TILES_CACHE[tid] = {
                    "node_ids": node_ids,
                    "nodes": node_coords,
                    "lons": node_lons,
                    "lats": node_lats,
                    "csr_offsets": csr_offsets,
                    "csr_targets": csr_targets,
                    "csr_weights": csr_weights,
                    "border_u": border_u,
                    "border_v": border_v,
                    "border_w": border_w
                }
                
    # Enforce LRU cache limit (prevent thrashing by ensuring cache can hold current corridor, but allow eviction of older queries)
    cache_limit = max(len(selected_tile_ids), int(getattr(config, "tile_roadmap_cache_size", 12)))
    while len(LOADED_TILES_CACHE) > cache_limit:
        evicted = False
        for key in list(LOADED_TILES_CACHE.keys()):
            if key not in selected_tile_ids:
                LOADED_TILES_CACHE.pop(key)
                evicted = True
                break
        if not evicted:
            break

    tile_bounds = {t["tile_id"]: t for t in tiles}

    # 2. Merge tiles from RAM cache using pure NumPy vectorized operations
    tile_data_list = [LOADED_TILES_CACHE[tid] for tid in selected_tile_ids]
    
    # Calculate offset for each tile in the concatenated nodes
    tile_node_counts = [len(t["node_ids"]) for t in tile_data_list]
    tile_offsets = np.zeros(len(tile_data_list) + 1, dtype=np.int32)
    np.cumsum(tile_node_counts, out=tile_offsets[1:])

    # 2.1 Concatenate node lists (nodes are disjoint, so no unique or searchsorted mapping needed!)
    all_ids = np.concatenate([t["node_ids"] for t in tile_data_list])
    all_coords = np.vstack([t["nodes"] for t in tile_data_list])
    all_lons = np.concatenate([t["lons"] for t in tile_data_list])
    all_lats = np.concatenate([t["lats"] for t in tile_data_list])
    
    combined_node_ids = all_ids
    N_combined = len(combined_node_ids)
    
    combined_coords = all_coords
    combined_lons = all_lons
    combined_lats = all_lats
    
    # 2.3 Map tile edges to combined local indices directly using offset mapping
    all_edge_u_list = []
    all_edge_v_list = []
    all_edge_w_list = []
    
    for i, t in enumerate(tile_data_list):
        N_tile = len(t["node_ids"])
        offset = tile_offsets[i]
        
        # Build tile edge local source indices
        tile_edge_u_local = np.repeat(np.arange(N_tile, dtype=np.int32), np.diff(t["csr_offsets"]))
        
        # Map source and target to combined local indices using direct offset addition
        combined_u = tile_edge_u_local + offset
        combined_v = t["csr_targets"] + offset
        
        all_edge_u_list.append(combined_u)
        all_edge_v_list.append(combined_v)
        all_edge_w_list.append(t["csr_weights"])
        
        # Border edges mapping
        if len(t["border_u"]) > 0:
            b_u_local = np.searchsorted(combined_node_ids, t["border_u"])
            b_v_local = np.searchsorted(combined_node_ids, t["border_v"])
            
            valid_b = (b_u_local < N_combined) & (b_v_local < N_combined)
            if not np.all(valid_b):
                b_u_local = b_u_local[valid_b]
                b_v_local = b_v_local[valid_b]
                b_w = t["border_w"][valid_b]
                b_u_orig = t["border_u"][valid_b]
                b_v_orig = t["border_v"][valid_b]
            else:
                b_w = t["border_w"]
                b_u_orig = t["border_u"]
                b_v_orig = t["border_v"]
                
            valid_b2 = (combined_node_ids[b_u_local] == b_u_orig) & (combined_node_ids[b_v_local] == b_v_orig)
            b_u_local = b_u_local[valid_b2]
            b_v_local = b_v_local[valid_b2]
            b_w = b_w[valid_b2]
            
            if len(b_u_local) > 0:
                all_edge_u_list.append(b_u_local)
                all_edge_v_list.append(b_v_local)
                all_edge_w_list.append(b_w)
                
                all_edge_u_list.append(b_v_local)
                all_edge_v_list.append(b_u_local)
                all_edge_w_list.append(b_w)
        
    # 2.3.5 Dynamic cross-tile border stitching (essential for connecting disjoint SQLite tile roadmaps)
    margin = 0.03
    stitch_u_list = []
    stitch_v_list = []
    stitch_w_list = []
    
    for i in range(len(selected_tile_ids)):
        tid1 = selected_tile_ids[i]
        t1 = LOADED_TILES_CACHE[tid1]
        bounds1 = tile_bounds[tid1]
        offset1 = tile_offsets[i]
        # Filter nodes near border for 110x speedup
        idx1 = np.where(
            (t1["lons"] < bounds1["west"] + margin) | (t1["lons"] > bounds1["east"] - margin) |
            (t1["lats"] < bounds1["south"] + margin) | (t1["lats"] > bounds1["north"] - margin)
        )[0]
        if len(idx1) == 0:
            continue
            
        tree1 = KDTree(t1["nodes"][idx1])
        
        for j in range(i + 1, len(selected_tile_ids)):
            tid2 = selected_tile_ids[j]
            t2 = LOADED_TILES_CACHE[tid2]
            bounds2 = tile_bounds[tid2]
            offset2 = tile_offsets[j]
            # Verify if adjacent
            if _tiles_touch(bounds1, bounds2):
                idx2 = np.where(
                    (t2["lons"] < bounds2["west"] + margin) | (t2["lons"] > bounds2["east"] - margin) |
                    (t2["lats"] < bounds2["south"] + margin) | (t2["lats"] > bounds2["north"] - margin)
                )[0]
                if len(idx2) == 0:
                    continue
                    
                tree2 = KDTree(t2["nodes"][idx2])
                
                # Query matches within 2500m
                pairs = tree1.query_ball_tree(tree2, r=2500.0)
                for u_idx, neighbors in enumerate(pairs):
                    for v_idx in neighbors:
                        u_tile_local = idx1[u_idx]
                        v_tile_local = idx2[v_idx]
                        u_comb = u_tile_local + offset1
                        v_comb = v_tile_local + offset2
                        
                        weight = _compute_stitch_weight(t1["nodes"][u_tile_local], t2["nodes"][v_tile_local], config)
                        stitch_u_list.append(u_comb)
                        stitch_v_list.append(v_comb)
                        stitch_w_list.append(weight)
                        
                        stitch_u_list.append(v_comb)
                        stitch_v_list.append(u_comb)
                        stitch_w_list.append(weight)
                        
    if len(stitch_u_list) > 0:
        all_edge_u_list.append(np.array(stitch_u_list, dtype=np.int32))
        all_edge_v_list.append(np.array(stitch_v_list, dtype=np.int32))
        all_edge_w_list.append(np.array(stitch_w_list, dtype=np.float32))
        
    all_edge_u = np.concatenate(all_edge_u_list)
    all_edge_v = np.concatenate(all_edge_v_list)
    all_edge_w = np.concatenate(all_edge_w_list)
    
    # 2.4 Build CSR representation using Scipy's highly optimized C++ sparse matrix pipeline
    from scipy.sparse import coo_matrix
    csr = coo_matrix((all_edge_w, (all_edge_u, all_edge_v)), shape=(N_combined, N_combined)).tocsr()
    csr_cnt = coo_matrix((np.ones_like(all_edge_w), (all_edge_u, all_edge_v)), shape=(N_combined, N_combined)).tocsr()
    csr.data /= csr_cnt.data
    
    csr_offsets = csr.indptr
    csr_targets = csr.indices.astype(np.int32)
    csr_weights = csr.data.astype(np.float32)
    
    # Build spatial index
    spatial_index = KDTree(combined_coords.astype(float))
    
    # Build the final CSRCorridorGraph
    csr_graph = CSRCorridorGraph(
        node_ids=combined_node_ids,
        coords=combined_coords,
        csr_offsets=csr_offsets,
        csr_targets=csr_targets,
        csr_weights=csr_weights,
        lons=combined_lons,
        lats=combined_lats,
        spatial_index=spatial_index
    )

    # 3. Build result dictionary with identical keys for compatibility
    result = {
        "nodes": combined_coords, 
        "graph": csr_graph,       
        "spatial_index": spatial_index,
        "tile_path": tile_path,
        "selected_tile_ids": selected_tile_ids,
        "start_tile_id": start_tile["tile_id"],
        "goal_tile_id": goal_tile["tile_id"],
        "skipped_nodes": 0,
        "skipped_edges": 0,
        "restricted_edges": 0,
        "rejected_edges": 0,
        "load_s": time.perf_counter() - t0,
    }

    COMBINED_GRAPH_CACHE = {
        "cache_key": cache_key,
        "data": result
    }
    return result


@runtime_cache_synchronized
def load_moving_window_graph(
    store_path,
    terrain_map,
    position_coord,
    heading_rad=None,
    goal_coord=None,
    speed_mps=None,
    config=None,
):
    """Load and merge CSR tiles intersecting a heading-aligned moving window.

    This is an additive runtime path: it reuses the tile-level CSR cache and LRU,
    pins the current window's tile set, and lets old unpinned tiles fall out via
    normal cache eviction. The tile decode step is delta-based; the merged graph
    is rebuilt for the active window to keep boundary stitching simple and exact.
    """
    global MOVING_WINDOW_STATE, COMBINED_GRAPH_CACHE

    t0 = time.perf_counter()
    if config is None:
        import pipeline_config

        config = pipeline_config.CONFIG
    store_path = str(Path(store_path).resolve())
    tiles = _load_built_tiles(store_path)
    if not tiles:
        raise ValueError(f"Global roadmap store icinde built tile yok: {store_path}")

    window = make_moving_window(
        position_coord,
        heading_rad=heading_rad,
        goal_coord=goal_coord,
        speed_mps=speed_mps,
        config=config,
    )
    selected_tile_ids = tiles_for_moving_window(tiles, terrain_map, window)
    if not selected_tile_ids:
        to_lonlat = Transformer.from_crs(terrain_map.dst_crs, "EPSG:4326", always_xy=True)
        lon, lat = to_lonlat.transform(float(position_coord[0]), float(position_coord[1]))
        selected_tile_ids = [str(_nearest_tile(tiles, lon, lat)["tile_id"])]
    selected_tile_ids = sorted(str(tile_id) for tile_id in selected_tile_ids)

    if MOVING_WINDOW_STATE is None:
        MOVING_WINDOW_STATE = MovingWindowState()
    pin_update = MOVING_WINDOW_STATE.update(set(selected_tile_ids), window)

    cache_key = ("moving_window", tuple(selected_tile_ids))
    if COMBINED_GRAPH_CACHE is not None and COMBINED_GRAPH_CACHE.get("cache_key") == cache_key:
        data = dict(COMBINED_GRAPH_CACHE["data"])
        data["pin_update"] = pin_update
        data["newly_loaded_tile_ids"] = []
        data["evicted_tile_ids"] = []
        data["cache_stats"] = tile_cache_stats()
        data["tile_load_s"] = 0.0
        data["merge_s"] = 0.0
        data["restriction_mask"] = {
            "zones": len(RUNTIME_RESTRICTED_ZONES.zones),
            "masked_directed_edges": int(np.count_nonzero(~data["graph"].edge_mask)) if data["graph"].edge_mask is not None else 0,
            "elapsed_ms": 0.0,
        }
        data["restricted_edges"] = data["restriction_mask"]["masked_directed_edges"] // 2
        data["load_s"] = time.perf_counter() - t0
        return data

    load_t0 = time.perf_counter()
    missing_tile_ids = _load_tiles_into_cache(store_path, selected_tile_ids)
    tile_load_s = time.perf_counter() - load_t0
    evicted_tile_ids = _enforce_tile_cache_limit(MOVING_WINDOW_STATE.pinned_tile_ids, config)
    merge_t0 = time.perf_counter()
    merged = _merge_cached_tiles(selected_tile_ids, tiles, config)
    merge_s = time.perf_counter() - merge_t0

    result = {
        "nodes": merged["nodes"],
        "graph": merged["graph"],
        "spatial_index": merged["spatial_index"],
        "tile_path": selected_tile_ids,
        "selected_tile_ids": selected_tile_ids,
        "start_tile_id": selected_tile_ids[0],
        "goal_tile_id": selected_tile_ids[-1],
        "moving_window": window,
        "pin_update": pin_update,
        "newly_loaded_tile_ids": missing_tile_ids,
        "evicted_tile_ids": evicted_tile_ids,
        "cache_stats": tile_cache_stats(),
        "tile_load_s": tile_load_s,
        "merge_s": merge_s,
        "restriction_mask": merged["restriction_mask"],
        "stitch_edges": merged["stitch_edges"],
        "skipped_nodes": 0,
        "skipped_edges": 0,
        "restricted_edges": int(merged["restriction_mask"]["masked_directed_edges"] // 2),
        "rejected_edges": 0,
        "load_s": time.perf_counter() - t0,
    }
    COMBINED_GRAPH_CACHE = {
        "cache_key": cache_key,
        "data": result,
    }
    return result
