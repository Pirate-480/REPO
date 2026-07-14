from __future__ import annotations

import math

import numpy as np

from global_corridor_loader import MovingWindow, MovingWindowState, _polygons_intersect
from fast_create_path import _moving_window_horizon_goal


def test_moving_window_geometry() -> None:
    window = MovingWindow(
        position_xy=(0.0, 0.0),
        heading_rad=0.0,
        speed_mps=40.0,
        lookahead_seconds=100.0,
        lateral_margin_m=1000.0,
        trailing_margin_m=500.0,
        min_lookahead_m=2000.0,
    )
    assert math.isclose(window.lookahead_m, 4000.0)
    assert window.contains_xy((3000.0, 0.0))
    assert window.contains_xy((-250.0, 900.0))
    assert not window.contains_xy((-600.0, 0.0))
    assert not window.contains_xy((1000.0, 1200.0))

    inside_tile = np.asarray([(500.0, -100.0), (800.0, -100.0), (800.0, 100.0), (500.0, 100.0)])
    outside_tile = np.asarray([(500.0, 1500.0), (800.0, 1500.0), (800.0, 1800.0), (500.0, 1800.0)])
    assert _polygons_intersect(window.corners(), inside_tile)
    assert not _polygons_intersect(window.corners(), outside_tile)


def test_moving_window_pin_state() -> None:
    state = MovingWindowState()
    window = MovingWindow((0.0, 0.0), 0.0, 40.0)
    first = state.update({"a", "b"}, window)
    assert first["to_pin"] == ["a", "b"]
    assert first["to_unpin"] == []
    second = state.update({"b", "c"}, window)
    assert second["to_pin"] == ["c"]
    assert second["to_unpin"] == ["a"]


def test_moving_window_horizon_goal() -> None:
    planning_goal, complete = _moving_window_horizon_goal([0.0, 0.0, 100.0], [100_000.0, 0.0, 200.0], 40_000.0, 0.75)
    assert not complete
    assert planning_goal == [30_000.0, 0.0, 100.0]
    final_goal, complete = _moving_window_horizon_goal([0.0, 0.0, 100.0], [20_000.0, 0.0, 200.0], 40_000.0, 0.75)
    assert complete
    assert final_goal == [20_000.0, 0.0, 200.0]


if __name__ == "__main__":
    test_moving_window_geometry()
    test_moving_window_pin_state()
    test_moving_window_horizon_goal()
    print("[MOVING WINDOW TEST] geometry/state ok")
