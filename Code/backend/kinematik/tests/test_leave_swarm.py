# kinematik/tests/test_leave_swarm.py
# CoordinatedUAVEngine.begin_hold/_apply_hold and SwarmEngine.leave_swarm
# (physics.py) plus the /plan/leave/{mission_id} endpoint (routes.py#
# api_leave_swarm) — built directly against a SwarmEngine, mirroring
# test_immediate_dive.py's pattern (no DEM dependency, no full /plan pipeline).
import math

import pytest
from fastapi.testclient import TestClient

import state
from main import app
from physics import LEAVE_SWARM_HOLD_RADIUS_M, SwarmEngine


def _make_swarm(tmp_path, *, n=3, altitude=1000.0):
    route_path = tmp_path / "route.csv"
    route_path.write_text(
        "x,y,z\n"
        f"500000,4500000,{altitude}\n"
        f"505000,4500000,{altitude}\n"
        f"510000,4500000,{altitude}\n",
        encoding="utf-8",
    )
    return SwarmEngine(str(route_path), N=n, formation_name="LINE", d=15.0, crs="EPSG:32635")


def test_leave_swarm_rejects_unknown_aircraft_id(tmp_path):
    swarm = _make_swarm(tmp_path)
    swarm.start_flight()
    with pytest.raises(ValueError, match="not part of this mission"):
        swarm.leave_swarm([99])


def test_leave_swarm_allows_a_grounded_aircraft_to_depart(tmp_path):
    # Operator request: an aircraft should be able to leave the swarm even
    # if it never took off (SwarmEngine.leave_swarm no longer requires
    # status == "FLYING" — see physics.py#leave_swarm).
    swarm = _make_swarm(tmp_path, n=2)
    result = swarm.leave_swarm([1])
    assert result["remaining_aircraft_ids"] == [2]
    assert swarm.uavs[0].hold_active is True


def test_leave_swarm_rejects_leaving_every_aircraft(tmp_path):
    swarm = _make_swarm(tmp_path, n=2)
    swarm.start_flight()
    with pytest.raises(ValueError, match="must remain"):
        swarm.leave_swarm([1, 2])


def test_leave_swarm_removes_departing_aircraft_from_active_formation(tmp_path):
    swarm = _make_swarm(tmp_path, n=3)
    swarm.start_flight()
    result = swarm.leave_swarm([2])
    assert sorted(result["remaining_aircraft_ids"]) == [1, 3]
    assert swarm.active_uav_indices == [0, 2]
    assert list(result["hold_centers"].keys()) == [2]
    assert set(result["hold_centers"][2].keys()) == {"latitude", "longitude", "radius_m"}
    assert result["hold_centers"][2]["radius_m"] == LEAVE_SWARM_HOLD_RADIUS_M


def test_departed_aircraft_flies_a_circular_hold_instead_of_freezing(tmp_path):
    swarm = _make_swarm(tmp_path, n=2)
    swarm.start_flight()
    departing = swarm.uavs[1]
    x0, y0 = departing.x, departing.y

    swarm.leave_swarm([2])
    assert departing.hold_active is True

    positions = []
    for _ in range(200):
        swarm.update(0.05)
        positions.append((departing.x, departing.y))

    # It actually moved (not frozen at its departure point)...
    assert any(math.hypot(x - x0, y - y0) > 1.0 for x, y in positions)
    # ...but stayed within (radius + small margin) of the hold center the
    # whole time, i.e. it's circling, not flying away.
    for x, y in positions:
        dist_from_center = math.hypot(x - departing.hold_center_x, y - departing.hold_center_y)
        assert dist_from_center == pytest.approx(LEAVE_SWARM_HOLD_RADIUS_M, abs=5.0)
    # Altitude is held constant during the loiter.
    assert departing.z == pytest.approx(1000.0, abs=1e-6)


def test_remaining_aircraft_are_unaffected_by_a_departure(tmp_path):
    swarm = _make_swarm(tmp_path, n=3)
    swarm.start_flight()
    remaining_before = [(uav.x, uav.y) for uav in (swarm.uavs[0], swarm.uavs[2])]
    swarm.leave_swarm([2])
    for _ in range(20):
        swarm.update(0.05)
    for uav in (swarm.uavs[0], swarm.uavs[2]):
        assert uav.hold_active is False


def test_held_aircraft_is_still_counted_for_separation(tmp_path):
    swarm = _make_swarm(tmp_path, n=2)
    swarm.start_flight()
    swarm.leave_swarm([2])
    for _ in range(5):
        swarm.update(0.05)
    swarm._update_separation()
    # Both aircraft are still status=="FLYING" — the held one must still
    # get a separation_min_m reading, not None (see _update_separation's
    # comment on why active_uav_indices alone would miss it).
    assert swarm.uavs[0].separation_min_m is not None
    assert swarm.uavs[1].separation_min_m is not None


# ── /plan/leave/{mission_id} endpoint ───────────────────────────────────────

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


def test_api_leave_swarm_returns_hold_centers_and_records_a_completed_command(tmp_path):
    swarm = _make_swarm(tmp_path, n=3)
    swarm.start_flight()
    state.active_missions["leave-mission"] = swarm

    with TestClient(app) as client:
        response = client.post("/plan/leave/leave-mission", json={"aircraft_ids": [2]})
    assert response.status_code == 200
    body = response.json()
    assert sorted(body["remaining_aircraft_ids"]) == [1, 3]
    assert "2" in body["hold_centers"]

    log = list(state.mission_command_log["leave-mission"])
    assert log[-1]["command_type"] == "LEAVE_SWARM"
    assert log[-1]["status"] == "COMPLETED"


def test_api_leave_swarm_returns_404_for_unknown_mission():
    with TestClient(app) as client:
        response = client.post("/plan/leave/does-not-exist", json={"aircraft_ids": [1]})
    assert response.status_code == 404


def test_api_leave_swarm_returns_400_and_records_a_failed_command_for_invalid_aircraft(tmp_path):
    swarm = _make_swarm(tmp_path, n=2)
    swarm.start_flight()
    state.active_missions["leave-mission-bad-id"] = swarm

    with TestClient(app) as client:
        response = client.post("/plan/leave/leave-mission-bad-id", json={"aircraft_ids": [99]})
    assert response.status_code == 400

    log = list(state.mission_command_log["leave-mission-bad-id"])
    assert log[-1]["command_type"] == "LEAVE_SWARM"
    assert log[-1]["status"] == "FAILED"
