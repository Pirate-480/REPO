from __future__ import annotations

import argparse
import json
from dataclasses import replace
from pathlib import Path

import numpy as np
from shapely.geometry import Point

import fast_create_path
import pipeline_config
from benchmark_portal_macro import metric_coord
from global_corridor_loader import clear_runtime_restricted_zones, reset_runtime_caches, runtime_restricted_path_intersects
from global_terrain import GlobalTerrainMosaic


def run(args):
    store = str(Path(args.store).resolve())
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
        launch_visualizer=False,
    )
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config
    reset_runtime_caches()
    clear_runtime_restricted_zones()
    fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH = None
    terrain = GlobalTerrainMosaic(store, clearance_margin=config.clearance_margin)
    start = metric_coord(terrain, 28.5, 39.5)
    mission_goal = metric_coord(terrain, 34.5, 39.5)
    collision_fn = lambda point: terrain.is_colliding(point[0], point[1], point[2])
    baseline, _ = fast_create_path.get_path_in_milliseconds(start, mission_goal, terrain, collision_fn)
    planning_goal = fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH["planning_goal_coord"]
    midpoint = (np.asarray(start[:2]) + np.asarray(planning_goal[:2])) / 2.0
    zone = Point(float(midpoint[0]), float(midpoint[1])).buffer(args.radius_m)
    add_result = fast_create_path.add_mission_restricted_zone("mission_zone", zone)
    restricted_path, _ = fast_create_path.get_path_in_milliseconds(start, mission_goal, terrain, collision_fn)
    result = {
        "baseline_intersects_zone": bool(runtime_restricted_path_intersects(baseline)),
        "add_result": add_result,
        "restricted_intersects_zone": bool(runtime_restricted_path_intersects(restricted_path)),
        "restricted_profile": fast_create_path.get_last_query_profile(),
        "restricted_points": len(restricted_path),
    }
    if result["restricted_intersects_zone"]:
        raise AssertionError("fast_create_path returned a route through the active restricted zone")
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output", default="planning/benchmark_outputs/runtime_restricted_zones/fast_path_smoke.json")
    parser.add_argument("--radius-m", type=float, default=500.0)
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
