from __future__ import annotations

import argparse
import csv
import json
import math
from pathlib import Path

import numpy as np

from benchmark_portal_macro import ROUTES, configure, endpoint_edges, metric_coord
from global_array_graph import ArrayGraph
from global_corridor_loader import load_corridor_graph, reset_runtime_caches
from global_terrain import GlobalTerrainMosaic
from landmark_alt import build_landmark_index


def edge_weight(graph, u, v):
    start = int(graph.csr_offsets[int(u)])
    end = int(graph.csr_offsets[int(u) + 1])
    targets = graph.csr_targets[start:end]
    matches = np.flatnonzero(targets == int(v))
    if not len(matches):
        raise KeyError((u, v))
    return float(graph.csr_weights[start + int(matches[0])])


def run(args):
    store = str(Path(args.store).resolve())
    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)
    config = configure(store, args.tile_cache_size)
    terrain = GlobalTerrainMosaic(store)
    start_lon, start_lat, goal_lon, goal_lat = ROUTES[args.route]
    start = metric_coord(terrain, start_lon, start_lat)
    goal = metric_coord(terrain, goal_lon, goal_lat)
    reset_runtime_caches()
    loaded = load_corridor_graph(store, terrain, start, goal, config)
    graph = loaded["graph"]
    start_edges, goal_edges = endpoint_edges(config, graph, start, goal, args.endpoint_k)
    baseline = ArrayGraph(graph, config=config)
    path, cost = baseline.dijkstra(start_edges, goal_edges)
    if not path:
        raise RuntimeError("Dijkstra baseline failed")
    index = build_landmark_index(
        graph,
        out / f"directed_forward_v4_l{args.landmarks}",
        landmark_count=args.landmarks,
        selected_tile_ids=loaded["selected_tile_ids"],
    )
    goal_cost = {int(node): float(value) for node, value in goal_edges}
    forward_goal = np.min(index.distances[:, list(goal_cost)] + np.asarray([goal_cost[v] for v in goal_cost]), axis=1)
    remaining = float(goal_cost[int(path[-1])])
    suffix = {int(path[-1]): remaining}
    for pos in range(len(path) - 2, -1, -1):
        remaining += edge_weight(graph, path[pos], path[pos + 1])
        suffix[int(path[pos])] = remaining
    rows = []
    for order, node in enumerate(path):
        node = int(node)
        true_remaining = suffix[node]
        energy = baseline._energy_lower_bound(graph.coords[node], goal)
        alt = 0.0
        for landmark in range(len(index.landmark_local_ids)):
            alt = max(alt, float(forward_goal[landmark] - index.distances[landmark, node]))
        rows.append(
            {
                "path_order": order,
                "node": node,
                "true_remaining": true_remaining,
                "energy_h": energy,
                "alt_h": alt,
                "combined_h": max(energy, alt),
                "energy_over": energy - true_remaining,
                "alt_over": alt - true_remaining,
            }
        )
    with (out / "path_heuristics.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    summary = {
        "route": args.route,
        "landmarks": args.landmarks,
        "baseline_cost": float(cost),
        "path_nodes": len(path),
        "energy_violations": sum(row["energy_over"] > args.tolerance for row in rows),
        "alt_violations": sum(row["alt_over"] > args.tolerance for row in rows),
        "max_energy_over": max(row["energy_over"] for row in rows),
        "max_alt_over": max(row["alt_over"] for row in rows),
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return summary


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/alt_admissibility_100km")
    parser.add_argument("--route", choices=sorted(ROUTES), default="100km")
    parser.add_argument("--landmarks", type=int, default=4)
    parser.add_argument("--endpoint-k", type=int, default=48)
    parser.add_argument("--tile-cache-size", type=int, default=30)
    parser.add_argument("--tolerance", type=float, default=1e-5)
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
