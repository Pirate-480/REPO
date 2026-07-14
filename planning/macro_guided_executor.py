"""Bounded global guidance for long moving-window missions.

This layer never relaxes endpoint, terrain, climb, zone, or raw-path checks.
It converts a distant mission into safe local legs and changes macro corridors
after a leg fails, instead of repeatedly retrying the same horizon.
"""
from __future__ import annotations

import heapq
import math
import sqlite3
import time
from dataclasses import replace

import networkx as nx
import numpy as np
from pyproj import Transformer

from global_corridor_loader import _load_built_tiles, _load_tile_adjacency, _nearest_tile, unpack_csr


def _tile_path(tiles, adjacency, centers, terrain, start, goal, banned_tiles, banned_transitions):
    to_lonlat = Transformer.from_crs(terrain.dst_crs, "EPSG:4326", always_xy=True)
    start_lon, start_lat = to_lonlat.transform(float(start[0]), float(start[1]))
    goal_lon, goal_lat = to_lonlat.transform(float(goal[0]), float(goal[1]))
    source = str(_nearest_tile(tiles, start_lon, start_lat)["tile_id"])
    target = str(_nearest_tile(tiles, goal_lon, goal_lat)["tile_id"])
    if source == target:
        return [source]
    if source in banned_tiles or target in banned_tiles:
        return []

    def heuristic(tile_id):
        ax, ay = centers[tile_id]
        bx, by = centers[target]
        return math.hypot(float(bx) - float(ax), float(by) - float(ay))

    heap = [(heuristic(source), 0.0, source)]
    distance = {source: 0.0}
    parent = {source: None}
    while heap:
        _priority, cost, tile_id = heapq.heappop(heap)
        if cost != distance.get(tile_id):
            continue
        if tile_id == target:
            break
        for neighbor, weight in adjacency.get(tile_id, ()):
            neighbor = str(neighbor)
            transition = tuple(sorted((str(tile_id), neighbor)))
            if neighbor in banned_tiles or transition in banned_transitions:
                continue
            candidate = cost + float(weight)
            if candidate < distance.get(neighbor, math.inf):
                distance[neighbor] = candidate
                parent[neighbor] = tile_id
                heapq.heappush(heap, (candidate + heuristic(neighbor), candidate, neighbor))
    if target not in parent:
        return []
    path = []
    tile_id = target
    while tile_id is not None:
        path.append(tile_id)
        tile_id = parent[tile_id]
    return list(reversed(path))


def _next_waypoint(store, terrain, tiles_by_id, tile_path, current, goal, spacing_m):
    if len(tile_path) <= 1 or math.dist(current, goal) <= spacing_m:
        return None, list(goal)
    cursor = np.asarray(current[:2], dtype=float)
    remaining = float(spacing_m)
    target_xy = None
    target_tile_id = tile_path[-1]
    for tile_id in tile_path[1:]:
        tile = tiles_by_id[tile_id]
        center = np.asarray(
            terrain.transformer.transform(
                (float(tile["west"]) + float(tile["east"])) / 2.0,
                (float(tile["south"]) + float(tile["north"])) / 2.0,
            ),
            dtype=float,
        )
        segment_length = float(np.linalg.norm(center - cursor))
        if segment_length >= remaining:
            target_xy = cursor + (center - cursor) * (remaining / max(segment_length, 1e-9))
            target_tile_id = tile_id
            break
        cursor = center
        remaining -= segment_length
    if target_xy is None:
        return None, list(goal)

    with sqlite3.connect(store) as conn:
        row = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (target_tile_id,)).fetchone()
    if not row:
        raise nx.NetworkXNoPath(f"Macro waypoint tile missing from CSR store: {target_tile_id}")
    _ids, coords, *_rest = unpack_csr(row[0])
    local_index = int(np.argmin(np.sum((coords[:, :2] - target_xy) ** 2, axis=1)))
    return target_tile_id, coords[local_index].astype(float).tolist()


def _failure_tile(terrain, tiles, error, fallback_tile):
    details = getattr(error, "details", {}) or {}
    examples = (((details.get("raw") or {}).get("examples")) or [])

    def first_coordinate(value):
        if isinstance(value, (list, tuple)):
            if len(value) >= 2 and all(isinstance(item, (int, float, np.number)) for item in value[:2]):
                return value
            for item in value:
                coordinate = first_coordinate(item)
                if coordinate is not None:
                    return coordinate
        return None

    for example in examples:
        if len(example) < 3:
            continue
        point = first_coordinate(example[2])
        if point is None:
            continue
        lon, lat = terrain._to_lonlat.transform(float(point[0]), float(point[1]))
        return str(_nearest_tile(tiles, lon, lat)["tile_id"])
    return fallback_tile


def plan_macro_guided_session(start, goal, terrain, collision_fn, *, base_config):
    """Return a complete safe path, or raise the last classified planning error."""
    # Import lazily to avoid a module cycle: fast_create_path calls this module.
    import fast_create_path

    store = str(base_config.global_roadmap_store)
    tiles = _load_built_tiles(store)
    adjacency, centers = _load_tile_adjacency(store)
    tiles_by_id = {str(tile["tile_id"]): tile for tile in tiles}
    session_config = replace(base_config, macro_guided_session_enabled=False)
    deadline = time.perf_counter() + float(base_config.macro_guided_session_total_budget_s)
    current = list(start)
    assembled = [list(start)]
    banned_tiles: set[str] = set()
    banned_transitions: set[tuple[str, str]] = set()
    attempted_signatures: set[tuple[str, str, tuple[str, ...]]] = set()
    last_error = None
    successful_legs = 0

    try:
        for _leg_index in range(int(base_config.macro_guided_session_max_legs)):
            if time.perf_counter() >= deadline:
                break
            if math.dist(current, goal) <= float(base_config.macro_guided_session_goal_tolerance_m):
                fast_create_path.LAST_QUERY_PROFILE.update(
                    macro_session_used=1.0,
                    macro_session_completed=1.0,
                    macro_session_legs=float(successful_legs),
                )
                return assembled, assembled

            tile_path = _tile_path(tiles, adjacency, centers, terrain, current, goal, banned_tiles, banned_transitions)
            if not tile_path:
                break
            waypoint_tile, waypoint = _next_waypoint(
                store,
                terrain,
                tiles_by_id,
                tile_path,
                current,
                goal,
                float(base_config.macro_guided_session_waypoint_spacing_m),
            )
            signature = (tile_path[0], str(waypoint_tile), tuple(tile_path))
            if signature in attempted_signatures:
                break
            attempted_signatures.add(signature)

            fast_create_path.CONFIG = session_config
            fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH = None
            try:
                leg_path, _raw = fast_create_path.get_path_in_milliseconds(current, waypoint, terrain, collision_fn)
            except (nx.NetworkXNoPath, fast_create_path.NoSafeRawPathError) as exc:
                last_error = exc
                failed_tile = _failure_tile(terrain, tiles, exc, waypoint_tile)
                if failed_tile and failed_tile != tile_path[0]:
                    banned_tiles.add(failed_tile)
                elif len(tile_path) > 1:
                    banned_transitions.add(tuple(sorted((tile_path[0], tile_path[1]))))
                continue

            if len(leg_path) < 2:
                last_error = nx.NetworkXNoPath("Macro session leg made no forward progress")
                break
            next_point = list(leg_path[-1])
            progress = math.dist(current, next_point)
            if progress < float(base_config.macro_guided_session_min_progress_m):
                last_error = nx.NetworkXNoPath("Macro session leg made insufficient forward progress")
                break
            assembled.extend([list(point) for point in leg_path[1:]])
            current = next_point
            successful_legs += 1
    finally:
        fast_create_path.CONFIG = base_config

    fast_create_path.LAST_QUERY_PROFILE.update(
        macro_session_used=1.0,
        macro_session_completed=0.0,
        macro_session_legs=float(successful_legs),
        macro_session_banned_tiles=float(len(banned_tiles)),
        macro_session_banned_transitions=float(len(banned_transitions)),
    )
    if last_error is not None:
        raise last_error
    raise nx.NetworkXNoPath("Macro-guided session exhausted its bounded search budget")
