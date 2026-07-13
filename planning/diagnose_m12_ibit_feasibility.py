from __future__ import annotations

"""Constrained IBIT* feasibility probe for Mission 12's rejected tile legs.

This is deliberately a diagnostic.  It wraps IBIT*'s terrain interface so
every candidate edge must satisfy LoS *and* the configured climb limit, then
checks whether each returned corner has enough room for the configured bank
angle's fillet radius.
"""

import argparse
import json
import math
import random
import sqlite3
import time
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

from global_terrain import GlobalTerrainMosaic
from ibitstar import IBITStar3D
from trajectory_planning import compute_min_turn_radius


class ConstrainedTileTerrain:
    def __init__(self, terrain: GlobalTerrainMosaic, tile_id: str) -> None:
        self._terrain = terrain
        tile = next(item for item in terrain.tiles if item["tile_id"] == tile_id)
        x0, y0 = terrain.transformer.transform(tile["west"], tile["south"])
        x1, y1 = terrain.transformer.transform(tile["east"], tile["north"])
        self.utm_left, self.utm_right = sorted((float(x0), float(x1)))
        self.utm_bottom, self.utm_top = sorted((float(y0), float(y1)))
        local = terrain._load_tile(tile)
        self.z_matrix = np.asarray(local.raw_z_matrix, dtype=float)
        self.clearance_margin = terrain.clearance_margin

    def get_height(self, x, y):
        return self._terrain.get_height(x, y)

    def is_colliding(self, x, y, z):
        return self._terrain.is_colliding(x, y, z)

    def check_climb_rate(self, a, b):
        return self._terrain.check_climb_rate(a, b)

    def line_of_sight_3d(self, a, b):
        # IBIT* normally checks only LoS. Make gamma a hard candidate-edge rule.
        return bool(self._terrain.check_climb_rate(a, b) and self._terrain.line_of_sight_3d(a, b))


def _bank_report(path: list[list[float]], minimum_radius_m: float) -> dict:
    radii = []
    for index in range(1, len(path) - 1):
        a, b, c = (np.asarray(path[item], dtype=float)[:2] for item in (index - 1, index, index + 1))
        first, second = a - b, c - b
        length_a, length_b = np.linalg.norm(first), np.linalg.norm(second)
        if min(length_a, length_b) < 1e-6:
            continue
        cosine = float(np.clip(np.dot(first, second) / (length_a * length_b), -1.0, 1.0))
        turn = math.pi - math.acos(cosine)
        if turn < 1e-6:
            continue
        radii.append(float(min(length_a, length_b) / (2.0 * math.tan(turn / 2.0))))
    return {
        "minimum_required_radius_m": float(minimum_radius_m),
        "minimum_available_fillet_radius_m": float(min(radii)) if radii else None,
        "bank_feasible_at_waypoints": bool(not radii or min(radii) >= minimum_radius_m),
    }


def _path_valid(path, terrain: ConstrainedTileTerrain, ceiling: float) -> bool:
    return bool(path) and all(
        point[2] <= ceiling
        for point in path
    ) and all(terrain.line_of_sight_3d(a, b) for a, b in zip(path, path[1:]))


def _legs(experiment: Path) -> list[tuple[str, list[float], list[float]]]:
    summary = json.loads((experiment / "summary.json").read_text(encoding="utf-8"))
    points = summary["failed_segment_points_used"]
    # The visual-inspection summary intentionally stored these older legs as
    # XY only. They are exact PRM nodes, so recover the original Z from the
    # experiment overlay rather than inventing an altitude.
    overlay = np.load(experiment / "overlay.npz")
    coords = overlay["coords"]
    tree = cKDTree(coords[:, :2])
    _distances, indices = tree.query(np.asarray(points, dtype=float))
    points_3d = [coords[int(index)].astype(float).tolist() for index in indices]
    legs = [(f"original_leg_{index // 2}", points_3d[index], points_3d[index + 1]) for index in range(0, len(points_3d), 2)]
    retry = json.loads((experiment / "mission_12_overlay_retry.json").read_text(encoding="utf-8"))
    example = retry["missions"][0]["details"]["raw"]["examples"][0][2]
    legs.append(("overlay_retry_final_leg", example[0], example[1]))
    return [(name, list(map(float, a)), list(map(float, b))) for name, a, b in legs]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--store", required=True)
    parser.add_argument("--experiment", default="planning/benchmark_outputs/adaptive_tile_resample_m12")
    parser.add_argument("--output", default="planning/benchmark_outputs/adaptive_tile_resample_m12/ibit_feasibility.json")
    parser.add_argument("--seeds", type=int, default=3)
    parser.add_argument("--max-iterations", type=int, default=80)
    parser.add_argument("--samples", type=int, default=500)
    args = parser.parse_args()
    experiment = Path(args.experiment)
    summary = json.loads((experiment / "summary.json").read_text(encoding="utf-8"))
    terrain = GlobalTerrainMosaic(args.store, cache_size=2)
    terrain.altitude_ceiling = 2400.0
    terrain.clear_mission_safe_cruise_ceiling()
    tile_terrain = ConstrainedTileTerrain(terrain, summary["tile_id"])
    bank_radius = compute_min_turn_radius(40.0, 25.0)
    results = []
    for name, start, goal in _legs(experiment):
        attempts = []
        for trial in range(args.seeds):
            seed = 20260713 + trial
            random.seed(seed)
            np.random.seed(seed)
            planner = IBITStar3D(
                start, goal, tile_terrain,
                randArea=((tile_terrain.utm_left, tile_terrain.utm_bottom), (tile_terrain.utm_right, tile_terrain.utm_top)),
                max_z=2400.0, max_altitude=2400.0, maxIter=args.max_iterations,
                n_samples_init=args.samples, n_samples_batch=args.samples,
                r_sp=75.0, r_sp_z=30.0, z_window=150.0,
                cruise_sample_prob=0.4, cruise_margin=30.0,
                turn_penalty_coeff=10.0,
            )
            started = time.perf_counter()
            path = planner.plan()
            valid = _path_valid(path, tile_terrain, 2400.0)
            bank = _bank_report(path, bank_radius) if valid else {"bank_feasible_at_waypoints": False}
            attempts.append({
                "seed": seed,
                "elapsed_s": time.perf_counter() - started,
                "waypoints": len(path),
                "los_gamma_ceiling_valid": valid,
                "bank": bank,
                "path": path if valid and bank["bank_feasible_at_waypoints"] else None,
            })
        results.append({
            "leg": name,
            "start": start,
            "goal": goal,
            "any_fully_feasible_path": any(item["los_gamma_ceiling_valid"] and item["bank"]["bank_feasible_at_waypoints"] for item in attempts),
            "attempts": attempts,
        })
    output = {
        "tile": summary["tile_id"],
        "constraints": {"gamma_max_deg": 20.0, "max_altitude_m": 2400.0, "max_bank_deg": 25.0, "minimum_turn_radius_m": bank_radius, "zones": "none intersect M12 failure corridor"},
        "result": results,
        "interpretation": "A feasible path proves this local flight envelope is not impossible. No path within this bounded stochastic probe is not a proof of impossibility.",
    }
    output_path = Path(args.output)
    output_path.write_text(json.dumps(output, indent=2), encoding="utf-8")
    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    main()
