# kinematik/tests/test_flight_state_api_rejection.py
# HTTP-layer integration tests for flight_state.py's legality checks —
# /plan, /plan/dive, /plan/leave, /plan/join, /plan/reform each reject an
# illegal command with 409 BEFORE any DEM/routing work happens (the check
# runs synchronously, ahead of plan_mission_task's background dispatch), so
# these tests do NOT need real routing data / DEM coverage, unlike
# test_taxi_takeoff_climb.py's end-to-end /plan->READY tests. Also covers
# simulation.py#_settle_flight_states, the sweep that resolves the "busy"
# states (TAKING_OFF/DIVING/TAXIING) once the physics signals completion.
import pytest
from fastapi.testclient import TestClient

import flight_state
import simulation
import state
from main import app
from physics import SwarmEngine

START = {"lat": 41.0000, "lon": 29.0000, "alt": 300.0}
GOAL_FAR = {"lat": 41.0080, "lon": 29.0000, "alt": 300.0}  # ~890m — clears MIN_TAKEOFF_DISTANCE_M
# Takeoff's required single waypoint (liftoff point) — ~445m from START,
# well above MIN_TAKEOFF_DISTANCE_M (see validation.py's TAKEOFF branch).
LIFTOFF = {"lat": 41.0040, "lon": 29.0000, "alt": 300.0}


def _payload(**overrides):
    base = dict(start=START, goal=GOAL_FAR, formation="LINE", N=1)
    base.update(overrides)
    return base


@pytest.fixture(autouse=True)
def _clean_active_missions():
    saved_missions = dict(state.active_missions)
    saved_client_ids = dict(state.mission_client_aircraft_ids)
    saved_log = {key: list(value) for key, value in state.mission_command_log.items()}
    state.active_missions.clear()
    state.mission_client_aircraft_ids.clear()
    state.mission_command_log.clear()
    yield
    state.active_missions.clear()
    state.active_missions.update(saved_missions)
    state.mission_client_aircraft_ids.clear()
    state.mission_client_aircraft_ids.update(saved_client_ids)
    state.mission_command_log.clear()
    state.mission_command_log.update(saved_log)


def _make_swarm(tmp_path, name, *, n=1, altitude=1000.0, x0=500000, y0=4500000):
    route_path = tmp_path / f"{name}.csv"
    route_path.write_text(
        "x,y,z\n"
        f"{x0},{y0},{altitude}\n"
        f"{x0 + 5000},{y0},{altitude}\n",
        encoding="utf-8",
    )
    return SwarmEngine(str(route_path), N=n, formation_name="LINE", d=15.0, crs="EPSG:32635")


def _make_short_swarm(tmp_path, name, *, altitude=1000.0, x0=500000, y0=4500000, length_m=100, **engine_kwargs):
    """A short route that a single UAV (default V_max=25 m/s, accel 4 m/s^2)
    genuinely finishes within a few seconds — for settle tests, which only
    care about the route-completion signal, not travel distance."""
    route_path = tmp_path / f"{name}.csv"
    route_path.write_text(
        "x,y,z\n"
        f"{x0},{y0},{altitude}\n"
        f"{x0 + length_m},{y0},{altitude}\n",
        encoding="utf-8",
    )
    return SwarmEngine(str(route_path), N=1, formation_name="LINE", d=15.0, crs="EPSG:32635", **engine_kwargs)


# ── /plan ────────────────────────────────────────────────────────────────

def test_api_plan_rejects_takeoff_for_an_already_airborne_aircraft():
    flight_state.transition(["ac-1"], "GOTO_POINT", "prior-mission")
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="TAKEOFF", client_aircraft_ids=["ac-1"], waypoints=[LIFTOFF],
        ))
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert "TAKEOFF" in detail["message"]
    assert detail["command_type"] == "TAKEOFF"


def test_api_plan_rejects_taxi_for_a_mid_flight_aircraft():
    flight_state.transition(["ac-1"], "FOLLOW_ROUTE", "prior-mission")
    with TestClient(app) as client:
        # START/GOAL_FAR share alt=300 (spread=0), satisfying TAXI's flat-path check.
        response = client.post("/plan", json=_payload(command_type="TAXI", client_aircraft_ids=["ac-1"]))
    assert response.status_code == 409


def test_api_plan_rejects_takeoff_for_a_never_tracked_aircraft_no_completed_taxi_on_record():
    # TAKEOFF is the one command_type that does NOT get the module's general
    # "never tracked = never restricted" backward-compat leniency (see
    # flight_state.py's _REQUIRES_TRACKED_STATE) — user requirement: "a
    # takeoff command must only be accepted if the aircraft has successfully
    # completed its assigned taxi route."
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="TAKEOFF", client_aircraft_ids=["ac-fresh"], waypoints=[LIFTOFF],
        ))
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert "TAKEOFF" in detail["message"]
    assert detail["command_type"] == "TAKEOFF"
    assert detail["aircraft_id"] == "ac-fresh"
    assert flight_state.current_state("ac-fresh") is None  # rejected — no state written


def test_api_plan_accepts_takeoff_for_an_aircraft_with_a_completed_taxi_on_record():
    flight_state.transition(["ac-taxied"], "TAXI", "prior-taxi-mission")
    flight_state.settle("ac-taxied", flight_state.TAXIED)
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="TAKEOFF", client_aircraft_ids=["ac-taxied"], waypoints=[LIFTOFF],
        ))
    assert response.status_code == 200
    assert flight_state.current_state("ac-taxied") == flight_state.TAKING_OFF


def test_api_plan_rejection_does_not_start_a_background_planning_task():
    flight_state.transition(["ac-1"], "GOTO_POINT", "prior-mission")
    with TestClient(app) as client:
        response = client.post("/plan", json=_payload(
            command_type="TAKEOFF", client_aircraft_ids=["ac-1"], waypoints=[LIFTOFF],
        ))
    mission_id = None  # rejected before a mission_id is ever returned to the caller
    assert response.status_code == 409
    assert mission_id is None
    # No mission was accepted — nothing lingers in active_missions for this call.
    assert len(state.active_missions) == 0


# ── /plan/dive, /plan/leave, /plan/reform (sync, single mission) ──────────

def test_api_dive_rejects_a_grounded_aircraft(tmp_path):
    swarm = _make_swarm(tmp_path, "dive-target")
    swarm.start_flight()
    state.active_missions["dive-mission"] = swarm
    state.mission_client_aircraft_ids["dive-mission"] = ["ac-1"]
    flight_state.transition(["ac-1"], "TAXI", "some-other-mission")

    with TestClient(app) as client:
        response = client.post("/plan/dive/dive-mission", json={"aircraft_ids": [1], "dive_angle_deg": 45.0})
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["aircraft_id"] == "ac-1"
    assert detail["command_type"] == "IMMEDIATE_DIVE"
    assert detail["current_state"] == flight_state.TAXIING
    assert isinstance(detail["message"], str) and detail["message"]
    assert swarm.uavs[0].dive_active is False  # never actually applied


def test_api_leave_swarm_rejects_a_diving_aircraft(tmp_path):
    swarm = _make_swarm(tmp_path, "leave-target")
    swarm.start_flight()
    state.active_missions["leave-mission"] = swarm
    state.mission_client_aircraft_ids["leave-mission"] = ["ac-1"]
    flight_state.transition(["ac-1"], "IMMEDIATE_DIVE", "some-other-mission")

    with TestClient(app) as client:
        response = client.post("/plan/leave/leave-mission", json={"aircraft_ids": [1]})
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["aircraft_id"] == "ac-1"
    assert detail["command_type"] == "LEAVE_SWARM"
    assert detail["current_state"] == flight_state.DIVING
    assert 0 in swarm.active_uav_indices  # never actually removed


def test_api_reform_rejects_a_taking_off_aircraft(tmp_path):
    swarm = _make_swarm(tmp_path, "reform-target", n=2)
    swarm.start_flight()
    state.active_missions["reform-mission"] = swarm
    state.mission_client_aircraft_ids["reform-mission"] = ["ac-1", "ac-2"]
    flight_state.transition(["ac-1"], "TAKEOFF", "some-other-mission")

    with TestClient(app) as client:
        response = client.post("/plan/reform/reform-mission", json={"aircraft_ids": [1, 2], "formation": "V"})
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["aircraft_id"] == "ac-1"
    assert detail["command_type"] == "REFORM"
    assert detail["current_state"] == flight_state.TAKING_OFF


# ── /plan/join (two missions) ──────────────────────────────────────────────

def test_api_join_swarm_rejects_a_diving_aircraft_and_never_mutates_the_target(tmp_path):
    source = _make_swarm(tmp_path, "join-source", n=1, x0=500000, y0=4500000)
    target = _make_swarm(tmp_path, "join-target", n=1, x0=520000, y0=4500000)
    source.start_flight()
    target.start_flight()
    state.active_missions["join-source-mission"] = source
    state.active_missions["join-target-mission"] = target
    state.mission_client_aircraft_ids["join-source-mission"] = ["ac-1"]
    state.mission_client_aircraft_ids["join-target-mission"] = ["ac-2"]
    flight_state.transition(["ac-1"], "IMMEDIATE_DIVE", "join-source-mission")
    target_n_before = target.N

    with TestClient(app) as client:
        response = client.post("/plan/join/join-target-mission", json={
            "source_mission_id": "join-source-mission", "aircraft_ids": [1],
        })
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["aircraft_id"] == "ac-1"
    assert detail["command_type"] == "JOIN_SWARM"
    assert detail["current_state"] == flight_state.DIVING
    assert target.N == target_n_before  # absorb_aircraft never ran
    assert source.uavs[0].status == "FLYING"  # source untouched too


def test_api_join_swarm_succeeds_and_tracks_the_moved_aircraft_as_airborne(tmp_path):
    source = _make_swarm(tmp_path, "join-source-ok", n=1, x0=500000, y0=4500000)
    target = _make_swarm(tmp_path, "join-target-ok", n=1, x0=520000, y0=4500000)
    source.start_flight()
    target.start_flight()
    state.active_missions["join-source-mission-ok"] = source
    state.active_missions["join-target-mission-ok"] = target
    state.mission_client_aircraft_ids["join-source-mission-ok"] = ["ac-1"]
    state.mission_client_aircraft_ids["join-target-mission-ok"] = ["ac-2"]

    with TestClient(app) as client:
        response = client.post("/plan/join/join-target-mission-ok", json={
            "source_mission_id": "join-source-mission-ok", "aircraft_ids": [1],
        })
    assert response.status_code == 200
    assert flight_state.current_state("ac-1") == flight_state.AIRBORNE


# ── /plan/reset-flight-state (ops/recovery escape hatch) ──────────────────

def test_reset_flight_state_clears_a_tracked_state_and_reports_the_previous_one():
    flight_state.transition(["ac-1"], "GOTO_POINT", "prior-mission")
    assert flight_state.current_state("ac-1") == flight_state.AIRBORNE

    with TestClient(app) as client:
        response = client.post("/plan/reset-flight-state", json={"aircraft_ids": ["ac-1"]})

    assert response.status_code == 200
    assert response.json() == {"reset": {"ac-1": flight_state.AIRBORNE}}
    assert flight_state.current_state("ac-1") is None


def test_reset_flight_state_recovers_an_aircraft_stuck_in_a_committed_phase():
    # TAKING_OFF is deliberately excluded from every command's legal source
    # (see flight_state.py's _TRANSITIONS comment) — an aircraft abnormally
    # left there (crash, manual intervention) can never leave it through the
    # normal command flow. Reset is the only way out.
    flight_state.transition(["ac-1"], "TAKEOFF", "stale-mission")
    assert flight_state.current_state("ac-1") == flight_state.TAKING_OFF

    with pytest.raises(flight_state.IllegalFlightStateTransition):
        flight_state.check_command_legal(["ac-1"], "GOTO_POINT")

    with TestClient(app) as client:
        response = client.post("/plan/reset-flight-state", json={"aircraft_ids": ["ac-1"]})
    assert response.status_code == 200

    flight_state.check_command_legal(["ac-1"], "GOTO_POINT")  # no longer raises


def test_reset_flight_state_handles_multiple_aircraft_and_never_tracked_ones():
    flight_state.transition(["ac-1"], "GOTO_POINT", "m1")
    flight_state.transition(["ac-2"], "TAXI", "m2")
    # "ac-3" was never tracked at all.

    with TestClient(app) as client:
        response = client.post("/plan/reset-flight-state", json={"aircraft_ids": ["ac-1", "ac-2", "ac-3"]})

    assert response.status_code == 200
    assert response.json() == {"reset": {
        "ac-1": flight_state.AIRBORNE, "ac-2": flight_state.TAXIING, "ac-3": None,
    }}
    for aircraft_id in ("ac-1", "ac-2", "ac-3"):
        assert flight_state.current_state(aircraft_id) is None


def test_reset_flight_state_rejects_an_empty_aircraft_ids_list():
    with TestClient(app) as client:
        response = client.post("/plan/reset-flight-state", json={"aircraft_ids": []})
    assert response.status_code == 422  # pydantic min_length=1


# ── simulation.py#_settle_flight_states ────────────────────────────────────

def test_settle_flight_states_resolves_taking_off_to_airborne_on_route_completion(tmp_path):
    swarm = _make_short_swarm(tmp_path, "settle-takeoff")
    swarm.start_flight()
    state.active_missions["settle-mission"] = swarm
    state.mission_client_aircraft_ids["settle-mission"] = ["ac-1"]
    flight_state.transition(["ac-1"], "TAKEOFF", "settle-mission")

    for _ in range(2000):
        swarm.update(0.05)
        if swarm.center_uav.current_idx >= swarm.center_uav.total_points:
            break
    assert swarm.center_uav.current_idx >= swarm.center_uav.total_points, "route never completed"

    simulation._settle_flight_states()

    assert flight_state.current_state("ac-1") == flight_state.AIRBORNE


def test_settle_flight_states_resolves_taking_off_to_grounded_for_an_emergency_landing(tmp_path):
    # models.py#takeoff_emergency_landing — the route ends back on the
    # ground (a cancelled takeoff), not at cruise altitude, so settlement
    # must land on GROUNDED, not the normal Takeoff AIRBORNE outcome.
    swarm = _make_short_swarm(tmp_path, "settle-emergency-landing", takeoff_ends_grounded=True)
    swarm.start_flight()
    state.active_missions["settle-emergency-mission"] = swarm
    state.mission_client_aircraft_ids["settle-emergency-mission"] = ["ac-1"]
    flight_state.transition(["ac-1"], "TAKEOFF", "settle-emergency-mission")

    for _ in range(2000):
        swarm.update(0.05)
        if swarm.center_uav.current_idx >= swarm.center_uav.total_points:
            break
    assert swarm.center_uav.current_idx >= swarm.center_uav.total_points, "route never completed"

    simulation._settle_flight_states()

    assert flight_state.current_state("ac-1") == flight_state.GROUNDED


def test_settle_flight_states_resolves_taxiing_to_taxied_on_route_completion(tmp_path):
    # NOT flight_state.GROUNDED — TAXIED is a distinct "completed a Taxi,
    # ready for Takeoff" phase (see flight_state.py's TAXIED comment):
    # collapsing it into GROUNDED would make it indistinguishable from
    # "never taxied at all", defeating the "Takeoff requires completed Taxi"
    # requirement this phase exists to support.
    swarm = _make_short_swarm(tmp_path, "settle-taxi")
    swarm.start_flight()
    state.active_missions["settle-taxi-mission"] = swarm
    state.mission_client_aircraft_ids["settle-taxi-mission"] = ["ac-1"]
    flight_state.transition(["ac-1"], "TAXI", "settle-taxi-mission")

    for _ in range(2000):
        swarm.update(0.05)
        if swarm.center_uav.current_idx >= swarm.center_uav.total_points:
            break
    assert swarm.center_uav.current_idx >= swarm.center_uav.total_points, "route never completed"

    simulation._settle_flight_states()

    assert flight_state.current_state("ac-1") == flight_state.TAXIED


def test_settle_flight_states_resolves_diving_to_airborne_once_the_dive_completes(tmp_path):
    swarm = _make_swarm(tmp_path, "settle-dive", altitude=1000.0)
    swarm.start_flight()
    state.active_missions["settle-dive-mission"] = swarm
    state.mission_client_aircraft_ids["settle-dive-mission"] = ["ac-1"]
    flight_state.transition(["ac-1"], "IMMEDIATE_DIVE", "settle-dive-mission")
    swarm.begin_immediate_dive([1], 60.0, 950.0)

    for _ in range(400):
        swarm.update(0.05)
        if not swarm.uavs[0].dive_active:
            break
    assert swarm.uavs[0].dive_active is False, "dive never completed"

    simulation._settle_flight_states()

    assert flight_state.current_state("ac-1") == flight_state.AIRBORNE


def test_settle_flight_states_does_not_touch_an_aircraft_still_en_route(tmp_path):
    # A long route so it hasn't finished after a handful of ticks.
    route_path = tmp_path / "settle-in-progress-long.csv"
    route_path.write_text(
        "x,y,z\n500000,4500000,1000\n800000,4500000,1000\n", encoding="utf-8",
    )
    swarm = SwarmEngine(str(route_path), N=1, formation_name="LINE", d=15.0, crs="EPSG:32635")
    swarm.start_flight()
    state.active_missions["settle-in-progress-mission"] = swarm
    state.mission_client_aircraft_ids["settle-in-progress-mission"] = ["ac-1"]
    flight_state.transition(["ac-1"], "TAKEOFF", "settle-in-progress-mission")

    for _ in range(20):
        swarm.update(0.05)
    assert swarm.center_uav.current_idx < swarm.center_uav.total_points, "route finished too early for this test"

    simulation._settle_flight_states()

    assert flight_state.current_state("ac-1") == flight_state.TAKING_OFF
