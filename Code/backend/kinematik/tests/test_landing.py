# kinematik/tests/test_landing.py
# LANDING — the mirror image of TAKEOFF (see test_taxi_takeoff_climb.py's
# header comment for the shared pipeline this reuses): start = the
# aircraft's REAL current (airborne) position, waypoints = a DYNAMIC number
# of operator-drawn points each tagged APPROACH (still flying) or GROUND
# (already touched down) via landing_waypoint_stages (omitted => every
# waypoint is APPROACH, a direct single-leg descent), goal = where the
# aircraft touches down. Every leg landing on a GROUND-stage waypoint or
# goal is a real, gamma-clamped descent — the exact same per-leg clamp loop
# TAKEOFF's climb legs use (uav_adapter.py#plan_uav_mission), generalized to
# also cover command_type=="LANDING" rather than duplicated.
import time

import pytest
from fastapi.testclient import TestClient
from pathlib import Path

import flight_state
import state
import uav_adapter
from main import app
from validation import validate_mission_payload
from models import MissionPayload

# Reuses the SAME known-good, DEM-covered coordinates as
# test_taxi_takeoff_climb.py — START here plays the role of the aircraft's
# real airborne position, GOAL the touchdown point.
START = {"lat": 40.9769, "lon": 28.8136, "alt": 300.0}
GOAL = {"lat": 40.9775, "lon": 28.8049, "alt": 300.0}
APPROACH_FIX = {"lat": 40.9772, "lon": 28.8093, "alt": 300.0}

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


# LANDING requires an airborne-like flight state (see flight_state.py's
# _AIRBORNE_LIKE) — these tests exercise Landing's OWN physics/validation,
# not the flight-state gate itself, so they seed the precondition directly
# (client_aircraft_ids defaults to [1] for N=1 below).
def _mark_airborne(aircraft_id=1):
    state.record_flight_state(aircraft_id, flight_state.AIRBORNE, flight_state.AIRBORNE, None)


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

def test_landing_rejects_zero_waypoints():
    payload = MissionPayload(**_payload(command_type="LANDING"))  # no waypoints
    with pytest.raises(ValueError, match="en az bir ara nokta"):
        validate_mission_payload(payload)


def test_landing_accepts_a_single_waypoint_defaulting_to_approach():
    payload = MissionPayload(**_payload(command_type="LANDING", waypoints=[APPROACH_FIX]))
    validate_mission_payload(payload)  # does not raise


def test_landing_waypoint_stages_must_match_waypoints_length():
    payload = MissionPayload(**_payload(
        command_type="LANDING", waypoints=[APPROACH_FIX],
        landing_waypoint_stages=["APPROACH", "GROUND"],
    ))
    with pytest.raises(ValueError, match="ayni uzunlukta"):
        validate_mission_payload(payload)


def test_landing_waypoint_stages_rejects_approach_after_ground():
    midpoint = {
        "lat": (APPROACH_FIX["lat"] + GOAL["lat"]) / 2,
        "lon": (APPROACH_FIX["lon"] + GOAL["lon"]) / 2,
        "alt": 300.0,
    }
    payload = MissionPayload(**_payload(
        command_type="LANDING", waypoints=[APPROACH_FIX, midpoint],
        landing_waypoint_stages=["GROUND", "APPROACH"],
    ))
    with pytest.raises(ValueError, match="tekrar 'APPROACH'a donemez"):
        validate_mission_payload(payload)


def test_landing_waypoint_stages_rejected_on_a_non_landing_command():
    payload = MissionPayload(**_payload(
        command_type="FOLLOW_ROUTE", waypoints=[APPROACH_FIX],
        landing_waypoint_stages=["APPROACH"],
    ))
    with pytest.raises(ValueError, match="command_type=='LANDING'"):
        validate_mission_payload(payload)


def test_api_plan_rejects_landing_from_a_non_airborne_aircraft_with_409():
    # TAXIING is a real, tracked, non-airborne state — LANDING's legal
    # source is _AIRBORNE_LIKE (AIRBORNE/LOITERING/CLIMBING only), so this
    # must be rejected regardless of the untracked-aircraft backward-compat
    # default (see test_landing_flight_state_transitions... for the
    # separate, ALLOWED untracked case that default covers).
    state.record_flight_state(1, flight_state.TAXIING, flight_state.TAXIING, None)
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(command_type="LANDING", waypoints=[APPROACH_FIX]))
        assert response.status_code == 409


# ── Real end-to-end /plan -> READY round trips ──────────────────────────────

def test_landing_mission_reaches_ready():
    _mark_airborne()
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(command_type="LANDING", waypoints=[APPROACH_FIX], N=1))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Landing mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        # Landing always ends grounded — same mechanism TAKEOFF's emergency
        # landing reuses (see mission_tasks.py), always True here regardless
        # of any payload flag (a Landing command's entire point is landing).
        assert swarm.center_uav.takeoff_ends_grounded is True


def test_landing_mission_descends_from_airborne_start_to_grounded_goal():
    # Mirror of test_takeoff_mission_ground_roll_stays_low_then_climbs_to_
    # cruise_altitude, in reverse: start (real current position) stays at
    # cruise altitude, goal (touchdown) hugs the ground.
    # agl_zero on EVERY point (including start), exactly like
    # test_takeoff_mission_ground_roll_stays_low_then_climbs_to_cruise_
    # altitude does — a non-ground-hugging point's AGL=0 means "backend
    # picks a safe altitude here" (the standard convention every command
    # uses, see models.py#GeoPoint.alt_reference), not literally zero, so
    # the relative comparison below is what actually matters, not an
    # arbitrary hand-picked literal MSL value that might sit BELOW the
    # local safe floor at this specific terrain.
    agl_zero = {"alt": 0.0, "alt_reference": "AGL"}
    _mark_airborne()
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="LANDING", N=1,
            start={**START, **agl_zero},
            waypoints=[{**APPROACH_FIX, **agl_zero}],
            goal={**GOAL, **agl_zero},
        ))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Landing mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        planned_altitudes_m = swarm.center_uav.route_xyz[:, 2]
        assert len(planned_altitudes_m) == 3, (
            "expected exactly [start, approach_fix, goal] — every leg bypasses "
            "A* (bypass_leg_start_points), no intermediate smoothing"
        )
        start_alt, approach_alt, goal_alt = (float(v) for v in planned_altitudes_m)

        assert goal_alt < approach_alt, (
            f"Landing never descended: approach_fix={approach_alt:.0f}m, goal={goal_alt:.0f}m."
        )
        assert goal_alt < 150.0, f"Landing goal reached {goal_alt:.0f}m MSL — should hug the ground."


def test_landing_mission_with_a_ground_checkpoint_stages_the_descent_and_rollout():
    # A GROUND-stage waypoint between the approach fix and goal — the
    # aircraft descends in one leg (start->approach_fix) then hugs the
    # ground for the rest (approach_fix->ground_checkpoint->goal), mirroring
    # test_takeoff_mission_with_a_climb_checkpoint_stages_the_climb exactly
    # in reverse.
    agl_zero = {"alt": 0.0, "alt_reference": "AGL"}
    ground_checkpoint = {
        "lat": (APPROACH_FIX["lat"] + GOAL["lat"]) / 2,
        "lon": (APPROACH_FIX["lon"] + GOAL["lon"]) / 2,
        **agl_zero,
    }
    _mark_airborne()
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="LANDING", N=1,
            start={**START, **agl_zero},
            waypoints=[{**APPROACH_FIX, **agl_zero}, ground_checkpoint],
            goal={**GOAL, **agl_zero},
            landing_waypoint_stages=["APPROACH", "GROUND"],
        ))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Landing mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        planned_altitudes_m = swarm.center_uav.route_xyz[:, 2]
        assert len(planned_altitudes_m) == 4, (
            "expected exactly [start, approach_fix, ground_checkpoint, goal]"
        )
        start_alt, approach_alt, checkpoint_alt, goal_alt = (float(v) for v in planned_altitudes_m)

        # ground_checkpoint and goal are both ground_hugging=True, but "hugs
        # the ground" means close to EACH ONE'S OWN local terrain, not a
        # shared absolute MSL band or ceiling — this route's midpoint turned
        # out to sit on real, meaningfully higher terrain than goal's
        # coordinate (confirmed live: ~195m vs ~41m MSL), so only the
        # relative, terrain-independent facts are asserted here.
        assert checkpoint_alt < approach_alt, (
            f"Descent leg never descended: approach_fix={approach_alt:.0f}m, ground_checkpoint={checkpoint_alt:.0f}m."
        )
        assert goal_alt < approach_alt, (
            f"Landing goal never descended: approach_fix={approach_alt:.0f}m, goal={goal_alt:.0f}m."
        )


def test_landing_flight_state_transitions_to_landing_on_dispatch():
    _mark_airborne()
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(command_type="LANDING", waypoints=[APPROACH_FIX], N=1))
        assert response.status_code == 200
        assert flight_state.current_state(1) == flight_state.LANDING


def test_landing_rejected_from_grounded_with_a_clear_message():
    state.record_flight_state(1, flight_state.GROUNDED, flight_state.GROUNDED, None)
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(command_type="LANDING", waypoints=[APPROACH_FIX]))
        assert response.status_code == 409
        detail = response.json()["detail"]
        assert "LANDING" in detail["message"]
        assert detail["command_type"] == "LANDING"
        assert detail["current_state"] == flight_state.GROUNDED
