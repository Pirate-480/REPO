from __future__ import annotations

import argparse
import csv
import heapq
import json
import math
import time
from collections import defaultdict
from pathlib import Path

import numpy as np

from benchmark_portal_macro import (
    ROUTES,
    _cell_bounds,
    build_macro_context,
    configure,
    csr_neighbors,
    metric_coord,
    portal_sets,
)
from global_corridor_loader import load_corridor_graph
from global_terrain import GlobalTerrainMosaic


def write_csv(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        path.write_text("", encoding="utf-8")
        return
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def parse_cell(value):
    if value is None:
        return None
    cleaned = value.strip().strip("()")
    col, row = cleaned.split(",")
    return int(col), int(row)


def subcell_of_point(point, bounds, divisions):
    x0, y0, x1, y1 = bounds
    x = float(point[0])
    y = float(point[1])
    ix = min(divisions - 1, max(0, int((x - x0) / max(x1 - x0, 1e-9) * divisions)))
    iy = min(divisions - 1, max(0, int((y - y0) / max(y1 - y0, 1e-9) * divisions)))
    return ix, iy


def node_in_subcell(point, bounds, subcell, divisions, buffer_subcells=0):
    x0, y0, x1, y1 = bounds
    sx, sy = subcell
    dx = (x1 - x0) / divisions
    dy = (y1 - y0) / divisions
    lo_x = x0 + max(0, sx - buffer_subcells) * dx
    hi_x = x0 + min(divisions, sx + buffer_subcells + 1) * dx
    lo_y = y0 + max(0, sy - buffer_subcells) * dy
    hi_y = y0 + min(divisions, sy + buffer_subcells + 1) * dy
    x = float(point[0])
    y = float(point[1])
    return lo_x <= x <= hi_x and lo_y <= y <= hi_y


def dijkstra_between_portals(graph, source, targets, allowed):
    targets = set(int(v) for v in targets)
    heap = [(0.0, int(source))]
    dist = {int(source): 0.0}
    found = {}
    settled = 0
    while heap and len(found) < len(targets):
        cost, node = heapq.heappop(heap)
        if cost != dist.get(node):
            continue
        settled += 1
        if node in targets:
            found[node] = cost
        for nbr, weight in csr_neighbors(graph, node):
            nbr = int(nbr)
            if nbr not in allowed:
                continue
            new_cost = cost + float(weight)
            if new_cost < dist.get(nbr, math.inf):
                dist[nbr] = new_cost
                heapq.heappush(heap, (new_cost, nbr))
    return found, settled


def subcell_portals_for_parent(graph, macro, parent_cell, divisions):
    bounds = _cell_bounds(parent_cell, macro)
    parent_nodes = {int(v) for v in macro["nodes_by_cell"].get(parent_cell, [])}
    node_to_subcell = {
        node: subcell_of_point(graph.coords[node], bounds, divisions)
        for node in parent_nodes
    }
    portals = defaultdict(set)
    crossing_edges = 0
    for u, v, _data in graph.edges(data=True):
        u = int(u)
        v = int(v)
        u_inside = u in parent_nodes
        v_inside = v in parent_nodes
        if not u_inside and not v_inside:
            continue
        if u_inside and v_inside:
            su = node_to_subcell[u]
            sv = node_to_subcell[v]
            if su == sv:
                continue
            portals[su].add(u)
            portals[sv].add(v)
        elif u_inside:
            portals[node_to_subcell[u]].add(u)
        else:
            portals[node_to_subcell[v]].add(v)
        crossing_edges += 1
    return bounds, parent_nodes, {cell: sorted(nodes) for cell, nodes in portals.items()}, crossing_edges


def count_subcell_portals_all_cells(graph, macro, parent_cells, divisions):
    t0 = time.perf_counter()
    parent_cells = set(parent_cells)
    node_to_cell = macro["node_to_cell"]
    bounds_cache = {}
    node_subcell_cache = {}
    portals = defaultdict(set)
    crossing_edges = 0

    def get_subcell(node, parent_cell):
        key = (int(node), parent_cell)
        cached = node_subcell_cache.get(key)
        if cached is not None:
            return cached
        bounds = bounds_cache.get(parent_cell)
        if bounds is None:
            bounds = _cell_bounds(parent_cell, macro)
            bounds_cache[parent_cell] = bounds
        subcell = subcell_of_point(graph.coords[int(node)], bounds, int(divisions))
        node_subcell_cache[key] = subcell
        return subcell

    for u, v, _data in graph.edges(data=True):
        u = int(u)
        v = int(v)
        cu = node_to_cell[u]
        cv = node_to_cell[v]
        if cu is None and cv is None:
            continue
        if cu == cv:
            if cu not in parent_cells:
                continue
            su = get_subcell(u, cu)
            sv = get_subcell(v, cv)
            if su == sv:
                continue
            portals[(cu, su)].add(u)
            portals[(cv, sv)].add(v)
            crossing_edges += 1
            continue
        added = False
        if cu in parent_cells:
            portals[(cu, get_subcell(u, cu))].add(u)
            added = True
        if cv in parent_cells:
            portals[(cv, get_subcell(v, cv))].add(v)
            added = True
        if added:
            crossing_edges += 1

    per_cell_rows = []
    subcell_rows = []
    for parent_cell in sorted(parent_cells, key=lambda cell: (cell[0], cell[1])):
        counts = []
        for sy in range(int(divisions)):
            for sx in range(int(divisions)):
                subcell = (sx, sy)
                count = len(portals.get((parent_cell, subcell), set()))
                counts.append(count)
                subcell_rows.append(
                    {
                        "parent_cell": str(parent_cell),
                        "subcell": str(subcell),
                        "divisions": int(divisions),
                        "portal_count": count,
                    }
                )
        nonzero = [count for count in counts if count > 0]
        per_cell_rows.append(
            {
                "parent_cell": str(parent_cell),
                "divisions": int(divisions),
                "subcell_count": int(divisions) * int(divisions),
                "nonempty_subcells": len(nonzero),
                "mean_portals": float(np.mean(nonzero)) if nonzero else 0.0,
                "median_portals": float(np.median(nonzero)) if nonzero else 0.0,
                "p90_portals": float(np.percentile(nonzero, 90)) if nonzero else 0.0,
                "max_portals": int(np.max(counts)) if counts else 0,
            }
        )
    return {
        "per_cell_rows": per_cell_rows,
        "subcell_rows": subcell_rows,
        "crossing_edges": crossing_edges,
        "elapsed_ms": (time.perf_counter() - t0) * 1000.0,
    }


def percentile(values, pct):
    if not values:
        return 0.0
    return float(np.percentile(values, pct))


def run_all_cells_count_only(args, out, graph, macro):
    threshold = int(args.threshold)
    parent_cells = sorted(macro["graph"].nodes, key=lambda cell: (cell[0], cell[1]))

    counts8 = count_subcell_portals_all_cells(graph, macro, parent_cells, int(args.divisions))
    by_cell8 = {parse_cell(row["parent_cell"]): row for row in counts8["per_cell_rows"]}
    fallback_cells = [
        cell
        for cell, row in by_cell8.items()
        if int(row["max_portals"]) > threshold
    ]

    counts16 = {
        "per_cell_rows": [],
        "subcell_rows": [],
        "crossing_edges": 0,
        "elapsed_ms": 0.0,
    }
    if fallback_cells:
        counts16 = count_subcell_portals_all_cells(graph, macro, fallback_cells, int(args.fallback_divisions))

    by_cell16 = {parse_cell(row["parent_cell"]): row for row in counts16["per_cell_rows"]}
    exceptions = [
        row
        for row in counts16["per_cell_rows"]
        if int(row["max_portals"]) > threshold
    ]
    accepted_8_cells = [cell for cell in parent_cells if cell not in set(fallback_cells)]
    total_subcell_nodes = (
        len(accepted_8_cells) * int(args.divisions) * int(args.divisions)
        + len(fallback_cells) * int(args.fallback_divisions) * int(args.fallback_divisions)
    )
    projected_precompute_ms = (
        len(accepted_8_cells)
        * int(args.divisions)
        * int(args.divisions)
        * float(args.estimate_8x8_ms)
        + len(fallback_cells)
        * int(args.fallback_divisions)
        * int(args.fallback_divisions)
        * float(args.estimate_16x16_ms)
    )
    adaptive_rows = []
    for cell in parent_cells:
        row8 = by_cell8[cell]
        row16 = by_cell16.get(cell)
        use_divisions = int(args.fallback_divisions) if cell in set(fallback_cells) else int(args.divisions)
        adaptive_rows.append(
            {
                "parent_cell": str(cell),
                "use_divisions": use_divisions,
                "max_portals_8x8": int(row8["max_portals"]),
                "mean_portals_8x8": float(row8["mean_portals"]),
                "max_portals_16x16": None if row16 is None else int(row16["max_portals"]),
                "mean_portals_16x16": None if row16 is None else float(row16["mean_portals"]),
                "requires_16x16": cell in set(fallback_cells),
                "exception_over_threshold_after_16x16": False if row16 is None else int(row16["max_portals"]) > threshold,
            }
        )

    max8 = [int(row["max_portals"]) for row in counts8["per_cell_rows"]]
    max16 = [int(row["max_portals"]) for row in counts16["per_cell_rows"]]
    summary = {
        "mode": "all_cells_count_only",
        "route": args.route,
        "threshold": threshold,
        "base_divisions": int(args.divisions),
        "fallback_divisions": int(args.fallback_divisions),
        "macro_cells": len(parent_cells),
        "cells_8x8_sufficient": len(accepted_8_cells),
        "cells_requiring_16x16": len(fallback_cells),
        "cells_still_over_threshold_after_16x16": len(exceptions),
        "exceptions_after_16x16": exceptions,
        "max8_distribution": {
            "min": int(np.min(max8)) if max8 else 0,
            "median": percentile(max8, 50),
            "p90": percentile(max8, 90),
            "p95": percentile(max8, 95),
            "p99": percentile(max8, 99),
            "max": int(np.max(max8)) if max8 else 0,
        },
        "max16_fallback_distribution": {
            "min": int(np.min(max16)) if max16 else 0,
            "median": percentile(max16, 50),
            "p90": percentile(max16, 90),
            "p95": percentile(max16, 95),
            "p99": percentile(max16, 99),
            "max": int(np.max(max16)) if max16 else 0,
        },
        "total_projected_subcell_nodes": total_subcell_nodes,
        "estimate_8x8_ms_per_subcell": float(args.estimate_8x8_ms),
        "estimate_16x16_ms_per_subcell": float(args.estimate_16x16_ms),
        "projected_precompute_ms": projected_precompute_ms,
        "projected_precompute_min": projected_precompute_ms / 60000.0,
        "projected_precompute_hours": projected_precompute_ms / 3600000.0,
        "count8_elapsed_ms": counts8["elapsed_ms"],
        "count16_elapsed_ms": counts16["elapsed_ms"],
        "count8_crossing_edges": counts8["crossing_edges"],
        "count16_crossing_edges": counts16["crossing_edges"],
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    write_csv(out / "cell_adaptive_summary.csv", adaptive_rows)
    write_csv(out / "subcell_counts_8x8.csv", counts8["subcell_rows"])
    write_csv(out / "cell_counts_8x8.csv", counts8["per_cell_rows"])
    write_csv(out / "subcell_counts_16x16_fallback.csv", counts16["subcell_rows"])
    write_csv(out / "cell_counts_16x16_fallback.csv", counts16["per_cell_rows"])
    write_csv(out / "exceptions_16x16_over_threshold.csv", exceptions)
    print(json.dumps(summary, indent=2))
    return True


def read_csv_rows(path):
    with Path(path).open("r", newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def run_fallback_spot_check(args, out, graph, macro):
    rows = read_csv_rows(args.adaptive_count_csv)
    fallback_rows = [
        row
        for row in rows
        if str(row.get("requires_16x16", "")).lower() == "true"
    ]
    fallback_rows.sort(key=lambda row: int(row["max_portals_8x8"]), reverse=True)
    selected = fallback_rows[: int(args.spot_check_fallback_cells)]

    all_rows = []
    summaries = []
    for row in selected:
        parent_cell = parse_cell(row["parent_cell"])
        t0 = time.perf_counter()
        bounds, parent_nodes, sub_portals, crossing_edges = subcell_portals_for_parent(
            graph,
            macro,
            parent_cell,
            int(args.fallback_divisions),
        )
        build_ms = (time.perf_counter() - t0) * 1000.0
        count_rows = []
        for sy in range(int(args.fallback_divisions)):
            for sx in range(int(args.fallback_divisions)):
                subcell = (sx, sy)
                count_rows.append(
                    {
                        "parent_cell": str(parent_cell),
                        "subcell": str(subcell),
                        "portal_count": len(sub_portals.get(subcell, [])),
                    }
                )
        count_rows.sort(key=lambda item: int(item["portal_count"]), reverse=True)
        target_subcells = [
            parse_cell(item["subcell"])
            for item in count_rows[: int(args.top_subcells)]
            if int(item["portal_count"]) >= 2
        ]
        precompute_rows = []
        for subcell in target_subcells:
            result = precompute_subcell(
                graph,
                bounds,
                parent_nodes,
                subcell,
                sub_portals.get(subcell, []),
                int(args.fallback_divisions),
                int(args.buffer_subcells),
            )
            result["parent_cell"] = str(parent_cell)
            result["divisions"] = int(args.fallback_divisions)
            result["max_portals_8x8"] = int(row["max_portals_8x8"])
            result["max_portals_16x16_count_only"] = int(row["max_portals_16x16"])
            precompute_rows.append(result)
            all_rows.append(result)
        elapsed = [float(item["elapsed_ms"]) for item in precompute_rows]
        summaries.append(
            {
                "parent_cell": str(parent_cell),
                "max_portals_8x8": int(row["max_portals_8x8"]),
                "max_portals_16x16_count_only": int(row["max_portals_16x16"]),
                "build_ms": build_ms,
                "crossing_edges": crossing_edges,
                "sampled_subcells": len(precompute_rows),
                "precompute_mean_ms": float(np.mean(elapsed)) if elapsed else 0.0,
                "precompute_max_ms": float(np.max(elapsed)) if elapsed else 0.0,
            }
        )

    all_elapsed = [float(item["elapsed_ms"]) for item in all_rows]
    summary = {
        "mode": "fallback_spot_check",
        "route": args.route,
        "adaptive_count_csv": str(args.adaptive_count_csv),
        "selected_parent_cells": len(selected),
        "top_subcells_per_parent": int(args.top_subcells),
        "fallback_divisions": int(args.fallback_divisions),
        "buffer_subcells": int(args.buffer_subcells),
        "sampled_subcells_total": len(all_rows),
        "overall_mean_ms": float(np.mean(all_elapsed)) if all_elapsed else 0.0,
        "overall_median_ms": float(np.median(all_elapsed)) if all_elapsed else 0.0,
        "overall_p90_ms": float(np.percentile(all_elapsed, 90)) if all_elapsed else 0.0,
        "overall_max_ms": float(np.max(all_elapsed)) if all_elapsed else 0.0,
        "cell_summaries": summaries,
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    write_csv(out / "spot_check_subcell_precompute.csv", all_rows)
    write_csv(out / "spot_check_parent_summary.csv", summaries)
    print(json.dumps(summary, indent=2))
    return True


def _stratified_sample_8x8(rows, sample_size, seed):
    candidates = [
        row
        for row in rows
        if str(row.get("requires_16x16", "")).lower() != "true"
    ]
    bands = [
        ("<=20", lambda v: v <= 20),
        ("21-30", lambda v: 21 <= v <= 30),
        ("31-36", lambda v: 31 <= v <= 36),
        ("37-40", lambda v: 37 <= v <= 40),
    ]
    rng = np.random.default_rng(int(seed))
    selected = []
    selected_keys = set()
    for band_name, predicate in bands:
        band_rows = [row for row in candidates if predicate(int(row["max_portals_8x8"]))]
        if not band_rows:
            continue
        quota = max(1, round(int(sample_size) * len(band_rows) / max(len(candidates), 1)))
        quota = min(quota, len(band_rows))
        indices = rng.choice(len(band_rows), size=quota, replace=False)
        for idx in np.atleast_1d(indices):
            row = dict(band_rows[int(idx)])
            row["sample_band"] = band_name
            key = row["parent_cell"]
            if key not in selected_keys:
                selected.append(row)
                selected_keys.add(key)
    if len(selected) < int(sample_size):
        remaining = [row for row in candidates if row["parent_cell"] not in selected_keys]
        remaining.sort(key=lambda row: int(row["max_portals_8x8"]), reverse=True)
        for row in remaining[: int(sample_size) - len(selected)]:
            row = dict(row)
            row["sample_band"] = "fill"
            selected.append(row)
            selected_keys.add(row["parent_cell"])
    return selected[: int(sample_size)]


def run_8x8_spot_check(args, out, graph, macro):
    rows = read_csv_rows(args.adaptive_count_csv)
    selected = _stratified_sample_8x8(rows, int(args.spot_check_8x8_cells), int(args.random_seed))
    all_rows = []
    parent_summaries = []
    for row in selected:
        parent_cell = parse_cell(row["parent_cell"])
        t0 = time.perf_counter()
        bounds, parent_nodes, sub_portals, crossing_edges = subcell_portals_for_parent(
            graph,
            macro,
            parent_cell,
            int(args.divisions),
        )
        build_ms = (time.perf_counter() - t0) * 1000.0
        precompute_rows = []
        for sy in range(int(args.divisions)):
            for sx in range(int(args.divisions)):
                subcell = (sx, sy)
                result = precompute_subcell(
                    graph,
                    bounds,
                    parent_nodes,
                    subcell,
                    sub_portals.get(subcell, []),
                    int(args.divisions),
                    int(args.buffer_subcells),
                )
                result["parent_cell"] = str(parent_cell)
                result["divisions"] = int(args.divisions)
                result["max_portals_8x8"] = int(row["max_portals_8x8"])
                result["sample_band"] = row.get("sample_band", "")
                precompute_rows.append(result)
                all_rows.append(result)
        elapsed = [float(item["elapsed_ms"]) for item in precompute_rows]
        parent_summaries.append(
            {
                "parent_cell": str(parent_cell),
                "sample_band": row.get("sample_band", ""),
                "max_portals_8x8": int(row["max_portals_8x8"]),
                "build_ms": build_ms,
                "crossing_edges": crossing_edges,
                "sampled_subcells": len(precompute_rows),
                "precompute_mean_ms": float(np.mean(elapsed)) if elapsed else 0.0,
                "precompute_median_ms": float(np.median(elapsed)) if elapsed else 0.0,
                "precompute_p95_ms": float(np.percentile(elapsed, 95)) if elapsed else 0.0,
                "precompute_max_ms": float(np.max(elapsed)) if elapsed else 0.0,
            }
        )

    all_elapsed = [float(item["elapsed_ms"]) for item in all_rows]
    previous_8x8_estimate = float(args.estimate_8x8_ms)
    fallback_16x16_estimate = float(args.estimate_16x16_ms)
    eight_subcells = int(args.project_8x8_cells) * int(args.divisions) * int(args.divisions)
    fallback_subcells = int(args.project_16x16_cells) * int(args.fallback_divisions) * int(args.fallback_divisions)
    mean_projection_ms = (float(np.mean(all_elapsed)) if all_elapsed else 0.0) * eight_subcells + fallback_16x16_estimate * fallback_subcells
    p95_projection_ms = (float(np.percentile(all_elapsed, 95)) if all_elapsed else 0.0) * eight_subcells + fallback_16x16_estimate * fallback_subcells
    old_projection_ms = previous_8x8_estimate * eight_subcells + fallback_16x16_estimate * fallback_subcells
    summary = {
        "mode": "8x8_spot_check",
        "route": args.route,
        "adaptive_count_csv": str(args.adaptive_count_csv),
        "selected_parent_cells": len(selected),
        "sampled_subcells_total": len(all_rows),
        "divisions": int(args.divisions),
        "buffer_subcells": int(args.buffer_subcells),
        "overall_mean_ms": float(np.mean(all_elapsed)) if all_elapsed else 0.0,
        "overall_median_ms": float(np.median(all_elapsed)) if all_elapsed else 0.0,
        "overall_p90_ms": float(np.percentile(all_elapsed, 90)) if all_elapsed else 0.0,
        "overall_p95_ms": float(np.percentile(all_elapsed, 95)) if all_elapsed else 0.0,
        "overall_p99_ms": float(np.percentile(all_elapsed, 99)) if all_elapsed else 0.0,
        "overall_max_ms": float(np.max(all_elapsed)) if all_elapsed else 0.0,
        "previous_8x8_estimate_ms": previous_8x8_estimate,
        "projection_inputs": {
            "project_8x8_cells": int(args.project_8x8_cells),
            "project_16x16_cells": int(args.project_16x16_cells),
            "fallback_16x16_estimate_ms": fallback_16x16_estimate,
        },
        "old_projection_ms": old_projection_ms,
        "old_projection_min": old_projection_ms / 60000.0,
        "mean_based_projection_ms": mean_projection_ms,
        "mean_based_projection_min": mean_projection_ms / 60000.0,
        "p95_based_projection_ms": p95_projection_ms,
        "p95_based_projection_min": p95_projection_ms / 60000.0,
        "mean_projection_change_percent": 0.0 if old_projection_ms == 0 else (mean_projection_ms - old_projection_ms) / old_projection_ms * 100.0,
        "p95_projection_change_percent": 0.0 if old_projection_ms == 0 else (p95_projection_ms - old_projection_ms) / old_projection_ms * 100.0,
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    write_csv(out / "spot_check_subcell_precompute.csv", all_rows)
    write_csv(out / "spot_check_parent_summary.csv", parent_summaries)
    print(json.dumps(summary, indent=2))
    return True


def precompute_subcell(graph, bounds, parent_nodes, subcell, portals, divisions, buffer_subcells):
    allowed = {
        node
        for node in parent_nodes
        if node_in_subcell(graph.coords[node], bounds, subcell, divisions, buffer_subcells=buffer_subcells)
    }
    t0 = time.perf_counter()
    intra_edges = 0
    max_settled = 0
    reachable_pairs = 0
    for idx, source in enumerate(portals):
        targets = portals[idx + 1 :]
        found, settled = dijkstra_between_portals(graph, source, targets, allowed)
        intra_edges += len(targets)
        reachable_pairs += len(found)
        max_settled = max(max_settled, settled)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "subcell": str(subcell),
        "portal_count": len(portals),
        "allowed_nodes": len(allowed),
        "pair_count": intra_edges,
        "reachable_pairs": reachable_pairs,
        "elapsed_ms": elapsed_ms,
        "max_settled_nodes": max_settled,
    }


def parse_args():
    parser = argparse.ArgumentParser(description="Sub-cell portal feasibility benchmark.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/subcell_portal_feasibility")
    parser.add_argument("--route", choices=sorted(ROUTES), default="516km")
    parser.add_argument("--cell", default=None, help="Parent macro cell like '(28,30)'. Defaults to max original portal cell.")
    parser.add_argument("--divisions", type=int, default=8)
    parser.add_argument("--fallback-divisions", type=int, default=16)
    parser.add_argument("--buffer-subcells", type=int, default=1)
    parser.add_argument("--top-subcells", type=int, default=5)
    parser.add_argument("--all-cells-count-only", action="store_true")
    parser.add_argument("--spot-check-fallback-cells", type=int, default=0)
    parser.add_argument("--spot-check-8x8-cells", type=int, default=0)
    parser.add_argument(
        "--adaptive-count-csv",
        default="planning/benchmark_outputs/subcell_adaptive_count_516km/cell_adaptive_summary.csv",
    )
    parser.add_argument("--random-seed", type=int, default=42)
    parser.add_argument("--project-8x8-cells", type=int, default=663)
    parser.add_argument("--project-16x16-cells", type=int, default=34)
    parser.add_argument("--threshold", type=int, default=40)
    parser.add_argument("--estimate-8x8-ms", type=float, default=79.5924)
    parser.add_argument("--estimate-16x16-ms", type=float, default=24.1522)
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
    start = metric_coord(terrain, start_lon, start_lat)
    goal = metric_coord(terrain, goal_lon, goal_lat)

    loaded = load_corridor_graph(store, terrain, start, goal, config)
    graph = loaded["graph"]
    coords = loaded["nodes"]
    macro, _start_cell, _goal_cell, _macro_path, _allowed_ids, _corridor_cells = build_macro_context(
        config, graph, coords, terrain, start, goal, int(args.radius)
    )
    original_portals, _original_crossing_edges = portal_sets(graph, macro["node_to_cell"])
    if args.all_cells_count_only:
        run_all_cells_count_only(args, out, graph, macro)
        return
    if int(args.spot_check_fallback_cells) > 0:
        run_fallback_spot_check(args, out, graph, macro)
        return
    if int(args.spot_check_8x8_cells) > 0:
        run_8x8_spot_check(args, out, graph, macro)
        return

    parent_cell = parse_cell(args.cell)
    if parent_cell is None:
        parent_cell = max(original_portals, key=lambda cell: len(original_portals[cell]))

    t0 = time.perf_counter()
    bounds, parent_nodes, sub_portals, crossing_edges = subcell_portals_for_parent(
        graph,
        macro,
        parent_cell,
        int(args.divisions),
    )
    build_ms = (time.perf_counter() - t0) * 1000.0

    count_rows = []
    for sy in range(int(args.divisions)):
        for sx in range(int(args.divisions)):
            cell = (sx, sy)
            count_rows.append(
                {
                    "subcell": str(cell),
                    "portal_count": len(sub_portals.get(cell, [])),
                }
            )
    sorted_counts = sorted(count_rows, key=lambda row: int(row["portal_count"]), reverse=True)
    target_subcells = [parse_cell(row["subcell"]) for row in sorted_counts[: int(args.top_subcells)] if int(row["portal_count"]) >= 2]

    precompute_rows = []
    for subcell in target_subcells:
        precompute_rows.append(
            precompute_subcell(
                graph,
                bounds,
                parent_nodes,
                subcell,
                sub_portals.get(subcell, []),
                int(args.divisions),
                int(args.buffer_subcells),
            )
        )

    counts = [int(row["portal_count"]) for row in count_rows]
    summary = {
        "route": args.route,
        "parent_cell": str(parent_cell),
        "divisions": int(args.divisions),
        "buffer_subcells": int(args.buffer_subcells),
        "parent_nodes": len(parent_nodes),
        "original_parent_portals": len(original_portals.get(parent_cell, [])),
        "subcell_crossing_edges": crossing_edges,
        "subcell_count": len(count_rows),
        "nonempty_subcells": sum(count > 0 for count in counts),
        "mean_portals": float(np.mean([count for count in counts if count > 0])) if any(counts) else 0.0,
        "median_portals": float(np.median([count for count in counts if count > 0])) if any(counts) else 0.0,
        "max_portals": int(np.max(counts)) if counts else 0,
        "subcell_build_ms": build_ms,
        "precompute_rows": precompute_rows,
        "success_portal_count_under_40": int(np.max(counts)) < 40 if counts else True,
    }
    measured = [float(row["elapsed_ms"]) for row in precompute_rows]
    if measured:
        summary["precompute_mean_ms"] = float(np.mean(measured))
        summary["precompute_max_ms"] = float(np.max(measured))

    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    write_csv(out / "subcell_portal_counts.csv", count_rows)
    write_csv(out / "subcell_precompute_samples.csv", precompute_rows)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
