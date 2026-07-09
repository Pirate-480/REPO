from __future__ import annotations

import heapq
import math
import sqlite3
import time
from contextlib import closing
from pathlib import Path

import networkx as nx
import numpy as np
from pyproj import Transformer
from scipy.spatial import KDTree
from shapely.geometry import LineString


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
LOADED_TILES_CACHE = {}
COMBINED_GRAPH_CACHE = None


def load_corridor_graph(store_path, terrain_map, start_coord, goal_coord, config):
    """Load only a tile corridor from a global SQLite roadmap store, using a fast RAM tile cache."""
    global LOADED_TILES_CACHE, COMBINED_GRAPH_CACHE

    t0 = time.perf_counter()
    store_path = str(Path(store_path).resolve())
    from global_graph_store import init_global_graph_store
    init_global_graph_store(store_path)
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
    missing_tile_ids = [tid for tid in selected_tile_ids if tid not in LOADED_TILES_CACHE]
    transformer = Transformer.from_crs("EPSG:4326", terrain_map.dst_crs, always_xy=True)
    validate_nodes = bool(getattr(config, "global_validate_nodes_against_current_terrain", True))

    if missing_tile_ids:
        print(f"[CACHE] {len(missing_tile_ids)} adet yeni tile SQLite'dan RAM önbelleğine yükleniyor...")
        with closing(sqlite3.connect(store_path)) as conn:
            for tid in missing_tile_ids:
                node_rows = conn.execute(
                    """
                    SELECT node_id, lon, lat, z
                    FROM nodes
                    WHERE lon IS NOT NULL AND lat IS NOT NULL AND tile_id = ?
                    ORDER BY node_id
                    """,
                    (tid,)
                ).fetchall()

                edge_rows = conn.execute(
                    """
                    SELECT e.u, e.v, e.weight, e.edge_type
                    FROM edges e
                    JOIN nodes nu ON nu.node_id = e.u
                    JOIN nodes nv ON nv.node_id = e.v
                    WHERE e.disabled_static = 0
                      AND nu.tile_id = ?
                      AND nv.tile_id = ?
                    """,
                    (tid, tid)
                ).fetchall()

                # Vectorized transformation to optimize performance
                node_ids = np.array([r[0] for r in node_rows], dtype=int)
                lons = np.array([r[1] for r in node_rows], dtype=float)
                lats = np.array([r[2] for r in node_rows], dtype=float)
                zs = np.array([r[3] for r in node_rows], dtype=float)
                xs, ys = transformer.transform(lons, lats) if len(node_rows) > 0 else (np.empty(0), np.empty(0))

                tile_nodes = []
                tile_node_ids = []
                tile_lats = []
                tile_lons = []
                for idx, (node_id, lon, lat, z) in enumerate(node_rows):
                    x = xs[idx]
                    y = ys[idx]
                    if validate_nodes and terrain_map.is_colliding(x, y, z):
                        continue
                    tile_nodes.append([x, y, z])
                    tile_node_ids.append(node_id)
                    tile_lats.append(lat)
                    tile_lons.append(lon)

                LOADED_TILES_CACHE[tid] = {
                    "node_ids": tile_node_ids,
                    "nodes": tile_nodes,
                    "lats": tile_lats,
                    "lons": tile_lons,
                    "edges": edge_rows
                }

    # 2. Merge tiles from RAM cache to build a single fast query-time graph
    combined_nodes = []
    store_to_local = {}
    local_lonlat = {}
    local_id = 0

    for tid in selected_tile_ids:
        tile_data = LOADED_TILES_CACHE[tid]
        for idx, node_id in enumerate(tile_data["node_ids"]):
            store_to_local[node_id] = local_id
            local_lonlat[local_id] = (tile_data["lons"][idx], tile_data["lats"][idx])
            combined_nodes.append(tile_data["nodes"][idx])
            local_id += 1

    if not combined_nodes:
        raise ValueError("Tile corridor node filtrelerinden sonra bos kaldi.")

    # Apply restricted geom boundaries
    validate_edges = bool(getattr(config, "global_validate_edges_against_current_terrain", False))
    restricted_geom = (
        _restricted_geometry(config.restricted_geojson_path)
        if bool(getattr(config, "global_restricted_edge_mask_enabled", True))
        else None
    )

    node_in_restricted_bbox = {}
    if restricted_geom is not None:
        selected_tiles = [tile for tile in tiles if tile["tile_id"] in selected_tile_ids]
        if selected_tiles:
            c_min_lon = min(tile["west"] for tile in selected_tiles)
            c_max_lon = max(tile["east"] for tile in selected_tiles)
            c_min_lat = min(tile["south"] for tile in selected_tiles)
            c_max_lat = max(tile["north"] for tile in selected_tiles)
            r_min_lon, r_min_lat, r_max_lon, r_max_lat = restricted_geom.bounds
            if (r_max_lon < c_min_lon or r_min_lon > c_max_lon or
                r_max_lat < c_min_lat or r_min_lat > c_max_lat):
                restricted_geom = None
            else:
                margin = 0.05
                r_min_lon -= margin
                r_min_lat -= margin
                r_max_lon += margin
                r_max_lat += margin
                for lid, (lon, lat) in local_lonlat.items():
                    node_in_restricted_bbox[lid] = (r_min_lon <= lon <= r_max_lon and r_min_lat <= lat <= r_max_lat)

    valid_edges = []
    skipped_edges = 0
    restricted_edges = 0
    rejected_edges = 0

    # Collect edges from cache
    for tid in selected_tile_ids:
        tile_data = LOADED_TILES_CACHE[tid]
        for u, v, weight, edge_type in tile_data["edges"]:
            u_local = store_to_local.get(u)
            v_local = store_to_local.get(v)
            if u_local is None or v_local is None:
                skipped_edges += 1
                continue
            if restricted_geom is not None:
                if node_in_restricted_bbox.get(u_local, False) or node_in_restricted_bbox.get(v_local, False):
                    if LineString([local_lonlat[u_local], local_lonlat[v_local]]).intersects(restricted_geom):
                        restricted_edges += 1
                        continue
            if validate_edges:
                a = combined_nodes[u_local]
                b = combined_nodes[v_local]
                if not terrain_map.check_climb_rate(a, b):
                    rejected_edges += 1
                    continue
                if not terrain_map.line_of_sight_3d(np.asarray(a, dtype=float), np.asarray(b, dtype=float)):
                    rejected_edges += 1
                    continue
            valid_edges.append((u_local, v_local, {"weight": weight, "edge_type": edge_type}))

    graph = nx.Graph()
    graph.add_nodes_from(range(len(combined_nodes)))
    graph.add_edges_from(valid_edges)

    result = {
        "nodes": combined_nodes,
        "graph": graph,
        "spatial_index": KDTree(np.asarray(combined_nodes, dtype=float)),
        "tile_path": tile_path,
        "selected_tile_ids": selected_tile_ids,
        "start_tile_id": start_tile["tile_id"],
        "goal_tile_id": goal_tile["tile_id"],
        "skipped_nodes": 0,
        "skipped_edges": skipped_edges,
        "restricted_edges": restricted_edges,
        "rejected_edges": rejected_edges,
        "load_s": time.perf_counter() - t0,
    }

    COMBINED_GRAPH_CACHE = {
        "cache_key": cache_key,
        "data": result
    }
    return result
