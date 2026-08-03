# kinematik/tests/test_taxi_takeoff_climb.py
# Taxi/Takeoff/Climb — all three reuse the existing /plan -> SwarmEngine
# pipeline (see models.py#COMMAND_TYPES's comment) rather than a separate
# execution engine, differentiated by validate_mission_payload's per-command
# checks (validation.py) and, for Taxi only, SwarmEngine's ground_speed_cap_mps
# physics override (physics.py). Uses the SAME known-good, DEM-covered
# start/goal pair as test_main_smoke.py — real end-to-end /plan -> READY
# round trips, not mocked.
#
# Takeoff's payload shape (see useBackendTelemetryEngine.js#sendTakeoff and
# uav_adapter.py#plan_uav_mission's ground_hugging_points): start = the
# aircraft's REAL current position (no longer a drawn point), exactly ONE
# waypoint = the liftoff (wheels-up) point, goal = where cruise altitude is
# reached. start->liftoff hugs the ground; liftoff->goal is a real climb.
import math
import time

import pytest
from fastapi.testclient import TestClient
from pathlib import Path

import state
import uav_adapter
from main import app
from physics import MIN_TAKEOFF_DISTANCE_M, TAXI_MAX_SPEED_MPS, TAXI_ROLL_MAX_DEG
from validation import (
    CLIMB_MAX_GAMMA_DEG,
    TAXI_MAX_ALTITUDE_SPREAD_M,
    validate_mission_payload,
)
from models import MissionPayload

START = {"lat": 40.9769, "lon": 28.8136, "alt": 300.0}
GOAL = {"lat": 40.9775, "lon": 28.8049, "alt": 300.0}
# ~361m from START (well above MIN_TAKEOFF_DISTANCE_M) and ~369m from GOAL —
# a real, DEM-covered intermediate point in the same test area.
LIFTOFF = {"lat": 40.9772, "lon": 28.8093, "alt": 300.0}

ROUTING_DATA_AVAILABLE = (
    uav_adapter.PLANNER_PROFILE == "global"
    and Path(uav_adapter.UAV_PATHS.artifact_dir).is_dir()
) or uav_adapter.DEM_DIR.exists()

pytestmark = pytest.mark.skipif(
    not ROUTING_DATA_AVAILABLE,
    reason="route planner deployment data is not installed",
)


def _payload(**overrides):
    base = dict(start=START, goal=GOAL, formation="LINE", N=1)
    base.update(overrides)
    return base


def _wait_for_status(client, mission_id, deadline_s=30):
    status = None
    deadline = time.monotonic() + deadline_s
    while time.monotonic() < deadline:
        status = client.get(f"/plan/status/{mission_id}").json()["status"]
        if status == "READY" or (isinstance(status, str) and status.startswith(("FAILED", "REJECTED"))):
            return status
        time.sleep(0.5)
    return status


# ── validate_mission_payload — pure, no DEM required ────────────────────────

def test_taxi_rejects_significant_altitude_change():
    payload = MissionPayload(**_payload(
        command_type="TAXI",
        goal={**GOAL, "alt": START["alt"] + TAXI_MAX_ALTITUDE_SPREAD_M + 1},
    ))
    with pytest.raises(ValueError, match="irtifa farki"):
        validate_mission_payload(payload)


def test_taxi_accepts_flat_path():
    payload = MissionPayload(**_payload(command_type="TAXI"))
    validate_mission_payload(payload)  # does not raise


def test_takeoff_rejects_zero_waypoints():
    payload = MissionPayload(**_payload(command_type="TAKEOFF"))  # no waypoints
    with pytest.raises(ValueError, match="tam olarak bir ara nokta"):
        validate_mission_payload(payload)


def test_takeoff_rejects_more_than_one_waypoint():
    payload = MissionPayload(**_payload(
        command_type="TAKEOFF",
        waypoints=[LIFTOFF, {"lat": 40.978, "lon": 28.81, "alt": 300.0}],
    ))
    with pytest.raises(ValueError, match="tam olarak bir ara nokta"):
        validate_mission_payload(payload)


def test_takeoff_rejects_a_runway_shorter_than_the_minimum():
    close_liftoff = {"lat": START["lat"] + 0.0001, "lon": START["lon"], "alt": START["alt"]}
    payload = MissionPayload(**_payload(command_type="TAKEOFF", waypoints=[close_liftoff]))
    with pytest.raises(ValueError, match="pist uzunlugundan"):
        validate_mission_payload(payload)


def test_takeoff_accepts_a_sufficiently_long_runway():
    payload = MissionPayload(**_payload(command_type="TAKEOFF", waypoints=[LIFTOFF]))
    validate_mission_payload(payload)  # start->liftoff ~361m, well above MIN_TAKEOFF_DISTANCE_M


def test_climb_rejects_an_infeasible_angle():
    # ~734m apart, +2000m altitude — far steeper than CLIMB_MAX_GAMMA_DEG.
    payload = MissionPayload(**_payload(command_type="CLIMB", goal={**GOAL, "alt": START["alt"] + 2000.0}))
    with pytest.raises(ValueError, match="Bu Climb komutu"):
        validate_mission_payload(payload)


def test_climb_accepts_a_feasible_angle():
    # ~100m climb over ~734m horizontal ≈ 7.7°, well under the 15° cap.
    payload = MissionPayload(**_payload(command_type="CLIMB", goal={**GOAL, "alt": START["alt"] + 100.0}))
    validate_mission_payload(payload)  # does not raise


def test_climb_rejects_zero_horizontal_distance():
    payload = MissionPayload(**_payload(command_type="CLIMB", start=START, goal={**START, "alt": START["alt"] + 50}))
    with pytest.raises(ValueError, match="yatay mesafe"):
        validate_mission_payload(payload)


# ── /plan end-to-end (real DEM/routing data, real physics) ─────────────────

@pytest.fixture(autouse=True)
def _clean_state():
    saved = dict(state.mission_statuses)
    yield
    state.mission_statuses.clear()
    state.mission_statuses.update(saved)


def test_api_plan_rejects_an_infeasible_climb_with_400():
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(command_type="CLIMB", goal={**GOAL, "alt": START["alt"] + 2000.0}))
    assert response.status_code == 400
    assert "Climb" in response.json()["detail"]


def test_api_plan_rejects_a_short_takeoff_with_400():
    close_liftoff = {"lat": START["lat"] + 0.0001, "lon": START["lon"], "alt": START["alt"]}
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(command_type="TAKEOFF", waypoints=[close_liftoff]))
    assert response.status_code == 400
    assert "pist" in response.json()["detail"]


def test_taxi_mission_reaches_ready_with_a_capped_ground_speed():
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(command_type="TAXI", N=1))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Taxi mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        assert swarm.center_uav.V_max <= TAXI_MAX_SPEED_MPS
        assert swarm.center_uav.roll_max == pytest.approx(math.radians(TAXI_ROLL_MAX_DEG))
        for uav in swarm.uavs:
            assert uav.V_max <= TAXI_MAX_SPEED_MPS
            assert uav.roll_max == pytest.approx(math.radians(TAXI_ROLL_MAX_DEG))


def test_taxi_mission_stays_near_the_ground_not_at_flight_altitude():
    # Regression test for a real bug: /plan's shared altitude-safety clamp
    # (uav_adapter.py#_clamp_alt) adds PlannerConfig.vertical_clearance_m
    # (100m) to every requested altitude, and — for any point that isn't the
    # very first/last of the route — snaps UP to the nearest entry in
    # alt_layers_m (1500m/2000m/.../3000m), a flight-level deconfliction
    # grid. Both exist for real flight safety and were being applied to Taxi
    # unconditionally, so a taxiing aircraft was planned to climb to
    # 1500m+ MSL between waypoints instead of staying on the ground.
    # ground_hugging (see _clamp_alt) exists specifically to prevent this.
    #
    # Every point uses alt=0/AGL, matching EXACTLY what the real frontend
    # sends for every point of a Taxi dispatch (see useBackendTelemetryEngine
    # .js's defaultAltSpec) — start/goal must NOT use the file's usual
    # alt=300/MSL convention here, or the assertion below would be comparing
    # two different reference frames instead of testing ground-hugging.
    agl_zero = {"alt": 0.0, "alt_reference": "AGL"}
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="TAXI", N=1,
            start={**START, **agl_zero}, goal={**GOAL, **agl_zero},
            waypoints=[{"lat": 40.9772, "lon": 28.8093, **agl_zero}],
        ))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Taxi mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        planned_altitudes_m = swarm.center_uav.route_xyz[:, 2]
        # Nowhere near the 1500m+ flight-level grid, and nowhere near
        # ground+105m (the normal vertical_clearance_m+5 flight floor) —
        # real Turkey terrain in this DEM-covered test area is on the order
        # of tens to low hundreds of meters MSL, so anything under ~150m
        # confirms the route hugs the ground rather than climbing to a
        # flight layer.
        assert float(planned_altitudes_m.max()) < 150.0, (
            f"Taxi route reached {planned_altitudes_m.max():.0f}m MSL — "
            "still climbing to flight altitude instead of taxiing on the ground."
        )
        # And tightly clustered — a taxiing aircraft's altitude should track
        # terrain, not swing widely the way a flight-level route legitimately can.
        assert float(planned_altitudes_m.max() - planned_altitudes_m.min()) < 30.0


def test_takeoff_mission_reaches_ready_with_normal_flight_speed():
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(command_type="TAKEOFF", waypoints=[LIFTOFF], N=1))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Takeoff mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        # Takeoff does NOT cap ground speed the way Taxi does — it's an
        # accelerate-and-climb-out leg, not a slow ground crawl.
        assert swarm.center_uav.V_max > TAXI_MAX_SPEED_MPS


def test_takeoff_mission_ground_roll_stays_low_then_climbs_to_cruise_altitude():
    # Regression test for the real bug: start (the aircraft's actual current
    # position) and the liftoff waypoint must both hug the ground — same bug
    # class as Taxi's (see uav_adapter.py's ground_hugging_points) — while
    # the liftoff->goal leg must show a REAL climb to a safe cruise altitude
    # (ground+vertical_clearance_m+5), not remain flat/ground-hugging too.
    agl_zero = {"alt": 0.0, "alt_reference": "AGL"}
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="TAKEOFF", N=1,
            start={**START, **agl_zero},
            waypoints=[{**LIFTOFF, **agl_zero}],
            goal={**GOAL, **agl_zero},
        ))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Takeoff mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        planned_altitudes_m = swarm.center_uav.route_xyz[:, 2]
        assert len(planned_altitudes_m) == 3, (
            "expected exactly [start, liftoff, goal] — both legs bypass A* "
            "(ground_hugging_points), no intermediate smoothing"
        )
        start_alt, liftoff_alt, goal_alt = (float(v) for v in planned_altitudes_m)

        assert start_alt < 150.0, f"Takeoff start reached {start_alt:.0f}m MSL — should hug the ground."
        assert liftoff_alt < 150.0, f"Liftoff point reached {liftoff_alt:.0f}m MSL — should hug the ground."
        assert goal_alt > liftoff_alt + 20.0, (
            f"Takeoff never climbed: liftoff={liftoff_alt:.0f}m, goal={goal_alt:.0f}m — "
            "expected a real climb to a safe cruise altitude after liftoff."
        )


def test_climb_mission_reaches_ready_and_gains_altitude():
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(command_type="CLIMB", goal={**GOAL, "alt": START["alt"] + 100.0}, N=1))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Climb mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        route_altitudes = swarm.center_uav.route_xyz[:, 2]
        assert float(route_altitudes[-1]) > float(route_altitudes[0])
