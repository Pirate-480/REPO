from __future__ import annotations

import argparse
import csv
import json
import math
import heapq
import time
from dataclasses import replace
from pathlib import Path

import numpy as np
from pyproj import Transformer
from scipy.spatial import KDTree

import pipeline_config
import global_graph_store
from global_array_graph import ArrayGraph
from global_corridor_loader import load_corridor_graph
from global_terrain import GlobalTerrainMosaic
from hierarchical_roadmap import (
    build_macro_hub_labels,
    build_macro_roadmap,
    corridor_node_ids,
    macro_astar_path,
    nearest_macro_cell,
)


PROD_DB = "C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k.sqlite"


ROUTES = {
    "100km": (32.05, 39.05, 34.05, 39.05),
    "200km": (28.5, 39.5, 30.826, 39.5),
    "300km": (28.5, 39.5, 31.988, 39.5),
    "400km": (28.5, 39.5, 33.151, 39.5),
    "516km": (28.5, 39.5, 34.5, 39.5),
}


def configure(store: str, tile_cache_size: int, hub_labels: bool, all_pairs: bool = True):
    return replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_corridor_loading_enabled=True,
        global_query_backend="array_astar",
        global_roadmap_store=store,
        tile_roadmap_cache_size=int(tile_cache_size),
        macro_hub_labels_enabled=bool(hub_labels),
        macro_hub_all_pairs_enabled=bool(all_pairs),
        launch_visualizer=False,
    )


def metric_coord(terrain, lon, lat, alt=1800.0):
    transformer = Transformer.from_crs("EPSG:4326", terrain.dst_crs, always_xy=True)
    x, y = transformer.transform(float(lon), float(lat))
    return [float(x), float(y), float(alt)]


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


def endpoint_edges(config, graph, start, goal, k):
    _sd, start_idx = graph.spatial_index.query(start, k=k)
    _gd, goal_idx = graph.spatial_index.query(goal, k=k)
    start_edges = [(int(idx), energy_cost(config, start, graph.coords[int(idx)])) for idx in np.atleast_1d(start_idx)]
    goal_edges = [(int(idx), energy_cost(config, goal, graph.coords[int(idx)])) for idx in np.atleast_1d(goal_idx)]
    return start_edges, goal_edges


def macro_context(config, graph, coords, terrain, start, goal, radius):
    macro_t0 = time.perf_counter()
    macro = build_macro_roadmap(coords, graph, terrain, config)
    hub_labels = build_macro_hub_labels(macro, config) if config.macro_hub_labels_enabled else None
    macro_ms = (time.perf_counter() - macro_t0) * 1000.0

    spatial_index = KDTree(np.asarray(coords, dtype=float))
    node_to_cell = macro.get("node_to_cell")
    start_cell = nearest_macro_cell(start, spatial_index, node_to_cell, max_candidates=config.macro_nearest_cell_candidates)
    goal_cell = nearest_macro_cell(goal, spatial_index, node_to_cell, max_candidates=config.macro_nearest_cell_candidates)
    path = macro_astar_path(macro, start_cell, goal_cell)
    allowed_ids = None
    corridor_cells = set()
    if path:
        allowed_ids, corridor_cells = corridor_node_ids(macro, path, int(radius))
        allowed_ids = set(int(node_id) for node_id in allowed_ids if graph.has_node(int(node_id)))
    return {
        "macro": macro,
        "hub_labels": hub_labels,
        "build_ms": macro_ms,
        "start_cell": start_cell,
        "goal_cell": goal_cell,
        "macro_path": path or [],
        "macro_path_cells": 0 if not path else len(path),
        "corridor_cells": len(corridor_cells),
        "allowed_ids": allowed_ids,
    }


def run_search(label, array_graph, start_edges, goal_edges, goal, allowed_ids=None, goal_cell=None, mode="astar"):
    t0 = time.perf_counter()
    if mode == "dijkstra":
        path, cost = array_graph.dijkstra(start_edges, goal_edges, allowed_ids=allowed_ids)
    else:
        path, cost = array_graph.astar(start_edges, goal_edges, goal, allowed_ids=allowed_ids, goal_cell=goal_cell)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    stats = array_graph.get_last_stats()
    allowed_count = None if allowed_ids is None else len(allowed_ids)
    return {
        "label": label,
        "mode": mode,
        "status": "ok" if path else "failed",
        "elapsed_ms": elapsed_ms,
        "cost": float(cost),
        "path_nodes": 0 if path is None else len(path),
        "allowed_nodes": allowed_count,
        "expanded_nodes": int(stats.get("expanded_nodes", 0)),
        "expanded_ratio_all": int(stats.get("expanded_nodes", 0)) / max(int(stats.get("nodes", 1)), 1),
        "expanded_ratio_allowed": (
            None
            if allowed_count is None
            else int(stats.get("expanded_nodes", 0)) / max(int(allowed_count), 1)
        ),
        "heap_pops": int(stats.get("heap_pops", 0)),
        "heap_pushes": int(stats.get("heap_pushes", 0)),
        "edge_relaxations": int(stats.get("edge_relaxations", 0)),
    }


def neighbors(array_graph, node):
    start_idx = array_graph.csr_offsets[node]
    end_idx = array_graph.csr_offsets[node + 1]
    for idx in range(start_idx, end_idx):
        yield int(array_graph.csr_targets[idx]), float(array_graph.csr_weights[idx])


def local_goal_costs(array_graph, goal_edges):
    costs = {}
    for node_id, cost in goal_edges:
        local = array_graph.node_to_local.get(int(node_id))
        if local is not None:
            costs[local] = min(float(cost), costs.get(local, math.inf))
    return costs


def reverse_dijkstra_remaining(array_graph, goal_edges, allowed_ids=None):
    allowed = None if allowed_ids is None else set(int(v) for v in allowed_ids)
    dist = {}
    heap = []
    for local, cost in local_goal_costs(array_graph, goal_edges).items():
        if allowed is not None and local not in allowed:
            continue
        dist[local] = float(cost)
        heapq.heappush(heap, (float(cost), local))
    while heap:
        cost, node = heapq.heappop(heap)
        if cost != dist.get(node):
            continue
        for nbr, weight in neighbors(array_graph, node):
            if allowed is not None and nbr not in allowed:
                continue
            new_cost = cost + weight
            if new_cost < dist.get(nbr, math.inf):
                dist[nbr] = new_cost
                heapq.heappush(heap, (new_cost, nbr))
    return dist


def energy_heuristic(config, coords, local, goal):
    return energy_cost(config, coords[int(local)], goal)


def hub_heuristic(array_graph, local, goal_cell):
    return array_graph._macro_hub_lower_bound(int(local), goal_cell)


def alt_hub_heuristic(hub_labels, source_cell, goal_cell):
    if not hub_labels or source_cell is None or goal_cell is None or source_cell == goal_cell:
        return 0.0
    best = 0.0
    for dist in hub_labels.get("distances", {}).values():
        da = dist.get(source_cell)
        db = dist.get(goal_cell)
        if da is None or db is None:
            continue
        best = max(best, abs(float(da) - float(db)))
    return best


def exact_macro_heuristic(hub_labels, source_cell, goal_cell):
    if not hub_labels or source_cell is None or goal_cell is None or source_cell == goal_cell:
        return 0.0
    all_pairs = hub_labels.get("all_pairs")
    if not all_pairs:
        return 0.0
    dist = all_pairs.get(source_cell)
    if dist is None or goal_cell not in dist:
        return 0.0
    return float(dist[goal_cell])


def source_cell_for_local(array_graph, local):
    local = int(local)
    if not array_graph.node_to_cell:
        return None
    if array_graph.is_csr and len(array_graph.node_to_cell) == len(array_graph.node_ids):
        return array_graph.node_to_cell[local]
    node_id = int(array_graph.node_ids[local])
    if node_id < 0 or node_id >= len(array_graph.node_to_cell):
        return None
    return array_graph.node_to_cell[node_id]


def unweighted_macro_hops(macro_graph, goal_cell):
    if goal_cell is None or goal_cell not in macro_graph:
        return {}
    lengths = {}
    queue = [(goal_cell, 0)]
    seen = {goal_cell}
    for cell, depth in queue:
        lengths[cell] = depth
        for nbr in macro_graph.neighbors(cell):
            if nbr in seen:
                continue
            seen.add(nbr)
            queue.append((nbr, depth + 1))
    return lengths


def record_allowed_hub_astar(config, array_graph, start_edges, goal_edges, goal, allowed_ids, goal_cell):
    allowed = set(int(v) for v in allowed_ids)
    goal_cost = local_goal_costs(array_graph, goal_edges)
    goal_cost = {node: cost for node, cost in goal_cost.items() if node in allowed}
    heap = []
    dist = {}
    expanded = []
    best_total = math.inf
    best_node = None

    for node_id, cost in start_edges:
        local = array_graph.node_to_local.get(int(node_id))
        if local is None or local not in allowed:
            continue
        h = max(
            energy_heuristic(config, array_graph.coords, local, goal),
            hub_heuristic(array_graph, local, goal_cell),
        )
        dist[local] = min(float(cost), dist.get(local, math.inf))
        heapq.heappush(heap, (float(cost) + h, float(cost), local))

    while heap:
        priority, cost, node = heapq.heappop(heap)
        if cost != dist.get(node):
            continue
        expanded.append(int(node))
        if priority >= best_total:
            break
        if node in goal_cost:
            total = cost + goal_cost[node]
            if total < best_total:
                best_total = total
                best_node = node
            continue
        for nbr, weight in neighbors(array_graph, node):
            if nbr not in allowed:
                continue
            new_cost = cost + weight
            if new_cost < dist.get(nbr, math.inf):
                dist[nbr] = new_cost
                h = max(
                    energy_heuristic(config, array_graph.coords, nbr, goal),
                    hub_heuristic(array_graph, nbr, goal_cell),
                )
                heapq.heappush(heap, (new_cost + h, new_cost, nbr))
    return {
        "expanded_nodes": expanded,
        "best_node": best_node,
        "best_total": best_total,
        "dist": dist,
    }


def summarize_gap(rows):
    finite = [row for row in rows if math.isfinite(row["true_remaining_cost"])]
    if not finite:
        return {}
    gaps = [row["best_gap"] for row in finite]
    rel_gaps = [row["best_gap"] / max(row["true_remaining_cost"], 1e-9) for row in finite]
    distances = [row["distance_to_goal_m"] for row in finite]
    return {
        "samples": len(finite),
        "mean_gap": float(np.mean(gaps)),
        "median_gap": float(np.median(gaps)),
        "mean_relative_gap": float(np.mean(rel_gaps)),
        "median_relative_gap": float(np.median(rel_gaps)),
        "max_relative_gap": float(np.max(rel_gaps)),
        "corr_distance_gap": None if len(finite) < 2 else float(np.corrcoef(distances, gaps)[0, 1]),
        "corr_distance_relative_gap": None if len(finite) < 2 else float(np.corrcoef(distances, rel_gaps)[0, 1]),
    }


def sample_expanded_heuristics(
    config,
    array_graph,
    start_edges,
    goal_edges,
    goal,
    allowed_ids,
    goal_cell,
    sample_count,
    macro_graph=None,
    macro_path=None,
):
    trace = record_allowed_hub_astar(config, array_graph, start_edges, goal_edges, goal, allowed_ids, goal_cell)
    expanded = trace["expanded_nodes"]
    remaining = reverse_dijkstra_remaining(array_graph, goal_edges, allowed_ids=allowed_ids)
    if not expanded:
        return [], {}
    positions = np.linspace(0, len(expanded) - 1, min(sample_count, len(expanded)), dtype=int)
    sampled_nodes = [expanded[int(pos)] for pos in positions]
    hop_to_goal = unweighted_macro_hops(macro_graph, goal_cell) if macro_graph is not None else {}
    macro_path_index = {cell: idx for idx, cell in enumerate(macro_path or [])}
    rows = []
    all_gap_rows = []
    for order, node in enumerate(expanded):
        true_remaining = remaining.get(node, math.inf)
        e_h = energy_heuristic(config, array_graph.coords, node, goal)
        h_h = hub_heuristic(array_graph, node, goal_cell)
        source_cell = source_cell_for_local(array_graph, node)
        alt_h = alt_hub_heuristic(array_graph.hub_labels, source_cell, goal_cell)
        exact_h = exact_macro_heuristic(array_graph.hub_labels, source_cell, goal_cell)
        best_h = max(e_h, h_h)
        if math.isfinite(true_remaining):
            all_gap_rows.append(
                {
                    "true_remaining_cost": true_remaining,
                    "best_gap": true_remaining - best_h,
                    "distance_to_goal_m": float(np.linalg.norm(array_graph.coords[node] - np.asarray(goal, dtype=float))),
                }
            )
        if node in sampled_nodes:
            rows.append(
                {
                    "expand_order": order,
                    "node": int(node),
                    "source_cell": "" if source_cell is None else str(source_cell),
                    "macro_remaining_hops": hop_to_goal.get(source_cell),
                    "macro_path_index": macro_path_index.get(source_cell),
                    "distance_to_goal_m": float(np.linalg.norm(array_graph.coords[node] - np.asarray(goal, dtype=float))),
                    "true_remaining_cost": float(true_remaining),
                    "energy_h": float(e_h),
                    "hub_h": float(h_h),
                    "alt_hub_h": float(alt_h),
                    "exact_macro_h": float(exact_h),
                    "best_h": float(best_h),
                    "energy_gap": float(true_remaining - e_h) if math.isfinite(true_remaining) else math.inf,
                    "hub_gap": float(true_remaining - h_h) if math.isfinite(true_remaining) else math.inf,
                    "best_gap": float(true_remaining - best_h) if math.isfinite(true_remaining) else math.inf,
                    "hub_over_energy": float(h_h - e_h),
                    "alt_over_energy": float(alt_h - e_h),
                    "exact_over_energy": float(exact_h - e_h),
                    "hub_wins": bool(h_h > e_h),
                    "g_cost": float(trace["dist"].get(node, math.inf)),
                }
            )
    return rows, summarize_gap(all_gap_rows)


def route_direct_crosscheck(path):
    csv_path = Path(path)
    if not csv_path.exists():
        return {"status": "missing", "path": str(csv_path)}
    rows = []
    with csv_path.open("r", encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            if row.get("status") != "ok":
                continue
            try:
                rows.append(
                    {
                        "mission_id": int(row["mission_id"]),
                        "route_km": float(row["route_km"]),
                        "direct_km": float(row["direct_km"]),
                        "ratio": float(row["ratio"]),
                        "node_count": int(row["node_count"]),
                    }
                )
            except (KeyError, ValueError):
                continue
    if not rows:
        return {"status": "empty", "path": str(csv_path)}
    worst = sorted(rows, key=lambda item: item["ratio"], reverse=True)[:5]
    return {
        "status": "ok",
        "path": str(csv_path),
        "count": len(rows),
        "median_ratio": float(np.median([row["ratio"] for row in rows])),
        "p90_ratio": float(np.percentile([row["ratio"] for row in rows], 90)),
        "max_ratio": float(max(row["ratio"] for row in rows)),
        "corr_direct_ratio": float(np.corrcoef([row["direct_km"] for row in rows], [row["ratio"] for row in rows])[0, 1]) if len(rows) > 1 else None,
        "worst": worst,
    }


def write_csv(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        path.write_text("", encoding="utf-8")
        return
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def run(args):
    store = str(Path(args.store).resolve())
    global_graph_store.init_global_graph_store = lambda _path: None
    config = configure(
        store,
        args.tile_cache_size,
        hub_labels=not args.no_hub_labels,
        all_pairs=not args.no_all_pairs,
    )
    terrain = GlobalTerrainMosaic(store, clearance_margin=float(args.clearance_margin))
    start_lon, start_lat, goal_lon, goal_lat = ROUTES[args.route]
    start = metric_coord(terrain, start_lon, start_lat)
    goal = metric_coord(terrain, goal_lon, goal_lat)

    load_t0 = time.perf_counter()
    loaded = load_corridor_graph(store, terrain, start, goal, config)
    load_ms = (time.perf_counter() - load_t0) * 1000.0
    graph = loaded["graph"]
    coords = loaded["nodes"]
    start_edges, goal_edges = endpoint_edges(config, graph, start, goal, int(args.endpoint_k))
    context = macro_context(config, graph, coords, terrain, start, goal, int(args.radius))
    allowed_ids = context["allowed_ids"]

    rows = []
    plain_graph = ArrayGraph(graph, coords=coords, config=config, node_to_cell=None, hub_labels=None)
    hub_graph = ArrayGraph(
        graph,
        coords=coords,
        config=config,
        node_to_cell=context["macro"].get("node_to_cell"),
        hub_labels=context["hub_labels"],
    )

    rows.append(run_search("full_energy_astar", plain_graph, start_edges, goal_edges, goal))
    rows.append(run_search("full_hub_astar", hub_graph, start_edges, goal_edges, goal, goal_cell=context["goal_cell"]))
    if allowed_ids:
        rows.append(run_search("allowed_energy_astar", plain_graph, start_edges, goal_edges, goal, allowed_ids=allowed_ids))
        rows.append(
            run_search(
                "allowed_hub_astar",
                hub_graph,
                start_edges,
                goal_edges,
                goal,
                allowed_ids=allowed_ids,
                goal_cell=context["goal_cell"],
            )
        )
        rows.append(run_search("allowed_dijkstra", plain_graph, start_edges, goal_edges, goal, allowed_ids=allowed_ids, mode="dijkstra"))

    heuristic_samples = []
    gap_summary = {}
    if args.deep and allowed_ids:
        heuristic_samples, gap_summary = sample_expanded_heuristics(
            config,
            hub_graph,
            start_edges,
            goal_edges,
            goal,
            allowed_ids,
            context["goal_cell"],
            int(args.sample_nodes),
            macro_graph=context["macro"]["graph"],
            macro_path=context["macro_path"],
        )

    macro_graph = context["macro"]["graph"]
    hub_labels = context["hub_labels"] or {}
    macro_edge_weights = [
        float(data.get("weight", 0.0))
        for _, _, data in macro_graph.edges(data=True)
    ]
    macro_micro_support = [
        int(data.get("micro_edges", 0))
        for _, _, data in macro_graph.edges(data=True)
    ]

    summary = {
        "store": store,
        "route": args.route,
        "start_lonlat": [start_lon, start_lat],
        "goal_lonlat": [goal_lon, goal_lat],
        "selected_tiles": len(loaded["selected_tile_ids"]),
        "tile_path": len(loaded["tile_path"]),
        "nodes": graph.number_of_nodes(),
        "edges": graph.number_of_edges(),
        "corridor_load_ms": load_ms,
        "macro_build_ms": context["build_ms"],
        "macro_nodes": macro_graph.number_of_nodes(),
        "macro_edges": macro_graph.number_of_edges(),
        "macro_path_cells": context["macro_path_cells"],
        "macro_path_hops": max(0, context["macro_path_cells"] - 1),
        "corridor_cells": context["corridor_cells"],
        "macro_hub_count": int(hub_labels.get("hub_count", 0)),
        "macro_all_pairs_node_count": int(hub_labels.get("all_pairs_node_count", 0)),
        "macro_all_pairs_available": bool(hub_labels.get("all_pairs")),
        "macro_hub_distances_ms": float(hub_labels.get("hub_distances_ms", 0.0)),
        "macro_all_pairs_ms": float(hub_labels.get("all_pairs_ms", 0.0)),
        "macro_edge_weight_summary": {
            "count": len(macro_edge_weights),
            "min": None if not macro_edge_weights else float(np.min(macro_edge_weights)),
            "median": None if not macro_edge_weights else float(np.median(macro_edge_weights)),
            "max": None if not macro_edge_weights else float(np.max(macro_edge_weights)),
            "micro_edges_per_macro_median": None if not macro_micro_support else float(np.median(macro_micro_support)),
            "micro_edges_per_macro_max": None if not macro_micro_support else int(np.max(macro_micro_support)),
        },
        "allowed_nodes": None if allowed_ids is None else len(allowed_ids),
        "results": rows,
        "heuristic_samples": heuristic_samples,
        "gap_summary": gap_summary,
        "route_direct_crosscheck": route_direct_crosscheck(args.route_direct_csv) if args.route_direct_csv else None,
    }

    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)
    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    write_csv(out / "astar_diagnostics.csv", rows)
    write_csv(out / "heuristic_samples.csv", heuristic_samples)

    print(f"[A* DIAG] route={args.route} tiles={summary['selected_tiles']} nodes={summary['nodes']} allowed={summary['allowed_nodes']}")
    for row in rows:
        ratio = row["expanded_ratio_allowed"] if row["expanded_ratio_allowed"] is not None else row["expanded_ratio_all"]
        print(
            f"[A* DIAG] {row['label']}: {row['elapsed_ms']:.2f}ms "
            f"expanded={row['expanded_nodes']} ratio={ratio:.3f} cost={row['cost']:.2f}"
        )
    if gap_summary:
        print(
            "[A* DIAG] gap:",
            f"median_rel={gap_summary.get('median_relative_gap'):.3f}",
            f"mean_rel={gap_summary.get('mean_relative_gap'):.3f}",
            f"corr_dist_gap={gap_summary.get('corr_distance_gap'):.3f}",
        )
    print(f"[A* DIAG] output={out / 'summary.json'}")
    return summary


def run_sweep(args):
    out = Path(args.output_dir)
    summaries = []
    for route in ("100km", "200km", "300km", "400km", "516km"):
        route_args = argparse.Namespace(**vars(args))
        route_args.route = route
        route_args.output_dir = str(out / route)
        route_args.deep = bool(args.deep)
        summaries.append(run(route_args))
    rows = []
    for summary in summaries:
        allowed = next((row for row in summary["results"] if row["label"] == "allowed_hub_astar"), None)
        dijkstra = next((row for row in summary["results"] if row["label"] == "allowed_dijkstra"), None)
        rows.append(
            {
                "route": summary["route"],
                "selected_tiles": summary["selected_tiles"],
                "nodes": summary["nodes"],
                "allowed_nodes": summary["allowed_nodes"],
                "allowed_hub_ms": None if allowed is None else allowed["elapsed_ms"],
                "allowed_hub_expanded": None if allowed is None else allowed["expanded_nodes"],
                "allowed_hub_ratio": None if allowed is None else allowed["expanded_ratio_allowed"],
                "dijkstra_ms": None if dijkstra is None else dijkstra["elapsed_ms"],
                "dijkstra_expanded": None if dijkstra is None else dijkstra["expanded_nodes"],
                "median_relative_gap": summary.get("gap_summary", {}).get("median_relative_gap"),
                "corr_distance_gap": summary.get("gap_summary", {}).get("corr_distance_gap"),
            }
        )
    out.mkdir(parents=True, exist_ok=True)
    write_csv(out / "distance_sweep.csv", rows)
    (out / "distance_sweep.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")
    print(f"[A* DIAG] sweep output={out / 'distance_sweep.csv'}")
    return rows


def main():
    parser = argparse.ArgumentParser(description="Diagnose CSR A* expansion: full graph vs macro allowed corridor and energy vs hub heuristic.")
    parser.add_argument("--store", default=PROD_DB)
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/astar_diagnostics")
    parser.add_argument("--route", choices=sorted(ROUTES), default="516km")
    parser.add_argument("--tile-cache-size", type=int, default=15)
    parser.add_argument("--clearance-margin", type=float, default=25.0)
    parser.add_argument("--endpoint-k", type=int, default=48)
    parser.add_argument("--radius", type=int, default=1)
    parser.add_argument("--no-hub-labels", action="store_true")
    parser.add_argument("--no-all-pairs", action="store_true", help="Disable exact all-pairs macro distances and use ALT hub labels only.")
    parser.add_argument("--deep", action="store_true", help="Record raw energy/hub heuristic values and admissibility gaps for expanded nodes.")
    parser.add_argument("--sample-nodes", type=int, default=30)
    parser.add_argument("--sweep", action="store_true", help="Run 100/200/300/400/516km distance sweep.")
    parser.add_argument("--route-direct-csv", default="C:/Users/PC_9843/Desktop/globalPlanning/route_diag_20/route_diagnostics_summary.csv")
    args = parser.parse_args()
    if args.sweep:
        run_sweep(args)
    else:
        run(args)


if __name__ == "__main__":
    main()
