from __future__ import annotations

import argparse
import csv
import json
import math
import time
from pathlib import Path

import numpy as np

from benchmark_portal_macro import ROUTES, build_macro_context, configure, endpoint_edges, metric_coord, run_allowed_astar, run_dijkstra_baseline
from benchmark_subcell_portal_feasibility import write_csv
from diagnose_adaptive_subcell_admissibility import (
    add_crossing_edges,
    build_adaptive_node_maps,
    load_checkpoint_edges,
    portal_dist_to_goal,
    read_plan,
    subcell_lower_bounds,
)
from diagnose_portal_admissibility import reconstruct_allowed_dijkstra
from global_corridor_loader import load_corridor_graph
from global_terrain import GlobalTerrainMosaic


ROUTE_CONFIGS = {
    "400km": {
        "plan": "planning/benchmark_outputs/subcell_adaptive_count_400km/cell_adaptive_summary.csv",
        "checkpoint": "planning/benchmark_outputs/full_precompute_400km/checkpoint.sqlite",
    },
    "516km": {
        "plan": "planning/benchmark_outputs/subcell_adaptive_count_516km/cell_adaptive_summary.csv",
        "checkpoint": "planning/benchmark_outputs/full_precompute_516km/checkpoint.sqlite",
    },
}


DISTANCE_BUCKETS = {
    "100km": 100.0,
    "200km": 200.0,
    "300km": 300.0,
    "400km": 400.0,
    "516km": 516.0,
}


def setup_route(args, route):
    store = str(Path(args.store).resolve())
    config = configure(store, args.tile_cache_size)
    terrain = GlobalTerrainMosaic(store, clearance_margin=float(args.clearance_margin))
    start_lon, start_lat, goal_lon, goal_lat = ROUTES[route]
    route_start = metric_coord(terrain, start_lon, start_lat)
    route_goal = metric_coord(terrain, goal_lon, goal_lat)
    loaded = load_corridor_graph(store, terrain, route_start, route_goal, config)
    graph = loaded["graph"]
    coords = loaded["nodes"]
    macro, _start_cell, _goal_cell, _macro_path, _allowed_ids, _corridor_cells = build_macro_context(
        config, graph, coords, terrain, route_start, route_goal, int(args.radius)
    )
    divisions_by_cell = read_plan(ROUTE_CONFIGS[route]["plan"])
    node_to_subcell, portals_by_subcell = build_adaptive_node_maps(graph, macro, divisions_by_cell)
    portal_adj = load_checkpoint_edges(ROUTE_CONFIGS[route]["checkpoint"], route)
    crossing_edges = add_crossing_edges(graph, node_to_subcell, portal_adj)
    all_nodes = list(range(graph.number_of_nodes()))
    return {
        "route": route,
        "config": config,
        "terrain": terrain,
        "graph": graph,
        "macro": macro,
        "route_start": route_start,
        "route_goal": route_goal,
        "node_to_subcell": node_to_subcell,
        "portals_by_subcell": portals_by_subcell,
        "portal_adj": portal_adj,
        "all_nodes": all_nodes,
        "crossing_edges": crossing_edges,
        "portal_directed_edges": sum(len(v) for v in portal_adj.values()),
        "checkpoint": ROUTE_CONFIGS[route]["checkpoint"],
    }


def portal_astar_and_dijkstra(ctx, start, goal, endpoint_k):
    config = ctx["config"]
    graph = ctx["graph"]
    start_edges, goal_edges = endpoint_edges(config, graph, start, goal, int(endpoint_k))
    goal_subcells = {
        ctx["node_to_subcell"][int(node)]
        for node, _cost in goal_edges
        if ctx["node_to_subcell"][int(node)] is not None
    }
    goal_portals = []
    for subcell in goal_subcells:
        goal_portals.extend(ctx["portals_by_subcell"].get(subcell, []))
    t0 = time.perf_counter()
    portal_goal_dist = portal_dist_to_goal(ctx["portal_adj"], goal_portals)
    cell_bounds = subcell_lower_bounds(ctx["portals_by_subcell"], portal_goal_dist)
    bound_ms = (time.perf_counter() - t0) * 1000.0
    t0 = time.perf_counter()
    portal_result = run_allowed_astar(
        config,
        graph,
        start_edges,
        goal_edges,
        goal,
        ctx["node_to_subcell"],
        ctx["all_nodes"],
        cell_bounds=cell_bounds,
    )
    portal_ms = (time.perf_counter() - t0) * 1000.0
    t0 = time.perf_counter()
    dijkstra_result = run_dijkstra_baseline(graph, start_edges, goal_edges, allowed_ids=ctx["all_nodes"])
    dijkstra_ms = (time.perf_counter() - t0) * 1000.0
    return portal_result, dijkstra_result, {
        "portal_bound_ms": bound_ms,
        "portal_astar_ms": portal_ms,
        "dijkstra_ms": dijkstra_ms,
        "cell_bounds": len(cell_bounds),
        "goal_portals": len(goal_portals),
    }


def macro_cell_center(ctx, cell):
    nodes = [int(v) for v in ctx["macro"]["nodes_by_cell"].get(cell, [])]
    if not nodes:
        return None
    return np.mean(ctx["graph"].coords[nodes], axis=0).tolist()


def canonical_path(ctx, endpoint_k):
    start_edges, goal_edges = endpoint_edges(ctx["config"], ctx["graph"], ctx["route_start"], ctx["route_goal"], int(endpoint_k))
    return reconstruct_allowed_dijkstra(ctx["graph"], start_edges, goal_edges, ctx["all_nodes"])["path"]


def crossing_case_400(ctx, endpoint_k):
    path = canonical_path(ctx, endpoint_k)
    node_to_cell = ctx["macro"]["node_to_cell"]
    for idx, (u, v) in enumerate(zip(path, path[1:])):
        cu = node_to_cell[int(u)]
        cv = node_to_cell[int(v)]
        if cu == (22, 28) and cv == (22, 29):
            start_idx = max(0, idx - 5)
            goal_idx = min(len(path) - 1, idx + 25)
            return ctx["graph"].coords[path[start_idx]].tolist(), ctx["graph"].coords[path[goal_idx]].tolist(), "400km_crossing_(22,28)->(22,29)"
    return ctx["route_start"], ctx["route_goal"], "400km_crossing_fallback_canonical"


def representative_pairs(ctx, route, count):
    pairs = [(ctx["route_start"], ctx["route_goal"], f"{route}_canonical")]
    cells = sorted(ctx["macro"]["graph"].nodes, key=lambda cell: (cell[0], cell[1]))
    dense = [(29, 35), (47, 30), (29, 30), (27, 25), (52, 30), (53, 30)]
    for idx, cell in enumerate(dense):
        if len(pairs) >= count:
            break
        start = macro_cell_center(ctx, cell)
        goal = macro_cell_center(ctx, cells[-(idx + 1)])
        if start is not None and goal is not None:
            pairs.append((start, goal, f"{route}_dense_{cell}"))
    rng = np.random.default_rng(7)
    while len(pairs) < count:
        a, b = rng.choice(len(cells), size=2, replace=False)
        start = macro_cell_center(ctx, cells[int(a)])
        goal = macro_cell_center(ctx, cells[int(b)])
        if start is not None and goal is not None:
            pairs.append((start, goal, f"{route}_random_{len(pairs)}"))
    return pairs[:count]


def run_admissibility(args):
    out = Path(args.output_dir) / "final_admissibility"
    out.mkdir(parents=True, exist_ok=True)
    rows = []
    contexts = {route: setup_route(args, route) for route in ("400km", "516km")}
    pair_specs = []
    pair_specs.append(("400km", contexts["400km"]["route_start"], contexts["400km"]["route_goal"], "400km_canonical"))
    pair_specs.append(("400km", *crossing_case_400(contexts["400km"], args.endpoint_k)))
    pair_specs.append(("516km", contexts["516km"]["route_start"], contexts["516km"]["route_goal"], "516km_canonical"))
    for start, goal, label in representative_pairs(contexts["516km"], "516km", 5)[1:4]:
        pair_specs.append(("516km", start, goal, label))

    for route, start, goal, label in pair_specs:
        ctx = contexts[route]
        portal_result, dijkstra_result, timings = portal_astar_and_dijkstra(ctx, start, goal, args.endpoint_k)
        portal_cost = float(portal_result["cost"])
        dijkstra_cost = float(dijkstra_result["cost"])
        diff = portal_cost - dijkstra_cost
        diff_percent = 0.0 if dijkstra_cost == 0 else diff / dijkstra_cost * 100.0
        verdict = "PASS"
        if diff < -float(args.cost_tolerance):
            verdict = "FAIL_UNDER_OPTIMAL"
        elif diff_percent > float(args.gap_tolerance_percent):
            verdict = "FAIL_OPTIMALITY_GAP"
        rows.append(
            {
                "route": route,
                "label": label,
                "portal_status": portal_result["status"],
                "dijkstra_status": dijkstra_result["status"],
                "portal_cost": portal_cost,
                "dijkstra_cost": dijkstra_cost,
                "diff": diff,
                "diff_percent": diff_percent,
                "verdict": verdict,
                "portal_expanded": portal_result["expanded_nodes"],
                "portal_expanded_ratio": portal_result["expanded_ratio_allowed"],
                **timings,
            }
        )

    write_csv(out / "admissibility_comparisons.csv", rows)
    failed = [row for row in rows if row["verdict"] != "PASS"]
    lines = [
        "# Portal Graph Final Admissibility Findings",
        "",
        f"Test pairs: `{len(rows)}`",
        f"Failures: `{len(failed)}`",
        "",
        "**PASS**" if not failed else "**FAIL**",
        "",
        "| route | label | portal cost | dijkstra cost | diff | diff % | verdict |",
        "|---|---|---:|---:|---:|---:|---|",
    ]
    for row in rows:
        lines.append(
            f"| {row['route']} | {row['label']} | {row['portal_cost']:.3f} | "
            f"{row['dijkstra_cost']:.3f} | {row['diff']:.6f} | {row['diff_percent']:.9f} | {row['verdict']} |"
        )
    lines.extend(
        [
            "",
            "Notes:",
            "- Uses existing adaptive sub-cell checkpoints only; no precompute was rerun.",
            "- Baseline is Dijkstra over the same loaded fine graph with all loaded nodes allowed.",
            "- The representative-selection failure crossing `(22,28)->(22,29)` is included as a dedicated 400km case.",
        ]
    )
    (out / "admissibility_findings.md").write_text("\n".join(lines), encoding="utf-8")
    (out / "summary.json").write_text(json.dumps({"rows": rows, "failures": failed}, indent=2), encoding="utf-8")
    print(json.dumps({"test": "admissibility", "pairs": len(rows), "failures": len(failed)}, indent=2))


def independent_bucket_pairs(ctx, bucket_km, count):
    cells = sorted(ctx["macro"]["graph"].nodes, key=lambda cell: (cell[0], cell[1]))
    centers = []
    for cell in cells:
        center = macro_cell_center(ctx, cell)
        if center is not None:
            centers.append((cell, np.asarray(center, dtype=float)))
    candidates = []
    target_m = float(bucket_km) * 1000.0
    for i in range(len(centers)):
        for j in range(i + 1, len(centers)):
            dist = float(np.linalg.norm(centers[i][1][:2] - centers[j][1][:2]))
            if abs(dist - target_m) <= max(25_000.0, target_m * 0.12):
                candidates.append((abs(dist - target_m), dist, centers[i], centers[j]))
    candidates.sort(key=lambda item: item[0])
    pairs = []
    used_cells = set()
    for _err, dist, a, b in candidates:
        if len(pairs) >= int(count):
            break
        if a[0] in used_cells or b[0] in used_cells:
            continue
        used_cells.add(a[0])
        used_cells.add(b[0])
        pairs.append((a[1].tolist(), b[1].tolist(), f"{bucket_km:.0f}km_{a[0]}->{b[0]}", dist / 1000.0))
    return pairs


def percentile(values, pct):
    if not values:
        return 0.0
    return float(np.percentile(values, pct))


def run_sweep(args):
    out = Path(args.output_dir) / "expanded_ratio_sweep_v2"
    out.mkdir(parents=True, exist_ok=True)
    ctx = setup_route(args, "516km")
    rows = []
    for label, bucket_km in DISTANCE_BUCKETS.items():
        pairs = independent_bucket_pairs(ctx, bucket_km, int(args.pairs_per_bucket))
        for idx, (start, goal, pair_label, actual_km) in enumerate(pairs):
            portal_result, _dijkstra_result, timings = portal_astar_and_dijkstra(ctx, start, goal, args.endpoint_k)
            rows.append(
                {
                    "bucket": label,
                    "query_index": idx,
                    "pair_label": pair_label,
                    "straight_distance_km": actual_km,
                    "status": portal_result["status"],
                    "cost": portal_result["cost"],
                    "expanded_nodes": portal_result["expanded_nodes"],
                    "expanded_ratio": portal_result["expanded_ratio_allowed"],
                    "portal_astar_ms": timings["portal_astar_ms"],
                    "portal_bound_ms": timings["portal_bound_ms"],
                    "cell_bounds": timings["cell_bounds"],
                    "goal_portals": timings["goal_portals"],
                }
            )

    summary_rows = []
    for label in DISTANCE_BUCKETS:
        vals = [float(row["expanded_ratio"]) for row in rows if row["bucket"] == label and row["status"] == "ok"]
        summary_rows.append(
            {
                "bucket": label,
                "queries": len(vals),
                "mean": float(np.mean(vals)) if vals else 0.0,
                "median": float(np.median(vals)) if vals else 0.0,
                "p90": percentile(vals, 90),
                "min": float(np.min(vals)) if vals else 0.0,
                "max": float(np.max(vals)) if vals else 0.0,
            }
        )
    write_csv(out / "per_route_results.csv", rows)
    write_csv(out / "bucket_summary.csv", summary_rows)
    lines = [
        "# Expanded Ratio Sweep V2 Findings",
        "",
        "Uses independent macro-cell start/goal pairs inside the 516km checkpoint corridor.",
        "No precompute was rerun.",
        "",
        "| bucket | queries | mean | median | p90 | min | max | interpretation |",
        "|---|---:|---:|---:|---:|---:|---:|---|",
    ]
    for row in summary_rows:
        if row["mean"] > 0.20:
            interp = "HIGH"
        elif row["mean"] < 0.10:
            interp = "LOW"
        else:
            interp = "PASS"
        lines.append(
            f"| {row['bucket']} | {row['queries']} | {row['mean']:.4f} | {row['median']:.4f} | "
            f"{row['p90']:.4f} | {row['min']:.4f} | {row['max']:.4f} | {interp} |"
        )
    lines.extend(
        [
            "",
            "Interpretation:",
            "- LOW means the heuristic expanded fewer fine nodes than the target band; this is not a correctness failure by itself.",
            "- HIGH means the heuristic remains too weak for that distance bucket.",
            "- Ratios are expanded fine nodes / all loaded fine nodes in the 516km checkpoint graph.",
        ]
    )
    (out / "expanded_ratio_sweep_v2_findings.md").write_text("\n".join(lines), encoding="utf-8")
    (out / "summary.json").write_text(json.dumps({"summary": summary_rows}, indent=2), encoding="utf-8")
    print(json.dumps({"test": "expanded_ratio_sweep_v2", "rows": len(rows), "buckets": summary_rows}, indent=2))


def parse_args():
    parser = argparse.ArgumentParser(description="Final portal graph validation without re-precompute.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/portal_graph_final_validation")
    parser.add_argument("--test", choices=("admissibility", "sweep", "all"), default="all")
    parser.add_argument("--pairs-per-bucket", type=int, default=5)
    parser.add_argument("--endpoint-k", type=int, default=48)
    parser.add_argument("--tile-cache-size", type=int, default=30)
    parser.add_argument("--clearance-margin", type=float, default=25.0)
    parser.add_argument("--radius", type=int, default=1)
    parser.add_argument("--cost-tolerance", type=float, default=1e-3)
    parser.add_argument("--gap-tolerance-percent", type=float, default=2.0)
    return parser.parse_args()


def main():
    args = parse_args()
    if args.test in ("admissibility", "all"):
        run_admissibility(args)
    if args.test in ("sweep", "all"):
        run_sweep(args)


if __name__ == "__main__":
    main()
