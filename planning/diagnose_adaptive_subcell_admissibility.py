from __future__ import annotations

import argparse
import csv
import heapq
import json
import math
import sqlite3
import time
from collections import defaultdict
from contextlib import closing
from pathlib import Path

import numpy as np

from benchmark_portal_macro import (
    ROUTES,
    build_macro_context,
    configure,
    csr_neighbors,
    endpoint_edges,
    metric_coord,
    run_allowed_astar,
    run_dijkstra_baseline,
)
from benchmark_subcell_portal_feasibility import _cell_bounds, parse_cell, subcell_of_point, write_csv
from global_corridor_loader import load_corridor_graph
from global_terrain import GlobalTerrainMosaic
from diagnose_portal_admissibility import reconstruct_allowed_dijkstra


def read_plan(path):
    with Path(path).open("r", newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    return {parse_cell(row["parent_cell"]): int(row["use_divisions"]) for row in rows}


def adaptive_subcell_for_node(graph, macro, divisions_by_cell, bounds_by_cell, node):
    parent_cell = macro["node_to_cell"][int(node)]
    if parent_cell is None or parent_cell not in divisions_by_cell:
        return None
    return parent_cell, subcell_of_point(graph.coords[int(node)], bounds_by_cell[parent_cell], divisions_by_cell[parent_cell])


def build_adaptive_node_maps(graph, macro, divisions_by_cell):
    bounds_by_cell = {cell: _cell_bounds(cell, macro) for cell in divisions_by_cell}
    node_to_subcell = []
    portals_by_subcell = defaultdict(set)
    for node in range(graph.number_of_nodes()):
        key = adaptive_subcell_for_node(graph, macro, divisions_by_cell, bounds_by_cell, node)
        node_to_subcell.append(key)
    for u, v, data in graph.edges(data=True):
        u = int(u)
        v = int(v)
        su = node_to_subcell[u]
        sv = node_to_subcell[v]
        if su is None or sv is None or su == sv:
            continue
        portals_by_subcell[su].add(u)
        portals_by_subcell[sv].add(v)
    return node_to_subcell, {cell: sorted(nodes) for cell, nodes in portals_by_subcell.items()}


def load_checkpoint_edges(path, route):
    adj = defaultdict(list)
    with closing(sqlite3.connect(path)) as conn:
        for source, target, cost in conn.execute(
            """
            SELECT source, target, cost
            FROM subcell_portal_edges
            WHERE route = ?
            """,
            (route,),
        ):
            adj[int(source)].append((int(target), float(cost)))
    return adj


def add_crossing_edges(graph, node_to_subcell, adj):
    crossing_edges = 0
    for u, v, data in graph.edges(data=True):
        u = int(u)
        v = int(v)
        su = node_to_subcell[u]
        sv = node_to_subcell[v]
        if su is None or sv is None or su == sv:
            continue
        weight = float(data.get("weight", 1.0))
        adj[u].append((v, weight))
        adj[v].append((u, weight))
        crossing_edges += 1
    return crossing_edges


def portal_dist_to_goal(adj, goal_portals):
    heap = []
    dist = {}
    for portal in goal_portals:
        portal = int(portal)
        dist[portal] = 0.0
        heapq.heappush(heap, (0.0, portal))
    while heap:
        cost, node = heapq.heappop(heap)
        if cost != dist.get(node):
            continue
        for nbr, weight in adj.get(node, []):
            new_cost = cost + float(weight)
            if new_cost < dist.get(nbr, math.inf):
                dist[nbr] = new_cost
                heapq.heappush(heap, (new_cost, nbr))
    return dist


def subcell_lower_bounds(portals_by_subcell, portal_goal_dist):
    bounds = {}
    for subcell, portals in portals_by_subcell.items():
        vals = [portal_goal_dist[node] for node in portals if node in portal_goal_dist]
        if vals:
            bounds[subcell] = float(min(vals))
    return bounds


def make_pairs(route, graph, terrain, canonical_path, count):
    start_lon, start_lat, goal_lon, goal_lat = ROUTES[route]
    base_start = metric_coord(terrain, start_lon, start_lat)
    base_goal = metric_coord(terrain, goal_lon, goal_lat)
    pairs = [(base_start, base_goal, "canonical")]
    path = [int(v) for v in canonical_path]
    if len(path) < 4:
        return pairs[:count]
    spans = np.linspace(0.2, 0.95, max(count - 1, 1))
    starts = np.linspace(0, 0.6, max(count - 1, 1))
    for idx, (start_frac, end_frac) in enumerate(zip(starts, spans), start=1):
        a_idx = min(len(path) - 2, max(0, int(start_frac * (len(path) - 1))))
        b_idx = min(len(path) - 1, max(a_idx + 1, int(end_frac * (len(path) - 1))))
        pairs.append((graph.coords[path[a_idx]].tolist(), graph.coords[path[b_idx]].tolist(), f"path_segment_{idx:02d}"))
    return pairs[:count]


def parse_args():
    parser = argparse.ArgumentParser(description="Adaptive sub-cell portal admissibility diagnostic.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--route", choices=sorted(ROUTES), default="400km")
    parser.add_argument("--adaptive-plan-csv", default="planning/benchmark_outputs/subcell_adaptive_count_400km/cell_adaptive_summary.csv")
    parser.add_argument("--checkpoint-db", default="planning/benchmark_outputs/full_precompute_400km/checkpoint.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/admissibility_400km")
    parser.add_argument("--pair-count", type=int, default=20)
    parser.add_argument("--endpoint-k", type=int, default=48)
    parser.add_argument("--tile-cache-size", type=int, default=30)
    parser.add_argument("--clearance-margin", type=float, default=25.0)
    parser.add_argument("--radius", type=int, default=1)
    parser.add_argument("--gap-tolerance-percent", type=float, default=2.0)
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
    pairs = make_pairs(args.route, graph, terrain, canonical_dijkstra["path"], int(args.pair_count))

    rows = []
    invalid_rows = []
    for idx, (start, goal, label) in enumerate(pairs):
        start_edges, goal_edges = endpoint_edges(config, graph, start, goal, int(args.endpoint_k))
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
        portal_result = run_allowed_astar(
            config,
            graph,
            start_edges,
            goal_edges,
            goal,
            node_to_subcell,
            allowed_ids,
            cell_bounds=cell_bounds,
        )
        portal_ms = (time.perf_counter() - t0) * 1000.0
        t0 = time.perf_counter()
        dijkstra_result = run_dijkstra_baseline(graph, start_edges, goal_edges, allowed_ids=allowed_ids)
        dijkstra_ms = (time.perf_counter() - t0) * 1000.0
        portal_cost = float(portal_result["cost"])
        dijkstra_cost = float(dijkstra_result["cost"])
        if portal_result["status"] != "ok" or dijkstra_result["status"] != "ok" or not math.isfinite(portal_cost) or not math.isfinite(dijkstra_cost):
            invalid_rows.append(
                {
                    "pair_index": idx,
                    "label": label,
                    "portal_status": portal_result["status"],
                    "dijkstra_status": dijkstra_result["status"],
                    "portal_cost": portal_cost,
                    "dijkstra_cost": dijkstra_cost,
                }
            )
            continue
        delta = portal_cost - dijkstra_cost
        delta_percent = 0.0 if dijkstra_cost == 0 else delta / dijkstra_cost * 100.0
        rows.append(
            {
                "pair_index": idx,
                "label": label,
                "portal_status": portal_result["status"],
                "dijkstra_status": dijkstra_result["status"],
                "portal_cost": portal_cost,
                "dijkstra_cost": dijkstra_cost,
                "delta": delta,
                "delta_percent": delta_percent,
                "admissibility_violation": delta < -1e-6,
                "over_tolerance": delta_percent > float(args.gap_tolerance_percent),
                "portal_expanded": portal_result["expanded_nodes"],
                "portal_expanded_ratio_allowed": portal_result["expanded_ratio_allowed"],
                "dijkstra_expanded": dijkstra_result["expanded_nodes"],
                "portal_astar_ms": portal_ms,
                "dijkstra_ms": dijkstra_ms,
                "portal_bound_ms": bound_ms,
                "cell_bounds": len(cell_bounds),
                "goal_portals": len(goal_portals),
            }
        )

    violation_rows = [row for row in rows if str(row["admissibility_violation"]).lower() == "true" or row["admissibility_violation"] is True]
    tolerance_rows = [row for row in rows if str(row["over_tolerance"]).lower() == "true" or row["over_tolerance"] is True]
    worst = max(rows, key=lambda row: abs(float(row["delta_percent"]))) if rows else None
    summary = {
        "route": args.route,
        "pair_count": len(rows),
        "checkpoint_db": str(args.checkpoint_db),
        "portal_edge_nodes": len(portal_adj),
        "portal_directed_edges": sum(len(v) for v in portal_adj.values()),
        "crossing_edges_added": crossing_edges,
        "admissibility_violation_count": len(violation_rows),
        "over_tolerance_count": len(tolerance_rows),
        "gap_tolerance_percent": float(args.gap_tolerance_percent),
        "worst_abs_delta_percent": worst,
        "admissibility_pass": len(violation_rows) == 0,
    }
    write_csv(out / "pair_comparisons.csv", rows)
    write_csv(out / "invalid_pairs.csv", invalid_rows)
    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    lines = [
        "# Adaptive Sub-Cell Admissibility 400km",
        "",
        f"Pairs: `{len(rows)}`",
        f"Admissibility violations: `{len(violation_rows)}`",
        f"Over tolerance rows: `{len(tolerance_rows)}`",
        "",
        "**admissibility PASS**" if len(violation_rows) == 0 else "**admissibility FAIL**",
        "",
        f"Portal directed edges loaded: `{summary['portal_directed_edges']}`",
        f"Crossing edges added: `{crossing_edges}`",
        "",
        "## Worst Row",
        "",
        "```json",
        json.dumps(worst, indent=2),
        "```",
    ]
    (out / "summary.md").write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
