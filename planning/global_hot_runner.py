from __future__ import annotations

import argparse
import math
import random
import time
from dataclasses import replace
from pathlib import Path

import numpy as np
import pandas as pd

import fast_create_path
import pipeline_config
from global_terrain import GlobalTerrainMosaic


def _make_config(args):
    return replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_roadmap_store=args.store,
        global_corridor_loading_enabled=bool(getattr(args, "corridor_loading", False)),
        global_corridor_tile_radius=int(getattr(args, "corridor_tile_radius", 1)),
        global_query_backend=args.backend,
        launch_visualizer=False,
        output_json=str(Path(args.output_dir) / "hot_saved_paths.json"),
        smoothed_csv=str(Path(args.output_dir) / "hot_smoothed_path.csv"),
        smoothed_latlon_csv=str(Path(args.output_dir) / "hot_smoothed_path_latlon.csv"),
    )


def _apply_config(config):
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config


def _make_terrain(config):
    terrain = GlobalTerrainMosaic(
        config.global_roadmap_store,
        clearance_margin=config.clearance_margin,
        gamma_max_deg=config.gamma_max_deg,
        horizontal_safety_distance=config.effective_horizontal_safety_distance_m,
        restricted_geojson_path=config.restricted_geojson_path,
        restricted_area_height=(
            config.absolute_altitude_ceiling_msl + config.restricted_area_height_buffer
            if config.absolute_altitude_ceiling_msl is not None
            else None
        ),
        cache_size=config.global_terrain_cache_size,
    )
    terrain.altitude_ceiling = config.absolute_altitude_ceiling_msl
    return terrain


def _coord_from_lonlat(terrain, lon, lat, z_extra, ceiling):
    x, y = terrain.transformer.transform(float(lon), float(lat))
    ground = terrain.get_height(x, y)
    if not math.isfinite(ground):
        return None
    z = float(ground) + terrain.clearance_margin + float(z_extra)
    if ceiling is not None:
        z = min(z, float(ceiling) - 1.0)
    coord = [float(x), float(y), float(z)]
    if terrain.is_colliding(*coord):
        return None
    return coord


def _xy_distance(a, b):
    return math.hypot(float(a[0]) - float(b[0]), float(a[1]) - float(b[1]))


def _sample_mission(terrain, rng, min_distance_m, max_attempts=500):
    west, south, east, north = terrain.lonlat_bounds
    pad_lon = (east - west) * 0.08
    pad_lat = (north - south) * 0.08
    for _ in range(max_attempts):
        start_lon = rng.uniform(west + pad_lon, east - pad_lon)
        start_lat = rng.uniform(south + pad_lat, north - pad_lat)
        goal_lon = rng.uniform(west + pad_lon, east - pad_lon)
        goal_lat = rng.uniform(south + pad_lat, north - pad_lat)
        start = _coord_from_lonlat(terrain, start_lon, start_lat, z_extra=20.0, ceiling=terrain.altitude_ceiling)
        goal = _coord_from_lonlat(terrain, goal_lon, goal_lat, z_extra=35.0, ceiling=terrain.altitude_ceiling)
        if start is None or goal is None:
            continue
        if _xy_distance(start, goal) < float(min_distance_m):
            continue
        return {
            "start": start,
            "goal": goal,
            "start_lon": start_lon,
            "start_lat": start_lat,
            "goal_lon": goal_lon,
            "goal_lat": goal_lat,
        }
    raise RuntimeError("Guvenli rastgele mission uretilemedi; bounds/restricted/tavan ayarlarini kontrol edin.")


def run_hot_benchmark(args):
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    config = _make_config(args)
    _apply_config(config)

    startup_t0 = time.perf_counter()
    terrain = _make_terrain(config)
    collision_fn = lambda p: terrain.is_colliding(p[0], p[1], p[2])
    if not config.global_corridor_loading_enabled:
        fast_create_path._ensure_global_sqlite_roadmap_loaded(terrain)

    # Warm the DEM cache at tile centers so query timings are closer to hot-service behavior.
    for tile in terrain.tiles:
        lon = (tile["west"] + tile["east"]) / 2.0
        lat = (tile["south"] + tile["north"]) / 2.0
        x, y = terrain.transformer.transform(lon, lat)
        terrain.get_height(x, y)

    startup_s = time.perf_counter() - startup_t0
    print(f"[HOT] startup complete: {startup_s:.3f}s | backend={config.global_query_backend}")

    rng = random.Random(args.seed)
    rows = []
    for mission_idx in range(1, int(args.missions) + 1):
        mission = _sample_mission(terrain, rng, min_distance_m=float(args.min_distance_km) * 1000.0)
        t0 = time.perf_counter()
        status = "ok"
        error = ""
        try:
            smoothed, raw = fast_create_path.get_path_in_milliseconds(
                mission["start"],
                mission["goal"],
                terrain,
                collision_fn,
                force_loaded_graph=not config.global_corridor_loading_enabled,
            )
            profile = fast_create_path.get_last_query_profile()
            valid = fast_create_path.validate_path_against_terrain(smoothed, terrain, label=f"Hot mission {mission_idx}")
            metrics = fast_create_path.calculate_metrics(smoothed, config.v_cruise, config.energy_params)
            if not valid:
                status = "invalid"
        except Exception as exc:
            smoothed = []
            raw = []
            profile = {}
            metrics = {"length_3d": math.nan, "length_2d": math.nan, "energy": math.nan, "segments": 0}
            status = "failed"
            error = str(exc)

        query_s = time.perf_counter() - t0
        rows.append({
            "mission": mission_idx,
            "status": status,
            "query_s": query_s,
            "query_ms": query_s * 1000.0,
            "start_lon": mission["start_lon"],
            "start_lat": mission["start_lat"],
            "goal_lon": mission["goal_lon"],
            "goal_lat": mission["goal_lat"],
            "waypoints": len(smoothed),
            "raw_waypoints": len(raw),
            "length_3d_m": metrics["length_3d"],
            "length_2d_m": metrics["length_2d"],
            "energy_j": metrics["energy"],
            "segments": metrics["segments"],
            "error": error,
            "profile_total_ms": profile.get("total_s", math.nan) * 1000.0,
            "profile_endpoint_connect_ms": profile.get("endpoint_connect_s", math.nan) * 1000.0,
            "profile_graph_search_ms": profile.get("graph_search_s", math.nan) * 1000.0,
            "profile_array_astar_search_ms": profile.get("array_astar_search_s", math.nan) * 1000.0,
            "profile_array_graph_search_ms": profile.get("array_graph_search_s", math.nan) * 1000.0,
            "profile_networkx_graph_search_ms": profile.get("networkx_graph_search_s", math.nan) * 1000.0,
            "profile_array_nodes": profile.get("array_nodes", math.nan),
            "profile_array_allowed_nodes": profile.get("array_allowed_nodes", math.nan),
            "profile_array_expanded_nodes": profile.get("array_expanded_nodes", math.nan),
            "profile_array_heap_pushes": profile.get("array_heap_pushes", math.nan),
            "profile_array_heap_pops": profile.get("array_heap_pops", math.nan),
            "profile_array_edge_relaxations": profile.get("array_edge_relaxations", math.nan),
            "profile_graph_attempt_total_ms": profile.get("graph_attempt_total_s", math.nan) * 1000.0,
            "profile_shortcut_ms": profile.get("shortcut_s", math.nan) * 1000.0,
            "profile_pre_smooth_cleanup_ms": profile.get("pre_smooth_cleanup_s", math.nan) * 1000.0,
            "profile_smoothing_ms": profile.get("smoothing_s", math.nan) * 1000.0,
            "profile_post_smooth_cleanup_ms": profile.get("post_smooth_cleanup_s", math.nan) * 1000.0,
            "profile_validation_ms": profile.get("validation_s", math.nan) * 1000.0,
        })
        print(
            f"[HOT] mission {mission_idx:02d}/{args.missions} {status} | "
            f"query={query_s * 1000.0:.1f}ms waypoints={len(smoothed)} "
            f"length={metrics['length_3d'] / 1000.0 if math.isfinite(metrics['length_3d']) else math.nan:.2f}km "
            f"endpoint={profile.get('endpoint_connect_s', math.nan) * 1000.0:.1f}ms "
            f"search={profile.get('graph_search_s', math.nan) * 1000.0:.1f}ms "
            f"smooth={profile.get('smoothing_s', math.nan) * 1000.0:.1f}ms"
        )

    df = pd.DataFrame(rows)
    results_path = output_dir / "global_hot_runner_results.csv"
    df.to_csv(results_path, index=False)

    ok = df[df["status"] == "ok"]
    if len(ok):
        median_ms = float(ok["query_ms"].median())
        p95_ms = float(ok["query_ms"].quantile(0.95))
    else:
        median_ms = math.nan
        p95_ms = math.nan
    print(
        f"[HOT SUMMARY] startup={startup_s:.3f}s ok={len(ok)}/{len(df)} "
        f"median={median_ms:.1f}ms p95={p95_ms:.1f}ms"
    )
    if len(ok):
        profile_cols = [
            "profile_endpoint_connect_ms",
            "profile_graph_search_ms",
            "profile_shortcut_ms",
            "profile_smoothing_ms",
            "profile_validation_ms",
        ]
        med = ok[profile_cols].median(numeric_only=True)
        print(
            "[HOT PROFILE MEDIAN] "
            + " ".join(f"{name.replace('profile_', '').replace('_ms', '')}={value:.1f}ms" for name, value in med.items())
        )
    print(f"[HOT SUMMARY] results: {results_path}")
    return df


def main():
    parser = argparse.ArgumentParser(description="Run repeated hot queries against the global fast_create_path backend.")
    parser.add_argument("--store", default=pipeline_config.CONFIG.global_roadmap_store)
    parser.add_argument("--missions", type=int, default=10)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--min-distance-km", type=float, default=80.0)
    parser.add_argument("--output-dir", default="benchmark_turkey/hot_global")
    parser.add_argument("--corridor-loading", action="store_true", help="Load only the start-goal tile corridor from SQLite.")
    parser.add_argument("--corridor-tile-radius", type=int, default=pipeline_config.CONFIG.global_corridor_tile_radius)
    parser.add_argument(
        "--backend",
        choices=("array_astar", "array_dijkstra", "networkx_astar"),
        default=pipeline_config.CONFIG.global_query_backend,
        help="Runtime graph-search backend to benchmark.",
    )
    args = parser.parse_args()
    run_hot_benchmark(args)


if __name__ == "__main__":
    main()
