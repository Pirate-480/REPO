from __future__ import annotations

import argparse
import csv
import json
import math
import time
from dataclasses import asdict, dataclass
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np

import fast_create_path
import pipeline_config
from global_terrain import GlobalTerrainMosaic


@dataclass(frozen=True)
class MissionPoint:
    lon: float
    lat: float
    alt_msl: float | None = None


@dataclass(frozen=True)
class InitialState:
    speed_mps: float | None = None
    heading_deg: float | None = None


@dataclass(frozen=True)
class MissionRequest:
    start: MissionPoint
    goal: MissionPoint
    restricted_geojson_path: str | None = None
    initial_state: InitialState = InitialState()
    vehicle_radius_m: float = 0.0
    formation_radius_m: float = 0.0
    position_uncertainty_m: float = 0.0
    zone_extra_safety_margin_m: float = 0.0


@dataclass(frozen=True)
class MissionOutputs:
    waypoint_csv: str
    segment_csv: str
    parametric_json: str
    metadata_json: str
    plot_png: str | None


def _safe_coord_from_lonlat(terrain: GlobalTerrainMosaic, point: MissionPoint) -> list[float]:
    x, y = terrain.transformer.transform(float(point.lon), float(point.lat))
    ground = float(terrain.get_height(x, y))
    if not math.isfinite(ground):
        raise ValueError(f"Point is outside DEM coverage or ground height is invalid: lon={point.lon}, lat={point.lat}")

    min_alt = ground + float(terrain.clearance_margin) + 5.0
    if point.alt_msl is None:
        alt = min_alt
    else:
        alt = max(float(point.alt_msl), min_alt)
    if terrain.altitude_ceiling is not None:
        alt = min(alt, float(terrain.altitude_ceiling) - 1.0)

    coord = [float(x), float(y), float(alt)]
    if terrain.is_colliding(*coord):
        raise ValueError(f"Point cannot be placed at a safe altitude: lon={point.lon}, lat={point.lat}, alt_msl={alt}")
    return coord


def _segment_length(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.linalg.norm(b - a))


def _bearing_deg_from_xy(a: np.ndarray, b: np.ndarray) -> float:
    dx = float(b[0] - a[0])
    dy = float(b[1] - a[1])
    if abs(dx) < 1e-9 and abs(dy) < 1e-9:
        return 0.0
    return (math.degrees(math.atan2(dx, dy)) + 360.0) % 360.0


def _build_parametric_segments(path_xyz: list[list[float]], cruise_speed_mps: float) -> tuple[list[dict[str, Any]], list[float]]:
    points = np.asarray(path_xyz, dtype=float)
    speed = max(float(cruise_speed_mps), 1e-6)
    segments = []
    waypoint_times = [0.0]
    t0 = 0.0

    for idx in range(len(points) - 1):
        p0 = points[idx]
        p1 = points[idx + 1]
        delta = p1 - p0
        length_m = _segment_length(p0, p1)
        duration_s = length_m / speed
        t1 = t0 + duration_s
        velocity = delta / duration_s if duration_s > 1e-9 else np.zeros(3, dtype=float)
        segments.append(
            {
                "segment_index": idx,
                "t_start_s": t0,
                "t_end_s": t1,
                "duration_s": duration_s,
                "length_m": length_m,
                "x0": float(p0[0]),
                "y0": float(p0[1]),
                "z0": float(p0[2]),
                "x1": float(p1[0]),
                "y1": float(p1[1]),
                "z1": float(p1[2]),
                "vx_mps": float(velocity[0]),
                "vy_mps": float(velocity[1]),
                "vz_mps": float(velocity[2]),
                "heading_deg": _bearing_deg_from_xy(p0, p1),
                "equation": (
                    "p(t)=p0+((t-t_start)/(t_end-t_start))*(p1-p0), "
                    "t in [t_start,t_end]"
                ),
            }
        )
        t0 = t1
        waypoint_times.append(t0)
    return segments, waypoint_times


def _write_waypoints_csv(path: Path, terrain: GlobalTerrainMosaic, path_xyz: list[list[float]], waypoint_times: list[float]) -> None:
    arr = np.asarray(path_xyz, dtype=float)
    lons, lats = terrain._to_lonlat.transform(arr[:, 0], arr[:, 1])
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(
            f,
            fieldnames=[
                "waypoint_index",
                "time_s",
                "x",
                "y",
                "z",
                "longitude",
                "latitude",
                "altitude_msl",
            ],
        )
        writer.writeheader()
        for idx, point in enumerate(arr):
            writer.writerow(
                {
                    "waypoint_index": idx,
                    "time_s": waypoint_times[idx],
                    "x": float(point[0]),
                    "y": float(point[1]),
                    "z": float(point[2]),
                    "longitude": float(lons[idx]),
                    "latitude": float(lats[idx]),
                    "altitude_msl": float(point[2]),
                }
            )


def _write_segments_csv(path: Path, segments: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if not segments:
        return
    with path.open("w", newline="", encoding="utf-8") as f:
        fieldnames = [key for key in segments[0].keys() if key != "equation"] + ["equation"]
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(segments)


def _plot_route(path: Path, request: MissionRequest, terrain: GlobalTerrainMosaic, path_xyz: list[list[float]]) -> None:
    import matplotlib.pyplot as plt

    arr = np.asarray(path_xyz, dtype=float)
    lons, lats = terrain._to_lonlat.transform(arr[:, 0], arr[:, 1])
    path.parent.mkdir(parents=True, exist_ok=True)

    fig, ax = plt.subplots(figsize=(10, 8))
    for tile in terrain.tiles:
        xs = [tile["west"], tile["east"], tile["east"], tile["west"], tile["west"]]
        ys = [tile["south"], tile["south"], tile["north"], tile["north"], tile["south"]]
        ax.plot(xs, ys, color="#8a8f98", linewidth=0.6, alpha=0.45)
    ax.plot(lons, lats, color="#e74c3c", linewidth=2.2, label="route")
    ax.plot(
        [request.start.lon, request.goal.lon],
        [request.start.lat, request.goal.lat],
        color="#2c3e50",
        linestyle="--",
        linewidth=1.2,
        alpha=0.7,
        label="direct",
    )
    ax.scatter([request.start.lon], [request.start.lat], color="#2ecc71", s=70, edgecolors="black", linewidths=0.6, label="start")
    ax.scatter([request.goal.lon], [request.goal.lat], color="#3498db", s=70, edgecolors="black", linewidths=0.6, label="goal")
    ax.set_xlabel("Longitude")
    ax.set_ylabel("Latitude")
    ax.set_title("Mission Route")
    ax.grid(True, linewidth=0.4, alpha=0.25)
    ax.legend(loc="best")
    ax.set_aspect("equal", adjustable="box")
    fig.tight_layout()
    fig.savefig(path, dpi=220)
    plt.close(fig)


def _apply_runtime_config(store: str, request: MissionRequest, output_dir: Path, validate_edges: bool, corridor_loading: bool):
    config = replace(
        pipeline_config.CONFIG,
        global_planning_enabled=True,
        global_roadmap_store=str(store),
        global_corridor_loading_enabled=bool(corridor_loading),
        global_validate_edges_against_current_terrain=bool(validate_edges),
        launch_visualizer=False,
        restricted_geojson_path=request.restricted_geojson_path,
        vehicle_radius_m=float(request.vehicle_radius_m),
        formation_radius_m=float(request.formation_radius_m),
        position_uncertainty_m=float(request.position_uncertainty_m),
        zone_extra_safety_margin_m=float(request.zone_extra_safety_margin_m),
        output_json=str(output_dir / "mission_path.json"),
        smoothed_csv=str(output_dir / "waypoints.csv"),
        smoothed_latlon_csv=str(output_dir / "waypoints_latlon.csv"),
    )
    pipeline_config.CONFIG = config
    fast_create_path.CONFIG = config
    return config


def plan_mission(
    request: MissionRequest,
    store: str | Path = "global_region_7x7.validated.sqlite",
    output_dir: str | Path = "mission_pipeline_output",
    validate_edges: bool = False,
    corridor_loading: bool = False,
    make_plot: bool = True,
) -> MissionOutputs:
    """Run the global planning pipeline without depending on simulator internals."""

    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    config = _apply_runtime_config(str(store), request, output_dir, validate_edges, corridor_loading)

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

    # Keep the CSR edge mask and endpoint checks aligned with the terrain-side
    # GeoJSON obstacle, including the mission formation footprint.
    fast_create_path.clear_mission_restricted_zones()
    if request.restricted_geojson_path:
        from global_corridor_loader import geometry_from_geojson
        geometry = geometry_from_geojson(request.restricted_geojson_path, terrain.dst_crs)
        if geometry is not None:
            fast_create_path.add_mission_restricted_zone("mission_restricted_geojson", geometry)

    start = _safe_coord_from_lonlat(terrain, request.start)
    goal = _safe_coord_from_lonlat(terrain, request.goal)
    collision_fn = lambda p: terrain.is_colliding(p[0], p[1], p[2])

    t0 = time.perf_counter()
    smoothed, raw = fast_create_path.get_path_in_milliseconds(
        start,
        goal,
        terrain,
        collision_fn,
        force_loaded_graph=False,
    )
    valid = fast_create_path.validate_path_against_terrain(smoothed, terrain, label="Mission pipeline path")
    if not valid:
        raise RuntimeError("Global planner returned a path that failed final terrain/restricted validation.")

    segments, waypoint_times = _build_parametric_segments(smoothed, config.v_cruise)
    waypoint_csv = output_dir / "waypoints.csv"
    segment_csv = output_dir / "parametric_segments.csv"
    parametric_json = output_dir / "parametric_path.json"
    metadata_json = output_dir / "mission_metadata.json"
    plot_png = output_dir / "route_2d.png" if make_plot else None

    _write_waypoints_csv(waypoint_csv, terrain, smoothed, waypoint_times)
    _write_segments_csv(segment_csv, segments)
    with parametric_json.open("w", encoding="utf-8") as f:
        json.dump(
            {
                "parameter": "t_seconds",
                "model": "piecewise_linear",
                "crs": str(terrain.dst_crs),
                "equation": "p_i(t)=p0_i+((t-t_start_i)/(t_end_i-t_start_i))*(p1_i-p0_i)",
                "segments": segments,
            },
            f,
            indent=2,
        )
    if plot_png is not None:
        _plot_route(plot_png, request, terrain, smoothed)

    metrics = fast_create_path.calculate_metrics(smoothed, config.v_cruise, config.energy_params)
    metadata = {
        "request": {
            "start": asdict(request.start),
            "goal": asdict(request.goal),
            "restricted_geojson_path": request.restricted_geojson_path,
            "initial_state": asdict(request.initial_state),
        },
        "store": str(Path(store).resolve()),
        "outputs": {
            "waypoint_csv": str(waypoint_csv),
            "segment_csv": str(segment_csv),
            "parametric_json": str(parametric_json),
            "plot_png": None if plot_png is None else str(plot_png),
        },
        "runtime": {
            "validate_edges": bool(validate_edges),
            "corridor_loading": bool(corridor_loading),
            "planning_wall_s": time.perf_counter() - t0,
            "profile": fast_create_path.get_last_query_profile(),
        },
        "path": {
            "waypoints": len(smoothed),
            "raw_waypoints": len(raw),
            "duration_s_at_cruise_speed": waypoint_times[-1] if waypoint_times else 0.0,
            "metrics": metrics,
            "valid": bool(valid),
        },
        "integration_notes": {
            "coordinate_frame": "waypoints.csv includes both planner metric x/y/z and WGS84 longitude/latitude/altitude_msl",
            "parametric_path": "piecewise linear in planner metric CRS, parameterized by seconds at config.v_cruise",
            "initial_state": "stored for backend handoff; not yet used to alter route generation",
        },
    }
    with metadata_json.open("w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=2)

    return MissionOutputs(
        waypoint_csv=str(waypoint_csv),
        segment_csv=str(segment_csv),
        parametric_json=str(parametric_json),
        metadata_json=str(metadata_json),
        plot_png=None if plot_png is None else str(plot_png),
    )


def _point_from_args(prefix: str, args) -> MissionPoint:
    lon = getattr(args, f"{prefix}_lon")
    lat = getattr(args, f"{prefix}_lat")
    alt = getattr(args, f"{prefix}_alt")
    return MissionPoint(lon=float(lon), lat=float(lat), alt_msl=None if alt is None else float(alt))


def _request_from_json(path: str | Path) -> MissionRequest:
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    start = data["start"]
    goal = data["goal"]
    initial = data.get("initial_state") or {}
    return MissionRequest(
        start=MissionPoint(float(start["lon"]), float(start["lat"]), None if start.get("alt_msl", start.get("alt")) is None else float(start.get("alt_msl", start.get("alt")))),
        goal=MissionPoint(float(goal["lon"]), float(goal["lat"]), None if goal.get("alt_msl", goal.get("alt")) is None else float(goal.get("alt_msl", goal.get("alt")))),
        restricted_geojson_path=data.get("restricted_geojson_path"),
        initial_state=InitialState(
            speed_mps=None if initial.get("speed_mps") is None else float(initial.get("speed_mps")),
            heading_deg=None if initial.get("heading_deg") is None else float(initial.get("heading_deg")),
        ),
        vehicle_radius_m=float(data.get("vehicle_radius_m", 0.0)),
        formation_radius_m=float(data.get("formation_radius_m", 0.0)),
        position_uncertainty_m=float(data.get("position_uncertainty_m", 0.0)),
        zone_extra_safety_margin_m=float(data.get("zone_extra_safety_margin_m", 0.0)),
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Single-command global mission planning pipeline.")
    parser.add_argument("--request-json", help="Optional JSON request. CLI point args are ignored when this is provided.")
    parser.add_argument("--store", default="global_region_7x7.validated.sqlite")
    parser.add_argument("--output-dir", default="mission_pipeline_output")
    parser.add_argument("--start-lon", type=float)
    parser.add_argument("--start-lat", type=float)
    parser.add_argument("--start-alt", type=float, help="MSL altitude in meters. Defaults to safe terrain clearance.")
    parser.add_argument("--goal-lon", type=float)
    parser.add_argument("--goal-lat", type=float)
    parser.add_argument("--goal-alt", type=float, help="MSL altitude in meters. Defaults to safe terrain clearance.")
    parser.add_argument("--restricted-geojson", default=None, help="Mission no-fly/restricted GeoJSON. Default: none.")
    parser.add_argument("--initial-speed-mps", type=float, default=None)
    parser.add_argument("--initial-heading-deg", type=float, default=None)
    parser.add_argument("--vehicle-radius-m", type=float, default=0.0)
    parser.add_argument("--formation-radius-m", type=float, default=0.0)
    parser.add_argument("--position-uncertainty-m", type=float, default=0.0)
    parser.add_argument("--zone-extra-safety-margin-m", type=float, default=0.0)
    parser.add_argument("--validate-edges", action="store_true")
    parser.add_argument("--corridor-loading", action="store_true")
    parser.add_argument("--no-plot", action="store_true")
    args = parser.parse_args()

    if args.request_json:
        request = _request_from_json(args.request_json)
        if args.restricted_geojson is not None:
            request = MissionRequest(
                start=request.start,
                goal=request.goal,
                restricted_geojson_path=args.restricted_geojson,
                initial_state=request.initial_state,
                vehicle_radius_m=request.vehicle_radius_m,
                formation_radius_m=request.formation_radius_m,
                position_uncertainty_m=request.position_uncertainty_m,
                zone_extra_safety_margin_m=request.zone_extra_safety_margin_m,
            )
    else:
        required = [args.start_lon, args.start_lat, args.goal_lon, args.goal_lat]
        if any(value is None for value in required):
            parser.error("--start-lon --start-lat --goal-lon --goal-lat are required unless --request-json is used")
        request = MissionRequest(
            start=_point_from_args("start", args),
            goal=_point_from_args("goal", args),
            restricted_geojson_path=args.restricted_geojson,
            initial_state=InitialState(args.initial_speed_mps, args.initial_heading_deg),
            vehicle_radius_m=args.vehicle_radius_m,
            formation_radius_m=args.formation_radius_m,
            position_uncertainty_m=args.position_uncertainty_m,
            zone_extra_safety_margin_m=args.zone_extra_safety_margin_m,
        )

    outputs = plan_mission(
        request,
        store=args.store,
        output_dir=args.output_dir,
        validate_edges=bool(args.validate_edges),
        corridor_loading=bool(args.corridor_loading),
        make_plot=not bool(args.no_plot),
    )
    print("[OK] Mission pipeline complete")
    print(f"  waypoints: {outputs.waypoint_csv}")
    print(f"  parametric segments: {outputs.segment_csv}")
    print(f"  parametric json: {outputs.parametric_json}")
    print(f"  metadata: {outputs.metadata_json}")
    if outputs.plot_png:
        print(f"  plot: {outputs.plot_png}")


if __name__ == "__main__":
    main()
