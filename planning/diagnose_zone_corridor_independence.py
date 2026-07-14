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
import global_corridor_loader as loader
import pipeline_config
from global_terrain import GlobalTerrainMosaic


def config_for(store):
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


def reset_runtime(zones, enabled):
    loader.reset_runtime_caches()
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
    fast_create_path.clear_mission_restricted_zones()
    if enabled:
        for zone_id, geometry in zones.items():
            fast_create_path.add_mission_restricted_zone(zone_id, geometry)


def safe_coord(terrain, lonlat):
    x, y = terrain.transformer.transform(*lonlat)
    ground = terrain.get_height(x, y)
    z = min(float(ground) + terrain.clearance_margin + 30.0, float(terrain.altitude_ceiling) - 1.0)
    return [float(x), float(y), float(z)]


def run_mode(start, goal, terrain, zones, enabled):
    reset_runtime(zones, enabled)
    return run_mode_no_reset(start, goal, terrain, zones_enabled=enabled)


def run_mode_no_reset(start, goal, terrain, zones_enabled=None):
    fast_create_path.LAST_FAILURE_DEBUG.clear()
    stream = io.StringIO()
    try:
        with contextlib.redirect_stdout(stream):
            fast_create_path.get_path_in_milliseconds(
                start, goal, terrain, lambda point: terrain.is_colliding(point[0], point[1], point[2])
            )
        status = "ok"
        error = ""
    except Exception as exc:
        status = type(exc).__name__
        error = str(exc)
    state = fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH
    graph = fast_create_path.GLOBAL_GRAPH
    profile = fast_create_path.get_last_query_profile()
    endpoint = state.get("planning_goal_coord", goal) if state else goal
    candidate_ids = []
    candidate_distances = []
    if graph is not None:
        distances, indexes = graph.spatial_index.query(np.asarray(endpoint, dtype=float), k=min(48, graph.number_of_nodes()))
        indexes = np.atleast_1d(indexes).astype(int)
        candidate_ids = [int(graph.node_ids[index]) for index in indexes]
        candidate_distances = [float(value) for value in np.atleast_1d(distances)]
    return {
        "zones_enabled": zones_enabled,
        "status": status,
        "error": error,
        "selected_tile_ids": [] if state is None else state.get("selected_tile_ids", []),
        "moving_window_scale": None if state is None else state.get("moving_window_scale"),
        "fallback_scale": profile.get("moving_window_fallback_scale"),
        "candidate_node_ids": candidate_ids,
        "candidate_distances_m": candidate_distances,
        "goal_stats": {key: value for key, value in profile.items() if key.startswith("endpoint_goal_")},
        "log_tail": stream.getvalue()[-1000:],
    }


def tile_spacing(store, tile_id):
    loader.reset_runtime_caches()
    loader._load_tiles_into_cache(store, [tile_id])
    coords = loader.LOADED_TILES_CACHE[tile_id]["nodes"]
    distances, _ = KDTree(coords).query(coords, k=2)
    nearest = np.asarray(distances)[:, 1]
    return {
        "tile_id": tile_id,
        "node_count": int(len(coords)),
        "mean_nearest_neighbor_m": float(np.mean(nearest)),
        "median_nearest_neighbor_m": float(np.median(nearest)),
        "p90_nearest_neighbor_m": float(np.percentile(nearest, 90)),
    }


def run(args):
    source = json.loads(Path(args.input).read_text(encoding="utf-8"))
    store = str(Path(source["configuration"]["store"]).resolve())
    config = config_for(store)
    terrain = GlobalTerrainMosaic(store, clearance_margin=config.clearance_margin)
    terrain.altitude_ceiling = config.absolute_altitude_ceiling_msl
    zones = {}
    for item in source["zones"]:
        x, y = terrain.transformer.transform(*item["center_lonlat"])
        zones[item["zone_id"]] = Point(float(x), float(y)).buffer(float(item["radius_m"]))

    target_ids = {3, 10, 12, 13, 14}
    rows = [row for row in source["rows"] if row["mission"] in target_ids]
    mission_rows = []
    for row in rows:
        start = safe_coord(terrain, row["start_lonlat"])
        goal = safe_coord(terrain, row["goal_lonlat"])
        with_zone = run_mode(start, goal, terrain, zones, True)
        without_zone = run_mode(start, goal, terrain, zones, False)
        mission_rows.append({
            "mission": row["mission"],
            "with_zone": with_zone,
            "without_zone": without_zone,
            "same_selected_tiles": with_zone["selected_tile_ids"] == without_zone["selected_tile_ids"],
            "same_candidate_order": with_zone["candidate_node_ids"] == without_zone["candidate_node_ids"],
        })

    # Reproduce the original benchmark ordering around mission 3. A successful
    # earlier mission can set terrain.safe_cruise_ceiling on the shared mosaic.
    sequence_rows = []
    for enabled in (True, False):
        reset_runtime(zones, enabled)
        terrain.safe_cruise_ceiling = None
        for mission_id in (1, 2, 3):
            row = next(item for item in source["rows"] if item["mission"] == mission_id)
            start = safe_coord(terrain, row["start_lonlat"])
            goal = safe_coord(terrain, row["goal_lonlat"])
            before_ceiling = terrain.safe_cruise_ceiling
            result = run_mode_no_reset(start, goal, terrain, zones_enabled=enabled)
            sequence_rows.append({
                "zones_enabled": enabled,
                "mission": mission_id,
                "status": result["status"],
                "safe_ceiling_before": before_ceiling,
                "safe_ceiling_after": terrain.safe_cruise_ceiling,
                "goal_stats": result["goal_stats"],
            })

    tiles = loader._load_built_tiles(store)
    target = next(tile for tile in tiles if tile["tile_id"].startswith("N35E038_"))
    neighbor_ids = [target["tile_id"]]
    for tile in tiles:
        if tile["tile_id"] != target["tile_id"] and loader._tiles_touch(target, tile):
            neighbor_ids.append(tile["tile_id"])
    result = {
        "missions": mission_rows,
        "sequence_probe_missions_1_to_3": sequence_rows,
        "n35e038_and_neighbors": [tile_spacing(store, tile_id) for tile_id in sorted(neighbor_ids)],
    }
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps({"missions": len(mission_rows), "tiles": len(neighbor_ids)}, indent=2))
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", default="planning/benchmark_outputs/turkey_random_zones_raw_gate/summary.json")
    parser.add_argument("--output", default="planning/benchmark_outputs/turkey_random_zones_raw_gate/zone_corridor_independence.json")
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
