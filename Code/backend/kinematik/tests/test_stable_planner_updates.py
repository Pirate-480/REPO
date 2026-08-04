from dataclasses import replace

import numpy as np
import pytest
from pydantic import ValidationError

from models import GeoPoint, MissionPayload
from skypath_adapter import _soften_waypoint_junctions
from skypath.config import PlannerConfig
from skypath.errors import NoPathError
from skypath.gridgraph import build_grid
from skypath.postprocess import shortcut_multipass
from skypath.service import PlannerService
from skypath.terrain import TerrainGrid
from skypath.validate import Validator


class _StaticGraphProvider:
    def __init__(self, graph):
        self.graph = graph

    def get_tiles(self, _bbox):
        return self.graph


def _flat_planner() -> PlannerService:
    terrain = TerrainGrid(0.0, 0.0, 100.0, np.zeros((6, 6), dtype=np.float32))
    cfg = replace(
        PlannerConfig(),
        ceiling_m=250.0,
        alt_layers_m=(100.0, 200.0),
        vertical_clearance_m=10.0,
        grid_spacing_m=100.0,
        los_sample_step_m=50.0,
        load_margin_m=0.0,
        corridor_half_width_m=100.0,
        corridor_max_expansions=0,
        attach_k=4,
        attach_min_edges=1,
    )
    graph = build_grid(terrain, cfg, (0.0, 0.0, 400.0, 400.0))
    return PlannerService(_StaticGraphProvider(graph), lambda _bbox: terrain, cfg)


def test_mission_ceiling_is_applied_to_the_real_planning_path():
    planner = _flat_planner()

    result = planner.plan(
        np.array([0.0, 0.0, 100.0]),
        np.array([400.0, 0.0, 100.0]),
        mission_ceiling_m=150.0,
    )

    assert result["state"] == "READY"
    assert result["stats"]["mission_ceiling_m"] == 150.0
    route_altitudes = [
        altitude
        for segment in result["route"]
        for altitude in (
            [segment["from"][2], segment["to"][2]]
            if segment["type"] == "line"
            else [segment["z"]]
        )
    ]
    assert max(route_altitudes) <= 150.0


def test_mission_ceiling_rejects_an_endpoint_above_the_cap():
    planner = _flat_planner()

    with pytest.raises(NoPathError, match="mission irtifa tavaninin ustunde"):
        planner.plan(
            np.array([0.0, 0.0, 200.0]),
            np.array([400.0, 0.0, 100.0]),
            mission_ceiling_m=150.0,
        )


def test_validator_rejects_unknown_terrain_instead_of_clamping_to_edge():
    terrain = TerrainGrid(0.0, 0.0, 100.0, np.zeros((3, 3), dtype=np.float32))
    validator = Validator(
        terrain,
        replace(
            PlannerConfig(),
            ceiling_m=500.0,
            vertical_clearance_m=10.0,
            los_sample_step_m=25.0,
        ),
    )

    assert validator.point_ok(np.array([100.0, 100.0, 100.0]))
    assert not validator.point_ok(np.array([-101.0, 100.0, 100.0]))
    assert not validator.segment_ok(
        np.array([0.0, 100.0, 100.0]),
        np.array([-101.0, 100.0, 100.0]),
    )


def test_shortcut_reaches_the_same_fixed_point_without_list_shifting():
    terrain = TerrainGrid(0.0, 0.0, 10.0, np.zeros((20, 20), dtype=np.float32))
    validator = Validator(
        terrain,
        replace(
            PlannerConfig(),
            ceiling_m=500.0,
            vertical_clearance_m=10.0,
            los_sample_step_m=10.0,
        ),
    )
    points = np.array(
        [
            [10.0, 10.0, 100.0],
            [30.0, 30.0, 100.0],
            [50.0, 10.0, 100.0],
            [70.0, 30.0, 100.0],
            [90.0, 10.0, 100.0],
        ]
    )

    shortened = shortcut_multipass(points, validator)

    np.testing.assert_array_equal(shortened, points[[0, -1]])


def test_geo_point_rejects_unknown_altitude_reference():
    with pytest.raises(ValidationError):
        GeoPoint(lat=41.0, lon=29.0, alt=100.0, alt_reference="BARO")


def test_mission_payload_rejects_non_finite_ceiling():
    point = GeoPoint(lat=41.0, lon=29.0, alt=100.0)
    with pytest.raises(ValidationError):
        MissionPayload(start=point, goal=point, mission_ceiling_msl=float("inf"))


def test_nearly_straight_regional_junction_does_not_require_a_fillet():
    planner = _flat_planner()
    direction_change_rad = np.deg2rad(1.8)
    points = np.array(
        [
            [100.0, 200.0, 100.0],
            [200.0, 200.0, 100.0],
            [
                200.0 + 100.0 * np.cos(direction_change_rad),
                200.0 + 100.0 * np.sin(direction_change_rad),
                100.0,
            ],
        ]
    )

    smoothed, junctions = _soften_waypoint_junctions(
        points,
        [1],
        planner,
        capture_radius_m=250.0,
    )

    np.testing.assert_array_equal(smoothed, points)
    assert junctions[0]["status"] == "STRAIGHT"
