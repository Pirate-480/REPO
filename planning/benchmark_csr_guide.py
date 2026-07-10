from __future__ import annotations

import argparse
import json
import math
import sys
import time
from contextlib import closing
from dataclasses import replace
from pathlib import Path

import networkx as nx
import numpy as np
from pyproj import Transformer

import fast_create_path
import global_corridor_loader
import pipeline_config
from global_array_graph import ArrayGraph
from global_corridor_loader import (
    _expand_tiles,
    _load_built_tiles,
    _load_tile_adjacency,
    _nearest_tile,
    _tile_astar,
    load_corridor_graph,
)
from global_terrain import GlobalTerrainMosaic


PROD_DB = "C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k.sqlite"


def apply_csr_config(store: str, tile_cache_size: int):
    config = replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_corridor_loading_enabled=True,
        global_query_backend="array_astar",
        global_roadmap_store=store,
        tile_roadmap_cache_size=int(tile_cache_size),
        launch_visualizer=False,
    )
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config
    return config


def energy_cost(config, a, b):
    dx = float(b[0]) - float(a[0])
    dy = float(b[1]) - float(a[1])
    dz = float(b[2]) - float(a[2])
    d3d = math.sqrt(dx * dx + dy * dy + dz * dz)
    if d3d < 1e-6:
        return 0.0
    d2d = math.hypot(dx, dy)
    t = d3d / float(config.v_cruise)
    vh = d2d / t if t > 1e-9 else 0.0
    return float(config.energy_c_induced) / max(vh, 0.5) * t


def metric_coord(terrain, lon, lat, alt):
    to_metric = Transformer.from_crs("EPSG:4326", terrain.dst_crs, always_xy=True)
    x, y = to_metric.transform(float(lon), float(lat))
    return [float(x), float(y), float(alt)]


def selected_tiles_for(store, terrain, start_lon, start_lat, goal_lon, goal_lat, radius=1):
    tiles = _load_built_tiles(store)
    start_tile = _nearest_tile(tiles, start_lon, start_lat)
    goal_tile = _nearest_tile(tiles, goal_lon, goal_lat)
    adjacency, centers = _load_tile_adjacency(store)
    tile_path = _tile_astar(start_tile["tile_id"], goal_tile["tile_id"], adjacency, centers)
    if not tile_path:
        raise RuntimeError(f"Tile corridor not found: {start_tile['tile_id']} -> {goal_tile['tile_id']}")
    selected = sorted(_expand_tiles(tile_path, radius=radius, adjacency=adjacency))
    return {
        "start_tile": start_tile["tile_id"],
        "goal_tile": goal_tile["tile_id"],
        "tile_path": tile_path,
        "selected_tile_ids": selected,
    }


def endpoint_edges(config, graph, start_coord, goal_coord, k=48):
    _sd, start_indices = graph.spatial_index.query(start_coord, k=k)
    _gd, goal_indices = graph.spatial_index.query(goal_coord, k=k)
    start_indices = np.atleast_1d(start_indices)
    goal_indices = np.atleast_1d(goal_indices)
    start_edges = [(int(idx), energy_cost(config, start_coord, graph.coords[int(idx)])) for idx in start_indices]
    goal_edges = [(int(idx), energy_cost(config, goal_coord, graph.coords[int(idx)])) for idx in goal_indices]
    return start_edges, goal_edges


def networkx_baseline(config, graph, start_coord, goal_coord):
    nx_graph = nx.Graph()
    nx_graph.add_nodes_from(range(graph.number_of_nodes()))
    for u, v, data in graph.edges(data=True):
        nx_graph.add_edge(u, v, weight=float(data["weight"]))
    nx_graph.add_node("start")
    nx_graph.add_node("goal")
    start_edges, goal_edges = endpoint_edges(config, graph, start_coord, goal_coord)
    for idx, weight in start_edges:
        nx_graph.add_edge("start", idx, weight=weight)
    for idx, weight in goal_edges:
        nx_graph.add_edge("goal", idx, weight=weight)

    t0 = time.perf_counter()
    path = nx.astar_path(nx_graph, "start", "goal", weight="weight")
    search_ms = (time.perf_counter() - t0) * 1000.0
    cost = nx.path_weight(nx_graph, path, "weight")
    global_nodes = [int(graph.node_ids[int(node)]) for node in path if isinstance(node, (int, np.integer))]
    return {
        "search_ms": search_ms,
        "cost": float(cost),
        "path_nodes": int(len(global_nodes)),
        "global_nodes": global_nodes,
    }


def csr_astar(config, graph, start_coord, goal_coord):
    array_graph = ArrayGraph(graph, coords=graph.coords, config=config)
    start_edges, goal_edges = endpoint_edges(config, graph, start_coord, goal_coord)
    t0 = time.perf_counter()
    path, cost = array_graph.astar(start_edges, goal_edges, goal_coord)
    search_ms = (time.perf_counter() - t0) * 1000.0
    if path is None:
        raise RuntimeError("CSR A* did not find a path")
    stats = array_graph.get_last_stats()
    global_nodes = [int(graph.node_ids[int(idx)]) for idx in path if isinstance(idx, (int, np.integer))]
    return {
        "search_ms": search_ms,
        "cost": float(cost),
        "path_nodes": int(len(global_nodes)),
        "expanded_nodes": int(stats.get("expanded_nodes", 0)),
        "heap_pops": int(stats.get("heap_pops", 0)),
        "edge_relaxations": int(stats.get("edge_relaxations", 0)),
        "global_nodes": global_nodes,
    }


def clear_graph_cache():
    global_corridor_loader.LOADED_TILES_CACHE.clear()
    global_corridor_loader.COMBINED_GRAPH_CACHE = None
    fast_create_path.NODES_COORDS = None
    fast_create_path.GLOBAL_GRAPH = None
    fast_create_path.SPATIAL_INDEX = None
    fast_create_path.GLOBAL_ARRAY_GRAPH = None


def run_parity(config, terrain, store, skip_networkx):
    start_lon, start_lat, start_alt = 32.05, 39.05, 1800.0
    goal_lon, goal_lat, goal_alt = 34.05, 39.05, 1800.0
    start = metric_coord(terrain, start_lon, start_lat, start_alt)
    goal = metric_coord(terrain, goal_lon, goal_lat, goal_alt)
    corridor = selected_tiles_for(store, terrain, start_lon, start_lat, goal_lon, goal_lat)

    clear_graph_cache()
    t0 = time.perf_counter()
    loaded = load_corridor_graph(store, terrain, start, goal, config)
    load_ms = (time.perf_counter() - t0) * 1000.0
    graph = loaded["graph"]
    csr = csr_astar(config, graph, start, goal)

    result = {
        "name": "100km_parity_route",
        "start_lonlat": [start_lon, start_lat],
        "goal_lonlat": [goal_lon, goal_lat],
        "selected_tiles": len(corridor["selected_tile_ids"]),
        "nodes": graph.number_of_nodes(),
        "edges": graph.number_of_edges(),
        "csr_load_ms": load_ms,
        "csr_astar": {key: value for key, value in csr.items() if key != "global_nodes"},
    }
    if not skip_networkx:
        nx_result = networkx_baseline(config, graph, start, goal)
        result["networkx_astar"] = {key: value for key, value in nx_result.items() if key != "global_nodes"}
        result["cost_abs_diff"] = abs(nx_result["cost"] - csr["cost"])
        result["cost_rel_diff"] = result["cost_abs_diff"] / max(abs(nx_result["cost"]), 1e-9)
        result["node_sequence_match"] = nx_result["global_nodes"] == csr["global_nodes"]
    return result


def run_stress(config, terrain, store):
    start_lon, start_lat, start_alt = 28.5, 39.5, 1800.0
    goal_lon, goal_lat, goal_alt = 34.5, 39.5, 1800.0
    start = metric_coord(terrain, start_lon, start_lat, start_alt)
    goal = metric_coord(terrain, goal_lon, goal_lat, goal_alt)
    corridor = selected_tiles_for(store, terrain, start_lon, start_lat, goal_lon, goal_lat)

    clear_graph_cache()
    cold_t0 = time.perf_counter()
    cold = load_corridor_graph(store, terrain, start, goal, config)
    cold_ms = (time.perf_counter() - cold_t0) * 1000.0

    warm_t0 = time.perf_counter()
    warm = load_corridor_graph(store, terrain, start, goal, config)
    warm_load_ms = (time.perf_counter() - warm_t0) * 1000.0

    csr = csr_astar(config, warm["graph"], start, goal)

    return {
        "name": "516km_stress_route",
        "start_lonlat": [start_lon, start_lat],
        "goal_lonlat": [goal_lon, goal_lat],
        "selected_tiles": len(corridor["selected_tile_ids"]),
        "nodes": warm["graph"].number_of_nodes(),
        "edges": warm["graph"].number_of_edges(),
        "cold_corridor_load_ms": cold_ms,
        "warm_corridor_load_ms": warm_load_ms,
        "csr_astar": {key: value for key, value in csr.items() if key != "global_nodes"},
    }


def run_fast_create_path_warm(config, terrain, store):
    start = metric_coord(terrain, 28.5, 39.5, 1800.0)
    goal = metric_coord(terrain, 34.5, 39.5, 1800.0)

    clear_graph_cache()
    fast_create_path.get_path_in_milliseconds(start, goal, terrain, terrain.is_colliding)
    t0 = time.perf_counter()
    smoothed, raw = fast_create_path.get_path_in_milliseconds(start, goal, terrain, terrain.is_colliding)
    total_ms = (time.perf_counter() - t0) * 1000.0
    profile = fast_create_path.get_last_query_profile()
    timings_ms = {key: float(value) * 1000.0 for key, value in profile.items() if key.endswith("_s")}
    counters = {key: value for key, value in profile.items() if not key.endswith("_s")}
    return {
        "name": "fast_create_path_warm_query",
        "total_ms": total_ms,
        "raw_waypoints": len(raw),
        "smoothed_waypoints": len(smoothed),
        "profile_ms": timings_ms,
        "profile_counters": counters,
    }


def write_report(output_dir, report):
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "summary.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    lines = [
        "# CSR Guide Benchmark Report",
        "",
        f"- Store: `{report['store']}`",
        f"- Generated: `{time.strftime('%Y-%m-%d %H:%M:%S')}`",
        "",
        "## 100+ km Parity Route",
    ]
    parity = report["parity"]
    lines.extend(
        [
            f"- Selected tiles: {parity['selected_tiles']}",
            f"- CSR load: {parity['csr_load_ms']:.2f} ms",
            f"- CSR A*: {parity['csr_astar']['search_ms']:.2f} ms",
            f"- Expanded nodes: {parity['csr_astar']['expanded_nodes']}",
        ]
    )
    if "networkx_astar" in parity:
        lines.extend(
            [
                f"- NetworkX A*: {parity['networkx_astar']['search_ms']:.2f} ms",
                f"- Cost relative diff: {parity['cost_rel_diff']:.4e}",
                f"- Node sequence match: {parity['node_sequence_match']}",
            ]
        )
    stress = report["stress"]
    lines.extend(
        [
            "",
            "## 516 km Stress Route",
            f"- Selected tiles: {stress['selected_tiles']}",
            f"- Nodes: {stress['nodes']}",
            f"- Edges: {stress['edges']}",
            f"- Cold corridor load: {stress['cold_corridor_load_ms']:.2f} ms",
            f"- Warm corridor load: {stress['warm_corridor_load_ms']:.2f} ms",
            f"- CSR A*: {stress['csr_astar']['search_ms']:.2f} ms",
            f"- Expanded nodes: {stress['csr_astar']['expanded_nodes']}",
        ]
    )
    if "fast_create_path_warm" in report:
        warm = report["fast_create_path_warm"]
        p = warm["profile_ms"]
        lines.extend(
            [
                "",
                "## Warm End-To-End Query",
                f"- Total: {warm['total_ms']:.2f} ms",
                f"- Graph search: {p.get('graph_search_s', 0.0):.2f} ms",
                f"- Endpoint connect: {p.get('endpoint_connect_s', 0.0):.2f} ms",
                f"- Hierarchical context: {p.get('hierarchical_context_s', 0.0):.2f} ms",
                f"- Smoothing: {p.get('smoothing_s', 0.0):.2f} ms",
            ]
        )
    (output_dir / "guide_report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def run(args):
    store = str(Path(args.store).resolve())
    config = apply_csr_config(store, args.tile_cache_size)
    terrain = GlobalTerrainMosaic(store, clearance_margin=float(args.clearance_margin))

    report = {
        "store": store,
        "config": {
            "tile_cache_size": int(args.tile_cache_size),
            "clearance_margin": float(args.clearance_margin),
            "skip_networkx": bool(args.skip_networkx),
            "skip_end_to_end": bool(args.skip_end_to_end),
        },
        "parity": run_parity(config, terrain, store, skip_networkx=bool(args.skip_networkx)),
        "stress": run_stress(config, terrain, store),
    }
    if not args.skip_end_to_end:
        report["fast_create_path_warm"] = run_fast_create_path_warm(config, terrain, store)

    write_report(Path(args.output_dir), report)
    print(f"[GUIDE BENCH] parity CSR A*: {report['parity']['csr_astar']['search_ms']:.2f} ms")
    print(f"[GUIDE BENCH] stress cold load: {report['stress']['cold_corridor_load_ms']:.2f} ms")
    print(f"[GUIDE BENCH] stress warm load: {report['stress']['warm_corridor_load_ms']:.2f} ms")
    print(f"[GUIDE BENCH] stress CSR A*: {report['stress']['csr_astar']['search_ms']:.2f} ms")
    print(f"[GUIDE BENCH] report: {Path(args.output_dir) / 'guide_report.md'}")
    return report


def main():
    parser = argparse.ArgumentParser(description="Guide-compliant CSR benchmark using the official fixed routes.")
    parser.add_argument("--store", default=PROD_DB)
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/csr_guide")
    parser.add_argument("--tile-cache-size", type=int, default=15)
    parser.add_argument("--clearance-margin", type=float, default=25.0)
    parser.add_argument("--skip-networkx", action="store_true", help="Skip expensive NetworkX parity baseline.")
    parser.add_argument("--skip-end-to-end", action="store_true", help="Skip fast_create_path warm terrain/end-to-end query.")
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
