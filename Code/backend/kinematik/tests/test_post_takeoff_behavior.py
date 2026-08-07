# kinematik/tests/test_post_takeoff_behavior.py
# CoordinatedUAVEngine's post-takeoff behavior state machine (physics.py) —
# built directly against SwarmEngine, mirroring test_leave_swarm.py's/
# test_immediate_dive.py's pattern (no DEM dependency, no full /plan
# pipeline). Also covers the validation.py rejection paths and the
# validate_mission_payload guard for post_takeoff_behavior on a non-TAKEOFF
# command.
import math
import typing

import pytest

from models import POST_TAKEOFF_BEHAVIOR_OPTIONS, MissionPayload
from physics import (
    POST_TAKEOFF_CLIMB_GAMMA_DEG,
    TAKEOFF_LOITER_HOLD_RADIUS_M,
    SwarmEngine,
)
from validation import validate_mission_payload

START = {"lat": 40.9769, "lon": 28.8136, "alt": 300.0}
GOAL = {"lat": 40.9775, "lon": 28.8049, "alt": 300.0}  # ~734m — clears MIN_TAKEOFF_DISTANCE_M
# Takeoff's required single waypoint (liftoff point) — ~361m from START.
LIFTOFF = {"lat": 40.9772, "lon": 28.8093, "alt": 300.0}


def _payload(**overrides):
    base = dict(start=START, goal=GOAL, waypoints=[LIFTOFF], formation="LINE", N=1, command_type="TAKEOFF")
    base.update(overrides)
    return MissionPayload(**base)


def test_takeoff_behaviors_endpoint_serves_the_same_catalog():
    # See routes.py#api_takeoff_behaviors — the frontend's ONLY source for
    # TakeoffBehaviorModal.jsx's option list/labels/hints (no longer
    # hardcoded client-side).
    from fastapi.testclient import TestClient
    from main import app

    with TestClient(app) as client:
        response = client.get("/takeoff/behaviors")
    assert response.status_code == 200
    body = response.json()
    assert body == {"post_takeoff_behaviors": list(POST_TAKEOFF_BEHAVIOR_OPTIONS)}


def test_post_takeoff_behavior_options_stay_in_sync_with_the_payload_literal():
    # models.py's own header comment on POST_TAKEOFF_BEHAVIOR_OPTIONS admits
    # these two can't be mechanically derived from one another (pydantic's
    # Literal can't be built from a tuple at class-definition time) — this
    # is the guard that catches the two drifting apart by hand-editing only
    # one of them, since GET /takeoff/behaviors (routes.py) now serves the
    # options catalog as the frontend's ONLY source for these values.
    literal_type = typing.get_type_hints(MissionPayload)["post_takeoff_behavior"]
    literal_values = set(typing.get_args(typing.get_args(literal_type)[0]))
    catalog_values = {option["value"] for option in POST_TAKEOFF_BEHAVIOR_OPTIONS}
    assert catalog_values == literal_values


def _make_swarm(tmp_path, *, altitude=1000.0, length_m=100, behavior=None, cruise_altitude_m=None):
    route_path = tmp_path / "route.csv"
    route_path.write_text(
        "x,y,z\n"
        f"500000,4500000,{altitude}\n"
        f"{500000 + length_m},4500000,{altitude}\n",
        encoding="utf-8",
    )
    return SwarmEngine(
        str(route_path), N=1, formation_name="LINE", d=15.0, crs="EPSG:32635",
        post_takeoff_behavior=behavior, post_takeoff_cruise_altitude_m=cruise_altitude_m,
    )


def _run_to_route_completion(swarm, max_ticks=2000, dt=0.05):
    for _ in range(max_ticks):
        swarm.update(dt)
        if swarm.center_uav.current_idx >= swarm.center_uav.total_points:
            return True
    return False


# ── validate_mission_payload — pure, no DEM required ────────────────────────

def test_climb_then_loiter_requires_a_cruise_altitude():
    payload = _payload(post_takeoff_behavior="CLIMB_THEN_LOITER")
    with pytest.raises(ValueError, match="post_takeoff_cruise_altitude_m"):
        validate_mission_payload(payload)


def test_climb_then_loiter_rejects_a_cruise_altitude_at_or_below_liftoff():
    payload = _payload(post_takeoff_behavior="CLIMB_THEN_LOITER", post_takeoff_cruise_altitude_m=GOAL["alt"])
    with pytest.raises(ValueError, match="kalkis"):
        validate_mission_payload(payload)


def test_climb_then_loiter_accepts_a_valid_cruise_altitude():
    payload = _payload(post_takeoff_behavior="CLIMB_THEN_LOITER", post_takeoff_cruise_altitude_m=GOAL["alt"] + 500.0)
    validate_mission_payload(payload)  # does not raise


def test_loiter_and_continue_do_not_require_a_cruise_altitude():
    validate_mission_payload(_payload(post_takeoff_behavior="LOITER"))  # does not raise
    validate_mission_payload(_payload(post_takeoff_behavior="CONTINUE"))  # does not raise


def test_post_takeoff_behavior_is_rejected_on_a_non_takeoff_command():
    payload = _payload(command_type="GOTO_POINT", post_takeoff_behavior="LOITER")
    with pytest.raises(ValueError, match="post_takeoff_behavior"):
        validate_mission_payload(payload)


def test_formation_transition_altitude_m_is_rejected_on_a_non_takeoff_command():
    payload = _payload(command_type="GOTO_POINT", formation_transition_altitude_m=500.0)
    with pytest.raises(ValueError, match="formation_transition_altitude_m"):
        validate_mission_payload(payload)


def test_formation_transition_altitude_m_accepted_on_takeoff():
    validate_mission_payload(_payload(formation_transition_altitude_m=500.0))  # does not raise


# ── physics — SwarmEngine/CoordinatedUAVEngine, no DEM required ────────────

def test_default_none_still_freezes_like_every_other_command_type(tmp_path):
    swarm = _make_swarm(tmp_path, behavior=None)
    swarm.start_flight()
    assert _run_to_route_completion(swarm), "route never completed"
    # No post_takeoff_behavior set — is_finished must still go True normally,
    # closing the WS exactly like every other command type (not a blanket
    # "Takeoff never finishes").
    assert swarm.is_finished is True
    z_at_completion = swarm.center_uav.z
    for _ in range(40):
        swarm.update(0.05)
    assert swarm.center_uav.speed == 0.0
    assert swarm.center_uav.z == pytest.approx(z_at_completion)


def test_loiter_holds_at_the_liftoff_point_instead_of_freezing(tmp_path):
    swarm = _make_swarm(tmp_path, behavior="LOITER")
    swarm.start_flight()
    assert _run_to_route_completion(swarm), "route never completed"
    # Regression test: routes.py's websocket_telemetry closes the mission's
    # WS the instant is_finished goes True — before this fix it went True on
    # this EXACT tick (route just completed), closing the connection before
    # a single hold frame was ever sent ("after take off plans don't work").
    assert swarm.is_finished is False

    for _ in range(40):
        swarm.update(0.05)
    assert swarm.center_uav.hold_active is True
    assert swarm.center_uav.hold_radius_m == pytest.approx(TAKEOFF_LOITER_HOLD_RADIUS_M)
    assert swarm.center_uav.speed > 0.0  # actually circling, not frozen

    x_before, y_before = swarm.center_uav.x, swarm.center_uav.y
    for _ in range(200):
        swarm.update(0.05)
    moved = ((swarm.center_uav.x - x_before) ** 2 + (swarm.center_uav.y - y_before) ** 2) ** 0.5
    assert moved > 10.0  # actually moved along the hold circle


def test_continue_keeps_flying_straight_and_level_indefinitely(tmp_path):
    swarm = _make_swarm(tmp_path, behavior="CONTINUE")
    swarm.start_flight()
    assert _run_to_route_completion(swarm), "route never completed"
    # CONTINUE has no dedicated flag (unlike hold_active/_post_takeoff_climbing)
    # — is_finished must key off post_takeoff_behavior itself to catch this case.
    assert swarm.is_finished is False

    z_at_completion = swarm.center_uav.z
    x_before, y_before = swarm.center_uav.x, swarm.center_uav.y
    for _ in range(200):
        swarm.update(0.05)
    assert swarm.center_uav.speed > 0.0
    assert swarm.center_uav.z == pytest.approx(z_at_completion, abs=1e-6)  # level flight
    moved = ((swarm.center_uav.x - x_before) ** 2 + (swarm.center_uav.y - y_before) ** 2) ** 0.5
    assert moved > 100.0  # actually flew forward, not frozen


def test_climb_then_loiter_reaches_cruise_altitude_then_holds(tmp_path):
    z0 = 1000.0
    cruise = z0 + 200.0
    swarm = _make_swarm(tmp_path, altitude=z0, behavior="CLIMB_THEN_LOITER", cruise_altitude_m=cruise)
    swarm.start_flight()
    assert _run_to_route_completion(swarm), "route never completed"
    assert swarm.is_finished is False
    # current_idx flips to total_points INSIDE the same tick's lookahead
    # calculation (see _route_lookahead_target) — the completion branch
    # itself (which starts the climb) only runs on the FOLLOWING tick.
    swarm.update(0.05)

    assert swarm.center_uav._post_takeoff_climbing is True
    assert swarm.center_uav.flight_path_angle == pytest.approx(
        math.radians(POST_TAKEOFF_CLIMB_GAMMA_DEG), abs=1e-6,
    )

    reached_cruise = False
    for _ in range(2000):
        swarm.update(0.05)
        if swarm.center_uav.z >= cruise - 1e-6 and not swarm.center_uav._post_takeoff_climbing:
            reached_cruise = True
            break
    assert reached_cruise, "never finished the climb-out"
    assert swarm.center_uav.hold_active is True  # falls into loiter once cruise altitude is reached
    assert swarm.center_uav.z == pytest.approx(cruise, abs=1.0)

    # And it actually STAYS at cruise altitude while holding, not still climbing.
    for _ in range(100):
        swarm.update(0.05)
    assert swarm.center_uav.z == pytest.approx(cruise, abs=1.0)
