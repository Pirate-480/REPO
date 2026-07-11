from __future__ import annotations

import argparse
import json
import math
import statistics
import time
from pathlib import Path

import numpy as np

from benchmark_portal_macro import ROUTES, configure, endpoint_edges, metric_coord
from global_array_graph import ArrayGraph
from global_corridor_loader import load_corridor_graph, reset_runtime_caches, tile_cache_stats
from global_terrain import GlobalTerrainMosaic
from landmark_alt import build_landmark_index


def percentile(values, pct):
    return float(np.percentile(np.asarray(values, dtype=float), pct))


def process_memory_bytes():
    try:
        import psutil

        info = psutil.Process().memory_info()
        return {"working_set": int(info.rss), "commit": int(info.vms)}
    except Exception:
        return {"working_set": None, "commit": None}


def run_search(array_graph, start_edges, goal_edges, goal, mode="astar", repeats=1):
    rows = []
    path = None
    cost = math.inf
    for _ in range(int(repeats)):
        t0 = time.perf_counter()
        if mode == "dijkstra":
            path, cost = array_graph.dijkstra(start_edges, goal_edges)
        else:
            path, cost = array_graph.astar(start_edges, goal_edges, goal)
        rows.append((time.perf_counter() - t0) * 1000.0)
    stats = array_graph.get_last_stats()
    return {
        "cost": float(cost),
        "path_nodes": 0 if path is None else len(path),
        "latency_ms": rows,
        "p50_ms": percentile(rows, 50),
        "p95_ms": percentile(rows, 95),
        "expanded_nodes": int(stats.get("expanded_nodes", 0)),
        "expanded_ratio": float(stats.get("expanded_nodes", 0)) / max(1, len(array_graph.node_ids)),
    }


def run(args):
    store = str(Path(args.store).resolve())
    output = Path(args.output_dir)
    output.mkdir(parents=True, exist_ok=True)
    config = configure(store, args.tile_cache_size)
    terrain = GlobalTerrainMosaic(store)
    all_results = []

    for route in args.routes:
        reset_runtime_caches()
        start_lon, start_lat, goal_lon, goal_lat = ROUTES[route]
        start = metric_coord(terrain, start_lon, start_lat)
        goal = metric_coord(terrain, goal_lon, goal_lat)
        load_t0 = time.perf_counter()
        loaded = load_corridor_graph(store, terrain, start, goal, config)
        cold_load_ms = (time.perf_counter() - load_t0) * 1000.0
        warm_t0 = time.perf_counter()
        loaded = load_corridor_graph(store, terrain, start, goal, config)
        warm_load_ms = (time.perf_counter() - warm_t0) * 1000.0
        graph = loaded["graph"]
        start_edges, goal_edges = endpoint_edges(config, graph, start, goal, args.endpoint_k)

        energy_graph = ArrayGraph(graph, config=config)
        energy = run_search(energy_graph, start_edges, goal_edges, goal, repeats=args.repeats)
        dijkstra = None
        if not args.skip_dijkstra:
            dijkstra_graph = ArrayGraph(graph, config=config)
            dijkstra = run_search(dijkstra_graph, start_edges, goal_edges, goal, mode="dijkstra")

        counts = args.landmark_counts if route == args.feasibility_route else [args.production_landmarks]
        alt_results = []
        for count in counts:
            index_dir = output / "indexes" / route / f"directed_forward_v4_l{count}"
            index_t0 = time.perf_counter()
            index = build_landmark_index(
                graph,
                index_dir,
                landmark_count=count,
                selected_tile_ids=loaded["selected_tile_ids"],
            )
            index_elapsed_s = time.perf_counter() - index_t0
            alt_graph = ArrayGraph(graph, config=config, landmark_distances=index.distances)
            result = run_search(alt_graph, start_edges, goal_edges, goal, repeats=args.repeats)
            result.update(
                {
                    "landmarks": int(count),
                    "index_elapsed_s": index_elapsed_s,
                    "index_bytes": int(index.distances.nbytes),
                    "energy_cost_diff": float(result["cost"] - energy["cost"]),
                    "dijkstra_cost_diff": None if dijkstra is None else float(result["cost"] - dijkstra["cost"]),
                }
            )
            alt_results.append(result)

        route_result = {
            "route": route,
            "selected_tiles": len(loaded["selected_tile_ids"]),
            "nodes": graph.number_of_nodes(),
            "edges": graph.number_of_edges(),
            "cold_load_ms": cold_load_ms,
            "warm_load_ms": warm_load_ms,
            "tile_cache": tile_cache_stats(),
            "process_memory": process_memory_bytes(),
            "energy": energy,
            "dijkstra": dijkstra,
            "alt": alt_results,
        }
        all_results.append(route_result)
        (output / "progress.json").write_text(json.dumps(all_results, indent=2), encoding="utf-8")
        print(
            f"[ALT] {route}: nodes={route_result['nodes']} energy={energy['p50_ms']:.1f}ms "
            + " ".join(f"L{row['landmarks']}={row['p50_ms']:.1f}ms/{row['expanded_ratio']:.3f}" for row in alt_results),
            flush=True,
        )

    summary = {"store": store, "results": all_results}
    (output / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    lines = ["# Production ALT Benchmark", "", "All costs are checked against the same exact merged CSR graph.", ""]
    lines.extend(
        [
            "| route | nodes | cold load ms | warm load ms | heuristic | p50 ms | p95 ms | expanded ratio | cost diff vs Dijkstra |",
            "|---|---:|---:|---:|---|---:|---:|---:|---:|",
        ]
    )
    for row in all_results:
        dijkstra_cost = None if row["dijkstra"] is None else row["dijkstra"]["cost"]
        energy_diff = None if dijkstra_cost is None else row["energy"]["cost"] - dijkstra_cost
        lines.append(
            f"| {row['route']} | {row['nodes']} | {row['cold_load_ms']:.1f} | {row['warm_load_ms']:.1f} | energy | "
            f"{row['energy']['p50_ms']:.1f} | {row['energy']['p95_ms']:.1f} | {row['energy']['expanded_ratio']:.4f} | "
            f"{'' if energy_diff is None else f'{energy_diff:.6f}'} |"
        )
        for alt in row["alt"]:
            alt_diff = "" if alt["dijkstra_cost_diff"] is None else f"{alt['dijkstra_cost_diff']:.6f}"
            lines.append(
                f"| {row['route']} | {row['nodes']} | - | - | ALT-{alt['landmarks']} | "
                f"{alt['p50_ms']:.1f} | {alt['p95_ms']:.1f} | {alt['expanded_ratio']:.4f} | "
                f"{alt_diff} |"
            )
    (output / "summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return summary


def main():
    parser = argparse.ArgumentParser(description="Benchmark exact ALT labels against CSR energy A* and Dijkstra.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/production_alt")
    parser.add_argument("--routes", nargs="+", choices=sorted(ROUTES), default=["100km", "200km", "300km", "400km", "516km"])
    parser.add_argument("--feasibility-route", choices=sorted(ROUTES), default="100km")
    parser.add_argument("--landmark-counts", nargs="+", type=int, default=[4, 8, 16])
    parser.add_argument("--production-landmarks", type=int, default=8)
    parser.add_argument("--tile-cache-size", type=int, default=30)
    parser.add_argument("--endpoint-k", type=int, default=48)
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--skip-dijkstra", action="store_true")
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
