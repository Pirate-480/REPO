from __future__ import annotations

import argparse
import json
import time
from dataclasses import replace
from pathlib import Path

import numpy as np

import fast_create_path
import pipeline_config
from benchmark_portal_macro import metric_coord
from global_corridor_loader import reset_runtime_caches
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
        moving_window_min_lookahead_m=args.lookahead_m,
        moving_window_max_lookahead_m=args.lookahead_m,
        moving_window_lateral_margin_m=args.lateral_m,
        moving_window_trailing_margin_m=args.trailing_m,
        moving_window_goal_fraction=args.goal_fraction,
        moving_window_max_pinned_tiles=4,
        endpoint_connection_early_exit_edges=args.endpoint_early_exit_edges,
        hierarchical_planning_enabled=False,
        macro_hub_labels_enabled=False,
        restricted_geojson_path=None,
        launch_visualizer=False,
    )
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config
    reset_runtime_caches()
    fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH = None
    terrain = GlobalTerrainMosaic(store, clearance_margin=config.clearance_margin)
    start = metric_coord(terrain, 28.5, 39.5)
    mission_goal = metric_coord(terrain, 34.5, 39.5)
    t0 = time.perf_counter()
    smoothed, graph_path = fast_create_path.get_path_in_milliseconds(
        start,
        mission_goal,
        terrain,
        lambda point: terrain.is_colliding(point[0], point[1], point[2]),
    )
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    route_state = fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH
    planning_goal = route_state["planning_goal_coord"]
    endpoint_error_m = float(np.linalg.norm(np.asarray(smoothed[-1], dtype=float) - np.asarray(planning_goal, dtype=float)))
    result = {
        "elapsed_ms": elapsed_ms,
        "smoothed_points": len(smoothed),
        "graph_path_points": len(graph_path),
        "selected_tiles": route_state["selected_tile_ids"],
        "mission_goal_coord": mission_goal,
        "planning_goal_coord": planning_goal,
        "route_complete": route_state["route_complete"],
        "endpoint_error_m": endpoint_error_m,
        "query_profile": fast_create_path.get_last_query_profile(),
    }
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))
    if route_state["route_complete"]:
        raise AssertionError("Long mission should produce a local moving-window horizon goal")
    if endpoint_error_m > 1e-6:
        raise AssertionError(f"Returned path does not end at horizon goal: {endpoint_error_m}")
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output", default="planning/benchmark_outputs/moving_window_fast_path_smoke/summary.json")
    parser.add_argument("--lookahead-m", type=float, default=20_000.0)
    parser.add_argument("--lateral-m", type=float, default=10_000.0)
    parser.add_argument("--trailing-m", type=float, default=10_000.0)
    parser.add_argument("--goal-fraction", type=float, default=0.75)
    parser.add_argument("--endpoint-early-exit-edges", type=int)
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
