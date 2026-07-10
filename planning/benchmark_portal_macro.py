from __future__ import annotations

import argparse
import csv
import heapq
import json
import math
import random
import time
from collections import defaultdict
from dataclasses import replace
from pathlib import Path

import numpy as np
from pyproj import Transformer
from scipy.spatial import KDTree

import pipeline_config
from global_corridor_loader import load_corridor_graph
from global_terrain import GlobalTerrainMosaic
from hierarchical_roadmap import build_macro_roadmap, corridor_node_ids, macro_astar_path, nearest_macro_cell


ROUTES = {
    "100km": (32.05, 39.05, 34.05, 39.05),
    "200km": (28.5, 39.5, 30.826, 39.5),
    "300km": (28.5, 39.5, 31.988, 39.5),
    "400km": (28.5, 39.5, 33.151, 39.5),
    "516km": (28.5, 39.5, 34.5, 39.5),
}


def configure(store: str, tile_cache_size: int):
    return replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_corridor_loading_enabled=True,
        global_query_backend="array_astar",
        global_roadmap_store=store,
        tile_roadmap_cache_size=int(tile_cache_size),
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


def csr_neighbors(graph, node: int):
    start = int(graph.csr_offsets[node])
    end = int(graph.csr_offsets[node + 1])
    for idx in range(start, end):
        yield int(graph.csr_targets[idx]), float(graph.csr_weights[idx])


def build_macro_context(config, graph, coords, terrain, start, goal, radius):
    macro = build_macro_roadmap(coords, graph, terrain, config)
    spatial_index = KDTree(np.asarray(coords, dtype=float))
    node_to_cell = macro["node_to_cell"]
    start_cell = nearest_macro_cell(start, spatial_index, node_to_cell, max_candidates=config.macro_nearest_cell_candidates)
    goal_cell = nearest_macro_cell(goal, spatial_index, node_to_cell, max_candidates=config.macro_nearest_cell_candidates)
    macro_path = macro_astar_path(macro, start_cell, goal_cell)
    allowed_ids = None
    corridor_cells = set()
    if macro_path:
        allowed_ids, corridor_cells = corridor_node_ids(macro, macro_path, int(radius))
        allowed_ids = set(int(v) for v in allowed_ids if graph.has_node(int(v)))
    return macro, start_cell, goal_cell, macro_path or [], allowed_ids, corridor_cells


def portal_sets(graph, node_to_cell):
    portals_by_cell = defaultdict(set)
    crossing_edges = []
    for u, v, data in graph.edges(data=True):
        u = int(u)
        v = int(v)
        cu = node_to_cell[u]
        cv = node_to_cell[v]
        if cu is None or cv is None or cu == cv:
            continue
        weight = float(data.get("weight", 1.0))
        portals_by_cell[cu].add(u)
        portals_by_cell[cv].add(v)
        crossing_edges.append((u, v, weight, cu, cv))
    return {cell: sorted(nodes) for cell, nodes in portals_by_cell.items()}, crossing_edges


def portal_count_rows(macro, portals_by_cell):
    rows = []
    for cell in macro["graph"].nodes:
        portals = portals_by_cell.get(cell, [])
        rows.append(
            {
                "cell": str(cell),
                "portal_count": len(portals),
                "node_count": len(macro["nodes_by_cell"].get(cell, [])),
                "degree": int(macro["graph"].degree(cell)),
            }
        )
    return rows


def cell_buffer_nodes(macro, cell, buffer_cells):
    col, row = cell
    nodes = set()
    for other, node_ids in macro["nodes_by_cell"].items():
        if max(abs(int(other[0]) - int(col)), abs(int(other[1]) - int(row))) <= int(buffer_cells):
            nodes.update(int(v) for v in node_ids)
    return nodes


def dijkstra_between_portals(graph, source, targets, allowed):
    targets = set(int(v) for v in targets)
    heap = [(0.0, int(source))]
    dist = {int(source): 0.0}
    found = {}
    while heap and len(found) < len(targets):
        cost, node = heapq.heappop(heap)
        if cost != dist.get(node):
            continue
        if node in targets:
            found[node] = cost
        for nbr, weight in csr_neighbors(graph, node):
            if nbr not in allowed:
                continue
            new_cost = cost + weight
            if new_cost < dist.get(nbr, math.inf):
                dist[nbr] = new_cost
                heapq.heappush(heap, (new_cost, nbr))
    return found, len(dist)


def _limited_portals(portals, max_portals):
    portals = list(portals)
    if max_portals is None or len(portals) <= int(max_portals):
        return portals, False
    if int(max_portals) <= 0:
        return [], True
    idx = np.linspace(0, len(portals) - 1, int(max_portals), dtype=int)
    return [portals[int(i)] for i in idx], True


def crossing_entries_for_cell(cell, crossing_edges):
    entries = []
    for u, v, weight, cu, cv in crossing_edges:
        if cu == cell:
            entries.append({"portal": int(u), "neighbor": cv, "other": int(v), "weight": float(weight)})
        elif cv == cell:
            entries.append({"portal": int(v), "neighbor": cu, "other": int(u), "weight": float(weight)})
    return entries


def _cell_bounds(cell, macro):
    cell_size = float(macro["cell_size"])
    left, _right, bottom, _top = macro["bounds"]
    col, row = cell
    x0 = float(left) + int(col) * cell_size
    y0 = float(bottom) + int(row) * cell_size
    return x0, y0, x0 + cell_size, y0 + cell_size


def _distance_to_cell_boundary(point, bounds):
    x, y = float(point[0]), float(point[1])
    x0, y0, x1, y1 = bounds
    return min(abs(x - x0), abs(x1 - x), abs(y - y0), abs(y1 - y))


def diagnose_cell(cell, macro, graph, crossing_edges):
    entries = crossing_entries_for_cell(cell, crossing_edges)
    by_neighbor = defaultdict(list)
    for entry in entries:
        by_neighbor[entry["neighbor"]].append(entry)

    neighbor_rows = []
    for neighbor, items in sorted(by_neighbor.items(), key=lambda item: (item[0][0], item[0][1])):
        portals = {item["portal"] for item in items}
        weights = [item["weight"] for item in items]
        neighbor_rows.append(
            {
                "cell": str(cell),
                "neighbor_cell": str(neighbor),
                "crossing_edges": len(items),
                "unique_portals": len(portals),
                "weight_min": float(np.min(weights)),
                "weight_median": float(np.median(weights)),
                "weight_max": float(np.max(weights)),
            }
        )

    bounds = _cell_bounds(cell, macro)
    node_ids = [int(v) for v in macro["nodes_by_cell"].get(cell, [])]
    portal_ids = sorted({entry["portal"] for entry in entries})

    def band_counts(ids):
        distances = [_distance_to_cell_boundary(graph.coords[int(node)], bounds) for node in ids]
        return {
            "count": len(ids),
            "within_1km": sum(d <= 1_000.0 for d in distances),
            "within_2km": sum(d <= 2_000.0 for d in distances),
            "within_5km": sum(d <= 5_000.0 for d in distances),
            "median_boundary_distance_m": None if not distances else float(np.median(distances)),
            "mean_boundary_distance_m": None if not distances else float(np.mean(distances)),
        }

    cell_size = float(macro["cell_size"])
    summary = {
        "cell": str(cell),
        "cell_size_m": cell_size,
        "cell_area_km2": (cell_size * cell_size) / 1_000_000.0,
        "node_count": len(node_ids),
        "portal_count": len(portal_ids),
        "neighbor_count": len(by_neighbor),
        "crossing_edge_count": len(entries),
        "node_density_per_km2": len(node_ids) / max((cell_size * cell_size) / 1_000_000.0, 1e-9),
        "all_nodes_boundary_bands": band_counts(node_ids),
        "portal_boundary_bands": band_counts(portal_ids),
    }
    return summary, neighbor_rows


def representative_portals_for_cell(cell, raw_portals, crossing_edges, coords, target_portals):
    raw_portals = sorted(set(int(v) for v in raw_portals))
    target = int(target_portals)
    if target <= 0:
        return [], bool(raw_portals)
    if len(raw_portals) <= target:
        return raw_portals, False

    entries = crossing_entries_for_cell(cell, crossing_edges)
    by_neighbor = defaultdict(list)
    for entry in entries:
        by_neighbor[entry["neighbor"]].append(entry)
    if not by_neighbor:
        return _limited_portals(raw_portals, target)

    neighbors = sorted(by_neighbor, key=lambda nbr: len(by_neighbor[nbr]), reverse=True)
    quotas = {nbr: 1 for nbr in neighbors}
    remaining = max(0, target - len(quotas))
    weights = np.asarray([len(by_neighbor[nbr]) for nbr in neighbors], dtype=float)
    if remaining > 0 and weights.sum() > 0:
        raw_extra = remaining * weights / weights.sum()
        extras = np.floor(raw_extra).astype(int)
        for nbr, extra in zip(neighbors, extras):
            quotas[nbr] += int(extra)
        leftover = target - sum(quotas.values())
        frac_order = np.argsort(-(raw_extra - extras))
        for idx in frac_order[:leftover]:
            quotas[neighbors[int(idx)]] += 1

    selected = []
    selected_set = set()
    for nbr in neighbors:
        quota = max(1, int(quotas[nbr]))
        candidates = defaultdict(int)
        for entry in by_neighbor[nbr]:
            candidates[int(entry["portal"])] += 1
        unique = sorted(candidates)
        if len(unique) <= quota:
            chosen = unique
        else:
            delta_col = int(nbr[0]) - int(cell[0])
            delta_row = int(nbr[1]) - int(cell[1])
            axis = 1 if abs(delta_col) >= abs(delta_row) else 0
            ordered = sorted(unique, key=lambda node: float(coords[int(node)][axis]))
            bins = np.array_split(np.asarray(ordered, dtype=int), quota)
            chosen = []
            for bin_nodes in bins:
                if len(bin_nodes) == 0:
                    continue
                values = [float(coords[int(node)][axis]) for node in bin_nodes]
                median_value = float(np.median(values))
                best = max(
                    (int(node) for node in bin_nodes),
                    key=lambda node: (candidates[int(node)], -abs(float(coords[int(node)][axis]) - median_value)),
                )
                chosen.append(best)
        for node in chosen:
            if node not in selected_set and len(selected) < target:
                selected.append(int(node))
                selected_set.add(int(node))
        if len(selected) >= target:
            break

    if len(selected) < target:
        for node in raw_portals:
            if node not in selected_set:
                selected.append(int(node))
                selected_set.add(int(node))
                if len(selected) >= target:
                    break
    return sorted(selected), True


def subcell_portal_simulation(cell, macro, graph, crossing_edges, divisions=(2, 4, 8)):
    bounds = _cell_bounds(cell, macro)
    x0, y0, x1, y1 = bounds
    entries = crossing_entries_for_cell(cell, crossing_edges)
    rows = []
    for div in divisions:
        subcells = defaultdict(set)
        for entry in entries:
            node = int(entry["portal"])
            x, y = graph.coords[node][0], graph.coords[node][1]
            ix = min(int(div) - 1, max(0, int((float(x) - x0) / max((x1 - x0), 1e-9) * int(div))))
            iy = min(int(div) - 1, max(0, int((float(y) - y0) / max((y1 - y0), 1e-9) * int(div))))
            subcells[(ix, iy)].add(node)
        counts = [len(nodes) for nodes in subcells.values()]
        rows.append(
            {
                "cell": str(cell),
                "division": f"{div}x{div}",
                "nonempty_subcells": len(counts),
                "mean_portals": 0.0 if not counts else float(np.mean(counts)),
                "median_portals": 0.0 if not counts else float(np.median(counts)),
                "max_portals": 0 if not counts else int(np.max(counts)),
                "min_portals": 0 if not counts else int(np.min(counts)),
            }
        )
    return rows


def build_portal_graph(
    graph,
    macro,
    portals_by_cell,
    crossing_edges,
    buffer_cells=1,
    sample_cell=None,
    cells_to_precompute=None,
    max_portals_per_cell=20,
    selection_strategy="linspace_id",
    progress_every=25,
):
    t0 = time.perf_counter()
    portal_adj = defaultdict(list)
    per_cell_rows = []
    sample_result = None

    for u, v, weight, _cu, _cv in crossing_edges:
        portal_adj[int(u)].append((int(v), float(weight)))
        portal_adj[int(v)].append((int(u), float(weight)))

    cells_to_precompute = None if cells_to_precompute is None else set(cells_to_precompute)
    cell_items = sorted(portals_by_cell.items(), key=lambda item: (item[0][0], item[0][1]))
    for cell_index, (cell, raw_portals) in enumerate(cell_items, start=1):
        if cells_to_precompute is not None and cell not in cells_to_precompute:
            per_cell_rows.append(
                {
                    "cell": str(cell),
                    "portal_count": len(raw_portals),
                    "used_portal_count": 0,
                    "downsampled": False,
                    "skipped": True,
                    "subgraph_nodes": len(cell_buffer_nodes(macro, cell, buffer_cells)),
                    "intra_edges": 0,
                    "elapsed_ms": 0.0,
                    "max_settled_nodes": 0,
                }
            )
            continue
        if selection_strategy == "representative":
            portals, downsampled = representative_portals_for_cell(
                cell,
                raw_portals,
                crossing_edges,
                graph.coords,
                max_portals_per_cell,
            )
        else:
            portals, downsampled = _limited_portals(raw_portals, max_portals_per_cell)
        if progress_every and cell_index % int(progress_every) == 0:
            print(
                f"[PORTAL] precompute cell {cell_index}/{len(cell_items)} "
                f"raw_portals={len(raw_portals)} used={len(portals)}"
            )
        if len(portals) < 2:
            per_cell_rows.append(
                {
                    "cell": str(cell),
                    "portal_count": len(raw_portals),
                    "used_portal_count": len(portals),
                    "downsampled": downsampled,
                    "skipped": False,
                    "subgraph_nodes": len(cell_buffer_nodes(macro, cell, buffer_cells)),
                    "intra_edges": 0,
                    "elapsed_ms": 0.0,
                    "max_settled_nodes": 0,
                }
            )
            continue
        allowed = cell_buffer_nodes(macro, cell, buffer_cells)
        cell_t0 = time.perf_counter()
        intra_edges = 0
        max_settled = 0
        for idx, source in enumerate(portals):
            targets = portals[idx + 1 :]
            found, settled = dijkstra_between_portals(graph, source, targets, allowed)
            max_settled = max(max_settled, settled)
            for target, cost in found.items():
                portal_adj[int(source)].append((int(target), float(cost)))
                portal_adj[int(target)].append((int(source), float(cost)))
                intra_edges += 1
        elapsed_ms = (time.perf_counter() - cell_t0) * 1000.0
        row = {
            "cell": str(cell),
            "portal_count": len(raw_portals),
            "used_portal_count": len(portals),
            "downsampled": downsampled,
            "skipped": False,
            "subgraph_nodes": len(allowed),
            "intra_edges": intra_edges,
            "elapsed_ms": elapsed_ms,
            "max_settled_nodes": max_settled,
        }
        per_cell_rows.append(row)
        if sample_cell is not None and cell == sample_cell:
            sample_result = dict(row)

    return {
        "portal_adj": dict(portal_adj),
        "per_cell_rows": per_cell_rows,
        "sample_result": sample_result,
        "elapsed_ms": (time.perf_counter() - t0) * 1000.0,
    }


def portal_dist_to_goal(portal_adj, goal_portals):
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
        for nbr, weight in portal_adj.get(node, []):
            new_cost = cost + float(weight)
            if new_cost < dist.get(nbr, math.inf):
                dist[nbr] = new_cost
                heapq.heappush(heap, (new_cost, nbr))
    return dist


def cell_portal_lower_bounds(portals_by_cell, portal_goal_dist):
    bounds = {}
    for cell, portals in portals_by_cell.items():
        vals = [portal_goal_dist[p] for p in portals if p in portal_goal_dist]
        if vals:
            bounds[cell] = float(min(vals))
    return bounds


def run_allowed_astar(config, graph, start_edges, goal_edges, goal, node_to_cell, allowed_ids, cell_bounds=None):
    allowed = set(int(v) for v in allowed_ids)
    goal_cost = {}
    for node_id, cost in goal_edges:
        node = int(node_id)
        if node in allowed:
            goal_cost[node] = min(float(cost), goal_cost.get(node, math.inf))
    heap = []
    dist = {}
    expanded = 0
    pops = 0
    pushes = 0
    relax = 0
    best_total = math.inf
    best_node = None

    def heuristic(node):
        energy_h = energy_cost(config, graph.coords[int(node)], goal)
        portal_h = 0.0
        if cell_bounds is not None:
            portal_h = cell_bounds.get(node_to_cell[int(node)], 0.0)
        return max(energy_h, portal_h)

    for node_id, cost in start_edges:
        node = int(node_id)
        if node not in allowed:
            continue
        cost = float(cost)
        if cost < dist.get(node, math.inf):
            dist[node] = cost
            heapq.heappush(heap, (cost + heuristic(node), cost, node))
            pushes += 1

    while heap:
        priority, cost, node = heapq.heappop(heap)
        pops += 1
        if cost != dist.get(node):
            continue
        expanded += 1
        if priority >= best_total:
            break
        if node in goal_cost:
            total = cost + goal_cost[node]
            if total < best_total:
                best_total = total
                best_node = node
            continue
        for nbr, weight in csr_neighbors(graph, node):
            if nbr not in allowed:
                continue
            new_cost = cost + weight
            if new_cost < dist.get(nbr, math.inf):
                dist[nbr] = new_cost
                heapq.heappush(heap, (new_cost + heuristic(nbr), new_cost, nbr))
                pushes += 1
                relax += 1

    return {
        "status": "ok" if best_node is not None else "failed",
        "cost": float(best_total),
        "expanded_nodes": expanded,
        "expanded_ratio_allowed": expanded / max(len(allowed), 1),
        "heap_pops": pops,
        "heap_pushes": pushes,
        "edge_relaxations": relax,
    }


def run_dijkstra_baseline(graph, start_edges, goal_edges, allowed_ids=None):
    allowed = None if allowed_ids is None else set(int(v) for v in allowed_ids)
    goal_cost = {}
    for node_id, cost in goal_edges:
        node = int(node_id)
        if allowed is not None and node not in allowed:
            continue
        goal_cost[node] = min(float(cost), goal_cost.get(node, math.inf))
    heap = []
    dist = {}
    expanded = 0
    pops = 0
    pushes = 0
    relax = 0
    best_total = math.inf
    best_node = None
    for node_id, cost in start_edges:
        node = int(node_id)
        if allowed is not None and node not in allowed:
            continue
        cost = float(cost)
        if cost < dist.get(node, math.inf):
            dist[node] = cost
            heapq.heappush(heap, (cost, node))
            pushes += 1
    while heap:
        cost, node = heapq.heappop(heap)
        pops += 1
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
            if allowed is not None and nbr not in allowed:
                continue
            new_cost = cost + weight
            if new_cost < dist.get(nbr, math.inf):
                dist[nbr] = new_cost
                heapq.heappush(heap, (new_cost, nbr))
                pushes += 1
                relax += 1
    return {
        "status": "ok" if best_node is not None else "failed",
        "cost": float(best_total),
        "expanded_nodes": expanded,
        "expanded_ratio": expanded / max(len(allowed) if allowed is not None else graph.number_of_nodes(), 1),
        "heap_pops": pops,
        "heap_pushes": pushes,
        "edge_relaxations": relax,
    }


def analyze_route(args, route):
    store = str(Path(args.store).resolve())
    config = configure(store, args.tile_cache_size)
    terrain = GlobalTerrainMosaic(store, clearance_margin=float(args.clearance_margin))
    start_lon, start_lat, goal_lon, goal_lat = ROUTES[route]
    start = metric_coord(terrain, start_lon, start_lat)
    goal = metric_coord(terrain, goal_lon, goal_lat)

    load_t0 = time.perf_counter()
    loaded = load_corridor_graph(store, terrain, start, goal, config)
    load_ms = (time.perf_counter() - load_t0) * 1000.0
    graph = loaded["graph"]
    coords = loaded["nodes"]
    start_edges, goal_edges = endpoint_edges(config, graph, start, goal, int(args.endpoint_k))
    macro, start_cell, goal_cell, macro_path, allowed_ids, corridor_cells = build_macro_context(
        config, graph, coords, terrain, start, goal, int(args.radius)
    )
    if not allowed_ids:
        raise RuntimeError(f"No allowed macro corridor for {route}")

    portals_by_cell, crossing_edges = portal_sets(graph, macro["node_to_cell"])
    portal_rows = portal_count_rows(macro, portals_by_cell)
    sample_cell = max(portals_by_cell, key=lambda cell: len(portals_by_cell[cell])) if portals_by_cell else None
    sample_cell_diagnostics = None
    neighbor_rows = []
    subcell_rows = []
    if sample_cell is not None:
        sample_cell_diagnostics, neighbor_rows = diagnose_cell(sample_cell, macro, graph, crossing_edges)
        subcell_rows = subcell_portal_simulation(sample_cell, macro, graph, crossing_edges)
    portal_counts = [row["portal_count"] for row in portal_rows]
    high_portal_cells = sorted(
        [row for row in portal_rows if int(row["portal_count"]) > int(args.high_portal_threshold)],
        key=lambda row: int(row["portal_count"]),
        reverse=True,
    )

    base_summary = {
        "route": route,
        "selected_tiles": len(loaded["selected_tile_ids"]),
        "nodes": graph.number_of_nodes(),
        "edges": graph.number_of_edges(),
        "corridor_load_ms": load_ms,
        "macro_nodes": macro["graph"].number_of_nodes(),
        "macro_edges": macro["graph"].number_of_edges(),
        "macro_path_cells": len(macro_path),
        "allowed_nodes": len(allowed_ids),
        "portal_cells": len(portals_by_cell),
        "portal_count_mean": None if not portal_counts else float(np.mean(portal_counts)),
        "portal_count_median": None if not portal_counts else float(np.median(portal_counts)),
        "portal_count_p90": None if not portal_counts else float(np.percentile(portal_counts, 90)),
        "portal_count_p99": None if not portal_counts else float(np.percentile(portal_counts, 99)),
        "portal_count_max": None if not portal_counts else int(np.max(portal_counts)),
        "high_portal_cell_count": len(high_portal_cells),
        "high_portal_cells": high_portal_cells[:25],
        "sample_cell": None if sample_cell is None else str(sample_cell),
        "sample_cell_diagnostics": sample_cell_diagnostics,
        "selection_strategy": args.selection_strategy,
        "mode": "count_only" if args.count_only else ("sample_only" if args.sample_only else "precompute"),
        "max_portals_per_cell": None if args.no_portal_cap else int(args.max_portals_per_cell),
    }

    if args.count_only:
        base_summary.update(
            {
                "sample_cell_result": None,
                "portal_precompute_ms": 0.0,
                "portal_graph_nodes": 0,
                "portal_graph_directed_edges": 0,
                "cell_bounds_available": 0,
                "energy_astar": None,
                "portal_astar": None,
            }
        )
        return base_summary, portal_rows, [], neighbor_rows, subcell_rows

    portal_t0 = time.perf_counter()
    if args.project_cells and int(args.project_cells) > 0:
        rng = random.Random(int(args.random_seed))
        population = sorted(portals_by_cell, key=lambda cell: (cell[0], cell[1]))
        sample_size = min(int(args.project_cells), len(population))
        cells_to_precompute = set(rng.sample(population, sample_size))
        if args.include_worst_cell and sample_cell is not None:
            cells_to_precompute.add(sample_cell)
    else:
        cells_to_precompute = {sample_cell} if args.sample_only and sample_cell is not None else None
    max_portals = None if args.no_portal_cap else int(args.max_portals_per_cell)
    portal_graph = build_portal_graph(
        graph,
        macro,
        portals_by_cell,
        crossing_edges,
        buffer_cells=int(args.cell_buffer),
        sample_cell=sample_cell,
        cells_to_precompute=cells_to_precompute,
        max_portals_per_cell=max_portals,
        selection_strategy=args.selection_strategy,
        progress_every=int(args.progress_every),
    )
    portal_precompute_ms = (time.perf_counter() - portal_t0) * 1000.0

    if args.project_cells and int(args.project_cells) > 0:
        measured = [
            row
            for row in portal_graph["per_cell_rows"]
            if not row.get("skipped") and int(row.get("used_portal_count", 0)) >= 2
        ]
        measured_ms = [float(row["elapsed_ms"]) for row in measured]
        mean_ms = 0.0 if not measured_ms else float(np.mean(measured_ms))
        median_ms = 0.0 if not measured_ms else float(np.median(measured_ms))
        p90_ms = 0.0 if not measured_ms else float(np.percentile(measured_ms, 90))
        projected_total_ms = mean_ms * len(portals_by_cell)
        base_summary.update(
            {
                "sample_cell_result": portal_graph["sample_result"],
                "portal_precompute_ms": portal_precompute_ms,
                "portal_precompute_reported_ms": portal_graph["elapsed_ms"],
                "projection": {
                    "sampled_cells": len(measured),
                    "requested_cells": int(args.project_cells),
                    "include_worst_cell": bool(args.include_worst_cell),
                    "mean_cell_ms": mean_ms,
                    "median_cell_ms": median_ms,
                    "p90_cell_ms": p90_ms,
                    "projected_total_ms": projected_total_ms,
                    "projected_total_min": projected_total_ms / 60000.0,
                },
                "portal_graph_nodes": len(portal_graph["portal_adj"]),
                "portal_graph_directed_edges": sum(len(v) for v in portal_graph["portal_adj"].values()),
                "cell_bounds_available": 0,
                "energy_astar": None,
                "portal_astar": None,
            }
        )
        return base_summary, portal_rows, portal_graph["per_cell_rows"], neighbor_rows, subcell_rows

    compare_sample_results = {}
    if args.sample_only and args.compare_selection and sample_cell is not None:
        for strategy in ("linspace_id", "representative"):
            t_cmp = time.perf_counter()
            cmp_graph = build_portal_graph(
                graph,
                macro,
                portals_by_cell,
                crossing_edges,
                buffer_cells=int(args.cell_buffer),
                sample_cell=sample_cell,
                cells_to_precompute={sample_cell},
                max_portals_per_cell=max_portals,
                selection_strategy=strategy,
                progress_every=0,
            )
            compare_sample_results[strategy] = {
                "elapsed_ms": (time.perf_counter() - t_cmp) * 1000.0,
                "sample_cell_result": cmp_graph["sample_result"],
            }

    if args.sample_only:
        base_summary.update(
            {
                "sample_cell_result": portal_graph["sample_result"],
                "compare_sample_results": compare_sample_results,
                "portal_precompute_ms": portal_precompute_ms,
                "portal_precompute_reported_ms": portal_graph["elapsed_ms"],
                "portal_graph_nodes": len(portal_graph["portal_adj"]),
                "portal_graph_directed_edges": sum(len(v) for v in portal_graph["portal_adj"].values()),
                "cell_bounds_available": 0,
                "energy_astar": None,
                "portal_astar": None,
            }
        )
        return base_summary, portal_rows, portal_graph["per_cell_rows"], neighbor_rows, subcell_rows

    goal_portals = portals_by_cell.get(goal_cell, [])
    portal_goal_dist = portal_dist_to_goal(portal_graph["portal_adj"], goal_portals)
    cell_bounds = cell_portal_lower_bounds(portals_by_cell, portal_goal_dist)

    t0 = time.perf_counter()
    energy_result = run_allowed_astar(config, graph, start_edges, goal_edges, goal, macro["node_to_cell"], allowed_ids)
    energy_result["elapsed_ms"] = (time.perf_counter() - t0) * 1000.0
    t0 = time.perf_counter()
    portal_result = run_allowed_astar(
        config,
        graph,
        start_edges,
        goal_edges,
        goal,
        macro["node_to_cell"],
        allowed_ids,
        cell_bounds=cell_bounds,
    )
    portal_result["elapsed_ms"] = (time.perf_counter() - t0) * 1000.0
    t0 = time.perf_counter()
    dijkstra_result = run_dijkstra_baseline(graph, start_edges, goal_edges, allowed_ids=allowed_ids)
    dijkstra_result["elapsed_ms"] = (time.perf_counter() - t0) * 1000.0
    portal_delta = None
    if portal_result.get("status") == "ok" and dijkstra_result.get("status") == "ok":
        portal_delta = float(portal_result["cost"]) - float(dijkstra_result["cost"])

    summary = {
        **base_summary,
        "sample_cell_result": portal_graph["sample_result"],
        "portal_precompute_ms": portal_precompute_ms,
        "portal_precompute_reported_ms": portal_graph["elapsed_ms"],
        "portal_graph_nodes": len(portal_graph["portal_adj"]),
        "portal_graph_directed_edges": sum(len(v) for v in portal_graph["portal_adj"].values()),
        "cell_bounds_available": len(cell_bounds),
        "energy_astar": energy_result,
        "portal_astar": portal_result,
        "allowed_dijkstra": dijkstra_result,
        "portal_admissibility_delta_vs_allowed_dijkstra": portal_delta,
    }
    return summary, portal_rows, portal_graph["per_cell_rows"], neighbor_rows, subcell_rows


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
    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)
    routes = list(ROUTES) if args.sweep else [args.route]
    summaries = []
    for route in routes:
        print(f"[PORTAL] route={route} starting")
        summary, portal_rows, cell_rows, neighbor_rows, subcell_rows = analyze_route(args, route)
        summaries.append(summary)
        route_dir = out / route
        route_dir.mkdir(parents=True, exist_ok=True)
        (route_dir / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
        write_csv(route_dir / "portal_counts.csv", portal_rows)
        write_csv(route_dir / "cell_precompute.csv", cell_rows)
        write_csv(route_dir / "sample_cell_neighbor_breakdown.csv", neighbor_rows)
        write_csv(route_dir / "sample_cell_subcell_sim.csv", subcell_rows)
        print(
            f"[PORTAL] {route}: macro={summary['macro_nodes']} cells portals_mean={summary['portal_count_mean']:.2f} "
            f"max={summary['portal_count_max']} p99={summary['portal_count_p99']:.1f} "
            f"high>{args.high_portal_threshold}={summary['high_portal_cell_count']} "
            f"precompute={summary['portal_precompute_ms']:.1f}ms"
        )
        if summary.get("energy_astar") is not None:
            print(
                f"[PORTAL] {route}: energy_ratio={summary['energy_astar']['expanded_ratio_allowed']:.3f} "
                f"portal_ratio={summary['portal_astar']['expanded_ratio_allowed']:.3f} "
                f"delta_vs_dijkstra={summary.get('portal_admissibility_delta_vs_allowed_dijkstra')}"
            )

    (out / "summary.json").write_text(json.dumps(summaries, indent=2), encoding="utf-8")
    sweep_rows = []
    for s in summaries:
        sweep_rows.append(
            {
                "route": s["route"],
                "macro_nodes": s["macro_nodes"],
                "portal_count_mean": s["portal_count_mean"],
                "portal_count_max": s["portal_count_max"],
                "high_portal_cell_count": s["high_portal_cell_count"],
                "portal_precompute_ms": s["portal_precompute_ms"],
                "energy_expanded_ratio": None if s.get("energy_astar") is None else s["energy_astar"]["expanded_ratio_allowed"],
                "portal_expanded_ratio": None if s.get("portal_astar") is None else s["portal_astar"]["expanded_ratio_allowed"],
                "energy_expanded": None if s.get("energy_astar") is None else s["energy_astar"]["expanded_nodes"],
                "portal_expanded": None if s.get("portal_astar") is None else s["portal_astar"]["expanded_nodes"],
                "allowed_dijkstra_cost": None if s.get("allowed_dijkstra") is None else s["allowed_dijkstra"]["cost"],
                "portal_cost": None if s.get("portal_astar") is None else s["portal_astar"]["cost"],
                "portal_delta_vs_allowed_dijkstra": s.get("portal_admissibility_delta_vs_allowed_dijkstra"),
                "portal_graph_nodes": s["portal_graph_nodes"],
                "portal_graph_directed_edges": s["portal_graph_directed_edges"],
            }
        )
    write_csv(out / "sweep.csv", sweep_rows)
    print(f"[PORTAL] output={out}")


def main():
    parser = argparse.ArgumentParser(description="Benchmark portal-graph macro heuristic feasibility.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/portal_macro")
    parser.add_argument("--route", choices=sorted(ROUTES), default="516km")
    parser.add_argument("--sweep", action="store_true")
    parser.add_argument("--tile-cache-size", type=int, default=30)
    parser.add_argument("--clearance-margin", type=float, default=25.0)
    parser.add_argument("--endpoint-k", type=int, default=48)
    parser.add_argument("--radius", type=int, default=1)
    parser.add_argument("--cell-buffer", type=int, default=1)
    parser.add_argument("--high-portal-threshold", type=int, default=20)
    parser.add_argument("--count-only", action="store_true", help="Only measure portal counts; no cell Dijkstra.")
    parser.add_argument("--sample-only", action="store_true", help="Precompute only the highest-portal sample cell.")
    parser.add_argument("--max-portals-per-cell", type=int, default=20, help="Downsample portal set per cell before Dijkstra.")
    parser.add_argument("--selection-strategy", choices=("linspace_id", "representative"), default="representative")
    parser.add_argument("--compare-selection", action="store_true", help="In sample-only mode, compare linspace_id vs representative.")
    parser.add_argument("--no-portal-cap", action="store_true", help="Dangerous: use every portal in each cell.")
    parser.add_argument("--progress-every", type=int, default=25)
    parser.add_argument("--project-cells", type=int, default=0, help="Sample this many cells for timing projection only.")
    parser.add_argument("--random-seed", type=int, default=42)
    parser.add_argument("--include-worst-cell", action="store_true", help="Include the highest-portal cell in timing projection.")
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
