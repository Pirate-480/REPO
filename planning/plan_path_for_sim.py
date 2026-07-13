from __future__ import annotations

import argparse
import json
import math
from dataclasses import replace
from pathlib import Path

import numpy as np
import pandas as pd

import fast_create_path
import pipeline_config
from global_terrain import GlobalTerrainMosaic


def _coord_from_lonlat(terrain, point):
    lon = float(point["lon"])
    lat = float(point["lat"])
    requested_alt = float(point["alt"])
    x, y = terrain.transformer.transform(lon, lat)
    ground = terrain.get_height(x, y)
    if not math.isfinite(ground):
        raise ValueError(f"Nokta global DEM kapsami disinda veya zemin okunamadi: lat={lat}, lon={lon}")

    min_alt = ground + terrain.clearance_margin + 5.0
    alt = max(requested_alt, min_alt)
    if terrain.altitude_ceiling is not None:
        alt = min(alt, float(terrain.altitude_ceiling) - 1.0)
    coord = [float(x), float(y), float(alt)]
    if terrain.is_colliding(*coord):
        raise ValueError(f"Nokta guvenli irtifaya yerlestirilemedi: lat={lat}, lon={lon}, alt={alt}")
    return coord


def main():
    parser = argparse.ArgumentParser(description="Plan a global path for the kinematik simulator.")
    parser.add_argument("--request", required=True)
    parser.add_argument("--store", required=True)
    parser.add_argument("--output-csv", required=True)
    parser.add_argument("--output-latlon-csv", required=True)
    parser.add_argument("--output-meta", required=True)
    parser.add_argument("--validate-edges", action="store_true")
    args = parser.parse_args()

    with open(args.request, "r", encoding="utf-8") as f:
        request = json.load(f)

    config = replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_roadmap_store=args.store,
        global_corridor_loading_enabled=True,
        global_validate_edges_against_current_terrain=bool(args.validate_edges),
        launch_visualizer=False,
        restricted_geojson_path=request.get("restricted_geojson_path"),
        vehicle_radius_m=float(request.get("vehicle_radius_m", 0.0)),
        formation_radius_m=float(request.get("formation_radius_m", 0.0)),
        position_uncertainty_m=float(request.get("position_uncertainty_m", 0.0)),
        zone_extra_safety_margin_m=float(request.get("zone_extra_safety_margin_m", 0.0)),
        smoothed_csv=args.output_csv,
        smoothed_latlon_csv=args.output_latlon_csv,
    )
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config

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
    fast_create_path.clear_mission_restricted_zones()
    if config.restricted_geojson_path:
        from global_corridor_loader import geometry_from_geojson
        geometry = geometry_from_geojson(config.restricted_geojson_path, terrain.dst_crs)
        if geometry is not None:
            fast_create_path.add_mission_restricted_zone("mission_restricted_geojson", geometry)
    start = _coord_from_lonlat(terrain, request["start"])
    goal = _coord_from_lonlat(terrain, request["goal"])
    collision_fn = lambda p: terrain.is_colliding(p[0], p[1], p[2])

    smoothed, raw = fast_create_path.get_path_in_milliseconds(start, goal, terrain, collision_fn)
    if not fast_create_path.validate_path_against_terrain(smoothed, terrain, label="Simulator global path"):
        raise RuntimeError("Simulator icin guvenli global rota uretilemedi.")

    output_csv = Path(args.output_csv)
    output_csv.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(smoothed, columns=["x", "y", "z"]).to_csv(output_csv, index=False)

    arr = np.asarray(smoothed, dtype=float)
    lons, lats = terrain._to_lonlat.transform(arr[:, 0], arr[:, 1])
    pd.DataFrame({
        "latitude": lats,
        "longitude": lons,
        "altitude_msl": arr[:, 2],
    }).to_csv(args.output_latlon_csv, index=False)

    meta = {
        "dst_crs": str(terrain.dst_crs),
        "waypoints": int(len(smoothed)),
        "raw_waypoints": int(len(raw)),
        "profile": fast_create_path.get_last_query_profile(),
        "store": str(Path(args.store).resolve()),
        "validate_edges": bool(args.validate_edges),
    }
    with open(args.output_meta, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
