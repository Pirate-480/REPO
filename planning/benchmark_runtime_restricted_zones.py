from __future__ import annotations

import argparse
import json
import time
from dataclasses import replace
from pathlib import Path

import numpy as np
from shapely.geometry import Point

import pipeline_config
from benchmark_portal_macro import endpoint_edges, metric_coord
from global_array_graph import ArrayGraph
from global_corridor_loader import (
    add_runtime_restricted_zone,
    clear_runtime_restricted_zones,
    load_moving_window_graph,
    remove_runtime_restricted_zone,
    reset_runtime_caches,
    runtime_restricted_path_intersects,
)
from global_terrain import GlobalTerrainMosaic
from runtime_restricted_zones import RuntimeRestrictedZoneManager


def run_search(config, graph, start, goal, endpoint_k):
    start_edges, goal_edges = endpoint_edges(config, graph, start, goal, endpoint_k)
    astar = ArrayGraph(graph, config=config)
    t0 = time.perf_counter()
    path, cost = astar.astar(start_edges, goal_edges, goal)
    astar_ms = (time.perf_counter() - t0) * 1000.0
    dijkstra = ArrayGraph(graph, config=config)
    t0 = time.perf_counter()
    dijkstra_path, dijkstra_cost = dijkstra.dijkstra(start_edges, goal_edges)
    dijkstra_ms = (time.perf_counter() - t0) * 1000.0
    if path is None or dijkstra_path is None:
        raise RuntimeError("Masked graph has no local route")
    points = [start] + [graph.coords[int(node)].tolist() for node in path] + [goal]
    return {
        "astar_cost": float(cost),
        "dijkstra_cost": float(dijkstra_cost),
        "cost_diff": float(cost - dijkstra_cost),
        "astar_ms": astar_ms,
        "dijkstra_ms": dijkstra_ms,
        "expanded_nodes": int(astar.get_last_stats()["expanded_nodes"]),
        "expanded_ratio": float(astar.get_last_stats()["expanded_nodes"]) / graph.number_of_nodes(),
        "path_intersects_zone": bool(runtime_restricted_path_intersects(points)),
        "path_nodes": len(path),
        "path": path,
    }


def polygon_on_path_edge(graph, path, fraction, radius_m):
    index = min(len(path) - 2, max(0, int((len(path) - 1) * fraction)))
    a = graph.coords[int(path[index])]
    b = graph.coords[int(path[index + 1])]
    midpoint = (a[:2] + b[:2]) / 2.0
    return Point(float(midpoint[0]), float(midpoint[1])).buffer(float(radius_m))


def run(args):
    store = str(Path(args.store).resolve())
    config = replace(
        pipeline_config.CONFIG,
        global_roadmap_store=store,
        moving_window_enabled=True,
        moving_window_lookahead_seconds=1.0,
        moving_window_min_lookahead_m=args.lookahead_m,
        moving_window_max_lookahead_m=args.lookahead_m,
        moving_window_lateral_margin_m=args.lateral_m,
        moving_window_trailing_margin_m=args.trailing_m,
        moving_window_max_pinned_tiles=4,
        hierarchical_planning_enabled=False,
        macro_hub_labels_enabled=False,
        restricted_geojson_path=None,
    )
    reset_runtime_caches()
    clear_runtime_restricted_zones()
    terrain = GlobalTerrainMosaic(store, clearance_margin=config.clearance_margin)
    start = metric_coord(terrain, 28.5, 39.5)
    mission_goal = metric_coord(terrain, 34.5, 39.5)
    local_goal = [start[0] + args.goal_m, start[1], start[2]]
    loaded = load_moving_window_graph(store, terrain, start, goal_coord=mission_goal, speed_mps=config.v_cruise, config=config)
    graph = loaded["graph"]
    baseline = run_search(config, graph, start, local_goal, args.endpoint_k)
    zone_one = polygon_on_path_edge(graph, baseline["path"], 0.45, args.radius_m)

    audit_manager = RuntimeRestrictedZoneManager()
    broad_phase_audits = [
        audit_manager.audit_broad_phase(zone_one, graph, sample_count=args.broad_phase_sample, seed=11)
    ]

    add_one = add_runtime_restricted_zone("zone_one", zone_one, graph=graph)
    one_zone = run_search(config, graph, start, local_goal, args.endpoint_k)
    zone_two = polygon_on_path_edge(graph, baseline["path"], 0.70, args.radius_m)
    broad_phase_audits.append(
        audit_manager.audit_broad_phase(zone_two, graph, sample_count=args.broad_phase_sample, seed=29)
    )
    add_two = add_runtime_restricted_zone("zone_two", zone_two, graph=graph)
    two_zones = run_search(config, graph, start, local_goal, args.endpoint_k)

    overlap = add_runtime_restricted_zone("zone_overlap", zone_one, graph=graph)
    remove_one = remove_runtime_restricted_zone("zone_one", graph=graph)
    overlap_still_active = run_search(config, graph, start, local_goal, args.endpoint_k)
    remove_overlap = remove_runtime_restricted_zone("zone_overlap", graph=graph)
    after_overlap_removed = run_search(config, graph, start, local_goal, args.endpoint_k)

    # Move to a different window and back. The active zone must be re-applied
    # when the original tile is merged into a new graph instance.
    moved = metric_coord(terrain, 29.5, 39.5)
    load_moving_window_graph(store, terrain, moved, goal_coord=mission_goal, speed_mps=config.v_cruise, config=config)
    reentered = load_moving_window_graph(store, terrain, start, goal_coord=mission_goal, speed_mps=config.v_cruise, config=config)
    reentered_mask = reentered["restriction_mask"]

    result = {
        "window": {"tiles": loaded["selected_tile_ids"], "nodes": graph.number_of_nodes(), "edges": graph.number_of_edges()},
        "baseline": baseline,
        "zone_one_add": add_one,
        "one_zone": one_zone,
        "zone_two_add": add_two,
        "two_zones": two_zones,
        "overlap_add": overlap,
        "remove_one": remove_one,
        "overlap_still_active": overlap_still_active,
        "remove_overlap": remove_overlap,
        "after_overlap_removed": after_overlap_removed,
        "reentered_mask": reentered_mask,
        "broad_phase_audits": broad_phase_audits,
    }
    for label in ("one_zone", "two_zones", "overlap_still_active", "after_overlap_removed"):
        row = result[label]
        if abs(row["cost_diff"]) > 1e-6:
            raise AssertionError(f"{label}: A* cost differs from Dijkstra")
        if row["path_intersects_zone"]:
            raise AssertionError(f"{label}: returned path intersects active zone")
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))
    return result


def main():
    parser = argparse.ArgumentParser(description="Benchmark moving-window CSR restricted-zone masks.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output", default="planning/benchmark_outputs/runtime_restricted_zones/summary.json")
    parser.add_argument("--lookahead-m", type=float, default=20_000.0)
    parser.add_argument("--lateral-m", type=float, default=10_000.0)
    parser.add_argument("--trailing-m", type=float, default=10_000.0)
    parser.add_argument("--goal-m", type=float, default=15_000.0)
    parser.add_argument("--radius-m", type=float, default=350.0)
    parser.add_argument("--endpoint-k", type=int, default=48)
    parser.add_argument("--broad-phase-sample", type=int, default=25_000)
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
