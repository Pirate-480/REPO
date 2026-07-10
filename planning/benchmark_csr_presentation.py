from __future__ import annotations

import argparse
import csv
import json
import math
import random
import sqlite3
import statistics
import time
from contextlib import closing
from dataclasses import replace
from pathlib import Path

import numpy as np
from pyproj import Transformer
from scipy.spatial import KDTree

import pipeline_config
from global_array_graph import ArrayGraph
import global_corridor_loader
from global_corridor_loader import load_corridor_graph, unpack_csr


TARGETS = {
    "cold_load_ms": 1000.0,
    "warm_load_ms": 50.0,
    "astar_ms": 5.0,
}


class LightTerrain:
    def __init__(self, dst_crs: str):
        self.dst_crs = dst_crs


def pct(values, q):
    if not values:
        return None
    ordered = sorted(float(v) for v in values)
    idx = min(len(ordered) - 1, max(0, int(math.ceil(q * len(ordered))) - 1))
    return ordered[idx]


def fmt_ms(value):
    if value is None or not math.isfinite(float(value)):
        return "n/a"
    return f"{float(value):.2f} ms"


def fmt_int(value):
    if value is None:
        return "n/a"
    return f"{int(value):,}".replace(",", ".")


def find_store(explicit):
    if explicit:
        path = Path(explicit)
        return path if path.exists() else None
    candidates = []
    for root in (Path.cwd(), Path.cwd() / "planning", Path.cwd().parent / "globalPlanning"):
        if root.exists():
            candidates.extend(root.glob("*.sqlite"))
    preferred = [p for p in candidates if "turkey" in p.name.lower()]
    preferred.extend(p for p in candidates if "validated" in p.name.lower() and p not in preferred)
    preferred.extend(p for p in candidates if p not in preferred)
    return preferred[0] if preferred else None


def table_exists(conn, table):
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
        (table,),
    ).fetchone()
    return row is not None


def safe_count(conn, table, where=""):
    if not table_exists(conn, table):
        return None
    sql = f"SELECT COUNT(*) FROM {table} {where}"
    return int(conn.execute(sql).fetchone()[0])


def load_tiles(conn):
    if not table_exists(conn, "raster_tiles"):
        return []
    rows = conn.execute(
        """
        SELECT tile_id, west, south, east, north, node_count, edge_count, status
        FROM raster_tiles
        ORDER BY tile_id
        """
    ).fetchall()
    return [
        {
            "tile_id": str(row[0]),
            "west": float(row[1]),
            "south": float(row[2]),
            "east": float(row[3]),
            "north": float(row[4]),
            "node_count": int(row[5] or 0),
            "edge_count": int(row[6] or 0),
            "status": str(row[7]),
        }
        for row in rows
    ]


def aeqd_for_tiles(tiles):
    west = min(tile["west"] for tile in tiles)
    south = min(tile["south"] for tile in tiles)
    east = max(tile["east"] for tile in tiles)
    north = max(tile["north"] for tile in tiles)
    lat_0 = (south + north) / 2.0
    lon_0 = (west + east) / 2.0
    return f"+proj=aeqd +lat_0={lat_0} +lon_0={lon_0} +datum=WGS84 +units=m +no_defs"


def center(tile):
    return ((tile["west"] + tile["east"]) / 2.0, (tile["south"] + tile["north"]) / 2.0)


def tiles_touch(a, b, eps=1e-6):
    horizontal_touch = (
        abs(a["east"] - b["west"]) <= eps or abs(b["east"] - a["west"]) <= eps
    ) and a["south"] < b["north"] - eps and a["north"] > b["south"] + eps
    vertical_touch = (
        abs(a["north"] - b["south"]) <= eps or abs(b["north"] - a["south"]) <= eps
    ) and a["west"] < b["east"] - eps and a["east"] > b["west"] + eps
    overlap_touch = (
        a["west"] < b["east"] - eps
        and a["east"] > b["west"] + eps
        and a["south"] < b["north"] - eps
        and a["north"] > b["south"] + eps
    )
    return horizontal_touch or vertical_touch or overlap_touch


def inspect_store(conn, store, exact_row_counts=False):
    tiles = load_tiles(conn)
    page_size = int(conn.execute("PRAGMA page_size").fetchone()[0])
    page_count = int(conn.execute("PRAGMA page_count").fetchone()[0])
    built_tiles = [tile for tile in tiles if tile["status"] == "built" and tile["node_count"] > 0]
    blob_count = safe_count(conn, "tile_graphs")
    blob_bytes = None
    if table_exists(conn, "tile_graphs"):
        blob_bytes = conn.execute("SELECT COALESCE(SUM(LENGTH(tile_graph)), 0) FROM tile_graphs").fetchone()[0]
    node_rows = sum(tile["node_count"] for tile in built_tiles)
    edge_rows = sum(tile["edge_count"] for tile in built_tiles)
    row_count_source = "raster_tiles metadata"
    if exact_row_counts:
        exact_nodes = safe_count(conn, "nodes")
        exact_edges = safe_count(conn, "edges")
        node_rows = exact_nodes if exact_nodes is not None else node_rows
        edge_rows = exact_edges if exact_edges is not None else edge_rows
        row_count_source = "COUNT(*)"

    return {
        "store": str(Path(store).resolve()),
        "file_size_bytes": Path(store).stat().st_size,
        "sqlite_pages_bytes": page_size * page_count,
        "tile_count": len(tiles),
        "built_tile_count": len(built_tiles),
        "node_rows": node_rows,
        "edge_rows": edge_rows,
        "row_count_source": row_count_source,
        "tile_graph_rows": blob_count,
        "tile_graph_bytes": None if blob_bytes is None else int(blob_bytes),
        "tile_adjacency_rows": safe_count(conn, "tile_adjacency"),
        "has_csr_blobs": bool(blob_count),
        "tiles": tiles,
    }


def sample_tile_blobs(conn, sample_limit, rng):
    if not table_exists(conn, "tile_graphs"):
        return [], {"status": "skipped", "reason": "tile_graphs table missing"}
    rows = conn.execute("SELECT tile_id FROM tile_graphs ORDER BY tile_id").fetchall()
    tile_ids = [str(row[0]) for row in rows]
    if not tile_ids:
        return [], {"status": "skipped", "reason": "tile_graphs table empty"}
    selected = tile_ids if sample_limit <= 0 else rng.sample(tile_ids, min(sample_limit, len(tile_ids)))
    results = []
    for tile_id in selected:
        blob = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (tile_id,)).fetchone()[0]
        t0 = time.perf_counter()
        node_ids, coords, lons, lats, offsets, targets, weights, border_u, border_v, border_w = unpack_csr(blob)
        decode_ms = (time.perf_counter() - t0) * 1000.0
        valid_offsets = len(offsets) == len(node_ids) + 1 and int(offsets[0]) == 0 and int(offsets[-1]) == len(targets)
        results.append(
            {
                "tile_id": tile_id,
                "blob_bytes": len(blob),
                "nodes": int(len(node_ids)),
                "csr_directed_edges": int(len(targets)),
                "border_edges": int(len(border_u)),
                "decode_ms": decode_ms,
                "valid_offsets": bool(valid_offsets),
                "node_id_min": int(node_ids.min()) if len(node_ids) else None,
                "node_id_max": int(node_ids.max()) if len(node_ids) else None,
                "node_ids_sorted": bool(np.all(node_ids[:-1] <= node_ids[1:])) if len(node_ids) > 1 else True,
                "finite_coords": bool(np.isfinite(coords).all()),
                "finite_weights": bool(np.isfinite(weights).all()),
            }
        )
    summary = {
        "status": "ok",
        "sampled_tiles": len(results),
        "median_decode_ms": statistics.median(row["decode_ms"] for row in results),
        "total_sample_nodes": sum(row["nodes"] for row in results),
        "total_sample_directed_edges": sum(row["csr_directed_edges"] for row in results),
        "invalid_offset_tiles": [row["tile_id"] for row in results if not row["valid_offsets"]],
        "unsorted_node_id_tiles": [row["tile_id"] for row in results if not row["node_ids_sorted"]],
        "nonfinite_tiles": [
            row["tile_id"] for row in results if not row["finite_coords"] or not row["finite_weights"]
        ],
    }
    return results, summary


def validate_id_ranges(conn, sample_limit, rng):
    if not table_exists(conn, "tile_graphs"):
        return {"status": "skipped", "reason": "tile_graphs table missing"}
    tile_ids = [str(row[0]) for row in conn.execute("SELECT tile_id FROM tile_graphs ORDER BY tile_id").fetchall()]
    selected = tile_ids if sample_limit <= 0 else rng.sample(tile_ids, min(sample_limit, len(tile_ids)))
    ranges = []
    for tile_id in selected:
        blob = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (tile_id,)).fetchone()[0]
        node_ids = unpack_csr(blob)[0]
        if len(node_ids):
            ranges.append((int(node_ids.min()), int(node_ids.max()), tile_id, int(len(node_ids))))
    overlaps = []
    for i, left in enumerate(ranges):
        for right in ranges[i + 1 :]:
            if max(left[0], right[0]) <= min(left[1], right[1]):
                overlaps.append({"a": left[2], "b": right[2], "range_a": left[:2], "range_b": right[:2]})
                if len(overlaps) >= 20:
                    break
        if len(overlaps) >= 20:
            break
    return {
        "status": "ok",
        "sampled_tiles": len(ranges),
        "overlap_count_capped": len(overlaps),
        "overlaps": overlaps,
        "assumption_passed": len(overlaps) == 0,
    }


def benchmark_boundary_pairs(conn, tiles, pair_limit, max_stitch_m, rng):
    if not table_exists(conn, "tile_graphs"):
        return {"status": "skipped", "reason": "tile_graphs table missing"}, []
    tile_by_id = {tile["tile_id"]: tile for tile in tiles}
    blob_ids = {
        str(row[0])
        for row in conn.execute("SELECT tile_id FROM tile_graphs ORDER BY tile_id").fetchall()
    }
    adjacent = []
    built = [tile for tile in tiles if tile["tile_id"] in blob_ids and tile["status"] == "built"]
    for i, a in enumerate(built):
        for b in built[i + 1 :]:
            if tiles_touch(a, b):
                adjacent.append((a["tile_id"], b["tile_id"]))
    if pair_limit > 0 and len(adjacent) > pair_limit:
        adjacent = rng.sample(adjacent, pair_limit)
    rows = []
    for tile_a, tile_b in adjacent:
        blob_a = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (tile_a,)).fetchone()[0]
        blob_b = conn.execute("SELECT tile_graph FROM tile_graphs WHERE tile_id = ?", (tile_b,)).fetchone()[0]
        unpack_a = unpack_csr(blob_a)
        unpack_b = unpack_csr(blob_b)
        coords_a, lons_a, lats_a = unpack_a[1], unpack_a[2], unpack_a[3]
        coords_b, lons_b, lats_b = unpack_b[1], unpack_b[2], unpack_b[3]
        bounds_a = tile_by_id[tile_a]
        bounds_b = tile_by_id[tile_b]
        margin = 0.03
        idx_a = np.where(
            (lons_a < bounds_a["west"] + margin)
            | (lons_a > bounds_a["east"] - margin)
            | (lats_a < bounds_a["south"] + margin)
            | (lats_a > bounds_a["north"] - margin)
        )[0]
        idx_b = np.where(
            (lons_b < bounds_b["west"] + margin)
            | (lons_b > bounds_b["east"] - margin)
            | (lats_b < bounds_b["south"] + margin)
            | (lats_b > bounds_b["north"] - margin)
        )[0]
        if len(idx_a) == 0 or len(idx_b) == 0:
            rows.append({"tile_a": tile_a, "tile_b": tile_b, "matches": 0, "max_match_m": None, "bad_matches": 0})
            continue
        tree_a = KDTree(coords_a[idx_a])
        tree_b = KDTree(coords_b[idx_b])
        t0 = time.perf_counter()
        pairs = tree_a.query_ball_tree(tree_b, r=max_stitch_m)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        distances = []
        for a_local, neighbors in enumerate(pairs):
            for b_local in neighbors:
                distances.append(float(np.linalg.norm(coords_a[idx_a[a_local]] - coords_b[idx_b[b_local]])))
        rows.append(
            {
                "tile_a": tile_a,
                "tile_b": tile_b,
                "border_nodes_a": int(len(idx_a)),
                "border_nodes_b": int(len(idx_b)),
                "matches": int(len(distances)),
                "query_ms": elapsed_ms,
                "median_match_m": None if not distances else statistics.median(distances),
                "p95_match_m": pct(distances, 0.95),
                "max_match_m": None if not distances else max(distances),
                "bad_matches": sum(1 for d in distances if d > max_stitch_m),
            }
        )
    summary = {
        "status": "ok",
        "sampled_pairs": len(rows),
        "pairs_with_matches": sum(1 for row in rows if row.get("matches", 0) > 0),
        "total_matches": sum(row.get("matches", 0) for row in rows),
        "max_match_m": max((row["max_match_m"] for row in rows if row.get("max_match_m") is not None), default=None),
        "median_query_ms": statistics.median([row["query_ms"] for row in rows]) if rows else None,
    }
    return summary, rows


def reset_corridor_cache():
    global_corridor_loader.LOADED_TILES_CACHE.clear()
    global_corridor_loader.COMBINED_GRAPH_CACHE = None


def benchmark_corridors(store, tiles, args, rng):
    if not tiles:
        return {"status": "skipped", "reason": "no tiles"}, []
    dst_crs = aeqd_for_tiles(tiles)
    terrain = LightTerrain(dst_crs)
    to_metric = Transformer.from_crs("EPSG:4326", dst_crs, always_xy=True)
    built = [tile for tile in tiles if tile["status"] == "built" and tile["node_count"] > 0]
    if len(built) < 2:
        return {"status": "skipped", "reason": "not enough built tiles"}, []
    config = replace(
        pipeline_config.CONFIG,
        global_corridor_tile_radius=int(args.corridor_radius),
        tile_roadmap_cache_size=int(args.tile_cache_size),
    )
    rows = []
    for idx in range(int(args.corridors)):
        a, b = rng.sample(built, 2)
        start_lon, start_lat = center(a)
        goal_lon, goal_lat = center(b)
        sx, sy = to_metric.transform(start_lon, start_lat)
        gx, gy = to_metric.transform(goal_lon, goal_lat)
        start = [float(sx), float(sy), float(args.altitude_m)]
        goal = [float(gx), float(gy), float(args.altitude_m)]

        reset_corridor_cache()
        cold_t0 = time.perf_counter()
        try:
            cold = load_corridor_graph(store, terrain, start, goal, config)
            cold_ms = (time.perf_counter() - cold_t0) * 1000.0
            warm_t0 = time.perf_counter()
            warm = load_corridor_graph(store, terrain, start, goal, config)
            warm_ms = (time.perf_counter() - warm_t0) * 1000.0
            status = "ok"
            error = ""
            graph = warm["graph"]
            selected_tile_ids = warm["selected_tile_ids"]
            node_count = graph.number_of_nodes()
            edge_count = graph.number_of_edges()
        except Exception as exc:
            cold_ms = (time.perf_counter() - cold_t0) * 1000.0
            warm_ms = None
            status = "failed"
            error = repr(exc)
            graph = None
            selected_tile_ids = []
            node_count = 0
            edge_count = 0

        search_rows = []
        if graph is not None and node_count > 2:
            search_rows = benchmark_search(graph, int(args.search_pairs), rng, config)
        rows.append(
            {
                "corridor": idx + 1,
                "status": status,
                "start_tile": a["tile_id"],
                "goal_tile": b["tile_id"],
                "selected_tiles": len(selected_tile_ids),
                "nodes": node_count,
                "edges": edge_count,
                "cold_load_ms": cold_ms,
                "warm_load_ms": warm_ms,
                "astar_median_ms": statistics.median([r["astar_ms"] for r in search_rows]) if search_rows else None,
                "astar_p95_ms": pct([r["astar_ms"] for r in search_rows], 0.95) if search_rows else None,
                "expanded_median": statistics.median([r["expanded_nodes"] for r in search_rows]) if search_rows else None,
                "search_rows": search_rows,
                "error": error,
            }
        )
    ok_rows = [row for row in rows if row["status"] == "ok"]
    summary = {
        "status": "ok" if ok_rows else "failed",
        "corridors": len(rows),
        "ok": len(ok_rows),
        "median_cold_load_ms": statistics.median([row["cold_load_ms"] for row in ok_rows]) if ok_rows else None,
        "median_warm_load_ms": statistics.median([row["warm_load_ms"] for row in ok_rows]) if ok_rows else None,
        "median_astar_ms": statistics.median(
            [row["astar_median_ms"] for row in ok_rows if row["astar_median_ms"] is not None]
        )
        if any(row["astar_median_ms"] is not None for row in ok_rows)
        else None,
    }
    return summary, rows


def benchmark_search(graph, pair_count, rng, config):
    array_graph = ArrayGraph(graph, config=config)
    node_count = len(array_graph.node_ids)
    rows = []
    for idx in range(pair_count):
        s = rng.randrange(node_count)
        if idx % 2 == 0:
            distances = np.linalg.norm(array_graph.coords - array_graph.coords[s], axis=1)
            g = int(np.argmax(distances))
        else:
            g = rng.randrange(node_count)
            while g == s:
                g = rng.randrange(node_count)
        t0 = time.perf_counter()
        path, cost = array_graph.astar([(s, 0.0)], [(g, 0.0)], array_graph.coords[g])
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        stats = array_graph.get_last_stats()
        rows.append(
            {
                "pair": idx + 1,
                "start_local": int(s),
                "goal_local": int(g),
                "status": "ok" if path else "failed",
                "astar_ms": elapsed_ms,
                "path_nodes": 0 if path is None else len(path),
                "cost": float(cost),
                "expanded_nodes": int(stats.get("expanded_nodes", 0)),
                "heap_pushes": int(stats.get("heap_pushes", 0)),
                "heap_pops": int(stats.get("heap_pops", 0)),
                "edge_relaxations": int(stats.get("edge_relaxations", 0)),
            }
        )
    return rows


def flatten_corridor_rows(corridor_rows):
    flat = []
    search = []
    for row in corridor_rows:
        flat.append({key: value for key, value in row.items() if key != "search_rows"})
        for search_row in row.get("search_rows", []):
            search.append({"corridor": row["corridor"], **search_row})
    return flat, search


def write_csv(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        path.write_text("", encoding="utf-8")
        return
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def write_markdown(path, report):
    store = report["store"]
    inspect = report["inspection"]
    csr = report["csr_decode"]
    ranges = report["id_ranges"]
    boundary = report["boundary"]
    corridor = report["corridor"]

    cold = corridor.get("median_cold_load_ms")
    warm = corridor.get("median_warm_load_ms")
    astar = corridor.get("median_astar_ms")
    lines = [
        "# CSR Presentation Benchmark Report",
        "",
        f"- Store: `{store or 'not found'}`",
        f"- Generated: `{time.strftime('%Y-%m-%d %H:%M:%S')}`",
        "",
        "## Executive Summary",
        "",
        f"- SQLite file size: {fmt_int(inspect.get('file_size_bytes'))} bytes",
        f"- Built tiles: {fmt_int(inspect.get('built_tile_count'))}/{fmt_int(inspect.get('tile_count'))}",
        f"- Node rows: {fmt_int(inspect.get('node_rows'))}",
        f"- Edge rows: {fmt_int(inspect.get('edge_rows'))}",
        f"- CSR tile blobs: {fmt_int(inspect.get('tile_graph_rows'))}",
        f"- Median CSR decode: {fmt_ms(csr.get('median_decode_ms'))}",
        f"- Median cold corridor load: {fmt_ms(cold)} (target < {TARGETS['cold_load_ms']:.0f} ms)",
        f"- Median warm corridor load: {fmt_ms(warm)} (target < {TARGETS['warm_load_ms']:.0f} ms)",
        f"- Median CSR A*: {fmt_ms(astar)} (target < {TARGETS['astar_ms']:.0f} ms)",
        "",
        "## Pass/Watch Items",
        "",
        f"- CSR blob decode health: `{csr.get('status')}`",
        f"- Offset arrays invalid: {fmt_int(len(csr.get('invalid_offset_tiles', [])))} tiles",
        f"- Non-finite CSR data: {fmt_int(len(csr.get('nonfinite_tiles', [])))} tiles",
        f"- Tile-id block overlap assumption: `{'PASS' if ranges.get('assumption_passed') else ranges.get('status')}`",
        f"- Boundary sampled pairs with matches: {fmt_int(boundary.get('pairs_with_matches'))}/{fmt_int(boundary.get('sampled_pairs'))}",
        f"- Corridor benchmark ok: {fmt_int(corridor.get('ok'))}/{fmt_int(corridor.get('corridors'))}",
        "",
        "## Notes For Slides",
        "",
        "- This benchmark is intentionally fast and presentation-oriented.",
        "- It validates CSR schema health, zero-copy decode timing, id-range assumptions, sampled boundary stitching, and cold/warm corridor performance.",
        "- Full terrain collision validation and dynamic restricted-zone masking are outside this quick benchmark and should remain roadmap items.",
        "",
        "## Output Files",
        "",
        "- `summary.json`: machine-readable full report",
        "- `csr_tiles.csv`: sampled CSR blob health",
        "- `boundary_pairs.csv`: sampled boundary stitch sanity data",
        "- `corridors.csv`: cold/warm load per corridor",
        "- `search_pairs.csv`: A* search samples inside loaded corridors",
    ]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def run(args):
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    rng = random.Random(int(args.seed))
    store = find_store(args.store)
    if store is None:
        report = {
            "store": None,
            "status": "skipped",
            "reason": "No SQLite store found. Pass --store C:/path/to/turkey_los_off_30k.sqlite.",
            "inspection": {},
            "csr_decode": {"status": "skipped"},
            "id_ranges": {"status": "skipped"},
            "boundary": {"status": "skipped"},
            "corridor": {"status": "skipped"},
        }
        (output_dir / "summary.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        write_markdown(output_dir / "presentation_report.md", report)
        print("[SKIP] SQLite store bulunamadi. --store ile DB path ver.")
        print(f"[OUT] {output_dir / 'presentation_report.md'}")
        return report

    with closing(sqlite3.connect(str(store))) as conn:
        conn.execute("PRAGMA query_only = ON")
        inspection = inspect_store(conn, store, exact_row_counts=bool(args.exact_row_counts))
        csr_rows, csr_summary = sample_tile_blobs(conn, int(args.sample_tiles), rng)
        id_ranges = validate_id_ranges(conn, int(args.id_range_tiles), rng)
        boundary_summary, boundary_rows = benchmark_boundary_pairs(
            conn,
            inspection["tiles"],
            int(args.boundary_pairs),
            float(args.max_stitch_m),
            rng,
        )

    corridor_summary, corridor_rows = benchmark_corridors(str(store), inspection["tiles"], args, rng)
    flat_corridors, search_rows = flatten_corridor_rows(corridor_rows)

    report = {
        "store": str(Path(store).resolve()),
        "status": "ok",
        "inspection": {key: value for key, value in inspection.items() if key != "tiles"},
        "csr_decode": csr_summary,
        "id_ranges": id_ranges,
        "boundary": boundary_summary,
        "corridor": corridor_summary,
        "targets": TARGETS,
    }

    write_csv(output_dir / "csr_tiles.csv", csr_rows)
    write_csv(output_dir / "boundary_pairs.csv", boundary_rows)
    write_csv(output_dir / "corridors.csv", flat_corridors)
    write_csv(output_dir / "search_pairs.csv", search_rows)
    (output_dir / "summary.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    write_markdown(output_dir / "presentation_report.md", report)

    print("[CSR BENCH] Store:", report["store"])
    print(
        "[CSR BENCH] CSR:",
        f"tiles={inspection.get('tile_graph_rows')}",
        f"median_decode={fmt_ms(csr_summary.get('median_decode_ms'))}",
    )
    print(
        "[CSR BENCH] Corridor:",
        f"ok={corridor_summary.get('ok')}/{corridor_summary.get('corridors')}",
        f"cold={fmt_ms(corridor_summary.get('median_cold_load_ms'))}",
        f"warm={fmt_ms(corridor_summary.get('median_warm_load_ms'))}",
        f"astar={fmt_ms(corridor_summary.get('median_astar_ms'))}",
    )
    print(f"[CSR BENCH] Report: {output_dir / 'presentation_report.md'}")
    return report


def main():
    parser = argparse.ArgumentParser(
        description="Fast, presentation-ready CSR migration benchmark for global routing stores."
    )
    parser.add_argument("--store", default=None, help="SQLite roadmap store. Auto-detects if omitted.")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/csr_presentation")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--sample-tiles", type=int, default=24, help="CSR blob decode sample count. 0 means all.")
    parser.add_argument("--id-range-tiles", type=int, default=0, help="Tile id-range validation sample. 0 means all.")
    parser.add_argument("--boundary-pairs", type=int, default=16, help="Adjacent tile pairs to sample. 0 means all.")
    parser.add_argument("--max-stitch-m", type=float, default=2500.0)
    parser.add_argument("--corridors", type=int, default=3)
    parser.add_argument("--search-pairs", type=int, default=5)
    parser.add_argument("--corridor-radius", type=int, default=1)
    parser.add_argument("--tile-cache-size", type=int, default=12)
    parser.add_argument("--altitude-m", type=float, default=1800.0)
    parser.add_argument("--exact-row-counts", action="store_true", help="Run COUNT(*) on nodes/edges; slower on 100M+ edge stores.")
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
