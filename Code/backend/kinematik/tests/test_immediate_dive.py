# kinematik/tests/test_immediate_dive.py
# CoordinatedUAVEngine.begin_dive/_apply_dive/predicted_dive_trajectory and
# SwarmEngine.begin_immediate_dive (physics.py) plus the /plan/dive/{mission_id}
# endpoint (routes.py#api_immediate_dive) — built directly against a SwarmEngine
# the way test_formation_phases.py does, not through the full DEM-dependent
# /plan pipeline (see test_debug_mission_data.py's header comment for why).
import math

import pytest
from fastapi.testclient import TestClient

import state
from main import app
from physics import DIVE_DEFAULT_DESCENT_M, DIVE_MIN_DESCENT_M, MAX_DIVE_ANGLE_DEG, MIN_DIVE_ANGLE_DEG, SwarmEngine


def _make_swarm(tmp_path, *, altitude=1000.0, n=2):
    route_path = tmp_path / "route.csv"
    route_path.write_text(
        "x,y,z\n"
        f"500000,4500000,{altitude}\n"
        f"505000,4500000,{altitude}\n"
        f"510000,4500000,{altitude}\n",
        encoding="utf-8",
    )
    return SwarmEngine(
        str(route_path), N=n, formation_name="LINE", d=15.0, crs="EPSG:32635",
    )


def test_begin_immediate_dive_rejects_shallow_angle(tmp_path):
    swarm = _make_swarm(tmp_path)
    swarm.start_flight()
    with pytest.raises(ValueError, match="dive_angle_deg"):
        swarm.begin_immediate_dive([1], MIN_DIVE_ANGLE_DEG - 1, None)


def test_begin_immediate_dive_rejects_steep_angle(tmp_path):
    swarm = _make_swarm(tmp_path)
    swarm.start_flight()
    with pytest.raises(ValueError, match="dive_angle_deg"):
        swarm.begin_immediate_dive([1], MAX_DIVE_ANGLE_DEG + 1, None)


def test_begin_immediate_dive_rejects_unknown_aircraft_id(tmp_path):
    swarm = _make_swarm(tmp_path, n=2)
    swarm.start_flight()
    with pytest.raises(ValueError, match="not part of this mission"):
        swarm.begin_immediate_dive([99], 45.0, None)


def test_begin_immediate_dive_rejects_grounded_aircraft(tmp_path):
    swarm = _make_swarm(tmp_path)
    # start_flight() not called — aircraft are still status="READY".
    with pytest.raises(ValueError, match="must be flying"):
        swarm.begin_immediate_dive([1], 45.0, None)


def test_begin_immediate_dive_defaults_terminal_altitude_relative_to_current_altitude(tmp_path):
    swarm = _make_swarm(tmp_path, altitude=1000.0)
    swarm.start_flight()
    result = swarm.begin_immediate_dive([1], 45.0, None)
    assert result["terminal_altitude_m"][1] == pytest.approx(1000.0 - DIVE_DEFAULT_DESCENT_M)


def test_begin_immediate_dive_rejects_a_terminal_altitude_too_close_to_current(tmp_path):
    swarm = _make_swarm(tmp_path, altitude=1000.0)
    swarm.start_flight()
    with pytest.raises(ValueError, match="terminal_altitude_m"):
        swarm.begin_immediate_dive([1], 45.0, 1000.0 - (DIVE_MIN_DESCENT_M - 1.0))


def test_begin_immediate_dive_rejects_a_terminal_altitude_above_current(tmp_path):
    swarm = _make_swarm(tmp_path, altitude=1000.0)
    swarm.start_flight()
    with pytest.raises(ValueError, match="terminal_altitude_m"):
        swarm.begin_immediate_dive([1], 45.0, 1200.0)


def test_begin_immediate_dive_honors_a_safe_requested_terminal_altitude(tmp_path):
    swarm = _make_swarm(tmp_path, altitude=1000.0)
    swarm.start_flight()
    result = swarm.begin_immediate_dive([1], 45.0, 700.0)
    assert result["terminal_altitude_m"][1] == pytest.approx(700.0)


def test_diving_aircraft_descends_and_leaves_formation_tracking(tmp_path):
    swarm = _make_swarm(tmp_path, altitude=1000.0)
    swarm.start_flight()
    diving_uav = swarm.uavs[0]
    other_uav = swarm.uavs[1]
    z_before = diving_uav.z
    other_z_before = other_uav.z

    swarm.begin_immediate_dive([1], 45.0, 700.0)
    assert diving_uav.dive_active is True

    for _ in range(20):
        swarm.update(0.05)

    assert diving_uav.z < z_before  # actually descended
    assert diving_uav.z >= 700.0 - 1e-6  # never overshot the terminal floor
    # The non-diving aircraft is unaffected by its neighbor's dive.
    assert other_uav.dive_active is False
    assert other_uav.z == pytest.approx(other_z_before, abs=1.0)


def test_dive_completes_and_returns_control_to_formation_tracking(tmp_path):
    swarm = _make_swarm(tmp_path, altitude=1000.0)
    swarm.start_flight()
    swarm.begin_immediate_dive([1], 60.0, 950.0)  # smallest-allowed-ish delta, completes quickly
    diving_uav = swarm.uavs[0]

    completed = False
    for _ in range(400):
        swarm.update(0.05)
        if not diving_uav.dive_active:
            completed = True
            break
    assert completed, "dive never reached its terminal altitude"
    assert diving_uav.z == pytest.approx(950.0, abs=1e-6)


def test_predicted_dive_trajectory_does_not_mutate_live_state(tmp_path):
    swarm = _make_swarm(tmp_path, altitude=1000.0)
    swarm.start_flight()
    uav = swarm.uavs[0]
    x_before, y_before, z_before = uav.x, uav.y, uav.z

    rows = uav.predicted_dive_trajectory(45.0, 900.0, swarm.geo_transformer)

    assert len(rows) >= 2
    assert rows[0]["altitude_msl"] == pytest.approx(z_before)
    assert rows[-1]["altitude_msl"] == pytest.approx(900.0)
    assert uav.dive_active is False
    assert (uav.x, uav.y, uav.z) == (x_before, y_before, z_before)


# ── /plan/dive/{mission_id} endpoint ────────────────────────────────────────

@pytest.fixture(autouse=True)
def _clean_active_missions():
    saved_missions = dict(state.active_missions)
    saved_log = {key: list(value) for key, value in state.mission_command_log.items()}
    state.active_missions.clear()
    state.mission_command_log.clear()
    yield
    state.active_missions.clear()
    state.active_missions.update(saved_missions)
    state.mission_command_log.clear()
    state.mission_command_log.update(saved_log)


def test_api_immediate_dive_returns_trajectories_and_records_a_completed_command(tmp_path):
    swarm = _make_swarm(tmp_path, altitude=1000.0)
    swarm.start_flight()
    state.active_missions["dive-mission"] = swarm

    with TestClient(app) as client:
        response = client.post(
            "/plan/dive/dive-mission",
            json={"aircraft_ids": [1], "dive_angle_deg": 45.0, "terminal_altitude_m": None},
        )
    assert response.status_code == 200
    body = response.json()
    assert body["terminal_altitude_m"]["1"] == pytest.approx(1000.0 - DIVE_DEFAULT_DESCENT_M)
    assert "1" in body["trajectories"]

    log = list(state.mission_command_log["dive-mission"])
    assert log[-1]["command_type"] == "IMMEDIATE_DIVE"
    assert log[-1]["status"] == "COMPLETED"


def test_api_immediate_dive_returns_404_for_unknown_mission():
    with TestClient(app) as client:
        response = client.post(
            "/plan/dive/does-not-exist",
            json={"aircraft_ids": [1], "dive_angle_deg": 45.0},
        )
    assert response.status_code == 404


def test_api_immediate_dive_returns_400_and_records_a_failed_command_for_invalid_angle(tmp_path):
    swarm = _make_swarm(tmp_path, altitude=1000.0)
    swarm.start_flight()
    state.active_missions["dive-mission-bad-angle"] = swarm

    with TestClient(app) as client:
        response = client.post(
            "/plan/dive/dive-mission-bad-angle",
            json={"aircraft_ids": [1], "dive_angle_deg": 1.0},
        )
    assert response.status_code == 400

    log = list(state.mission_command_log["dive-mission-bad-angle"])
    assert log[-1]["command_type"] == "IMMEDIATE_DIVE"
    assert log[-1]["status"] == "FAILED"
