from __future__ import annotations

import argparse
import csv
import heapq
import json
import math
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

from benchmark_portal_macro import (
    ROUTES,
    build_macro_context,
    configure,
    csr_neighbors,
    endpoint_edges,
    metric_coord,
    portal_sets,
    representative_portals_for_cell,
)
from global_corridor_loader import load_corridor_graph
from global_terrain import GlobalTerrainMosaic


def reconstruct_allowed_dijkstra(graph, start_edges, goal_edges, allowed_ids):
    allowed = set(int(v) for v in allowed_ids)
    goal_cost = {}
    for node_id, cost in goal_edges:
        node = int(node_id)
        if node in allowed:
            goal_cost[node] = min(float(cost), goal_cost.get(node, math.inf))

    heap = []
    dist = {}
    prev = {}
    best_total = math.inf
    best_node = None
    expanded = 0
    for node_id, cost in start_edges:
        node = int(node_id)
        if node not in allowed:
            continue
        cost = float(cost)
        if cost < dist.get(node, math.inf):
            dist[node] = cost
            prev[node] = None
            heapq.heappush(heap, (cost, node))

    while heap:
        cost, node = heapq.heappop(heap)
        if cost != dist.get(node):
            continue
        expanded += 1
        if node in goal_cost:
            total = cost + goal_cost[node]
            if total < best_total:
                best_total = total
                best_node = node
            if cost >= best_total:
                break
        for nbr, weight in csr_neighbors(graph, node):
            nbr = int(nbr)
            if nbr not in allowed:
                continue
            new_cost = cost + float(weight)
            if new_cost < dist.get(nbr, math.inf):
                dist[nbr] = new_cost
                prev[nbr] = node
                heapq.heappush(heap, (new_cost, nbr))

    if best_node is None:
        raise RuntimeError("Allowed Dijkstra failed to reach goal")

    path = []
    node = best_node
    while node is not None:
        path.append(int(node))
        node = prev[node]
    path.reverse()
    return {
        "cost": float(best_total),
        "expanded_nodes": expanded,
        "path": path,
    }


def parse_args():
    parser = argparse.ArgumentParser(description="Diagnose representative portal admissibility on one route.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/portal_admissibility_diagnosis_400km")
    parser.add_argument("--route", choices=sorted(ROUTES), default="400km")
    parser.add_argument("--tile-cache-size", type=int, default=30)
    parser.add_argument("--clearance-margin", type=float, default=25.0)
    parser.add_argument("--endpoint-k", type=int, default=48)
    parser.add_argument("--radius", type=int, default=1)
    parser.add_argument("--max-portals-per-cell", type=int, default=8)
    return parser.parse_args()


def write_csv(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        path.write_text("", encoding="utf-8")
        return
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def node_cell(node_to_cell, node):
    return node_to_cell[int(node)]


def main():
    args = parse_args()
    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)

    store = str(Path(args.store).resolve())
    config = configure(store, args.tile_cache_size)
    terrain = GlobalTerrainMosaic(store, clearance_margin=float(args.clearance_margin))
    start_lon, start_lat, goal_lon, goal_lat = ROUTES[args.route]
    start = metric_coord(terrain, start_lon, start_lat)
    goal = metric_coord(terrain, goal_lon, goal_lat)

    loaded = load_corridor_graph(store, terrain, start, goal, config)
    graph = loaded["graph"]
    coords = loaded["nodes"]
    start_edges, goal_edges = endpoint_edges(config, graph, start, goal, int(args.endpoint_k))
    macro, _start_cell, _goal_cell, macro_path, allowed_ids, _corridor_cells = build_macro_context(
        config, graph, coords, terrain, start, goal, int(args.radius)
    )
    portals_by_cell, crossing_edges = portal_sets(graph, macro["node_to_cell"])

    selected_by_cell = {}
    for cell, portals in portals_by_cell.items():
        selected, _downsampled = representative_portals_for_cell(
            cell,
            portals,
            crossing_edges,
            graph.coords,
            int(args.max_portals_per_cell),
        )
        selected_by_cell[cell] = set(int(v) for v in selected)

    dijkstra = reconstruct_allowed_dijkstra(graph, start_edges, goal_edges, allowed_ids)
    path = dijkstra["path"]

    rows = []
    pair_counter = Counter()
    for idx, (u, v) in enumerate(zip(path, path[1:]), start=1):
        cu = node_cell(macro["node_to_cell"], u)
        cv = node_cell(macro["node_to_cell"], v)
        if cu is None or cv is None or cu == cv:
            continue
        u_selected = int(u) in selected_by_cell.get(cu, set())
        v_selected = int(v) in selected_by_cell.get(cv, set())
        pair_counter[(cu, cv)] += 1
        rows.append(
            {
                "path_edge_index": idx,
                "from_node": int(u),
                "to_node": int(v),
                "from_cell": str(cu),
                "to_cell": str(cv),
                "from_cell_raw_portals": len(portals_by_cell.get(cu, [])),
                "to_cell_raw_portals": len(portals_by_cell.get(cv, [])),
                "from_selected_portals": len(selected_by_cell.get(cu, set())),
                "to_selected_portals": len(selected_by_cell.get(cv, set())),
                "from_node_selected": u_selected,
                "to_node_selected": v_selected,
                "both_selected": u_selected and v_selected,
                "from_x": float(graph.coords[int(u)][0]),
                "from_y": float(graph.coords[int(u)][1]),
                "to_x": float(graph.coords[int(v)][0]),
                "to_y": float(graph.coords[int(v)][1]),
            }
        )

    selected_counts = Counter(
        "both" if row["both_selected"] else "one_side" if row["from_node_selected"] or row["to_node_selected"] else "neither"
        for row in rows
    )
    summary = {
        "route": args.route,
        "selected_tiles": len(loaded["selected_tile_ids"]),
        "nodes": graph.number_of_nodes(),
        "edges": graph.number_of_edges(),
        "macro_nodes": macro["graph"].number_of_nodes(),
        "macro_edges": macro["graph"].number_of_edges(),
        "macro_path_cells": len(macro_path),
        "allowed_nodes": len(allowed_ids),
        "dijkstra_cost": dijkstra["cost"],
        "dijkstra_expanded_nodes": dijkstra["expanded_nodes"],
        "dijkstra_path_nodes": len(path),
        "crossing_count": len(rows),
        "unique_directed_cell_pairs": len(pair_counter),
        "selected_status_counts": dict(selected_counts),
        "target_portals_per_cell": int(args.max_portals_per_cell),
        "first_missing_crossings": [row for row in rows if not row["both_selected"]][:20],
        "top_crossed_cell_pairs": [
            {"from_cell": str(pair[0]), "to_cell": str(pair[1]), "count": count}
            for pair, count in pair_counter.most_common(20)
        ],
    }
    summary["all_crossings_represented"] = selected_counts.get("both", 0) == len(rows)
    summary["missing_crossing_ratio"] = 0.0 if not rows else 1.0 - (selected_counts.get("both", 0) / len(rows))

    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    write_csv(out / "dijkstra_cell_crossings.csv", rows)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
