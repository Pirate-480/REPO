from __future__ import annotations

import argparse
import json
import math
import time
from dataclasses import replace
from pathlib import Path

import networkx as nx
from shapely.geometry import Point

import fast_create_path
import pipeline_config
from global_corridor_loader import clear_runtime_restricted_zones, reset_runtime_caches
from global_terrain import GlobalTerrainMosaic


def _json_safe(value):
    if hasattr(value, "tolist"):
        return value.tolist()
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    return value


def _safe_coord(terrain, lonlat):
    x, y = terrain.transformer.transform(*lonlat)
    ground = float(terrain.get_height(x, y))
    altitude = min(
        ground + float(terrain.clearance_margin) + 30.0,
        float(terrain.altitude_ceiling) - 1.0,
    )
    return [float(x), float(y), float(altitude)]


def main() -> None:
    parser = argparse.ArgumentParser(description="Exercise the integrated macro-guided fallback on saved failed missions.")
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--missions", nargs="+", type=int, required=True)
    parser.add_argument("--store", help="Override the store recorded in the benchmark input.")
    args = parser.parse_args()

    source = json.loads(Path(args.input).read_text(encoding="utf-8"))
    store = str(args.store or source["configuration"]["store"])
    config = replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_corridor_loading_enabled=True,
        global_roadmap_store=store,
        global_query_backend="array_astar",
        moving_window_enabled=True,
        moving_window_min_lookahead_m=20_000.0,
        moving_window_max_lookahead_m=20_000.0,
        moving_window_lateral_margin_m=10_000.0,
        moving_window_trailing_margin_m=10_000.0,
        moving_window_max_pinned_tiles=None,
        moving_window_restricted_fallback_scales=(2.0, 4.0, 8.0),
        macro_guided_session_enabled=True,
        macro_guided_session_waypoint_spacing_m=40_000.0,
        macro_guided_session_total_budget_s=45.0,
        macro_guided_session_max_legs=24,
        hierarchical_planning_enabled=False,
        macro_hub_labels_enabled=False,
        launch_visualizer=False,
    )
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config
    reset_runtime_caches()
    clear_runtime_restricted_zones()
    terrain = GlobalTerrainMosaic(store, clearance_margin=config.clearance_margin, cache_size=config.global_terrain_cache_size)
    terrain.altitude_ceiling = config.absolute_altitude_ceiling_msl
    for zone in source["zones"]:
        x, y = terrain.transformer.transform(*zone["center_lonlat"])
        fast_create_path.add_mission_restricted_zone(zone["zone_id"], Point(x, y).buffer(float(zone["radius_m"])))

    selected = set(args.missions)
    results = []
    try:
        for row in source["rows"]:
            if int(row["mission"]) not in selected:
                continue
            start = _safe_coord(terrain, row["start_lonlat"])
            goal = _safe_coord(terrain, row["goal_lonlat"])
            started = time.perf_counter()
            try:
                path, raw = fast_create_path.get_path_in_milliseconds(
                    start, goal, terrain, lambda point: terrain.is_colliding(*point)
                )
                results.append({
                    "mission": row["mission"],
                    "status": "ok",
                    "elapsed_s": time.perf_counter() - started,
                    "waypoints": len(path),
                    "raw_waypoints": len(raw),
                    "profile": fast_create_path.get_last_query_profile(),
                })
            except (nx.NetworkXNoPath, fast_create_path.NoSafeRawPathError) as exc:
                results.append({
                    "mission": row["mission"],
                    "status": type(exc).__name__,
                    "reason": getattr(exc, "reason", None),
                    "details": _json_safe(getattr(exc, "details", None)),
                    "elapsed_s": time.perf_counter() - started,
                    "profile": fast_create_path.get_last_query_profile(),
                })
    finally:
        clear_runtime_restricted_zones()

    output = {"store": store, "missions": results}
    Path(args.output).write_text(json.dumps(output, indent=2), encoding="utf-8")
    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    main()
