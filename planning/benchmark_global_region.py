from __future__ import annotations

import argparse
import json
import math
import random
import sqlite3
import time
from contextlib import closing
from dataclasses import replace
from pathlib import Path

import networkx as nx
import numpy as np
import pandas as pd
from pyproj import Transformer
from shapely.geometry import LineString, shape

import fast_create_path
import pipeline_config
from global_terrain import GlobalTerrainMosaic

try:
    import matplotlib.pyplot as plt
except ImportError:
    plt = None


def make_config(args):
    return replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_roadmap_store=args.store,
        global_corridor_loading_enabled=bool(getattr(args, "corridor_loading", False)),
        global_corridor_tile_radius=int(getattr(args, "corridor_tile_radius", 1)),
        global_validate_edges_against_current_terrain=bool(getattr(args, "validate_edges", False)),
        global_query_backend=args.backend,
        launch_visualizer=False,
        output_json=str(Path(args.output_dir) / "saved_paths.json"),
        smoothed_csv=str(Path(args.output_dir) / "smoothed_path.csv"),
        smoothed_latlon_csv=str(Path(args.output_dir) / "smoothed_path_latlon.csv"),
    )


def apply_config(config):
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config


def make_terrain(config):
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


def coord_from_lonlat(terrain, lon, lat, z_extra, ceiling):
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


def xy_distance(a, b):
    return math.hypot(float(a[0]) - float(b[0]), float(a[1]) - float(b[1]))


def sample_mission(terrain, rng, min_distance_m, max_attempts=800):
    west, south, east, north = terrain.lonlat_bounds
    pad_lon = (east - west) * 0.08
    pad_lat = (north - south) * 0.08
    for _ in range(max_attempts):
        start_lon = rng.uniform(west + pad_lon, east - pad_lon)
        start_lat = rng.uniform(south + pad_lat, north - pad_lat)
        goal_lon = rng.uniform(west + pad_lon, east - pad_lon)
        goal_lat = rng.uniform(south + pad_lat, north - pad_lat)
        start = coord_from_lonlat(terrain, start_lon, start_lat, z_extra=20.0, ceiling=terrain.altitude_ceiling)
        goal = coord_from_lonlat(terrain, goal_lon, goal_lat, z_extra=35.0, ceiling=terrain.altitude_ceiling)
        if start is None or goal is None:
            continue
        if xy_distance(start, goal) < float(min_distance_m):
            continue
        return {
            "start": start,
            "goal": goal,
            "start_lon": float(start_lon),
            "start_lat": float(start_lat),
            "goal_lon": float(goal_lon),
            "goal_lat": float(goal_lat),
        }
    raise RuntimeError("Guvenli rastgele mission uretilemedi; bounds/restricted/tavan ayarlarini kontrol edin.")


def path_to_lonlat(terrain, path):
    if not path:
        return []
    reverse = Transformer.from_crs(terrain.dst_crs, terrain.src_crs, always_xy=True)
    arr = np.asarray(path, dtype=float)
    lon, lat = reverse.transform(arr[:, 0], arr[:, 1])
    return [[float(x), float(y), float(z)] for x, y, z in zip(lon, lat, arr[:, 2])]


def store_quality_report(store_path):
    with closing(sqlite3.connect(store_path)) as conn:
        tile_rows = conn.execute(
            """
            SELECT tile_id, west, south, east, north, node_count, edge_count, status
            FROM raster_tiles
            ORDER BY tile_id
            """
        ).fetchall()
        node_count = conn.execute("SELECT COUNT(*) FROM nodes").fetchone()[0]
        edge_count = conn.execute("SELECT COUNT(*) FROM edges").fetchone()[0]
        inter_edge_count = conn.execute(
            "SELECT COUNT(*) FROM edges WHERE edge_type = ?",
            ("inter_tile",),
        ).fetchone()[0]
        edge_rows = conn.execute("SELECT u, v FROM edges WHERE disabled_static = 0").fetchall()

    graph = nx.Graph()
    graph.add_edges_from((int(u), int(v)) for u, v in edge_rows)
    component_sizes = sorted((len(c) for c in nx.connected_components(graph)), reverse=True)
    largest = component_sizes[0] if component_sizes else 0
    rows = [
        {
            "tile_id": row[0],
            "west": float(row[1]),
            "south": float(row[2]),
            "east": float(row[3]),
            "north": float(row[4]),
            "node_count": int(row[5]),
            "edge_count": int(row[6]),
            "status": row[7],
        }
        for row in tile_rows
    ]
    return {
        "tile_count": len(tile_rows),
        "built_tile_count": sum(1 for row in rows if row["status"] == "built"),
        "node_count": int(node_count),
        "edge_count": int(edge_count),
        "inter_edge_count": int(inter_edge_count),
        "component_count": len(component_sizes),
        "largest_component_nodes": int(largest),
        "largest_component_ratio": 0.0 if node_count == 0 else float(largest) / float(node_count),
        "component_sizes_top10": component_sizes[:10],
        "tiles": rows,
    }


def restricted_features(path):
    if not path or not Path(path).exists():
        return []
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    if data.get("type") == "FeatureCollection":
        features = data.get("features", [])
    elif data.get("type") == "Feature":
        features = [data]
    else:
        features = [{"geometry": data, "properties": {}}]
    out = []
    for feature in features:
        geom = feature.get("geometry")
        if not geom:
            continue
        out.append(shape(geom))
    return out


def write_routes_geojson(features, output_path):
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f, indent=2)


def plot_routes(quality, route_features, restricted_geoms, output_path):
    if plt is None:
        print("!!! Plot atlandi: matplotlib kurulu degil.")
        return False
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    fig, ax = plt.subplots(figsize=(12, 10))

    for tile in quality["tiles"]:
        xs = [tile["west"], tile["east"], tile["east"], tile["west"], tile["west"]]
        ys = [tile["south"], tile["south"], tile["north"], tile["north"], tile["south"]]
        ax.plot(xs, ys, color="#9aa0a6", linewidth=0.6, alpha=0.65)
        ax.text(
            (tile["west"] + tile["east"]) / 2.0,
            (tile["south"] + tile["north"]) / 2.0,
            tile["tile_id"].split("_")[0],
            fontsize=6,
            color="#5f6368",
            ha="center",
            va="center",
            alpha=0.55,
        )

    for geom in restricted_geoms:
        geoms = list(geom.geoms) if hasattr(geom, "geoms") else [geom]
        for item in geoms:
            if item.geom_type == "Polygon":
                x, y = item.exterior.xy
                ax.fill(x, y, color="red", alpha=0.18)
                ax.plot(x, y, color="darkred", linewidth=0.8, alpha=0.7)

    palette = plt.cm.tab20(np.linspace(0, 1, 20))
    for idx, feature in enumerate(route_features):
        coords = np.asarray(feature["geometry"]["coordinates"], dtype=float)
        if coords.size == 0:
            continue
        props = feature["properties"]
        color = palette[idx % len(palette)]
        alpha = 0.82 if props["status"] == "ok" else 0.25
        ax.plot(coords[:, 0], coords[:, 1], color=color, linewidth=1.2, alpha=alpha)
        ax.scatter(coords[0, 0], coords[0, 1], color=color, s=18, marker="o", alpha=alpha)
        ax.scatter(coords[-1, 0], coords[-1, 1], color=color, s=28, marker="x", alpha=alpha)

    if quality["tiles"]:
        west = min(tile["west"] for tile in quality["tiles"])
        south = min(tile["south"] for tile in quality["tiles"])
        east = max(tile["east"] for tile in quality["tiles"])
        north = max(tile["north"] for tile in quality["tiles"])
        pad_x = (east - west) * 0.03
        pad_y = (north - south) * 0.03
        ax.set_xlim(west - pad_x, east + pad_x)
        ax.set_ylim(south - pad_y, north + pad_y)

    ax.set_title("Global Region Benchmark Routes")
    ax.set_xlabel("Longitude")
    ax.set_ylabel("Latitude")
    ax.grid(True, alpha=0.25, linestyle="--")
    fig.tight_layout()
    fig.savefig(output_path, dpi=220)
    plt.close(fig)
    return True


def run_benchmark(args):
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    config = make_config(args)
    apply_config(config)

    quality = store_quality_report(config.global_roadmap_store)
    with open(output_dir / "store_quality.json", "w", encoding="utf-8") as f:
        json.dump(quality, f, indent=2)
    pd.DataFrame(quality["tiles"]).to_csv(output_dir / "tile_quality.csv", index=False)

    startup_t0 = time.perf_counter()
    terrain = make_terrain(config)
    collision_fn = lambda p: terrain.is_colliding(p[0], p[1], p[2])
    if not config.global_corridor_loading_enabled:
        fast_create_path._ensure_global_sqlite_roadmap_loaded(terrain)
    for tile in terrain.tiles:
        lon = (tile["west"] + tile["east"]) / 2.0
        lat = (tile["south"] + tile["north"]) / 2.0
        x, y = terrain.transformer.transform(lon, lat)
        terrain.get_height(x, y)
    startup_s = time.perf_counter() - startup_t0

    rng = random.Random(args.seed)
    rows = []
    route_features = []
    for mission_idx in range(1, int(args.missions) + 1):
        mission = sample_mission(terrain, rng, min_distance_m=float(args.min_distance_km) * 1000.0)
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
            safe = fast_create_path.validate_path_against_terrain(smoothed, terrain, label=f"Global benchmark {mission_idx}")
            metrics = fast_create_path.calculate_metrics(smoothed, config.v_cruise, config.energy_params)
            if not safe:
                status = "invalid"
            coords = path_to_lonlat(terrain, smoothed)
            route_features.append({
                "type": "Feature",
                "properties": {
                    "mission": mission_idx,
                    "status": status,
                    "query_ms": profile.get("total_s", math.nan) * 1000.0,
                    "length_3d_m": metrics["length_3d"],
                    "energy_j": metrics["energy"],
                    "waypoints": len(smoothed),
                    "raw_waypoints": len(raw),
                },
                "geometry": {"type": "LineString", "coordinates": coords},
            })
        except Exception as exc:
            smoothed = []
            raw = []
            profile = {}
            metrics = {"length_3d": math.nan, "length_2d": math.nan, "energy": math.nan, "segments": 0}
            status = "failed"
            error = repr(exc)
            failure_debug = fast_create_path.get_last_failure_debug()
        else:
            failure_debug = {}

        query_s = time.perf_counter() - t0
        row = {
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
            "failure_debug": json.dumps(failure_debug, ensure_ascii=False) if failure_debug else "",
            "profile_total_ms": profile.get("total_s", math.nan) * 1000.0,
            "profile_endpoint_connect_ms": profile.get("endpoint_connect_s", math.nan) * 1000.0,
            "profile_graph_search_ms": profile.get("graph_search_s", math.nan) * 1000.0,
            "profile_array_astar_search_ms": profile.get("array_astar_search_s", math.nan) * 1000.0,
            "profile_networkx_graph_search_ms": profile.get("networkx_graph_search_s", math.nan) * 1000.0,
            "profile_shortcut_ms": profile.get("shortcut_s", math.nan) * 1000.0,
            "profile_smoothing_ms": profile.get("smoothing_s", math.nan) * 1000.0,
            "profile_validation_ms": profile.get("validation_s", math.nan) * 1000.0,
        }
        rows.append(row)
        print(
            f"[GLOBAL BENCH] mission {mission_idx:02d}/{args.missions} {status} | "
            f"query={row['query_ms']:.1f}ms search={row['profile_graph_search_ms']:.1f}ms "
            f"waypoints={row['waypoints']} length={row['length_3d_m'] / 1000.0 if math.isfinite(row['length_3d_m']) else math.nan:.1f}km"
        )

    df = pd.DataFrame(rows)
    df.to_csv(output_dir / "results.csv", index=False)
    write_routes_geojson(route_features, output_dir / "routes.geojson")
    plot_written = plot_routes(
        quality,
        route_features,
        restricted_features(config.restricted_geojson_path),
        output_dir / "routes_2d.png",
    )

    ok = df[df["status"] == "ok"]
    summary = {
        "startup_s": startup_s,
        "missions": int(len(df)),
        "ok": int(len(ok)),
        "failed_or_invalid": int(len(df) - len(ok)),
        "median_query_ms": None if ok.empty else float(ok["query_ms"].median()),
        "p95_query_ms": None if ok.empty else float(ok["query_ms"].quantile(0.95)),
        "median_graph_search_ms": None if ok.empty else float(ok["profile_graph_search_ms"].median()),
        "store_quality": {
            key: value
            for key, value in quality.items()
            if key != "tiles"
        },
    }
    with open(output_dir / "summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print(
        f"[GLOBAL BENCH SUMMARY] startup={startup_s:.2f}s ok={summary['ok']}/{summary['missions']} "
        f"median={summary['median_query_ms']:.1f}ms p95={summary['p95_query_ms']:.1f}ms"
        if summary["median_query_ms"] is not None
        else f"[GLOBAL BENCH SUMMARY] startup={startup_s:.2f}s ok=0/{summary['missions']}"
    )
    print(f"[GLOBAL BENCH] results: {output_dir / 'results.csv'}")
    print(f"[GLOBAL BENCH] routes: {output_dir / 'routes.geojson'}")
    if plot_written:
        print(f"[GLOBAL BENCH] plot: {output_dir / 'routes_2d.png'}")
    else:
        print("[GLOBAL BENCH] plot: skipped")
    print(f"[GLOBAL BENCH] quality: {output_dir / 'store_quality.json'}")


def main():
    parser = argparse.ArgumentParser(description="Benchmark a global SQLite region with route plots and store quality checks.")
    parser.add_argument("--store", default="global_region_test.sqlite")
    parser.add_argument("--missions", type=int, default=30)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--min-distance-km", type=float, default=80.0)
    parser.add_argument("--backend", choices=("array_astar", "array_dijkstra", "networkx_astar"), default="array_astar")
    parser.add_argument("--validate-edges", action="store_true", help="Validate all global edges against current terrain at startup.")
    parser.add_argument("--corridor-loading", action="store_true", help="Load only the start-goal tile corridor from SQLite.")
    parser.add_argument("--corridor-tile-radius", type=int, default=1)
    parser.add_argument("--output-dir", default="global_region_test_build/benchmark_global_region")
    args = parser.parse_args()
    run_benchmark(args)


if __name__ == "__main__":
    main()
