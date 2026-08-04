"""Multi-region route coordination for ``UAV_PROFILE=global``.

Each regional leg is planned and validated by its own PlannerService. Legs are
then transformed into the first region's metric CRS, joined inside manifest
overlap areas, and validated against the terrain that actually owns each
sample. Cross-region NFZ, orbit, checkpoints, AGL endpoints, and live
altitude-hold remain explicitly unsupported in the adapter.

# TODO(merge): This was an add/add conflict during the UI/UX-timeline+sidebar
# <- origin/proto-1.0.0 merge. UI/UX-timeline+sidebar independently added its
# own Code/backend/kinematik/global_route.py (GlobalRegionCoordinator, ~653
# lines) implementing the SAME multi-region routing concept but built on top
# of skypath_adapter.py / RegionCatalog usage from that branch's own
# (skypath-based) planning stack, not on uav_adapter.py / uav.region_catalog /
# uav.region_pool as this proto version is. Since skypath_adapter.py itself is
# being reconciled separately (per merge instructions) and this file is wired
# to whichever adapter wins, this proto implementation was kept as-is and the
# UI/UX version was NOT merged in. Whoever resolves skypath_adapter.py should
# check UI/UX-timeline+sidebar:Code/backend/kinematik/global_route.py for any
# behavior (e.g. its portal-selection/backtracking notes, formation-envelope
# terrain-clearance handling) that should be reconciled into this file.
"""
from __future__ import annotations

import math
from pathlib import Path
from types import SimpleNamespace

import numpy as np

from console_logging import log_event
from skypath.errors import SkyPathError as UAVError, NoPathError
from skypath.region_catalog import RegionCatalog
from skypath.region_manifest import RegionManifest
from skypath.region_pool import RegionRuntime, RegionServicePool
from skypath_adapter import (
    TAKEOFF_LINE_SWITCH_M,
    TERMINAL_LINE_SWITCH_M,
    _formation_phase_offsets,
    _formation_slot_paths,
    _route_to_polyline,
    _soften_waypoint_junctions,
)
from config import get_backend_config

# Safe to import config here (unlike uav_adapter.py's own bootstrap): this
# module is only ever imported lazily, from inside plan_uav_mission_auto()
# (the UAV_PROFILE=global path) or directly by its own tests — never at
# the top of the module-import chain a freshly spawned planning worker runs
# through, so Code/backend is always already on sys.path by the time this
# executes (see uav_adapter.py's own comment on that ordering hazard).
_GLOBAL_ROUTING = get_backend_config().global_routing

DEFAULT_MAX_PORTAL_CANDIDATES = _GLOBAL_ROUTING.max_portal_candidates
DEFAULT_PORTAL_CAPTURE_RADIUS_M = _GLOBAL_ROUTING.portal_capture_radius_m
DEFAULT_MAX_HOPS = _GLOBAL_ROUTING.max_hops
TERRAIN_SAMPLE_PAD_M = _GLOBAL_ROUTING.terrain_sample_pad_m


class RegionRoutingError(UAVError):
    """A cross-region route cannot be represented by available artifacts."""


def _distance_to_segment(
    point: tuple[float, float],
    start: tuple[float, float],
    goal: tuple[float, float],
) -> float:
    px, py = point
    sx, sy = start
    gx, gy = goal
    dx, dy = gx - sx, gy - sy
    if abs(dx) < 1e-12 and abs(dy) < 1e-12:
        return math.hypot(px - sx, py - sy)
    fraction = ((px - sx) * dx + (py - sy) * dy) / (dx * dx + dy * dy)
    fraction = max(0.0, min(1.0, fraction))
    return math.hypot(px - (sx + fraction * dx), py - (sy + fraction * dy))


def _candidate_portal_points(
    start: tuple[float, float],
    goal: tuple[float, float],
    overlap_bbox: tuple[float, float, float, float],
    max_candidates: int,
) -> list[tuple[float, float]]:
    west, south, east, north = overlap_bbox
    candidates = [
        (
            west + (east - west) * (x_index + 0.5) / 3.0,
            south + (north - south) * (y_index + 0.5) / 3.0,
        )
        for x_index in range(3)
        for y_index in range(3)
    ]
    candidates.sort(key=lambda point: _distance_to_segment(point, start, goal))
    return candidates[:max_candidates]


def _effective_ceiling(
    runtimes: list[RegionRuntime], mission_ceiling_msl: float | None
) -> float:
    ceiling = min(runtime.cfg.ceiling_m for runtime in runtimes)
    if mission_ceiling_msl is None:
        return ceiling
    mission_ceiling = float(mission_ceiling_msl)
    if not math.isfinite(mission_ceiling) or mission_ceiling <= 0.0:
        raise RegionRoutingError("mission_ceiling_msl pozitif ve sonlu olmali")
    if mission_ceiling > ceiling + 1e-9:
        raise RegionRoutingError(
            f"mission ceiling {mission_ceiling:.1f} m region service ceiling "
            f"{ceiling:.1f} m ustunde"
        )
    return mission_ceiling


def _safe_altitude(
    runtime: RegionRuntime,
    x: float,
    y: float,
    requested: float,
    ceiling_m: float,
) -> float:
    pad = TERRAIN_SAMPLE_PAD_M
    terrain = runtime.service.terrain_fn((x - pad, y - pad, x + pad, y + pad))
    if not bool(terrain.in_bounds(np.array([x]), np.array([y]))[0]):
        raise RegionRoutingError("portal noktasi DEM kapsami disinda")
    ground = terrain.sample_one(x, y)
    minimum = ground + runtime.cfg.vertical_clearance_m + 5.0
    altitude = min(max(float(requested), minimum), ceiling_m - 1.0)
    if altitude < minimum:
        raise RegionRoutingError(
            f"portal icin guvenli irtifa araligi bos "
            f"(zemin={ground:.0f}m, tavan={ceiling_m:.0f}m)"
        )
    return altitude


def _terrain_heights(
    runtimes: list[RegionRuntime],
    regions: list[RegionManifest],
    reference: RegionRuntime,
    xs: np.ndarray,
    ys: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    lons, lats = reference.to_wgs84.transform(xs, ys)
    lons = np.asarray(lons, dtype=np.float64)
    lats = np.asarray(lats, dtype=np.float64)
    heights = np.full(len(xs), np.nan, dtype=np.float64)
    assigned = np.zeros(len(xs), dtype=bool)
    for runtime, region in zip(runtimes, regions):
        west, south, east, north = region.bbox_wgs84
        selected = (
            ~assigned
            & (lons >= west)
            & (lons <= east)
            & (lats >= south)
            & (lats <= north)
        )
        if not np.any(selected):
            continue
        metric_x, metric_y = runtime.to_metric.transform(lons[selected], lats[selected])
        metric_x = np.asarray(metric_x, dtype=np.float64)
        metric_y = np.asarray(metric_y, dtype=np.float64)
        terrain = runtime.service.terrain
        covered = terrain.in_bounds(metric_x, metric_y)
        selected_indices = np.nonzero(selected)[0]
        covered_indices = selected_indices[covered]
        if len(covered_indices):
            heights[covered_indices] = terrain.sample(
                metric_x[covered], metric_y[covered]
            )
            assigned[covered_indices] = True
    return heights, assigned


class _StitchedValidator:
    def __init__(
        self,
        runtimes: list[RegionRuntime],
        regions: list[RegionManifest],
        reference: RegionRuntime,
        ceiling_m: float,
    ):
        self.runtimes = runtimes
        self.regions = regions
        self.reference = reference
        self.ceiling_m = ceiling_m
        self.clearance_m = max(runtime.cfg.vertical_clearance_m for runtime in runtimes)
        self.max_gamma_rad = min(runtime.cfg.max_gamma_rad for runtime in runtimes)

    def path_ok(self, points: np.ndarray, _zones=None) -> tuple[bool, str | None]:
        points = np.asarray(points, dtype=np.float64)
        if len(points) < 2:
            return False, "path has <2 points"
        if np.any(points[:, 2] > self.ceiling_m + 1e-9):
            return False, "tavan asildi"
        terrain, assigned = _terrain_heights(
            self.runtimes,
            self.regions,
            self.reference,
            points[:, 0],
            points[:, 1],
        )
        if not np.all(assigned):
            return False, "kapsam disi terrain noktasi"
        if np.any(points[:, 2] < terrain + self.clearance_m - 1e-9):
            return False, "arazi acikligi yetersiz"
        deltas = np.diff(points, axis=0)
        lengths = np.linalg.norm(deltas, axis=1)
        moving = lengths > 1e-9
        gamma = np.zeros_like(lengths)
        gamma[moving] = np.abs(
            np.arcsin(np.clip(deltas[moving, 2] / lengths[moving], -1.0, 1.0))
        )
        if np.any(gamma[moving] > self.max_gamma_rad + 1e-12):
            return False, "gamma siniri asildi"
        return True, None


def _stitch_legs(
    legs: list[tuple[RegionRuntime, np.ndarray]],
) -> tuple[np.ndarray, list[int]]:
    reference = legs[0][0]
    combined = legs[0][1]
    junctions: list[int] = []
    for runtime, leg in legs[1:]:
        lons, lats = runtime.to_wgs84.transform(leg[:, 0], leg[:, 1])
        ref_x, ref_y = reference.to_metric.transform(lons, lats)
        transformed = np.column_stack([ref_x, ref_y, leg[:, 2]])
        junctions.append(len(combined) - 1)
        combined = np.vstack([combined, transformed[1:]])
    return combined, junctions


def _formation_clearance_raise(
    points: np.ndarray,
    phase_offsets: np.ndarray,
    runtimes: list[RegionRuntime],
    regions: list[RegionManifest],
    reference: RegionRuntime,
) -> float:
    _, slots = _formation_slot_paths(points, phase_offsets)
    if not len(slots):
        return 0.0
    clearance = max(runtime.cfg.vertical_clearance_m for runtime in runtimes)
    required = 0.0
    for start in range(0, len(slots), 50_000):
        chunk = slots[start:start + 50_000]
        terrain, assigned = _terrain_heights(
            runtimes, regions, reference, chunk[:, 0], chunk[:, 1]
        )
        if not np.all(assigned):
            raise NoPathError("formasyon zarfi region terrain kapsami disinda")
        required = max(
            required, float(np.max(terrain + clearance - chunk[:, 2]))
        )
    return max(0.0, required)


def _validate_formation(
    points: np.ndarray,
    phase_offsets: np.ndarray,
    validator: _StitchedValidator,
) -> None:
    path, slots = _formation_slot_paths(points, phase_offsets)
    if not len(slots):
        return
    slot_count = phase_offsets.shape[1]
    slot_paths = slots.reshape(len(path), slot_count, 3)
    for slot_index in range(slot_count):
        ok, reason = validator.path_ok(slot_paths[:, slot_index, :])
        if not ok:
            raise NoPathError(
                f"formasyon slotu {slot_index + 1} global dogrulamadan gecmedi: {reason}"
            )


class GlobalRegionCoordinator:
    def __init__(self, catalog: RegionCatalog, pool: RegionServicePool):
        self.catalog = catalog
        self.pool = pool

    def plan(
        self,
        mission_id: str,
        start_point: dict,
        goal_point: dict,
        csv_path: str,
        mission_ceiling_msl: float | None = None,
        max_candidates: int = DEFAULT_MAX_PORTAL_CANDIDATES,
        checkpoint_capture_radius_m: float = DEFAULT_PORTAL_CAPTURE_RADIUS_M,
        formation_offsets: np.ndarray | None = None,
        line_offsets: np.ndarray | None = None,
        max_hops: int = DEFAULT_MAX_HOPS,
    ) -> dict:
        start = (float(start_point["lon"]), float(start_point["lat"]))
        goal = (float(goal_point["lon"]), float(goal_point["lat"]))
        start_region = self.catalog.best_region_for_point(*start)
        goal_region = self.catalog.best_region_for_point(*goal)
        chain = self.catalog.shortest_region_path(
            start_region.region_id, goal_region.region_id, max_hops=max_hops
        )
        if not chain or len(chain) < 2:
            raise RegionRoutingError(
                f"NO_PATH: {start_region.region_id!r} -> {goal_region.region_id!r} "
                f"arasinda en fazla {max_hops} sicramali region zinciri yok"
            )
        database_paths = [
            self.catalog.get(region_id).artifact_dir / "store_v2.db"
            for region_id in chain
        ]
        log_event(
            "INFO",
            "routing",
            "mission.region_chain_selected",
            "A cross-region database chain was selected for mission planning.",
            mission_id=mission_id,
            routing_mode="GLOBAL_CROSS_REGION",
            region_chain=chain,
            metadata_database_paths=database_paths,
        )

        runtimes: list[RegionRuntime] = []
        acquired_ids: list[str] = []
        try:
            for region_id in chain:
                runtimes.append(self.pool.acquire(region_id))
                acquired_ids.append(region_id)
            regions = [self.catalog.get(region_id) for region_id in chain]
            ceiling_m = _effective_ceiling(runtimes, mission_ceiling_msl)
            result = self._plan_chain(
                mission_id,
                runtimes,
                regions,
                start,
                goal,
                float(start_point.get("alt", 0.0) or 0.0),
                float(goal_point.get("alt", 0.0) or 0.0),
                ceiling_m,
                max_candidates,
                checkpoint_capture_radius_m,
                formation_offsets,
                line_offsets,
            )
            self._write_csv(csv_path, result["points"])
            return self._result_meta(
                mission_id,
                runtimes[0],
                chain,
                result,
                mission_ceiling_msl,
                checkpoint_capture_radius_m,
            )
        finally:
            for region_id in reversed(acquired_ids):
                self.pool.release(region_id)

    def _plan_chain(
        self,
        mission_id: str,
        runtimes: list[RegionRuntime],
        regions: list[RegionManifest],
        start: tuple[float, float],
        goal: tuple[float, float],
        start_alt: float,
        goal_alt: float,
        ceiling_m: float,
        max_candidates: int,
        capture_radius_m: float,
        formation_offsets: np.ndarray | None,
        line_offsets: np.ndarray | None,
    ) -> dict:
        legs: list[tuple[RegionRuntime, np.ndarray]] = []
        portals: list[tuple[float, float, float]] = []
        current = start
        current_alt = start_alt
        incoming_heading = None
        for index, runtime in enumerate(runtimes):
            is_last = index == len(runtimes) - 1
            candidates = self._leg_candidates(
                current, goal, regions, index, is_last, max_candidates
            )
            leg, portal = self._first_valid_leg(
                mission_id,
                index,
                runtime,
                runtimes[index + 1] if not is_last else None,
                current,
                candidates,
                current_alt,
                goal_alt,
                ceiling_m,
                incoming_heading,
            )
            legs.append((runtime, leg))
            current = (portal[0], portal[1])
            current_alt = portal[2]
            if not is_last:
                portals.append(portal)
                incoming_heading = self._heading_in_next_region(
                    runtime, runtimes[index + 1], leg
                )

        combined, junctions = _stitch_legs(legs)
        reference = runtimes[0]
        validator = _StitchedValidator(
            runtimes, regions, reference, ceiling_m
        )
        facade = SimpleNamespace(
            cfg=reference.cfg,
            validator=validator,
            zones=SimpleNamespace(active_zones=[]),
        )
        combined, junction_details = _soften_waypoint_junctions(
            combined, junctions, facade, capture_radius_m
        )
        if any(detail["status"] == "SKIPPED" for detail in junction_details):
            raise NoPathError("region siniri fiziksel donus yaricapinda birlestirilemedi")

        altitude_raise_m = 0.0
        if formation_offsets is not None and line_offsets is not None:
            phase_offsets = _formation_phase_offsets(
                combined, formation_offsets, line_offsets
            )
            altitude_raise_m = _formation_clearance_raise(
                combined, phase_offsets, runtimes, regions, reference
            )
            if altitude_raise_m > 1e-6:
                combined = combined.copy()
                combined[:, 2] += altitude_raise_m
                if np.max(combined[:, 2]) > ceiling_m + 1e-9:
                    raise NoPathError(
                        "formasyon icin gereken irtifa mission tavanini asiyor"
                    )
                phase_offsets = _formation_phase_offsets(
                    combined, formation_offsets, line_offsets
                )
            _validate_formation(combined, phase_offsets, validator)

        lons, lats = reference.to_wgs84.transform(
            combined[:, 0], combined[:, 1]
        )
        rows = [
            {
                "latitude": float(lat),
                "longitude": float(lon),
                "altitude_msl": float(altitude),
            }
            for lon, lat, altitude in zip(lons, lats, combined[:, 2])
        ]
        return {
            "points": combined,
            "latlon_rows": rows,
            "junction_details": junction_details,
            "portals": portals,
            "altitude_raise_m": altitude_raise_m,
        }

    def _leg_candidates(
        self,
        current: tuple[float, float],
        goal: tuple[float, float],
        regions: list[RegionManifest],
        index: int,
        is_last: bool,
        max_candidates: int,
    ) -> list[tuple[float, float]]:
        if is_last:
            return [goal]
        overlap = self.catalog.overlap_bbox(regions[index], regions[index + 1])
        if overlap is None:
            return []
        return _candidate_portal_points(
            current, goal, overlap, max_candidates=max_candidates
        )

    @staticmethod
    def _first_valid_leg(
        mission_id: str,
        index: int,
        runtime: RegionRuntime,
        next_runtime: RegionRuntime | None,
        current: tuple[float, float],
        candidates: list[tuple[float, float]],
        current_alt: float,
        goal_alt: float,
        ceiling_m: float,
        incoming_heading: np.ndarray | None,
    ) -> tuple[np.ndarray, tuple[float, float, float]]:
        entry_x, entry_y = runtime.to_metric.transform(*current)
        failure = "uygun portal adayi yok"
        for candidate in candidates:
            exit_x, exit_y = runtime.to_metric.transform(*candidate)
            try:
                entry_alt = _safe_altitude(
                    runtime, entry_x, entry_y, current_alt, ceiling_m
                )
                exit_alt = _safe_altitude(
                    runtime, exit_x, exit_y, goal_alt, ceiling_m
                )
                if next_runtime is not None:
                    next_x, next_y = next_runtime.to_metric.transform(*candidate)
                    exit_alt = max(
                        exit_alt,
                        _safe_altitude(
                            next_runtime, next_x, next_y, exit_alt, ceiling_m
                        ),
                    )
                result = runtime.service.plan(
                    np.array([entry_x, entry_y, entry_alt], dtype=np.float64),
                    np.array([exit_x, exit_y, exit_alt], dtype=np.float64),
                    mission_id=f"{mission_id}-region-{index}",
                    incoming_heading=incoming_heading,
                    mission_ceiling_m=ceiling_m,
                )
            except (UAVError, ValueError) as exc:
                failure = f"{type(exc).__name__}: {exc}"
                continue
            if result["state"] != "READY":
                failure = result.get("error_details") or "planner FAILED"
                continue
            leg = _route_to_polyline(result["route"])
            if len(leg) >= 2:
                return leg, (candidate[0], candidate[1], exit_alt)
        raise NoPathError(
            f"region bacagi {index + 1} icin {len(candidates)} portal adayi "
            f"basarisiz; son hata: {failure}"
        )

    @staticmethod
    def _heading_in_next_region(
        runtime: RegionRuntime,
        next_runtime: RegionRuntime,
        leg: np.ndarray,
    ) -> np.ndarray:
        previous_wgs84 = runtime.to_wgs84.transform(leg[-2, 0], leg[-2, 1])
        final_wgs84 = runtime.to_wgs84.transform(leg[-1, 0], leg[-1, 1])
        previous_next = next_runtime.to_metric.transform(*previous_wgs84)
        final_next = next_runtime.to_metric.transform(*final_wgs84)
        return np.array(
            [
                final_next[0] - previous_next[0],
                final_next[1] - previous_next[1],
                0.0,
            ],
            dtype=np.float64,
        )

    @staticmethod
    def _write_csv(csv_path: str, points: np.ndarray) -> None:
        output = Path(csv_path).resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("w", encoding="utf-8", newline="") as stream:
            stream.write("x,y,z\n")
            for x, y, z in points:
                stream.write(f"{x:.3f},{y:.3f},{z:.3f}\n")

    @staticmethod
    def _result_meta(
        mission_id: str,
        reference: RegionRuntime,
        chain: list[str],
        result: dict,
        mission_ceiling_msl: float | None,
        capture_radius_m: float,
    ) -> dict:
        points = result["points"]
        return {
            "mission_id": mission_id,
            "state": "READY",
            "error_details": None,
            "dst_crs": reference.cfg.metric_crs,
            "waypoints": len(points),
            "raw_waypoints": len(points),
            "via_points": 0,
            "checkpoint_mode": "PASS_THROUGH",
            "checkpoint_capture_radius_m": round(capture_radius_m, 3),
            "checkpoint_junctions": result["junction_details"],
            "waypoint_junction_angles_deg": [
                item.get("straight_angle_deg")
                for item in result["junction_details"]
            ],
            "orbit_loop_start_idx": None,
            "hold_altitude_msl": None,
            "mission_ceiling_msl": mission_ceiling_msl,
            "hold_altitude_applied": False,
            "hold_altitude_reason": None,
            "formation_altitude_raise_m": round(result["altitude_raise_m"], 3),
            "takeoff_line_switch_m": TAKEOFF_LINE_SWITCH_M,
            "terminal_line_switch_m": TERMINAL_LINE_SWITCH_M,
            "restricted_geometry": None,
            "latlon_rows": result["latlon_rows"],
            "store": None,
            "planner_profile": "global",
            "cache_hit": False,
            "corridor_widening": None,
            "global": {
                "planner_mode": "GLOBAL_MULTI_REGION",
                "regions": chain,
                "hops": len(chain) - 1,
                "portals_wgs84": [
                    [longitude, latitude]
                    for longitude, latitude, _altitude in result["portals"]
                ],
            },
        }
