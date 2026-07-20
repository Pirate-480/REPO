from __future__ import annotations

import argparse
import csv
import math
import random
import time
from pathlib import Path

from plot_global_route_diagnostics import (
    default_points,
    direct_length_km,
    dijkstra,
    load_store,
    nearest_node,
    path_length_km,
    plot_diagnostics,
)


def _bounds(graph: dict) -> tuple[float, float, float, float]:
    tiles = graph["tiles"]
    return (
        min(tile["west"] for tile in tiles),
        min(tile["south"] for tile in tiles),
        max(tile["east"] for tile in tiles),
        max(tile["north"] for tile in tiles),
    )


def _sample_mission(graph: dict, rng: random.Random, min_km: float, max_tries: int = 1000) -> tuple[float, float, float, float]:
    west, south, east, north = _bounds(graph)
    pad_lon = (east - west) * 0.08
    pad_lat = (north - south) * 0.08
    for _ in range(max_tries):
        start_lon = rng.uniform(west + pad_lon, east - pad_lon)
        start_lat = rng.uniform(south + pad_lat, north - pad_lat)
        goal_lon = rng.uniform(west + pad_lon, east - pad_lon)
        goal_lat = rng.uniform(south + pad_lat, north - pad_lat)
        if direct_length_km(start_lon, start_lat, goal_lon, goal_lat) >= min_km:
            return start_lon, start_lat, goal_lon, goal_lat
    return default_points(graph["tiles"])


def _classify_ratio(ratio: float) -> str:
    if ratio <= 1.20:
        return "good"
    if ratio <= 1.50:
        return "watch"
    return "bad"


def run(args) -> list[dict]:
    output_dir = Path(args.output_dir)
    plot_dir = output_dir / "plots"
    output_dir.mkdir(parents=True, exist_ok=True)
    plot_dir.mkdir(parents=True, exist_ok=True)

    print(f"[LOAD] {args.store}")
    graph = load_store(args.store)
    rng = random.Random(args.seed)
    rows = []

    for mission_id in range(1, int(args.missions) + 1):
        start_lon, start_lat, goal_lon, goal_lat = _sample_mission(graph, rng, float(args.min_distance_km))
        t0 = time.perf_counter()
        status = "ok"
        error = ""
        path = None
        cost = math.inf
        try:
            start_id = nearest_node(graph, start_lon, start_lat)
            goal_id = nearest_node(graph, goal_lon, goal_lat)
            path, cost = dijkstra(graph["adj"], start_id, goal_id)
            if path is None:
                raise RuntimeError(f"route not found between {start_id} and {goal_id}")
            route_km = path_length_km(graph, path)
            direct_km = direct_length_km(start_lon, start_lat, goal_lon, goal_lat)
            ratio = route_km / max(direct_km, 1e-6)
            label = _classify_ratio(ratio)
            node_count = len(path)
        except Exception as exc:
            status = "failed"
            error = repr(exc)
            route_km = math.nan
            direct_km = direct_length_km(start_lon, start_lat, goal_lon, goal_lat)
            ratio = math.nan
            label = "failed"
            node_count = 0

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        row = {
            "mission_id": mission_id,
            "status": status,
            "label": label,
            "query_ms": elapsed_ms,
            "start_lon": start_lon,
            "start_lat": start_lat,
            "goal_lon": goal_lon,
            "goal_lat": goal_lat,
            "route_km": route_km,
            "direct_km": direct_km,
            "ratio": ratio,
            "node_count": node_count,
            "cost": cost,
            "error": error,
        }
        rows.append(row)
        print(
            f"[{mission_id:02d}/{args.missions}] {status} {label} "
            f"ratio={ratio:.2f} route={route_km:.1f}km direct={direct_km:.1f}km "
            f"query={elapsed_ms:.1f}ms"
        )

        if bool(args.plot_all) and path is not None:
            plot_diagnostics(
                graph,
                path,
                (start_lon, start_lat),
                (goal_lon, goal_lat),
                plot_dir / f"mission_{mission_id:03d}_ratio_{ratio:.2f}.png",
                int(args.edge_sample),
            )

    csv_path = output_dir / "route_diagnostics_summary.csv"
    with csv_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)

    ok_rows = [row for row in rows if row["status"] == "ok" and math.isfinite(float(row["ratio"]))]
    worst = sorted(ok_rows, key=lambda row: float(row["ratio"]), reverse=True)[: max(0, int(args.plot_worst))]
    for row in worst:
        start = (float(row["start_lon"]), float(row["start_lat"]))
        goal = (float(row["goal_lon"]), float(row["goal_lat"]))
        start_id = nearest_node(graph, start[0], start[1])
        goal_id = nearest_node(graph, goal[0], goal[1])
        path, _cost = dijkstra(graph["adj"], start_id, goal_id)
        if path is None:
            continue
        plot_diagnostics(
            graph,
            path,
            start,
            goal,
            plot_dir / f"worst_{int(row['mission_id']):03d}_ratio_{float(row['ratio']):.2f}.png",
            int(args.edge_sample),
        )

    ratios = sorted(float(row["ratio"]) for row in ok_rows)
    if ratios:
        median = ratios[len(ratios) // 2] if len(ratios) % 2 else (ratios[len(ratios) // 2 - 1] + ratios[len(ratios) // 2]) / 2.0
        p90 = ratios[min(len(ratios) - 1, int(math.ceil(0.90 * len(ratios))) - 1)]
        print(
            f"[SUMMARY] ok={len(ok_rows)}/{len(rows)} "
            f"median_ratio={median:.2f} p90_ratio={p90:.2f} "
            f"max_ratio={max(ratios):.2f}"
        )
    else:
        print(f"[SUMMARY] ok=0/{len(rows)}")
    print(f"[SUMMARY] csv={csv_path}")
    print(f"[SUMMARY] plots={plot_dir}")
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark 2D route sanity using route/direct ratio and worst-route plots.")
    parser.add_argument("--store", default="global_region_7x7.validated.sqlite")
    parser.add_argument("--missions", type=int, default=20)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--min-distance-km", type=float, default=80.0)
    parser.add_argument("--output-dir", default="route_diagnostics_benchmark")
    parser.add_argument("--edge-sample", type=int, default=30000)
    parser.add_argument("--plot-worst", type=int, default=5)
    parser.add_argument("--plot-all", action="store_true")
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
