from __future__ import annotations

import argparse
import csv
import json
import time
from pathlib import Path

import numpy as np

from benchmark_portal_macro import ROUTES, build_macro_context, configure, endpoint_edges, metric_coord, run_allowed_astar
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


DISTANCE_BUCKETS = {
    "100km": 100.0,
    "200km": 200.0,
    "300km": 300.0,
    "400km": 400.0,
    "516km": 516.0,
}


def make_segment_pairs(graph, canonical_path, bucket_km, count):
    path = [int(v) for v in canonical_path]
    if len(path) < 4:
        return []
    span_fraction = min(float(bucket_km) / 516.0, 1.0)
    span = max(1, int(span_fraction * (len(path) - 1)))
    max_start = max(0, len(path) - span - 1)
    if max_start == 0:
        starts = [0] * int(count)
    else:
        starts = np.linspace(0, max_start, int(count), dtype=int)
    pairs = []
    for idx, start_idx in enumerate(starts):
        end_idx = min(len(path) - 1, int(start_idx) + span)
        pairs.append(
            {
                "query_index": idx,
                "start_node": path[int(start_idx)],
                "goal_node": path[end_idx],
                "start": graph.coords[path[int(start_idx)]].tolist(),
                "goal": graph.coords[path[end_idx]].tolist(),
            }
        )
    return pairs


def percentile(values, pct):
    if not values:
        return 0.0
    return float(np.percentile(values, pct))


def parse_args():
    parser = argparse.ArgumentParser(description="Expanded-ratio sweep on adaptive sub-cell heuristic.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--route", choices=sorted(ROUTES), default="516km")
    parser.add_argument("--adaptive-plan-csv", default="planning/benchmark_outputs/subcell_adaptive_count_516km/cell_adaptive_summary.csv")
    parser.add_argument("--checkpoint-db", default="planning/benchmark_outputs/full_precompute_516km/checkpoint.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/expanded_ratio_sweep")
    parser.add_argument("--pairs-per-distance", type=int, default=10)
    parser.add_argument("--endpoint-k", type=int, default=48)
    parser.add_argument("--tile-cache-size", type=int, default=30)
    parser.add_argument("--clearance-margin", type=float, default=25.0)
    parser.add_argument("--radius", type=int, default=1)
    return parser.parse_args()


def main():
    args = parse_args()
    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)

    store = str(Path(args.store).resolve())
    config = configure(store, args.tile_cache_size)
    terrain = GlobalTerrainMosaic(store, clearance_margin=float(args.clearance_margin))
    start_lon, start_lat, goal_lon, goal_lat = ROUTES[args.route]
    route_start = metric_coord(terrain, start_lon, start_lat)
    route_goal = metric_coord(terrain, goal_lon, goal_lat)
    loaded = load_corridor_graph(store, terrain, route_start, route_goal, config)
    graph = loaded["graph"]
    coords = loaded["nodes"]
    macro, _start_cell, _goal_cell, _macro_path, allowed_ids, _corridor_cells = build_macro_context(
        config, graph, coords, terrain, route_start, route_goal, int(args.radius)
    )

    divisions_by_cell = read_plan(args.adaptive_plan_csv)
    node_to_subcell, portals_by_subcell = build_adaptive_node_maps(graph, macro, divisions_by_cell)
    portal_adj = load_checkpoint_edges(args.checkpoint_db, args.route)
    crossing_edges = add_crossing_edges(graph, node_to_subcell, portal_adj)

    canonical_start_edges, canonical_goal_edges = endpoint_edges(config, graph, route_start, route_goal, int(args.endpoint_k))
    canonical_dijkstra = reconstruct_allowed_dijkstra(graph, canonical_start_edges, canonical_goal_edges, allowed_ids)

    rows = []
    for distance_label, bucket_km in DISTANCE_BUCKETS.items():
        pairs = make_segment_pairs(graph, canonical_dijkstra["path"], bucket_km, int(args.pairs_per_distance))
        for pair in pairs:
            start_edges, goal_edges = endpoint_edges(config, graph, pair["start"], pair["goal"], int(args.endpoint_k))
            goal_subcells = {
                node_to_subcell[int(node)]
                for node, _cost in goal_edges
                if node_to_subcell[int(node)] is not None
            }
            goal_portals = []
            for subcell in goal_subcells:
                goal_portals.extend(portals_by_subcell.get(subcell, []))
            t0 = time.perf_counter()
            portal_goal_dist = portal_dist_to_goal(portal_adj, goal_portals)
            cell_bounds = subcell_lower_bounds(portals_by_subcell, portal_goal_dist)
            bound_ms = (time.perf_counter() - t0) * 1000.0
            t0 = time.perf_counter()
            result = run_allowed_astar(
                config,
                graph,
                start_edges,
                goal_edges,
                pair["goal"],
                node_to_subcell,
                allowed_ids,
                cell_bounds=cell_bounds,
            )
            astar_ms = (time.perf_counter() - t0) * 1000.0
            rows.append(
                {
                    "distance": distance_label,
                    "query_index": pair["query_index"],
                    "status": result["status"],
                    "cost": result["cost"],
                    "expanded_nodes": result["expanded_nodes"],
                    "expanded_ratio_allowed_fine": result["expanded_ratio_allowed"],
                    "heap_pops": result["heap_pops"],
                    "heap_pushes": result["heap_pushes"],
                    "edge_relaxations": result["edge_relaxations"],
                    "astar_ms": astar_ms,
                    "portal_bound_ms": bound_ms,
                    "cell_bounds": len(cell_bounds),
                    "goal_portals": len(goal_portals),
                    "start_node": pair["start_node"],
                    "goal_node": pair["goal_node"],
                }
            )

    write_csv(out / "per_distance_results.csv", rows)
    summary_rows = []
    for distance_label in DISTANCE_BUCKETS:
        vals = [float(row["expanded_ratio_allowed_fine"]) for row in rows if row["distance"] == distance_label and row["status"] == "ok"]
        astar_vals = [float(row["astar_ms"]) for row in rows if row["distance"] == distance_label and row["status"] == "ok"]
        summary_rows.append(
            {
                "distance": distance_label,
                "queries": len(vals),
                "mean_expanded_ratio": float(np.mean(vals)) if vals else 0.0,
                "median_expanded_ratio": float(np.median(vals)) if vals else 0.0,
                "p90_expanded_ratio": percentile(vals, 90),
                "min_expanded_ratio": float(np.min(vals)) if vals else 0.0,
                "max_expanded_ratio": float(np.max(vals)) if vals else 0.0,
                "mean_astar_ms": float(np.mean(astar_vals)) if astar_vals else 0.0,
                "in_10_20_band": bool(vals) and 0.10 <= float(np.mean(vals)) <= 0.20,
            }
        )
    write_csv(out / "summary_table.csv", summary_rows)
    summary = {
        "route": args.route,
        "pairs_per_distance": int(args.pairs_per_distance),
        "allowed_nodes": len(allowed_ids),
        "portal_directed_edges": sum(len(v) for v in portal_adj.values()),
        "crossing_edges_added": crossing_edges,
        "summary": summary_rows,
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    lines = [
        "# Adaptive Sub-Cell Expanded-Ratio Sweep",
        "",
        f"Route graph/checkpoint: `{args.route}`",
        f"Queries per distance: `{args.pairs_per_distance}`",
        "",
        "| distance | queries | mean ratio | median | p90 | min | max | target band |",
        "|---|---:|---:|---:|---:|---:|---:|---|",
    ]
    for row in summary_rows:
        band = "PASS" if row["in_10_20_band"] else "OUT"
        lines.append(
            f"| {row['distance']} | {row['queries']} | {row['mean_expanded_ratio']:.4f} | "
            f"{row['median_expanded_ratio']:.4f} | {row['p90_expanded_ratio']:.4f} | "
            f"{row['min_expanded_ratio']:.4f} | {row['max_expanded_ratio']:.4f} | {band} |"
        )
    lines.extend(
        [
            "",
            "Note: A* expands fine graph nodes, so the reported ratio is expanded fine nodes / allowed fine corridor nodes.",
        ]
    )
    (out / "summary.md").write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
