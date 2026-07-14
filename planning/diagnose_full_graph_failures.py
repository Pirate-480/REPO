from __future__ import annotations

import argparse
import contextlib
import io
import json
import math
import time
from dataclasses import replace
from pathlib import Path

from shapely.geometry import Point

import fast_create_path
import pipeline_config
from global_array_graph import ArrayGraph
from global_corridor_loader import _load_built_tiles, _load_tiles_into_cache, _merge_cached_tiles, clear_runtime_restricted_zones, reset_runtime_caches
from global_terrain import GlobalTerrainMosaic


def safe_coord(terrain, lonlat):
    x, y = terrain.transformer.transform(*lonlat)
    z = terrain.get_height(x, y) + terrain.clearance_margin + 30.0
    return [float(x), float(y), float(min(z, terrain.altitude_ceiling - 1.0))]


def run(args):
    source = json.loads(Path(args.input).read_text(encoding="utf-8"))
    store = source["configuration"]["store"]
    config = replace(pipeline_config.CONFIG, global_planning_enabled=False, global_corridor_loading_enabled=False,
        moving_window_enabled=False, hierarchical_planning_enabled=False, macro_hub_labels_enabled=False,
        global_query_backend="array_astar", endpoint_connection_max_candidates=args.endpoint_max_candidates,
        endpoint_connection_early_exit_edges=None, launch_visualizer=False, tile_roadmap_cache_size=193)
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config
    reset_runtime_caches(); clear_runtime_restricted_zones()
    terrain = GlobalTerrainMosaic(store, clearance_margin=config.clearance_margin, cache_size=config.global_terrain_cache_size)
    terrain.altitude_ceiling = config.absolute_altitude_ceiling_msl
    zones = []
    for item in source["zones"]:
        x, y = terrain.transformer.transform(*item["center_lonlat"])
        zones.append((item["zone_id"], Point(x, y).buffer(item["radius_m"])))
    for zone_id, geometry in zones:
        fast_create_path.add_mission_restricted_zone(zone_id, geometry)
    tiles = _load_built_tiles(store)
    ids = [str(tile["tile_id"]) for tile in tiles]
    t0 = time.perf_counter()
    _load_tiles_into_cache(store, ids)
    loaded = _merge_cached_tiles(ids, tiles, config)
    fast_create_path.NODES_COORDS = loaded["nodes"]
    fast_create_path.GLOBAL_GRAPH = loaded["graph"]
    fast_create_path.SPATIAL_INDEX = loaded["spatial_index"]
    fast_create_path.GLOBAL_ARRAY_GRAPH = ArrayGraph(loaded["graph"], loaded["nodes"], config=config)
    fast_create_path.ROADMAP_METADATA = {"settings": pipeline_config.derive_roadmap_settings(terrain, config)}
    failures = [row for row in source["rows"] if row["status"] != "ok"]
    out = Path(args.output); out.parent.mkdir(parents=True, exist_ok=True)
    rows = []
    for row in failures:
        start, goal = safe_coord(terrain, row["start_lonlat"]), safe_coord(terrain, row["goal_lonlat"])
        stream = io.StringIO(); fast_create_path.LAST_FAILURE_DEBUG.clear(); t1 = time.perf_counter()
        try:
            with contextlib.redirect_stdout(stream):
                smoothed, raw = fast_create_path.get_path_in_milliseconds(start, goal, terrain, lambda p: terrain.is_colliding(*p), force_loaded_graph=True)
            length = sum(math.dist(a, b) for a, b in zip(smoothed[:-1], smoothed[1:]))
            direct = math.dist(start, goal)
            result = {"status": "found", "route_length_m": length, "direct_distance_m": direct, "route_direct_ratio": length / direct}
        except Exception as exc:
            result = {"status": type(exc).__name__, "error": str(exc), "debug": fast_create_path.get_last_failure_debug()}
        rows.append({"mission": row["mission"], "original_error": row["error"], "full_graph": result, "elapsed_s": time.perf_counter()-t1})
        out.write_text(json.dumps({"full_load_s": time.perf_counter()-t0, "nodes": len(loaded["nodes"]), "edges": loaded["graph"].number_of_edges(), "rows": rows}, indent=2), encoding="utf-8")
        print(f"[FULL GRAPH] mission={row['mission']} status={result['status']}", flush=True)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--input", default="planning/benchmark_outputs/turkey_random_zones_ceiling_fixed_v5/summary.json")
    p.add_argument("--output", default="planning/benchmark_outputs/full_graph_failure_diagnosis.json")
    p.add_argument("--endpoint-max-candidates", type=int, default=8192)
    run(p.parse_args())


if __name__ == "__main__": main()
