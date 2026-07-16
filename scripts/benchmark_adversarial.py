"""Deterministik, adversaryal rota-kalitesi benchmark'i (Yol Haritasi Paket 0).

Erciyes DEM/store'u uzerinde bes problem sinifi calistirir: alcak irtifa,
dar NFZ koridoru, zorunlu dikey katman gecisi, cok-waypoint kavsaklari ve
endpoint attachment geometrisi. Cikti, sonraki C/D/E paketlerinin karsilastirma
tabani olan JSON dosyasidir.

Kullanim:
    py -3.14 scripts/benchmark_adversarial.py
    py -3.14 scripts/benchmark_adversarial.py --output artifacts/baseline.json
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path
from typing import Iterable

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from route_core.config import PlannerConfig
from route_core.gridgraph import climb_offsets
from route_core.offline import make_dem_terrain_fn
from route_core.service import PlannerService
from route_core.store import CSRStore
from route_core.terrain import wgs84_to_metric
from route_core.tileprovider import SQLiteTileProvider
from route_core.zones import NoFlyZone

SEED = 20260716
ROOT = Path(__file__).resolve().parents[1]
DEM_DIR = ROOT / "COP90_hh_subset_34N_43N_24E_45E"
DEFAULT_OUTPUT = ROOT / "artifacts" / "adversarial_baseline_2026-07-16.json"


def _angle_deg(a: np.ndarray, b: np.ndarray) -> float | None:
    """Iki 2B yon vektorunun kucuk acisini derece olarak dondurur."""
    na, nb = np.linalg.norm(a), np.linalg.norm(b)
    if na < 1e-9 or nb < 1e-9:
        return None
    cosine = float(np.clip(np.dot(a, b) / (na * nb), -1.0, 1.0))
    return math.degrees(math.acos(cosine))


def route_polyline(route: Iterable[dict]) -> np.ndarray:
    """JSON rota segmentlerini metrik, orneklenmis bir nokta dizisine acar."""
    out: list[np.ndarray] = []
    for seg in route:
        if seg["type"] == "line":
            pts = np.asarray([seg["from"], seg["to"]], dtype=np.float64)
        elif seg["type"] == "arc":
            sweep = float(seg["end_angle"] - seg["start_angle"])
            radius = float(seg["radius"])
            n = max(3, int(math.ceil(abs(sweep) * radius / 20.0)) + 1)
            angles = np.linspace(seg["start_angle"], seg["end_angle"], n)
            center = np.asarray(seg["center"], dtype=np.float64)
            pts = np.column_stack((
                center[0] + radius * np.cos(angles),
                center[1] + radius * np.sin(angles),
                np.full(n, float(seg["z"])),
            ))
        else:
            raise ValueError(f"bilinmeyen rota segmenti: {seg['type']!r}")
        if out and np.allclose(out[-1][-1], pts[0], atol=1e-6):
            pts = pts[1:]
        if len(pts):
            out.append(pts)
    return np.concatenate(out) if out else np.zeros((0, 3), dtype=np.float64)


def route_metrics(result: dict) -> dict:
    """Paket 0 kalite metriklerini READY ya da FAILED plan sonucundan cikarir."""
    if result["state"] != "READY":
        return {"state": "FAILED", "error": result["error_details"]}

    points = route_polyline(result["route"])
    deltas = np.diff(points, axis=0)
    horizontal = np.linalg.norm(deltas[:, :2], axis=1)
    nonzero = horizontal > 1e-6
    headings = deltas[nonzero, :2]
    turns = [
        angle for angle in (
            _angle_deg(headings[i - 1], headings[i]) for i in range(1, len(headings))
        ) if angle is not None
    ]
    direct = points[-1, :2] - points[0, :2]
    arc_radii = [float(seg["radius"]) for seg in result["route"] if seg["type"] == "arc"]
    gamma = np.degrees(np.arctan2(np.abs(deltas[:, 2]), np.maximum(horizontal, 1e-9)))
    vertical = np.abs(deltas[:, 2]) > 1e-6

    return {
        "state": "READY",
        "min_turn_radius_m": round(min(arc_radii), 3) if arc_radii else None,
        "sharp_turn_count": int(sum(angle > 1.0 for angle in turns)),
        "max_turn_angle_deg": round(max(turns), 3) if turns else 0.0,
        "endpoint_first_leg_angle_deg": _rounded_angle(_angle_deg(headings[0], direct)),
        "endpoint_last_leg_angle_deg": _rounded_angle(_angle_deg(headings[-1], direct)),
        "vertical_profile": {
            "layer_transition_count": int(np.count_nonzero(vertical)),
            "ramp_segment_count": int(np.count_nonzero(vertical & (horizontal > 1e-6))),
            "max_gamma_deg": round(float(np.max(gamma)), 3) if len(gamma) else 0.0,
        },
        # Paket B henuz koridor genisletme politikasi icermiyor. Bu alan, sonraki
        # pakette ayni semayla gercek deneme sayisina donusecek taban sayactir.
        "corridor_widening_count": 0,
        "n_route_points": int(len(points)),
    }


def _rounded_angle(value: float | None) -> float | None:
    return round(value, 3) if value is not None else None


def _point(terrain, x: float, y: float, cfg: PlannerConfig, extra_m: float = 30.0) -> tuple[float, float, float]:
    z = terrain.sample_one(x, y) + cfg.vertical_clearance_m + extra_m
    if z > cfg.ceiling_m:
        raise ValueError(f"benchmark endpoint ceiling'i asiyor: {z:.1f} m > {cfg.ceiling_m:.1f} m")
    return (float(x), float(y), float(z))


def _run_leg(svc: PlannerService, start, goal, mission_id: str) -> dict:
    return svc.plan(start, goal, mission_id=mission_id)


def _run_case(svc: PlannerService, name: str, start, goal, zones: list[NoFlyZone] | None = None) -> dict:
    zones = zones or []
    for zone in zones:
        svc.add_zone(zone)
    try:
        result = _run_leg(svc, start, goal, f"adversarial-{name}")
    finally:
        for zone in zones:
            svc.remove_zone(zone.zone_id)
    return {
        "name": name,
        "start": list(start),
        "goal": list(goal),
        "zones": [zone.zone_id for zone in zones],
        "plan": _plan_summary(result),
        "result": route_metrics(result),
        "timings": result["stats"].get("timings", {}),
    }


def _run_waypoint_case(svc: PlannerService, points: list[tuple[float, float, float]]) -> dict:
    legs = [_run_leg(svc, a, b, f"adversarial-waypoint-{i}") for i, (a, b) in enumerate(zip(points, points[1:]))]
    metrics = [route_metrics(result) for result in legs]
    junction_angles: list[float] = []
    for left, right in zip(legs, legs[1:]):
        if left["state"] != "READY" or right["state"] != "READY":
            continue
        left_points, right_points = route_polyline(left["route"]), route_polyline(right["route"])
        angle = _angle_deg(left_points[-1, :2] - left_points[-2, :2], right_points[1, :2] - right_points[0, :2])
        if angle is not None:
            junction_angles.append(round(angle, 3))
    return {
        "name": "multi_waypoint_junctions",
        "waypoints": [list(point) for point in points],
        "legs": metrics,
        "leg_plans": [_plan_summary(result) for result in legs],
        "waypoint_junction_angles_deg": junction_angles,
        "corridor_widening_count": 0,
    }


def _plan_summary(result: dict) -> dict:
    """Format/maliyet regresyonu icin rota sonucunun kucuk, JSON-uyumlu ozeti."""
    return {
        "state": result["state"],
        "total_length_m": result["total_length_m"],
        "total_energy": result["total_energy"],
        "route_direct_ratio": result["route_direct_ratio"],
    }


def grid_transition_validation(graph, cfg: PlannerConfig) -> dict:
    """500 m katmanlar icin gamma-uyumlu rampa edge'lerinin kanitini cikarir."""
    layers = np.asarray(cfg.alt_layers_m, dtype=np.float64)
    if len(layers) < 2:
        return {"valid": True, "reason": "tek irtifa katmani"}
    step = float(layers[1] - layers[0])
    required_horizontal = step / math.tan(cfg.max_gamma_rad)
    offsets = climb_offsets(cfg, step)
    shortest_offset = min(math.hypot(di, dj) for di, dj in offsets)
    src = np.repeat(np.arange(graph.n_nodes), np.diff(graph.indptr))
    dst = graph.indices
    delta = graph.xyz[dst] - graph.xyz[src]
    horizontal = np.linalg.norm(delta[:, :2], axis=1)
    transition = np.isclose(np.abs(delta[:, 2]), step)
    ramp_horizontal = horizontal[transition]
    ramp_gamma = np.degrees(np.arctan2(np.abs(delta[transition, 2]), ramp_horizontal))
    return {
        "valid": bool(len(ramp_horizontal) and np.all(ramp_gamma <= cfg.max_gamma_deg + 1e-9)),
        "layer_step_m": step,
        "required_horizontal_m": round(required_horizontal, 3),
        "shortest_configured_offset_columns": round(shortest_offset, 3),
        "shortest_configured_horizontal_m": round(shortest_offset * cfg.grid_spacing_m, 3),
        "generated_transition_edge_count": int(np.count_nonzero(transition)),
        "generated_min_horizontal_m": round(float(np.min(ramp_horizontal)), 3) if len(ramp_horizontal) else None,
        "generated_max_gamma_deg": round(float(np.max(ramp_gamma)), 3) if len(ramp_gamma) else None,
    }


def run_benchmark(db_path: Path, output: Path) -> dict:
    """Erciyes eteklerindeki sabit koordinatlarla benchmark'i calistirir."""
    cfg = PlannerConfig()
    store_meta = CSRStore(db_path).read_meta()
    provider = SQLiteTileProvider(db_path)
    terrain_fn = make_dem_terrain_fn(DEM_DIR, cfg)
    svc = PlannerService(provider, terrain_fn, cfg)
    cx, cy = wgs84_to_metric(cfg).transform(35.45, 38.53)
    terrain = terrain_fn((cx - 55_000, cy - 55_000, cx + 55_000, cy + 55_000))

    # Bu noktalar Erciyes'in alcak eteklerini cevreler; irtifalari her calismada
    # ayni DEM'den hesaplanir, dolayisiyla sabit seed ile tamamen deterministiktir.
    west = _point(terrain, cx - 30_000, cy - 20_000, cfg)
    east = _point(terrain, cx + 30_000, cy, cfg)
    south_west = _point(terrain, cx - 30_000, cy - 30_000, cfg)
    south_east = _point(terrain, cx + 30_000, cy - 30_000, cfg)
    north_west = _point(terrain, cx - 20_000, cy + 20_000, cfg)
    north_east = _point(terrain, cx + 30_000, cy + 20_000, cfg)

    corridor_zones = [
        NoFlyZone("corridor-north", [(cx - 10_000, cy - 19_000), (cx + 10_000, cy - 19_000),
                                     (cx + 10_000, cy + 35_000), (cx - 10_000, cy + 35_000)]),
        NoFlyZone("corridor-south", [(cx - 10_000, cy - 35_000), (cx + 10_000, cy - 35_000),
                                     (cx + 10_000, cy - 21_000), (cx - 10_000, cy - 21_000)]),
    ]
    climb_wall = NoFlyZone(
        "low-altitude-climb-wall",
        [(cx - 4_000, cy - 100_000), (cx + 4_000, cy - 100_000),
         (cx + 4_000, cy + 100_000), (cx - 4_000, cy + 100_000)],
        zmax=2_000.0,
    )

    started = time.time()
    cases = [
        _run_case(svc, "low_altitude_rugged_terrain", west, east),
        _run_case(svc, "nfz_narrow_corridor", south_west, south_east, corridor_zones),
        _run_case(svc, "forced_climb_layers", west, east, [climb_wall]),
        _run_waypoint_case(svc, [south_west, north_west, north_east]),
        _run_case(svc, "reverse_attachment_geometry", north_east, south_west),
    ]
    grid_validation = grid_transition_validation(svc.graph, cfg)
    ready = [case for case in cases if case.get("result", {}).get("state") == "READY"]
    payload = {
        "schema_version": 1,
        "benchmark": "adversarial",
        "seed": SEED,
        "db": str(db_path),
        "elapsed_s": round(time.time() - started, 3),
        "planner_config": {
            "grid_spacing_m": cfg.grid_spacing_m,
            "alt_layers_m": list(cfg.alt_layers_m),
            "max_gamma_deg": cfg.max_gamma_deg,
            "max_bank_deg": cfg.max_bank_deg,
            "ceiling_m": cfg.ceiling_m,
        },
        "store_meta": store_meta,
        "grid_transition_validation": grid_validation,
        "cases": cases,
        "summary": {
            "single_leg_ready": len(ready),
            "single_leg_total": 4,
            "note": "multi_waypoint_junctions bacak bazinda raporlanir.",
        },
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return payload


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("db", nargs="?", type=Path, default=ROOT / "demo_erciyes.db")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    payload = run_benchmark(args.db, args.output)
    print(json.dumps(payload["summary"], ensure_ascii=False))
    print(f"JSON: {args.output}")


if __name__ == "__main__":
    main()
