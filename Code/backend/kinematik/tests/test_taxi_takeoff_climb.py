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
# uav_adapter.py#plan_uav_mission's ground_hugging_points/bypass_leg_start_
# points): start = the aircraft's REAL current position (no longer a drawn
# point), waypoints = a DYNAMIC number of operator-drawn points, each tagged
# GROUND or CLIMB via takeoff_waypoint_stages (omitted => every waypoint is
# GROUND, reproducing the original single-liftoff-point behavior), goal =
# where cruise altitude is reached. Every GROUND-stage leg hugs the ground;
# every leg landing on a CLIMB-stage waypoint or goal is a real, gamma-
# clamped climb.
import math
import time

import pytest
from fastapi.testclient import TestClient
from pathlib import Path

import flight_state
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


# TAKEOFF now requires a COMPLETED Taxi on record (bkz. flight_state.py'nin
# TAXIED/_REQUIRES_TRACKED_STATE yorumu — "takeoff must only be accepted if
# the aircraft has successfully completed its assigned taxi route"). These
# tests exercise Takeoff's OWN physics/validation, not that policy, so they
# seed the precondition directly instead of running a real Taxi mission to
# completion first (client_aircraft_ids defaults to [1] for N=1 below).
def _mark_taxied(aircraft_id=1):
    state.record_flight_state(aircraft_id, flight_state.TAXIED, flight_state.TAXIED, None)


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


def test_taxi_accepts_mixed_alt_reference_at_same_real_ground_level():
    # start = the aircraft's real current position, always alt_reference=
    # "AGL" (see useBackendTelemetryEngine.js#sendTaxi's defaultAltSpec);
    # via-points/goal now carry the operator's own configured MSL target
    # altitude (RouteDetailsPanel.jsx -> dispatchToBackend). A large RAW
    # numeric gap between an AGL=0 start and an MSL=300 goal is normal here —
    # both can be "at the same real ground level" — and must not be rejected
    # just because the two reference frames aren't resolved against real
    # terrain by this pure/DEM-free validator.
    payload = MissionPayload(**_payload(
        start={**START, "alt": 0.0, "alt_reference": "AGL"},
        goal={**GOAL, "alt": 300.0, "alt_reference": "MSL"},
        command_type="TAXI",
    ))
    validate_mission_payload(payload)  # does not raise


def test_taxi_rejects_significant_altitude_change_within_same_reference():
    # The within-reference check must still catch a genuine spread once
    # mixed references are no longer compared directly against each other.
    payload = MissionPayload(**_payload(
        start={**START, "alt": 0.0, "alt_reference": "AGL"},
        waypoints=[{**GOAL, "alt": 300.0, "alt_reference": "MSL"}],
        goal={**GOAL, "alt": 300.0 + TAXI_MAX_ALTITUDE_SPREAD_M + 1, "alt_reference": "MSL"},
        command_type="TAXI",
    ))
    with pytest.raises(ValueError, match="irtifa farki"):
        validate_mission_payload(payload)


def test_takeoff_rejects_zero_waypoints():
    payload = MissionPayload(**_payload(command_type="TAKEOFF"))  # no waypoints
    with pytest.raises(ValueError, match="en az bir ara nokta"):
        validate_mission_payload(payload)


def test_takeoff_accepts_more_than_one_waypoint_defaulting_every_stage_to_ground():
    # Stages omitted — every waypoint defaults to GROUND (see
    # _resolve_takeoff_stages), so a multi-point ground roll split across
    # several (e.g. turning) legs is now allowed, not just the original
    # single liftoff point.
    mid_ground_point = {"lat": 40.97705, "lon": 28.8115, "alt": 300.0}
    payload = MissionPayload(**_payload(
        command_type="TAKEOFF",
        waypoints=[mid_ground_point, LIFTOFF],
    ))
    validate_mission_payload(payload)  # does not raise


def test_takeoff_waypoint_stages_must_match_waypoints_length():
    payload = MissionPayload(**_payload(
        command_type="TAKEOFF", waypoints=[LIFTOFF], takeoff_waypoint_stages=["GROUND", "CLIMB"],
    ))
    with pytest.raises(ValueError, match="ayni uzunlukta"):
        validate_mission_payload(payload)


def test_takeoff_waypoint_stages_rejects_ground_after_climb():
    climb_checkpoint = {"lat": 40.9773, "lon": 28.807, "alt": 500.0}
    payload = MissionPayload(**_payload(
        command_type="TAKEOFF",
        waypoints=[LIFTOFF, climb_checkpoint, {"lat": 40.9776, "lon": 28.804, "alt": 300.0}],
        takeoff_waypoint_stages=["GROUND", "CLIMB", "GROUND"],
    ))
    with pytest.raises(ValueError, match="tekrar 'GROUND'a donemez"):
        validate_mission_payload(payload)


def test_takeoff_waypoint_stages_rejects_all_climb_with_no_ground_stage():
    payload = MissionPayload(**_payload(
        command_type="TAKEOFF", waypoints=[LIFTOFF], takeoff_waypoint_stages=["CLIMB"],
    ))
    with pytest.raises(ValueError, match="en az bir 'GROUND'"):
        validate_mission_payload(payload)


def test_takeoff_ground_roll_distance_sums_across_multiple_ground_waypoints():
    # START->LIFTOFF is ~361m total (see the module comment above); split
    # into three ~120m GROUND legs via two intermediate points, each
    # INDIVIDUALLY under MIN_TAKEOFF_DISTANCE_M (150m) but summing well above
    # it — the total ground-roll distance (not a single leg) is what must be
    # checked against the minimum runway length.
    mid1 = {"lat": 40.97700, "lon": 28.8122, "alt": 300.0}
    mid2 = {"lat": 40.97710, "lon": 28.8108, "alt": 300.0}
    payload = MissionPayload(**_payload(
        command_type="TAKEOFF",
        waypoints=[mid1, mid2, LIFTOFF],
        takeoff_waypoint_stages=["GROUND", "GROUND", "GROUND"],
    ))
    validate_mission_payload(payload)  # does not raise — cumulative distance clears the minimum


def test_takeoff_ground_roll_distance_rejects_when_cumulative_stays_short():
    # Same idea in reverse: several GROUND legs that are each individually
    # (and cumulatively) short must still be rejected, not just a single-leg
    # check that a multi-point path could route around.
    near1 = {"lat": START["lat"] + 0.00003, "lon": START["lon"], "alt": START["alt"]}
    near2 = {"lat": START["lat"] + 0.00006, "lon": START["lon"], "alt": START["alt"]}
    payload = MissionPayload(**_payload(
        command_type="TAKEOFF",
        waypoints=[near1, near2],
        takeoff_waypoint_stages=["GROUND", "GROUND"],
    ))
    with pytest.raises(ValueError, match="pist uzunlugundan"):
        validate_mission_payload(payload)


def test_takeoff_emergency_landing_requires_a_prior_climb_stage():
    payload = MissionPayload(**_payload(
        command_type="TAKEOFF", waypoints=[LIFTOFF],
        takeoff_waypoint_stages=["GROUND"], takeoff_emergency_landing=True,
    ))
    with pytest.raises(ValueError, match="en az bir 'CLIMB'"):
        validate_mission_payload(payload)


def test_takeoff_emergency_landing_rejects_post_takeoff_behavior_together():
    climb_checkpoint = {"lat": 40.9773, "lon": 28.807, "alt": 500.0}
    payload = MissionPayload(**_payload(
        command_type="TAKEOFF", waypoints=[LIFTOFF, climb_checkpoint],
        takeoff_waypoint_stages=["GROUND", "CLIMB"],
        takeoff_emergency_landing=True, post_takeoff_behavior="LOITER",
    ))
    with pytest.raises(ValueError, match="post_takeoff_behavior"):
        validate_mission_payload(payload)


def test_takeoff_emergency_landing_rejected_on_a_non_takeoff_command():
    payload = MissionPayload(**_payload(command_type="GOTO_POINT", takeoff_emergency_landing=True))
    with pytest.raises(ValueError, match="takeoff_emergency_landing"):
        validate_mission_payload(payload)


def test_takeoff_emergency_landing_accepts_a_valid_combination():
    climb_checkpoint = {"lat": 40.9773, "lon": 28.807, "alt": 500.0}
    payload = MissionPayload(**_payload(
        command_type="TAKEOFF", waypoints=[LIFTOFF, climb_checkpoint],
        takeoff_waypoint_stages=["GROUND", "CLIMB"], takeoff_emergency_landing=True,
    ))
    validate_mission_payload(payload)  # does not raise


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


# ── climb_speed_mps (relative-to-route-geometry climb speed) ───────────────
# See models.py#MissionPayload.climb_speed_mps and physics.py#SwarmEngine's
# use of it — same command-scoped-override pattern as Taxi's
# ground_speed_cap_mps, just for CLIMB instead.

def test_climb_speed_mps_rejected_outside_a_climb_command():
    payload = MissionPayload(**_payload(command_type="FOLLOW_ROUTE", climb_speed_mps=10.0))
    with pytest.raises(ValueError, match="climb_speed_mps"):
        validate_mission_payload(payload)


def test_climb_speed_mps_accepted_with_a_feasible_climb():
    payload = MissionPayload(**_payload(
        command_type="CLIMB", goal={**GOAL, "alt": START["alt"] + 100.0}, climb_speed_mps=10.0,
    ))
    validate_mission_payload(payload)  # does not raise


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


def test_climb_mission_applies_a_custom_climb_speed_below_cruise():
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="CLIMB", goal={**GOAL, "alt": START["alt"] + 100.0}, N=1, climb_speed_mps=10.0,
        ))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Climb mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        assert swarm.center_uav.V_max <= 10.0
        for uav in swarm.uavs:
            assert uav.V_max <= 10.0


def test_climb_mission_without_a_climb_speed_keeps_default_cruise_v_max():
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="CLIMB", goal={**GOAL, "alt": START["alt"] + 100.0}, N=1,
        ))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Climb mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        assert swarm.center_uav.V_max == pytest.approx(25.0)


# ── climb_rate_limit_mps (independent of gamma_max/climb_speed_mps) ────────
# See models.py#MissionPayload.climb_rate_limit_mps and physics.py#
# CoordinatedUAVEngine.update's dynamic-gamma-ceiling comment. Unlike
# climb_speed_mps (V_max override, CLIMB-only), this caps the resulting
# vertical rate directly and applies to any command_type. Pure-physics
# coverage (no real /plan round trip, no routing-data dependency) lives in
# test_climb_rate_limit.py instead — this module is skipped whenever DEM/
# routing deployment data isn't installed (see ROUTING_DATA_AVAILABLE
# above), which would silently skip physics-only assertions that don't
# actually need any of that data.

def test_climb_mission_applies_a_climb_rate_limit_independent_of_command_type():
    # Not gated to command_type=="CLIMB" (unlike climb_speed_mps) — a plain
    # FOLLOW_ROUTE mission with a real altitude change picks it up too.
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="FOLLOW_ROUTE", goal={**GOAL, "alt": START["alt"] + 100.0}, N=1,
            climb_rate_limit_mps=1.5,
        ))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        assert swarm.center_uav.climb_rate_limit_mps == pytest.approx(1.5)
        # gamma_max itself is untouched — climb_rate_limit_mps only tightens
        # actual_gamma at runtime, it never overwrites the fixed ceiling.
        assert swarm.center_uav.gamma_max == pytest.approx(math.radians(15))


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
    _mark_taxied()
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
    _mark_taxied()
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


def test_takeoff_mission_with_a_climb_checkpoint_stages_the_climb():
    # A CLIMB-stage waypoint between liftoff and goal — the aircraft climbs
    # in TWO legs (liftoff->checkpoint, checkpoint->goal) instead of one,
    # each independently gamma-clamped for feasibility (bkz. uav_adapter.py's
    # per-leg clamp loop, generalized from the original single liftoff->goal
    # clamp).
    agl_zero = {"alt": 0.0, "alt_reference": "AGL"}
    climb_checkpoint = {
        "lat": (LIFTOFF["lat"] + GOAL["lat"]) / 2,
        "lon": (LIFTOFF["lon"] + GOAL["lon"]) / 2,
        **agl_zero,
    }
    _mark_taxied()
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="TAKEOFF", N=1,
            start={**START, **agl_zero},
            waypoints=[{**LIFTOFF, **agl_zero}, climb_checkpoint],
            goal={**GOAL, **agl_zero},
            takeoff_waypoint_stages=["GROUND", "CLIMB"],
        ))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Takeoff mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        planned_altitudes_m = swarm.center_uav.route_xyz[:, 2]
        assert len(planned_altitudes_m) == 4, (
            "expected exactly [start, liftoff, climb_checkpoint, goal] — every "
            "leg bypasses A* (bypass_leg_start_points), no intermediate smoothing"
        )
        start_alt, liftoff_alt, checkpoint_alt, goal_alt = (float(v) for v in planned_altitudes_m)

        assert start_alt < 150.0, f"Takeoff start reached {start_alt:.0f}m MSL — should hug the ground."
        assert liftoff_alt < 150.0, f"Liftoff point reached {liftoff_alt:.0f}m MSL — should hug the ground."
        assert checkpoint_alt > liftoff_alt, (
            f"First climb leg never climbed: liftoff={liftoff_alt:.0f}m, checkpoint={checkpoint_alt:.0f}m."
        )
        assert goal_alt >= checkpoint_alt, (
            f"Second climb leg lost altitude: checkpoint={checkpoint_alt:.0f}m, goal={goal_alt:.0f}m."
        )


def test_takeoff_emergency_landing_climbs_then_descends_back_to_the_ground():
    # takeoff_emergency_landing=True — goal is no longer "cruise altitude
    # reached", it's "landed back on the ground" (the takeoff is cancelled).
    # The aircraft still climbs to the checkpoint (real Takeoff physics up to
    # that point), then the final leg is a REAL, gamma-clamped DESCENT back
    # to ground level instead of a further climb.
    agl_zero = {"alt": 0.0, "alt_reference": "AGL"}
    climb_checkpoint = {
        "lat": (LIFTOFF["lat"] + GOAL["lat"]) / 2,
        "lon": (LIFTOFF["lon"] + GOAL["lon"]) / 2,
        **agl_zero,
    }
    _mark_taxied()
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="TAKEOFF", N=1,
            start={**START, **agl_zero},
            waypoints=[{**LIFTOFF, **agl_zero}, climb_checkpoint],
            goal={**GOAL, **agl_zero},
            takeoff_waypoint_stages=["GROUND", "CLIMB"],
            takeoff_emergency_landing=True,
        ))
        assert response.status_code == 200
        mission_id = response.json()["mission_id"]

        status = _wait_for_status(client, mission_id)
        assert status == "READY", f"Takeoff mission did not become READY: {status}"

        swarm = state.active_missions[mission_id]
        assert swarm.center_uav.takeoff_ends_grounded is True
        planned_altitudes_m = swarm.center_uav.route_xyz[:, 2]
        start_alt, liftoff_alt, checkpoint_alt, goal_alt = (float(v) for v in planned_altitudes_m)

        assert checkpoint_alt > liftoff_alt, (
            f"Never climbed to the checkpoint: liftoff={liftoff_alt:.0f}m, checkpoint={checkpoint_alt:.0f}m."
        )
        assert goal_alt < checkpoint_alt, (
            f"Never descended for the emergency landing: checkpoint={checkpoint_alt:.0f}m, goal={goal_alt:.0f}m."
        )
        assert goal_alt < 150.0, f"Emergency-landing goal reached {goal_alt:.0f}m MSL — should hug the ground."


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
