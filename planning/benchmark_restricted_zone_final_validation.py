from __future__ import annotations

import argparse
import contextlib
import io
import json
import random
import statistics
import time
from dataclasses import replace
from pathlib import Path

import numpy as np
from shapely.geometry import Point

import fast_create_path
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


def run_search(config, graph, start, goal, endpoint_k):
    start_edges, goal_edges = endpoint_edges(config, graph, start, goal, endpoint_k)
    astar = ArrayGraph(graph, config=config)
    path, astar_cost = astar.astar(start_edges, goal_edges, goal)
    dijkstra = ArrayGraph(graph, config=config)
    dijkstra_path, dijkstra_cost = dijkstra.dijkstra(start_edges, goal_edges)
    if path is None or dijkstra_path is None:
        raise RuntimeError("restricted-zone scenario has no local route")
    points = [start] + [graph.coords[int(node)].tolist() for node in path] + [goal]
    return {
        "astar_cost": float(astar_cost),
        "dijkstra_cost": float(dijkstra_cost),
        "cost_diff": float(astar_cost - dijkstra_cost),
        "path_intersects_active_zone": bool(runtime_restricted_path_intersects(points)),
        "astar_expanded_nodes": int(astar.get_last_stats()["expanded_nodes"]),
    }


def zone_on_path(graph, path, fraction, radius_m):
    index = min(len(path) - 2, max(0, int((len(path) - 1) * fraction)))
    a = graph.coords[int(path[index])]
    b = graph.coords[int(path[index + 1])]
    midpoint = (a[:2] + b[:2]) / 2.0
    return Point(float(midpoint[0]), float(midpoint[1])).buffer(float(radius_m))


def zone_near_macro_boundary(graph, path, cell_size_m=20_000.0, radius_m=350.0):
    best = None
    for index, (source, target) in enumerate(zip(path[:-1], path[1:])):
        a = graph.coords[int(source)][:2]
        b = graph.coords[int(target)][:2]
        midpoint = (a + b) / 2.0
        distance = min(
            abs(float(midpoint[0]) % cell_size_m),
            abs(cell_size_m - (float(midpoint[0]) % cell_size_m)),
            abs(float(midpoint[1]) % cell_size_m),
            abs(cell_size_m - (float(midpoint[1]) % cell_size_m)),
        )
        if best is None or distance < best[0]:
            best = (distance, index, midpoint)
    _, _, midpoint = best
    return Point(float(midpoint[0]), float(midpoint[1])).buffer(float(radius_m))


def assert_refcounts(graph):
    expected = np.zeros_like(graph.edge_restrict_refcount)
    for indexes in graph.restricted_zone_edge_indexes.values():
        if len(indexes):
            expected[indexes] += 1
    if not np.array_equal(graph.edge_restrict_refcount, expected):
        raise AssertionError("edge restriction refcount differs from active zone index sets")
    if not np.array_equal(graph.edge_mask, expected == 0):
        raise AssertionError("edge mask differs from expected refcount mask")


def percentile(values, q):
    return float(np.percentile(np.asarray(values, dtype=float), q)) if values else 0.0


def profile_fast_path(start, goal, terrain, count):
    rows = []
    for _ in range(count):
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            smoothed, raw = fast_create_path.get_path_in_milliseconds(
                start, goal, terrain, lambda point: terrain.is_colliding(point[0], point[1], point[2])
            )
        log = stdout.getvalue()
        rows.append({
            "total_ms": fast_create_path.get_last_query_profile().get("total_s", 0.0) * 1000.0,
            "raw_fallback": "Raw fallback" in log,
            "pruned_fallback": "Pruned fallback" in log,
            "smoothed_points": len(smoothed),
            "raw_points": len(raw),
        })
    return rows


def summarize_fast_rows(rows, warmup):
    measured = rows[warmup:]
    timings = [row["total_ms"] for row in measured]
    return {
        "runs": len(rows),
        "warmup_runs_excluded": warmup,
        "measured_runs": len(measured),
        "p50_ms": percentile(timings, 50),
        "p95_ms": percentile(timings, 95),
        "mean_ms": float(statistics.mean(timings)),
        "raw_fallback_count": sum(row["raw_fallback"] for row in rows),
        "raw_fallback_rate": sum(row["raw_fallback"] for row in rows) / len(rows),
        "pruned_fallback_count": sum(row["pruned_fallback"] for row in rows),
    }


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
        endpoint_connection_early_exit_edges=None,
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
    local_goal = [start[0] + args.goal_m, start[1], start[2]]
    loaded = load_moving_window_graph(store, terrain, start, goal_coord=mission_goal, speed_mps=config.v_cruise, config=config)
    graph = loaded["graph"]
    baseline = run_search(config, graph, start, local_goal, args.endpoint_k)
    path = baseline.pop("path", None)
    # Re-run only to retain path without exposing it in the report JSON.
    start_edges, goal_edges = endpoint_edges(config, graph, start, local_goal, args.endpoint_k)
    baseline_path, _ = ArrayGraph(graph, config=config).astar(start_edges, goal_edges, local_goal)

    scenarios = {
        "small_zone": [("small", zone_on_path(graph, baseline_path, 0.45, 150.0))],
        "large_zone": [("large", zone_on_path(graph, baseline_path, 0.45, 750.0))],
        "overlapping_zones": [
            ("overlap_a", zone_on_path(graph, baseline_path, 0.45, 350.0)),
            ("overlap_b", zone_on_path(graph, baseline_path, 0.47, 350.0)),
        ],
        "separated_zones": [
            ("separated_a", zone_on_path(graph, baseline_path, 0.28, 350.0)),
            ("separated_b", zone_on_path(graph, baseline_path, 0.70, 350.0)),
        ],
        "macro_boundary_adjacent_zone": [("boundary", zone_near_macro_boundary(graph, baseline_path))],
    }
    parity = {}
    for name, zones in scenarios.items():
        clear_runtime_restricted_zones(graph)
        adds = [add_runtime_restricted_zone(zone_id, geometry, graph=graph) for zone_id, geometry in zones]
        search = run_search(config, graph, start, local_goal, args.endpoint_k)
        if abs(search["cost_diff"]) > 1e-6 or search["path_intersects_active_zone"]:
            raise AssertionError(f"{name}: restricted A*/Dijkstra parity failed")
        parity[name] = {"zone_adds": adds, **search}

    refcount_zones = [
        ("A", zone_on_path(graph, baseline_path, 0.42, 350.0)),
        ("B", zone_on_path(graph, baseline_path, 0.46, 350.0)),
        ("C", zone_on_path(graph, baseline_path, 0.70, 350.0)),
    ]
    refcount_sequences = 0
    for seed in range(args.refcount_sequences):
        clear_runtime_restricted_zones(graph)
        rng = random.Random(seed)
        pending = {zone_id: geometry for zone_id, geometry in refcount_zones}
        active = {}
        # Generate a legal but interleaved lifecycle: each remove is preceded
        # by its own add, while different zones can be added/removed in any order.
        while pending or active:
            actions = []
            if pending:
                actions.append("add")
            if active:
                actions.append("remove")
            action = rng.choice(actions)
            if action == "add":
                zone_id = rng.choice(sorted(pending))
                geometry = pending.pop(zone_id)
                add_runtime_restricted_zone(zone_id, geometry, graph=graph)
                active[zone_id] = geometry
            else:
                zone_id = rng.choice(sorted(active))
                remove_runtime_restricted_zone(zone_id, graph=graph)
                active.pop(zone_id)
            assert_refcounts(graph)
        refcount_sequences += 1
    clear_runtime_restricted_zones(graph)

    # Same process, same cached moving window. The second set differs only by
    # a mission-scoped zone, so it is the requested quiescent warm comparison.
    fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH = None
    no_zone_rows = profile_fast_path(start, mission_goal, terrain, args.fast_runs)
    planning_goal = fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH["planning_goal_coord"]
    midpoint = (np.asarray(start[:2]) + np.asarray(planning_goal[:2])) / 2.0
    warm_zone = Point(float(midpoint[0]), float(midpoint[1])).buffer(args.fast_zone_radius_m)
    zone_add = fast_create_path.add_mission_restricted_zone("warm_zone", warm_zone)
    zone_rows = profile_fast_path(start, mission_goal, terrain, args.fast_runs)
    fast_create_path.clear_mission_restricted_zones()
    no_zone_summary = summarize_fast_rows(no_zone_rows, args.fast_warmup)
    zone_summary = summarize_fast_rows(zone_rows, args.fast_warmup)

    result = {
        "window": {"tiles": loaded["selected_tile_ids"], "nodes": graph.number_of_nodes(), "edges": graph.number_of_edges()},
        "parity_scenarios": parity,
        "refcount_randomized": {"sequences": refcount_sequences, "operations_per_sequence": 6, "status": "passed"},
        "quiescent_fast_path": {
            "no_zone": no_zone_summary,
            "zone_active": zone_summary,
            "zone_add": zone_add,
            "p50_delta_ms": zone_summary["p50_ms"] - no_zone_summary["p50_ms"],
            "p50_delta_vs_prior_44_95_ms": zone_summary["p50_ms"] - 44.95,
        },
    }
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    report = output.with_suffix(".md")
    report.write_text(
        "# Restricted-Zone Final Validation\n\n"
        f"Quiescent warm, zone-active fast_create_path: p50 `{zone_summary['p50_ms']:.2f} ms`, p95 `{zone_summary['p95_ms']:.2f} ms`. "
        f"This is `{result['quiescent_fast_path']['p50_delta_vs_prior_44_95_ms']:+.2f} ms` versus the prior 44.95 ms baseline.\n\n"
        f"No-zone same-process p50: `{no_zone_summary['p50_ms']:.2f} ms`; active-zone delta: `{result['quiescent_fast_path']['p50_delta_ms']:+.2f} ms`.\n\n"
        f"Smoothing raw fallback: `{zone_summary['raw_fallback_count']}/{zone_summary['runs']}` "
        f"(`{zone_summary['raw_fallback_rate']:.0%}`); pruned fallback: `{zone_summary['pruned_fallback_count']}/{zone_summary['runs']}`.\n\n"
        f"A*/Dijkstra cost parity passed for `{len(parity)}` geometrically distinct scenarios; every cost difference was zero and no returned graph path intersected an active zone.\n\n"
        f"Randomized refcount verification passed for `{refcount_sequences}` add/remove permutations ({refcount_sequences * 6} operations).\n\n"
        "## Open Integration Task\n\n"
        "`NetworkXNoPath` from the moving-window scale-2 retry has no production orchestration policy yet. "
        "Define and implement the caller contract: mission hold/abort behavior, operator alarm, and whether a broader fallback is permitted.\n",
        encoding="utf-8",
    )
    print(json.dumps(result, indent=2))
    return result


def main():
    parser = argparse.ArgumentParser(description="Final runtime restricted-zone validation.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output", default="planning/benchmark_outputs/runtime_restricted_zones/final_validation.json")
    parser.add_argument("--goal-m", type=float, default=15_000.0)
    parser.add_argument("--endpoint-k", type=int, default=48)
    parser.add_argument("--refcount-sequences", type=int, default=20)
    parser.add_argument("--fast-runs", type=int, default=7)
    parser.add_argument("--fast-warmup", type=int, default=2)
    parser.add_argument("--fast-zone-radius-m", type=float, default=500.0)
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
