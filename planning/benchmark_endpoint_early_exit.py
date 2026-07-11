from __future__ import annotations

import argparse
import json
import statistics
import time
from dataclasses import replace
from pathlib import Path

import numpy as np

import fast_create_path
import pipeline_config
from benchmark_portal_macro import metric_coord
from global_corridor_loader import reset_runtime_caches
from global_terrain import GlobalTerrainMosaic


def percentile(values, level):
    return float(np.percentile(np.asarray(values, dtype=float), level))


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
        hierarchical_planning_enabled=False,
        macro_hub_labels_enabled=False,
        restricted_geojson_path=None,
        endpoint_connection_early_exit_edges=args.early_exit_edges,
        launch_visualizer=False,
    )
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config
    reset_runtime_caches()
    fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH = None
    terrain = GlobalTerrainMosaic(store, clearance_margin=config.clearance_margin)
    start = metric_coord(terrain, 28.5, 39.5)
    mission_goal = metric_coord(terrain, 34.5, 39.5)
    rows = []
    for iteration in range(args.repeats):
        t0 = time.perf_counter()
        smoothed, graph_path = fast_create_path.get_path_in_milliseconds(
            start,
            mission_goal,
            terrain,
            terrain.is_colliding,
        )
        profile = fast_create_path.get_last_query_profile()
        rows.append(
            {
                "iteration": iteration,
                "total_ms": (time.perf_counter() - t0) * 1000.0,
                "endpoint_ms": float(profile.get("endpoint_connect_s", 0.0)) * 1000.0,
                "search_ms": float(profile.get("graph_search_s", 0.0)) * 1000.0,
                "path_cost": float(profile.get("array_path_cost", float("nan"))),
                "path_points": len(graph_path),
                "smoothed_points": len(smoothed),
                "start_checked": int(profile.get("endpoint_start_candidates_checked", 0)),
                "start_los": int(profile.get("endpoint_start_los_checked", 0)),
                "start_edges": int(profile.get("endpoint_start_final_edges", 0)),
                "start_early_exit": bool(profile.get("endpoint_start_early_exit", 0.0)),
                "goal_checked": int(profile.get("endpoint_goal_candidates_checked", 0)),
                "goal_los": int(profile.get("endpoint_goal_los_checked", 0)),
                "goal_edges": int(profile.get("endpoint_goal_final_edges", 0)),
                "goal_early_exit": bool(profile.get("endpoint_goal_early_exit", 0.0)),
            }
        )
    measured = rows[int(args.warmup) :]
    if not measured:
        raise ValueError("warmup must leave at least one measurement")
    summary = {
        "early_exit_edges": args.early_exit_edges,
        "repeats": args.repeats,
        "warmup": args.warmup,
        "warm": {
            "endpoint_p50_ms": percentile([row["endpoint_ms"] for row in measured], 50),
            "endpoint_p95_ms": percentile([row["endpoint_ms"] for row in measured], 95),
            "total_p50_ms": percentile([row["total_ms"] for row in measured], 50),
            "total_p95_ms": percentile([row["total_ms"] for row in measured], 95),
            "search_p50_ms": percentile([row["search_ms"] for row in measured], 50),
            "path_costs": sorted(set(row["path_cost"] for row in measured)),
            "start_checked": sorted(set(row["start_checked"] for row in measured)),
            "start_los": sorted(set(row["start_los"] for row in measured)),
            "start_edges": sorted(set(row["start_edges"] for row in measured)),
            "goal_checked": sorted(set(row["goal_checked"] for row in measured)),
            "goal_los": sorted(set(row["goal_los"] for row in measured)),
            "goal_edges": sorted(set(row["goal_edges"] for row in measured)),
        },
        "rows": rows,
    }
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary["warm"], indent=2))
    return summary


def main():
    parser = argparse.ArgumentParser(description="Measure endpoint LoS early-exit behavior on a warm moving-window query.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output", default="planning/benchmark_outputs/endpoint_los_optimization/measurement.json")
    parser.add_argument("--early-exit-edges", type=int)
    parser.add_argument("--repeats", type=int, default=7)
    parser.add_argument("--warmup", type=int, default=2)
    parser.add_argument("--lookahead-m", type=float, default=20_000.0)
    parser.add_argument("--lateral-m", type=float, default=10_000.0)
    parser.add_argument("--trailing-m", type=float, default=10_000.0)
    parser.add_argument("--goal-fraction", type=float, default=0.75)
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
