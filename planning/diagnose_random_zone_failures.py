from __future__ import annotations

import argparse
import contextlib
import json
import math
from dataclasses import replace
from pathlib import Path

from shapely.geometry import LineString, Point

import fast_create_path
import pipeline_config
from global_corridor_loader import clear_runtime_restricted_zones, reset_runtime_caches
from global_terrain import GlobalTerrainMosaic


def safe_coord(terrain, lonlat):
    x, y = terrain.transformer.transform(*lonlat)
    ground = terrain.get_height(x, y)
    if not math.isfinite(ground):
        raise RuntimeError("Mission point is outside DEM coverage")
    altitude = float(ground) + float(terrain.clearance_margin) + 30.0
    if terrain.altitude_ceiling is not None:
        altitude = min(altitude, float(terrain.altitude_ceiling) - 1.0)
    point = [float(x), float(y), float(altitude)]
    if terrain.is_colliding(*point):
        raise RuntimeError("Mission point is not terrain-safe")
    return point


def containing_zone_ids(point, zones):
    location = Point(float(point[0]), float(point[1]))
    return [zone_id for zone_id, geometry in zones.items() if geometry.covers(location)]


def summarize_terrain_report(report):
    if not report:
        return {}
    return {"ok": bool(report.get("ok")), "counts": report.get("counts", {}), "waypoints": report.get("waypoints")}


def run(args):
    source = Path(args.input)
    output = Path(args.output)
    source_data = json.loads(source.read_text(encoding="utf-8"))
    config_data = source_data["configuration"]
    store = str(Path(config_data["store"]).resolve())
    config = replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_corridor_loading_enabled=True,
        global_query_backend="array_astar",
        global_roadmap_store=store,
        moving_window_enabled=True,
        moving_window_lookahead_seconds=1.0,
        moving_window_min_lookahead_m=float(config_data["moving_window_m"][0]),
        moving_window_max_lookahead_m=float(config_data["moving_window_m"][0]),
        moving_window_lateral_margin_m=float(config_data["moving_window_m"][1]),
        moving_window_trailing_margin_m=float(config_data["moving_window_m"][2]),
        moving_window_goal_fraction=0.75,
        moving_window_max_pinned_tiles=4,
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
    zones = {}
    for zone in source_data["zones"]:
        x, y = terrain.transformer.transform(*zone["center_lonlat"])
        geometry = Point(float(x), float(y)).buffer(float(zone["radius_m"]))
        zones[zone["zone_id"]] = geometry
        fast_create_path.add_mission_restricted_zone(zone["zone_id"], geometry)

    failures = [row for row in source_data["rows"] if row["status"] != "ok"]
    findings = []
    for row in failures:
        start = safe_coord(terrain, row["start_lonlat"])
        goal = safe_coord(terrain, row["goal_lonlat"])
        start_zone_ids = containing_zone_ids(start, zones)
        goal_zone_ids = containing_zone_ids(goal, zones)
        captured = []
        fast_create_path.LAST_FAILURE_DEBUG.clear()
        try:
            with contextlib.redirect_stdout(__import__("io").StringIO()) as stream:
                fast_create_path.get_path_in_milliseconds(start, goal, terrain, terrain.is_colliding)
            captured = stream.getvalue()[-1200:]
            replay_status = "unexpected_success"
            error = ""
        except Exception as exc:
            captured = stream.getvalue()[-1200:]
            replay_status = "failed"
            error = f"{type(exc).__name__}: {exc}"
        debug = fast_create_path.get_last_failure_debug()
        planning_goal = None
        if fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH is not None:
            planning_goal = fast_create_path.GLOBAL_SQLITE_ROUTE_GRAPH.get("planning_goal_coord")
        corridor_zone_ids = []
        if planning_goal is not None:
            corridor = LineString([(start[0], start[1]), (planning_goal[0], planning_goal[1])]).buffer(args.corridor_buffer_m)
            corridor_zone_ids = [zone_id for zone_id, geometry in zones.items() if corridor.intersects(geometry)]
        intersections = debug.get("zone_intersections", {})
        findings.append({
            "mission": row["mission"],
            "scenario": row["scenario"],
            "original_error": row["error"],
            "replay_status": replay_status,
            "replay_error": error,
            "start_inside_zone_ids": start_zone_ids,
            "goal_inside_zone_ids": goal_zone_ids,
            "invalid_endpoint_mission": bool(start_zone_ids or goal_zone_ids),
            "direct_corridor_buffer_m": args.corridor_buffer_m,
            "direct_corridor_zone_ids": corridor_zone_ids,
            "direct_corridor_zone_count": len(corridor_zone_ids),
            "fallback_attempts": debug.get("fallback_attempts", {}),
            "raw_zone_intersections": intersections.get("raw", {}),
            "smoothed_zone_intersections": intersections.get("smoothed", {}),
            "pruned_zone_intersections": intersections.get("pruned", {}),
            "raw_terrain": summarize_terrain_report(debug.get("raw")),
            "smoothed_terrain": summarize_terrain_report(debug.get("smoothed")),
            "pruned_terrain": summarize_terrain_report(debug.get("pruned")),
            "repaired_raw_terrain": summarize_terrain_report(debug.get("repaired_raw")),
            "log_tail": captured,
        })
        print(f"[FAIL DIAG] mission={row['mission']} replay={replay_status} endpoint_zones={start_zone_ids + goal_zone_ids}")
    result = {"input": str(source), "failure_count": len(findings), "findings": findings}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", default="planning/benchmark_outputs/turkey_random_zones/summary.json")
    parser.add_argument("--output", default="planning/benchmark_outputs/turkey_random_zones/failure_diagnosis.json")
    parser.add_argument("--corridor-buffer-m", type=float, default=2_000.0)
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
