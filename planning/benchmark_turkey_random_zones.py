from __future__ import annotations

import argparse
import contextlib
import csv
import io
import json
import math
import random
import time
from dataclasses import replace
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from shapely.geometry import Point, mapping
from shapely.ops import transform as shapely_transform

import fast_create_path
import pipeline_config
from global_corridor_loader import clear_runtime_restricted_zones, reset_runtime_caches, runtime_restricted_path_intersects
from global_terrain import GlobalTerrainMosaic


def safe_coord(terrain, lon, lat, extra_altitude_m=30.0):
    x, y = terrain.transformer.transform(float(lon), float(lat))
    ground = terrain.get_height(x, y)
    if not math.isfinite(ground):
        return None
    altitude = float(ground) + float(terrain.clearance_margin) + float(extra_altitude_m)
    if terrain.altitude_ceiling is not None:
        altitude = min(altitude, float(terrain.altitude_ceiling) - 1.0)
    point = [float(x), float(y), float(altitude)]
    return None if terrain.is_colliding(*point) else point


def mission_distance(a, b):
    return math.hypot(float(a[0]) - float(b[0]), float(a[1]) - float(b[1]))


def point_is_in_zone(point, zones):
    location = Point(float(point[0]), float(point[1]))
    return any(zone["geometry"].covers(location) for zone in zones)


def random_safe_point(terrain, rng, zones=(), max_attempts=500):
    west, south, east, north = terrain.lonlat_bounds
    pad_lon = (east - west) * 0.04
    pad_lat = (north - south) * 0.06
    for _ in range(max_attempts):
        lon = rng.uniform(west + pad_lon, east - pad_lon)
        lat = rng.uniform(south + pad_lat, north - pad_lat)
        point = safe_coord(terrain, lon, lat)
        if point is not None and not point_is_in_zone(point, zones):
            return point
    raise RuntimeError("Could not sample a safe random point from the DEM coverage")


def sample_uniform_mission(terrain, rng, min_distance_m, zones):
    for _ in range(500):
        start = random_safe_point(terrain, rng, zones)
        goal = random_safe_point(terrain, rng, zones)
        if mission_distance(start, goal) >= min_distance_m:
            return start, goal
    raise RuntimeError("Could not sample a sufficiently long uniform mission")


def sample_zone_crossing_mission(terrain, rng, zone_center, min_distance_m, zones):
    west, south, east, north = terrain.lonlat_bounds
    for _ in range(500):
        angle = rng.uniform(0.0, math.tau)
        start_distance = rng.uniform(10_000.0, 14_000.0)
        goal_distance = rng.uniform(max(min_distance_m, 80_000.0), 350_000.0)
        start_xy = (
            zone_center[0] - math.cos(angle) * start_distance,
            zone_center[1] - math.sin(angle) * start_distance,
        )
        goal_xy = (
            zone_center[0] + math.cos(angle) * goal_distance,
            zone_center[1] + math.sin(angle) * goal_distance,
        )
        start_lon, start_lat = terrain._to_lonlat.transform(*start_xy)
        goal_lon, goal_lat = terrain._to_lonlat.transform(*goal_xy)
        if not (west <= start_lon <= east and south <= start_lat <= north):
            continue
        if not (west <= goal_lon <= east and south <= goal_lat <= north):
            continue
        start = safe_coord(terrain, start_lon, start_lat)
        goal = safe_coord(terrain, goal_lon, goal_lat)
        if start is not None and goal is not None and not point_is_in_zone(start, zones) and not point_is_in_zone(goal, zones):
            return start, goal
    return sample_uniform_mission(terrain, rng, min_distance_m, zones)


def lonlat_point(terrain, point):
    lon, lat = terrain._to_lonlat.transform(float(point[0]), float(point[1]))
    return [float(lon), float(lat)]


def profile_value(profile, key):
    return float(profile.get(key, math.nan)) * 1000.0


def percentile(values, q):
    usable = [value for value in values if math.isfinite(value)]
    return float(np.percentile(usable, q)) if usable else math.nan


def write_geojson(output, terrain, zones, rows):
    features = []
    for zone in zones:
        geometry = shapely_transform(terrain._to_lonlat.transform, zone["geometry"])
        features.append({
            "type": "Feature",
            "properties": {"kind": "restricted_zone", "zone_id": zone["zone_id"], "radius_m": zone["radius_m"]},
            "geometry": mapping(geometry),
        })
    for row in rows:
        if not row.get("route_lonlat"):
            continue
        features.append({
            "type": "Feature",
            "properties": {
                "kind": "route",
                "mission": row["mission"],
                "scenario": row["scenario"],
                "status": row["status"],
                "wall_ms": row["wall_ms"],
                "planner_ms": row["planner_ms"],
            },
            "geometry": {"type": "LineString", "coordinates": row["route_lonlat"]},
        })
    (output / "routes_and_zones.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": features}, indent=2), encoding="utf-8"
    )


def plot_map(output, terrain, zones, rows):
    fig, axis = plt.subplots(figsize=(16, 8), constrained_layout=True)
    west, south, east, north = terrain.lonlat_bounds
    for tile in terrain.tiles:
        xs = [tile["west"], tile["east"], tile["east"], tile["west"], tile["west"]]
        ys = [tile["south"], tile["south"], tile["north"], tile["north"], tile["south"]]
        axis.plot(xs, ys, color="#d1d5db", linewidth=0.25, zorder=0)
    for zone in zones:
        geometry = shapely_transform(terrain._to_lonlat.transform, zone["geometry"])
        x, y = geometry.exterior.xy
        axis.fill(x, y, color="#ef4444", alpha=0.18, zorder=1)
        axis.plot(x, y, color="#dc2626", linewidth=0.7, zorder=2)
    for row in rows:
        color = "#0f766e" if row["status"] == "ok" else "#991b1b"
        style = "-" if row["scenario"] == "uniform" else "--"
        if row.get("route_lonlat"):
            route = np.asarray(row["route_lonlat"])
            axis.plot(route[:, 0], route[:, 1], color=color, alpha=0.55, linewidth=0.8, linestyle=style, zorder=3)
        start = row["start_lonlat"]
        goal = row["goal_lonlat"]
        axis.scatter(start[0], start[1], s=9, color="#166534", zorder=4)
        axis.scatter(goal[0], goal[1], s=9, color="#1d4ed8", marker="x", zorder=4)
    axis.set_xlim(west, east)
    axis.set_ylim(south, north)
    axis.set_aspect("equal", adjustable="box")
    axis.set_xlabel("Longitude")
    axis.set_ylabel("Latitude")
    axis.set_title("Turkey DEM Coverage: Random Moving-Window Routes and Runtime Restricted Zones")
    axis.text(0.01, 0.01, "solid: uniform mission | dashed: zone-crossing stress mission | green: start | blue x: mission goal", transform=axis.transAxes, fontsize=9)
    fig.savefig(output / "turkey_random_zone_routes.png", dpi=180)
    plt.close(fig)


def run(args):
    output = Path(args.output_dir)
    output.mkdir(parents=True, exist_ok=True)
    store = str(Path(args.store).resolve())
    config = replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_corridor_loading_enabled=True,
        global_query_backend="array_astar",
        global_roadmap_store=store,
        moving_window_enabled=True,
        moving_window_lookahead_seconds=1.0,
        moving_window_min_lookahead_m=args.lookahead_m,
        moving_window_max_lookahead_m=args.lookahead_m,
        moving_window_lateral_margin_m=args.lateral_m,
        moving_window_trailing_margin_m=args.trailing_m,
        moving_window_goal_fraction=args.goal_fraction,
        moving_window_max_pinned_tiles=args.max_pinned_tiles,
        hierarchical_planning_enabled=False,
        macro_hub_labels_enabled=False,
        restricted_geojson_path=None,
        endpoint_connection_early_exit_edges=None,
        launch_visualizer=False,
    )
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config
    reset_runtime_caches()
    clear_runtime_restricted_zones()
    fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH = None
    terrain = GlobalTerrainMosaic(store, clearance_margin=config.clearance_margin, cache_size=config.global_terrain_cache_size)
    terrain.altitude_ceiling = config.absolute_altitude_ceiling_msl
    rng = random.Random(args.seed)

    zones = []
    for index in range(args.zones):
        point = random_safe_point(terrain, rng)
        radius_m = rng.uniform(args.zone_radius_min_m, args.zone_radius_max_m)
        zones.append({
            "zone_id": f"random_zone_{index:02d}",
            "center": point,
            "radius_m": radius_m,
            "geometry": Point(float(point[0]), float(point[1])).buffer(radius_m),
        })
    # Register before the first graph load. Every newly merged moving window
    # receives the active zone mask through RuntimeRestrictedZoneManager.apply_all.
    for zone in zones:
        fast_create_path.add_mission_restricted_zone(zone["zone_id"], zone["geometry"])

    rows = []
    stress_count = int(round(args.missions * args.zone_crossing_fraction))
    for mission in range(1, args.missions + 1):
        scenario = "zone_crossing" if mission <= stress_count else "uniform"
        if scenario == "zone_crossing":
            selected_zone = zones[(mission - 1) % len(zones)]
            start, goal = sample_zone_crossing_mission(
                terrain, rng, selected_zone["center"], args.min_distance_km * 1000.0, zones
            )
        else:
            selected_zone = None
            start, goal = sample_uniform_mission(terrain, rng, args.min_distance_km * 1000.0, zones)
        t0 = time.perf_counter()
        stdout = io.StringIO()
        fast_create_path.LAST_FAILURE_DEBUG.clear()
        try:
            with contextlib.redirect_stdout(stdout):
                smoothed, raw = fast_create_path.get_path_in_milliseconds(
                    start, goal, terrain, lambda point: terrain.is_colliding(point[0], point[1], point[2])
                )
            profile = fast_create_path.get_last_query_profile()
            route_intersects_zone = runtime_restricted_path_intersects(smoothed)
            status = "invalid" if route_intersects_zone else "ok"
            error = "route intersects active restricted zone" if route_intersects_zone else ""
            route_lonlat = [lonlat_point(terrain, point) for point in smoothed]
            raw_points = len(raw)
            smoothed_points = len(smoothed)
            failure_debug = {}
        except Exception as exc:
            profile = {}
            status = "failed"
            error = f"{type(exc).__name__}: {exc}"
            route_lonlat = []
            raw_points = 0
            smoothed_points = 0
            failure_debug = fast_create_path.get_last_failure_debug()
        wall_ms = (time.perf_counter() - t0) * 1000.0
        row = {
            "mission": mission,
            "scenario": scenario,
            "target_zone_id": None if selected_zone is None else selected_zone["zone_id"],
            "status": status,
            "error": error,
            "wall_ms": wall_ms,
            "planner_ms": profile_value(profile, "total_s"),
            "endpoint_connect_ms": profile_value(profile, "endpoint_connect_s"),
            "graph_search_ms": profile_value(profile, "graph_search_s"),
            "smoothing_ms": profile_value(profile, "smoothing_s"),
            "validation_ms": profile_value(profile, "validation_s"),
            "masked_directed_edges": profile.get("restricted_masked_directed_edges", math.nan),
            "start_lonlat": lonlat_point(terrain, start),
            "goal_lonlat": lonlat_point(terrain, goal),
            "mission_distance_km": mission_distance(start, goal) / 1000.0,
            "smoothed_points": smoothed_points,
            "raw_points": raw_points,
            "route_lonlat": route_lonlat,
            "log_tail": stdout.getvalue()[-600:],
            "failure_debug": failure_debug,
        }
        rows.append(row)
        (output / "progress.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")
        print(f"[RANDOM ZONES] {mission:03d}/{args.missions} {scenario} {status} wall={wall_ms:.1f}ms planner={row['planner_ms']:.1f}ms", flush=True)

    csv_rows = [{key: value for key, value in row.items() if key not in {"route_lonlat", "log_tail", "failure_debug"}} for row in rows]
    with (output / "measurements.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(csv_rows[0]))
        writer.writeheader()
        writer.writerows(csv_rows)
    ok_rows = [row for row in rows if row["status"] == "ok"]
    scenario_summary = {}
    for scenario in ("uniform", "zone_crossing"):
        sample = [row for row in rows if row["scenario"] == scenario]
        successful = [row for row in sample if row["status"] == "ok"]
        scenario_summary[scenario] = {
            "missions": len(sample),
            "ok": len(successful),
            "failed_or_invalid": len(sample) - len(successful),
            "wall_p50_ms": percentile([row["wall_ms"] for row in successful], 50),
            "wall_p95_ms": percentile([row["wall_ms"] for row in successful], 95),
            "planner_p50_ms": percentile([row["planner_ms"] for row in successful], 50),
            "planner_p95_ms": percentile([row["planner_ms"] for row in successful], 95),
            "endpoint_p50_ms": percentile([row["endpoint_connect_ms"] for row in successful], 50),
            "search_p50_ms": percentile([row["graph_search_ms"] for row in successful], 50),
        }
    result = {
        "configuration": {
            "store": store,
            "seed": args.seed,
            "missions": args.missions,
            "zones": args.zones,
            "zone_radius_m": [args.zone_radius_min_m, args.zone_radius_max_m],
            "moving_window_m": [args.lookahead_m, args.lateral_m, args.trailing_m],
        },
        "summary": {
            "ok": len(ok_rows),
            "failed_or_invalid": len(rows) - len(ok_rows),
            "wall_p50_ms": percentile([row["wall_ms"] for row in ok_rows], 50),
            "wall_p95_ms": percentile([row["wall_ms"] for row in ok_rows], 95),
            "planner_p50_ms": percentile([row["planner_ms"] for row in ok_rows], 50),
            "planner_p95_ms": percentile([row["planner_ms"] for row in ok_rows], 95),
        },
        "by_scenario": scenario_summary,
        "zones": [{"zone_id": zone["zone_id"], "center_lonlat": lonlat_point(terrain, zone["center"]), "radius_m": zone["radius_m"]} for zone in zones],
        "rows": rows,
    }
    (output / "summary.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    lines = [
        "# Turkey Random Restricted-Zone Runtime Benchmark",
        "",
        f"Seed `{args.seed}`, `{args.missions}` moving-window missions, `{args.zones}` active random zones.",
        "",
        "| scenario | missions | ok | failed/invalid | wall p50/p95 ms | planner p50/p95 ms | endpoint p50 ms | search p50 ms |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for name, summary in scenario_summary.items():
        lines.append(
            f"| {name} | {summary['missions']} | {summary['ok']} | {summary['failed_or_invalid']} | "
            f"{summary['wall_p50_ms']:.1f}/{summary['wall_p95_ms']:.1f} | {summary['planner_p50_ms']:.1f}/{summary['planner_p95_ms']:.1f} | "
            f"{summary['endpoint_p50_ms']:.1f} | {summary['search_p50_ms']:.1f} |"
        )
    lines.extend(["", "All successful routes were checked against the active runtime zone registry; an intersection is classified as invalid."])
    (output / "summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    write_geojson(output, terrain, zones, rows)
    plot_map(output, terrain, zones, rows)
    fast_create_path.clear_mission_restricted_zones()
    print(json.dumps({"summary": result["summary"], "by_scenario": scenario_summary}, indent=2))
    return result


def main():
    parser = argparse.ArgumentParser(description="Random Turkey moving-window routes with runtime restricted zones.")
    parser.add_argument("--store", default="C:/Users/PC_9843/Desktop/globalPlanning/turkey_los_off_30k_compact_csr.sqlite")
    parser.add_argument("--output-dir", default="planning/benchmark_outputs/turkey_random_zones")
    parser.add_argument("--missions", type=int, default=40)
    parser.add_argument("--zones", type=int, default=16)
    parser.add_argument("--seed", type=int, default=20260711)
    parser.add_argument("--zone-crossing-fraction", type=float, default=0.5)
    parser.add_argument("--zone-radius-min-m", type=float, default=750.0)
    parser.add_argument("--zone-radius-max-m", type=float, default=2_500.0)
    parser.add_argument("--min-distance-km", type=float, default=80.0)
    parser.add_argument("--lookahead-m", type=float, default=20_000.0)
    parser.add_argument("--lateral-m", type=float, default=10_000.0)
    parser.add_argument("--trailing-m", type=float, default=10_000.0)
    parser.add_argument("--goal-fraction", type=float, default=0.75)
    parser.add_argument("--max-pinned-tiles", type=int, default=4)
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
