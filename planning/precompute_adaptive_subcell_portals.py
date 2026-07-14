from __future__ import annotations

import argparse
import csv
import json
import sqlite3
import time
from collections import defaultdict
from contextlib import closing
from pathlib import Path

from benchmark_subcell_portal_feasibility import (
    ROUTES,
    _cell_bounds,
    build_macro_context,
    configure,
    dijkstra_between_portals,
    metric_coord,
    node_in_subcell,
    parse_cell,
    subcell_portals_for_parent,
    subcell_of_point,
    write_csv,
)
from global_corridor_loader import load_corridor_graph
from global_terrain import GlobalTerrainMosaic


def init_checkpoint(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS subcell_precompute (
                route TEXT NOT NULL,
                parent_cell TEXT NOT NULL,
                subcell TEXT NOT NULL,
                divisions INTEGER NOT NULL,
                status TEXT NOT NULL,
                portal_count INTEGER NOT NULL,
                allowed_nodes INTEGER NOT NULL,
                pair_count INTEGER NOT NULL,
                reachable_pairs INTEGER NOT NULL,
                elapsed_ms REAL NOT NULL,
                max_settled_nodes INTEGER NOT NULL,
                updated_at REAL NOT NULL,
                result_json TEXT NOT NULL,
                PRIMARY KEY (route, parent_cell, subcell, divisions)
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS run_metadata (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS subcell_portal_edges (
                route TEXT NOT NULL,
                parent_cell TEXT NOT NULL,
                subcell TEXT NOT NULL,
                divisions INTEGER NOT NULL,
                source INTEGER NOT NULL,
                target INTEGER NOT NULL,
                cost REAL NOT NULL,
                PRIMARY KEY (route, parent_cell, subcell, divisions, source, target)
            )
            """
        )
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_subcell_portal_edges_route_source
            ON subcell_portal_edges(route, source)
            """
        )
        conn.commit()


def is_done(conn, route, parent_cell, subcell, divisions):
    row = conn.execute(
        """
        SELECT status
        FROM subcell_precompute
        WHERE route = ? AND parent_cell = ? AND subcell = ? AND divisions = ?
        """,
        (route, str(parent_cell), str(subcell), int(divisions)),
    ).fetchone()
    return row is not None and row[0] == "done"


def precompute_subcell_edges(graph, bounds, parent_nodes, subcell, portals, divisions, buffer_subcells):
    allowed = {
        node
        for node in parent_nodes
        if node_in_subcell(graph.coords[node], bounds, subcell, divisions, buffer_subcells=buffer_subcells)
    }
    portals = [int(v) for v in portals]
    t0 = time.perf_counter()
    edges = []
    pair_count = 0
    max_settled = 0
    for idx, source in enumerate(portals):
        targets = portals[idx + 1 :]
        found, settled = dijkstra_between_portals(graph, source, targets, allowed)
        pair_count += len(targets)
        max_settled = max(max_settled, settled)
        for target, cost in found.items():
            edges.append((int(source), int(target), float(cost)))
            edges.append((int(target), int(source), float(cost)))
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "result": {
            "subcell": str(subcell),
            "portal_count": len(portals),
            "allowed_nodes": len(allowed),
            "pair_count": pair_count,
            "reachable_pairs": len(edges) // 2,
            "directed_edge_count": len(edges),
            "elapsed_ms": elapsed_ms,
            "max_settled_nodes": max_settled,
        },
        "edges": edges,
    }


def write_done(conn, route, parent_cell, subcell, divisions, result, edges):
    payload = dict(result)
    payload["parent_cell"] = str(parent_cell)
    payload["subcell"] = str(subcell)
    payload["divisions"] = int(divisions)
    payload["directed_edge_count"] = len(edges)
    conn.execute(
        """
        DELETE FROM subcell_portal_edges
        WHERE route = ? AND parent_cell = ? AND subcell = ? AND divisions = ?
        """,
        (route, str(parent_cell), str(subcell), int(divisions)),
    )
    conn.executemany(
        """
        INSERT INTO subcell_portal_edges (
            route, parent_cell, subcell, divisions, source, target, cost
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        [
            (route, str(parent_cell), str(subcell), int(divisions), source, target, cost)
            for source, target, cost in edges
        ],
    )
    conn.execute(
        """
        INSERT INTO subcell_precompute (
            route, parent_cell, subcell, divisions, status, portal_count,
            allowed_nodes, pair_count, reachable_pairs, elapsed_ms,
            max_settled_nodes, updated_at, result_json
        )
        VALUES (?, ?, ?, ?, 'done', ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(route, parent_cell, subcell, divisions) DO UPDATE SET
            status = excluded.status,
            portal_count = excluded.portal_count,
            allowed_nodes = excluded.allowed_nodes,
            pair_count = excluded.pair_count,
            reachable_pairs = excluded.reachable_pairs,
            elapsed_ms = excluded.elapsed_ms,
            max_settled_nodes = excluded.max_settled_nodes,
            updated_at = excluded.updated_at,
            result_json = excluded.result_json
        """,
        (
            route,
            str(parent_cell),
            str(subcell),
            int(divisions),
            int(result["portal_count"]),
            int(result["allowed_nodes"]),
            int(result["pair_count"]),
            int(result["reachable_pairs"]),
            float(result["elapsed_ms"]),
            int(result["max_settled_nodes"]),
            time.time(),
            json.dumps(payload, separators=(",", ":")),
        ),
    )
    conn.commit()


def read_plan(path):
    with Path(path).open("r", newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    plan = []
    for row in rows:
        parent_cell = parse_cell(row["parent_cell"])
        divisions = int(row["use_divisions"])
        plan.append((parent_cell, divisions))
    return plan


def filter_plan(plan, only_parent_cells):
    if not only_parent_cells:
        return plan
    wanted = {parse_cell(item) for item in str(only_parent_cells).split(";") if item.strip()}
    return [(cell, divisions) for cell, divisions in plan if cell in wanted]


def planned_subcells(divisions):
    for sy in range(int(divisions)):
        for sx in range(int(divisions)):
            yield sx, sy


def build_adaptive_subcell_portals(graph, macro, plan):
    t0 = time.perf_counter()
    divisions_by_cell = {cell: int(divisions) for cell, divisions in plan}
    parent_cells = set(divisions_by_cell)
    bounds_by_cell = {cell: _cell_bounds(cell, macro) for cell in parent_cells}
    parent_nodes_by_cell = {
        cell: {int(v) for v in macro["nodes_by_cell"].get(cell, [])}
        for cell in parent_cells
    }
    node_to_cell = macro["node_to_cell"]
    node_subcell_cache = {}
    sub_portals = defaultdict(set)
    crossing_edges = 0

    def get_subcell(node, parent_cell):
        key = (int(node), parent_cell)
        cached = node_subcell_cache.get(key)
        if cached is not None:
            return cached
        subcell = subcell_of_point(
            graph.coords[int(node)],
            bounds_by_cell[parent_cell],
            divisions_by_cell[parent_cell],
        )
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
            sub_portals[(cu, su)].add(u)
            sub_portals[(cv, sv)].add(v)
            crossing_edges += 1
            continue
        added = False
        if cu in parent_cells:
            sub_portals[(cu, get_subcell(u, cu))].add(u)
            added = True
        if cv in parent_cells:
            sub_portals[(cv, get_subcell(v, cv))].add(v)
            added = True
        if added:
            crossing_edges += 1

    by_parent = {}
    for parent_cell in parent_cells:
        portals = {}
        divisions = divisions_by_cell[parent_cell]
        for subcell in planned_subcells(divisions):
            portals[subcell] = sorted(sub_portals.get((parent_cell, subcell), set()))
        by_parent[parent_cell] = {
            "bounds": bounds_by_cell[parent_cell],
            "parent_nodes": parent_nodes_by_cell[parent_cell],
            "sub_portals": portals,
            "divisions": divisions,
        }
    return {
        "by_parent": by_parent,
        "crossing_edges": crossing_edges,
        "elapsed_ms": (time.perf_counter() - t0) * 1000.0,
    }


def summarize_checkpoint(path, route):
    with closing(sqlite3.connect(path)) as conn:
        row = conn.execute(
            """
            SELECT COUNT(*), COALESCE(SUM(elapsed_ms), 0.0), COALESCE(MAX(elapsed_ms), 0.0)
            FROM subcell_precompute
            WHERE route = ? AND status = 'done'
            """,
            (route,),
        ).fetchone()
    return {
        "done_subcells": int(row[0]),
        "sum_elapsed_ms": float(row[1]),
        "max_elapsed_ms": float(row[2]),
    }


def parse_args():
    parser = argparse.ArgumentParser(description="Checkpointed adaptive sub-cell portal precompute.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--route", choices=sorted(ROUTES), default="516km")
    parser.add_argument("--adaptive-plan-csv", default="planning/benchmark_outputs/subcell_adaptive_count_516km/cell_adaptive_summary.csv")
    parser.add_argument("--checkpoint-db", default="planning/benchmark_outputs/adaptive_subcell_precompute_516km/checkpoint.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/adaptive_subcell_precompute_516km")
    parser.add_argument("--buffer-subcells", type=int, default=1)
    parser.add_argument("--tile-cache-size", type=int, default=30)
    parser.add_argument("--clearance-margin", type=float, default=25.0)
    parser.add_argument("--radius", type=int, default=1)
    parser.add_argument("--limit-subcells", type=int, default=0, help="Debug/smoke limit; 0 means no limit.")
    parser.add_argument("--only-parent-cells", default="", help="Optional semicolon-separated parent cells, e.g. '(29,35);(47,30)'.")
    parser.add_argument("--dry-run", action="store_true", help="Build plan and report pending count without Dijkstra.")
    return parser.parse_args()


def main():
    args = parse_args()
    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)
    init_checkpoint(args.checkpoint_db)

    plan = filter_plan(read_plan(args.adaptive_plan_csv), args.only_parent_cells)
    planned_count = sum(divisions * divisions for _cell, divisions in plan)
    checkpoint_summary = summarize_checkpoint(args.checkpoint_db, args.route)
    if args.dry_run:
        summary = {
            "mode": "dry_run",
            "route": args.route,
            "planned_parent_cells": len(plan),
            "planned_subcells": planned_count,
            **checkpoint_summary,
            "pending_subcells": planned_count - checkpoint_summary["done_subcells"],
        }
        (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
        print(json.dumps(summary, indent=2))
        return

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
    portal_index = build_adaptive_subcell_portals(graph, macro, plan)
    print(
        json.dumps(
            {
                "event": "adaptive_subcell_portals_built",
                "parent_cells": len(plan),
                "crossing_edges": portal_index["crossing_edges"],
                "elapsed_ms": portal_index["elapsed_ms"],
            }
        )
    )

    done_this_run = []
    processed = 0
    with closing(sqlite3.connect(args.checkpoint_db)) as conn:
        for parent_cell, divisions in plan:
            parent_data = portal_index["by_parent"][parent_cell]
            bounds = parent_data["bounds"]
            parent_nodes = parent_data["parent_nodes"]
            sub_portals = parent_data["sub_portals"]
            for subcell in planned_subcells(divisions):
                if is_done(conn, args.route, parent_cell, subcell, divisions):
                    continue
                portals = sub_portals.get(subcell, [])
                precomputed = precompute_subcell_edges(
                    graph,
                    bounds,
                    parent_nodes,
                    subcell,
                    portals,
                    divisions,
                    int(args.buffer_subcells),
                )
                result = precomputed["result"]
                write_done(conn, args.route, parent_cell, subcell, divisions, result, precomputed["edges"])
                done_this_run.append(
                    {
                        "parent_cell": str(parent_cell),
                        "subcell": str(subcell),
                        "divisions": divisions,
                        **result,
                    }
                )
                processed += 1
                if args.limit_subcells and processed >= int(args.limit_subcells):
                    break
            if args.limit_subcells and processed >= int(args.limit_subcells):
                break

    checkpoint_summary = summarize_checkpoint(args.checkpoint_db, args.route)
    summary = {
        "mode": "precompute",
        "route": args.route,
        "planned_parent_cells": len(plan),
        "planned_subcells": planned_count,
        "done_this_run": len(done_this_run),
        **checkpoint_summary,
        "pending_subcells": planned_count - checkpoint_summary["done_subcells"],
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    write_csv(out / "last_run_done_subcells.csv", done_this_run)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
