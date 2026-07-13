from __future__ import annotations

import argparse
import contextlib
import io
import json
import math
from dataclasses import replace
from pathlib import Path

import numpy as np
from scipy.spatial import KDTree
from shapely.geometry import Point

import fast_create_path
import pipeline_config
from global_corridor_loader import clear_runtime_restricted_zones, reset_runtime_caches
from global_terrain import GlobalTerrainMosaic


def safe_coord(terrain, lonlat):
    x, y = terrain.transformer.transform(*lonlat)
    ground = terrain.get_height(x, y)
    if not math.isfinite(ground):
        raise RuntimeError("Mission coordinate is outside DEM coverage")
    z = float(ground) + float(terrain.clearance_margin) + 30.0
    if terrain.altitude_ceiling is not None:
        z = min(z, float(terrain.altitude_ceiling) - 1.0)
    point = [float(x), float(y), float(z)]
    if terrain.is_colliding(*point):
        raise RuntimeError("Mission coordinate is not terrain-safe")
    return point


def configure(store):
    config = replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_corridor_loading_enabled=True,
        global_query_backend="array_astar",
        global_roadmap_store=store,
        moving_window_enabled=True,
        moving_window_lookahead_seconds=1.0,
        moving_window_min_lookahead_m=20_000.0,
        moving_window_max_lookahead_m=20_000.0,
        moving_window_lateral_margin_m=10_000.0,
        moving_window_trailing_margin_m=10_000.0,
        moving_window_goal_fraction=0.75,
        moving_window_max_pinned_tiles=4,
        hierarchical_planning_enabled=False,
        macro_hub_labels_enabled=False,
        restricted_geojson_path=None,
        endpoint_connection_early_exit_edges=None,
        launch_visualizer=False,
    )
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config
    return config


def enable_zones(zones, enabled):
    clear_runtime_restricted_zones()
    if enabled:
        for zone_id, geometry in zones.items():
            fast_create_path.add_mission_restricted_zone(zone_id, geometry)


def reset_query_runtime(zones, enabled):
    """Start each diagnostic replay from an equivalent empty runtime state."""
    reset_runtime_caches()
    fast_create_path.NODES_COORDS = None
    fast_create_path.GLOBAL_GRAPH = None
    fast_create_path.SPATIAL_INDEX = None
    fast_create_path.ROADMAP_METADATA = None
    fast_create_path.MACRO_ROADMAP = None
    fast_create_path.MACRO_HUB_LABELS = None
    fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH = None
    fast_create_path.GLOBAL_ARRAY_GRAPH = None
    fast_create_path.GLOBAL_BLOCKED_NODES.clear()
    fast_create_path.GLOBAL_BLOCKED_EDGES.clear()
    fast_create_path.TEMP_VIRTUAL_COORDS.clear()
    enable_zones(zones, enabled)


def run_mission(start, goal, terrain):
    fast_create_path.LAST_FAILURE_DEBUG.clear()
    output = io.StringIO()
    try:
        with contextlib.redirect_stdout(output):
            fast_create_path.get_path_in_milliseconds(
                start, goal, terrain, lambda point: terrain.is_colliding(point[0], point[1], point[2])
            )
        return {"status": "ok", "error": "", "debug": {}, "profile": fast_create_path.get_last_query_profile()}
    except Exception as exc:
        return {
            "status": type(exc).__name__,
            "error": str(exc),
            "debug": fast_create_path.get_last_failure_debug(),
            "profile": fast_create_path.get_last_query_profile(),
        }


def violation_locations(raw_report):
    result = []
    for kind, index, data in raw_report.get("examples", []):
        if kind == "point":
            result.append({"kind": kind, "index": int(index), "point": [float(v) for v in data]})
        elif kind in {"gamma", "segment", "restricted_zone"}:
            segment = data.get("segment") if isinstance(data, dict) else data
            a, b = segment
            result.append({
                "kind": kind,
                "index": int(index),
                "point": [(float(a[0]) + float(b[0])) / 2.0, (float(a[1]) + float(b[1])) / 2.0, (float(a[2]) + float(b[2])) / 2.0],
                "segment": [[float(v) for v in a], [float(v) for v in b]],
            })
    return result


def raw_gate_debug(row_or_debug):
    """Read both the retired raw_gate key and the current safety contract."""
    debug = row_or_debug.get("failure_debug", row_or_debug)
    return debug.get("no_safe_raw_path", debug.get("raw_gate", {}))


def density_at(graph, point, selected_tile_ids, cell_size_m=20_000.0):
    coords = graph.coords
    distances, indexes = graph.spatial_index.query(np.asarray(point, dtype=float), k=min(9, len(coords)))
    distances = np.atleast_1d(distances).astype(float)
    indexes = np.atleast_1d(indexes).astype(int)
    nearest = int(indexes[0])
    tile_index = int(graph.node_tile_indices[nearest])
    tile_nodes = np.flatnonzero(graph.node_tile_indices == tile_index)
    tile_coords = coords[tile_nodes]
    sample_count = min(512, len(tile_coords))
    sample_indexes = np.linspace(0, len(tile_coords) - 1, sample_count, dtype=int)
    tile_tree = KDTree(tile_coords)
    tile_distances, _ = tile_tree.query(tile_coords[sample_indexes], k=2)
    tile_nn = np.asarray(tile_distances)[:, 1]
    local_mean = float(np.mean(distances[1:])) if len(distances) > 1 else math.nan
    tile_mean = float(np.mean(tile_nn)) if len(tile_nn) else math.nan
    return {
        "point": [float(v) for v in point],
        "nearest_node_distance_m": float(distances[0]),
        "local_mean_8_neighbor_distance_m": local_mean,
        "tile_mean_nearest_neighbor_distance_m": tile_mean,
        "local_to_tile_spacing_ratio": local_mean / tile_mean if tile_mean > 0 else math.nan,
        "tile_index": tile_index,
        "tile_id": selected_tile_ids[tile_index] if tile_index < len(selected_tile_ids) else None,
        "tile_node_count": int(len(tile_nodes)),
        "macro_cell": [int(math.floor(point[0] / cell_size_m)), int(math.floor(point[1] / cell_size_m))],
    }


def endpoint_diagnostics(graph, goal, selected_tile_ids, profile):
    distances, indexes = graph.spatial_index.query(np.asarray(goal, dtype=float), k=min(48, graph.number_of_nodes()))
    distances = np.atleast_1d(distances).astype(float)
    details = density_at(graph, goal, selected_tile_ids)
    details.update({
        "candidate_distance_min_m": float(np.min(distances)),
        "candidate_distance_mean_m": float(np.mean(distances)),
        "candidate_distance_max_m": float(np.max(distances)),
        "endpoint_goal_candidates_checked": profile.get("endpoint_goal_candidates_checked"),
        "endpoint_goal_climb_rejected": profile.get("endpoint_goal_climb_rejected"),
        "endpoint_goal_restricted_rejected": profile.get("endpoint_goal_restricted_rejected"),
        "endpoint_goal_los_checked": profile.get("endpoint_goal_los_checked"),
        "endpoint_goal_los_rejected": profile.get("endpoint_goal_los_rejected"),
        "endpoint_goal_final_edges": profile.get("endpoint_goal_accepted"),
    })
    return details


def run(args):
    source = json.loads(Path(args.input).read_text(encoding="utf-8"))
    store = str(Path(source["configuration"]["store"]).resolve())
    config = configure(store)
    reset_runtime_caches()
    fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH = None
    terrain = GlobalTerrainMosaic(store, clearance_margin=config.clearance_margin, cache_size=config.global_terrain_cache_size)
    terrain.altitude_ceiling = config.absolute_altitude_ceiling_msl
    zones = {}
    for item in source["zones"]:
        x, y = terrain.transformer.transform(*item["center_lonlat"])
        zones[item["zone_id"]] = Point(float(x), float(y)).buffer(float(item["radius_m"]))

    rows = source["rows"]
    raw_failures = [row for row in rows if row.get("error", "").startswith("NoSafeRawPathError")]
    collision_rows = [row for row in raw_failures if raw_gate_debug(row).get("reason") == "terrain_collision"]
    climb_rows = [row for row in raw_failures if raw_gate_debug(row).get("reason") == "climb_angle_violation"]
    no_path_rows = [row for row in rows if row.get("error", "").startswith("NetworkXNoPath")]

    density_rows = []
    zone_free_rows = []
    for row in raw_failures:
        start = safe_coord(terrain, row["start_lonlat"])
        goal = safe_coord(terrain, row["goal_lonlat"])
        reset_query_runtime(zones, True)
        replay = run_mission(start, goal, terrain)
        raw_gate = raw_gate_debug(replay["debug"]) or raw_gate_debug(row)
        graph = fast_create_path.GLOBAL_GRAPH
        selected = fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH["selected_tile_ids"]
        for violation in violation_locations(raw_gate.get("raw", {})):
            density_rows.append({
                "mission": row["mission"],
                "reason": raw_gate.get("reason"),
                "scenario": row["scenario"],
                "violation": violation,
                "density": density_at(graph, violation["point"], selected),
            })
        if row in collision_rows:
            reset_query_runtime(zones, False)
            zone_free = run_mission(start, goal, terrain)
            zone_free_rows.append({
                "mission": row["mission"],
                "with_zone_reason": raw_gate.get("reason"),
                "without_zone_status": zone_free["status"],
                "without_zone_error": zone_free["error"],
                "without_zone_reason": raw_gate_debug(zone_free["debug"]).get("reason"),
            })

    endpoint_rows = []
    for row in no_path_rows:
        start = safe_coord(terrain, row["start_lonlat"])
        goal = safe_coord(terrain, row["goal_lonlat"])
        reset_query_runtime(zones, True)
        replay = run_mission(start, goal, terrain)
        graph = fast_create_path.GLOBAL_GRAPH
        state = fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH
        endpoint_goal = state.get("planning_goal_coord", goal)
        endpoint_rows.append({
            "mission": row["mission"],
            "replay_status": replay["status"],
            "replay_error": replay["error"],
            "endpoint": endpoint_diagnostics(graph, endpoint_goal, state["selected_tile_ids"], replay["profile"]),
        })

    result = {
        "input": args.input,
        "raw_failure_counts": {"terrain_collision": len(collision_rows), "climb_angle_violation": len(climb_rows)},
        "violation_density": density_rows,
        "terrain_collision_zone_free_replays": zone_free_rows,
        "endpoint_no_path": endpoint_rows,
    }
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps({
        "density_samples": len(density_rows),
        "zone_free_replays": len(zone_free_rows),
        "endpoint_replays": len(endpoint_rows),
    }, indent=2))
    return result


def main():
    parser = argparse.ArgumentParser(description="Diagnose raw-path and endpoint root causes without rebuilding PRM data.")
    parser.add_argument("--input", default="planning/benchmark_outputs/turkey_random_zones_raw_gate/summary.json")
    parser.add_argument("--output", default="planning/benchmark_outputs/turkey_random_zones_raw_gate/open_items_root_cause.json")
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
