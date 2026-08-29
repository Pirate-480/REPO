# kinematik/tests/test_flight_state_transitions.py
# Pure unit tests of flight_state.py's transition table and helper
# functions — no FastAPI/TestClient, no SwarmEngine. state.flight_state_by_
# aircraft_id is reset around every test by tests/conftest.py's autouse
# _clean_flight_state fixture.
import pytest

import flight_state
import state


def test_never_tracked_aircraft_is_legal_for_every_command_type_except_takeoff():
    # Backward-compat guarantee (see flight_state.py's file-header comment):
    # an aircraft with no prior recorded state must not be blocked by ANY
    # command, since ~200 pre-existing tests (and every real mission today)
    # dispatch GOTO_POINT/FOLLOW_ROUTE/etc. as an aircraft's very first
    # command, with no TAKEOFF ever issued first. TAKEOFF is the ONE
    # deliberate exception (see flight_state.py's _REQUIRES_TRACKED_STATE) —
    # "never tracked" and "never completed a Taxi" are the same fact, and a
    # Takeoff must never launch from an unverified position (user
    # requirement: "a takeoff command must only be accepted if the aircraft
    # has successfully completed its assigned taxi route").
    assert flight_state.current_state("never-seen") is None
    for command_type in flight_state._TRANSITIONS:
        if command_type == "TAKEOFF":
            continue
        flight_state.check_command_legal(["never-seen"], command_type)  # does not raise


def test_never_tracked_aircraft_is_illegal_for_takeoff():
    assert flight_state.current_state("never-seen-2") is None
    with pytest.raises(flight_state.IllegalFlightStateTransition):
        flight_state.check_command_legal(["never-seen-2"], "TAKEOFF")


def test_taxi_is_illegal_for_a_mid_flight_aircraft():
    flight_state.transition(["ac-1"], "GOTO_POINT", "mission-a")
    assert flight_state.current_state("ac-1") == flight_state.AIRBORNE
    with pytest.raises(flight_state.IllegalFlightStateTransition):
        flight_state.check_command_legal(["ac-1"], "TAXI")


def test_takeoff_is_illegal_for_an_already_airborne_aircraft():
    flight_state.transition(["ac-1"], "FOLLOW_ROUTE", "mission-a")
    with pytest.raises(flight_state.IllegalFlightStateTransition) as excinfo:
        flight_state.check_command_legal(["ac-1"], "TAKEOFF")
    assert excinfo.value.aircraft_id == "ac-1"
    assert excinfo.value.command_type == "TAKEOFF"
    assert excinfo.value.current_state == flight_state.AIRBORNE


def test_climb_is_illegal_before_takeoff():
    flight_state.transition(["ac-1"], "TAXI", "mission-a")
    assert flight_state.current_state("ac-1") == flight_state.TAXIING
    with pytest.raises(flight_state.IllegalFlightStateTransition):
        flight_state.check_command_legal(["ac-1"], "CLIMB")


def test_climb_is_legal_once_airborne():
    flight_state.transition(["ac-1"], "GOTO_POINT", "mission-a")
    flight_state.check_command_legal(["ac-1"], "CLIMB")  # does not raise


def test_taking_off_rejects_every_command_type():
    flight_state.transition(["ac-1"], "TAKEOFF", "mission-a")
    assert flight_state.current_state("ac-1") == flight_state.TAKING_OFF
    for command_type in flight_state._TRANSITIONS:
        with pytest.raises(flight_state.IllegalFlightStateTransition):
            flight_state.check_command_legal(["ac-1"], command_type)


def test_diving_rejects_every_command_type():
    flight_state.transition(["ac-1"], "IMMEDIATE_DIVE", "mission-a")
    assert flight_state.current_state("ac-1") == flight_state.DIVING
    for command_type in flight_state._TRANSITIONS:
        with pytest.raises(flight_state.IllegalFlightStateTransition):
            flight_state.check_command_legal(["ac-1"], command_type)


def test_flight_commands_are_illegal_for_a_tracked_grounded_or_taxiing_aircraft():
    # Once an aircraft is TRACKED as grounded/taxiing, every flight command
    # (not just CLIMB) requires it to actually be airborne first — this is
    # exactly the "logical sequence of commands" the user asked for. The
    # backward-compat exemption only ever applied to NEVER-tracked aircraft
    # (see test_never_tracked_aircraft_is_legal_for_every_command_type).
    flight_state.transition(["ac-1"], "TAXI", "mission-a")
    for command_type in ("GOTO_POINT", "GOTO_TARGET", "GOTO_MARKER", "FOLLOW_ROUTE", "RTB", "REFORM", "JOIN_SWARM", "LOITER", "LEAVE_SWARM", "IMMEDIATE_DIVE"):
        with pytest.raises(flight_state.IllegalFlightStateTransition):
            flight_state.check_command_legal(["ac-1"], command_type)


def test_flight_commands_are_legal_once_airborne():
    flight_state.transition(["ac-1"], "GOTO_POINT", "mission-a")
    for command_type in ("GOTO_POINT", "GOTO_TARGET", "GOTO_MARKER", "FOLLOW_ROUTE", "RTB", "REFORM", "JOIN_SWARM", "LOITER", "LEAVE_SWARM", "IMMEDIATE_DIVE"):
        flight_state.check_command_legal(["ac-1"], command_type)  # does not raise


def test_check_command_legal_ignores_an_untracked_command_type():
    flight_state.transition(["ac-1"], "IMMEDIATE_DIVE", "mission-a")
    flight_state.check_command_legal(["ac-1"], "NOT_A_REAL_COMMAND")  # does not raise
    flight_state.check_command_legal(["ac-1"], None)  # does not raise


def test_transition_is_a_noop_for_an_untracked_command_type():
    flight_state.transition(["ac-1"], "NOT_A_REAL_COMMAND", "mission-a")
    assert flight_state.current_state("ac-1") is None


def test_revert_on_failure_restores_the_previous_state():
    flight_state.transition(["ac-1"], "GOTO_POINT", "mission-a")  # AIRBORNE
    flight_state.transition(["ac-1"], "TAKEOFF", "mission-b")  # -> TAKING_OFF, previous=AIRBORNE
    assert flight_state.current_state("ac-1") == flight_state.TAKING_OFF

    flight_state.revert_on_failure(["ac-1"], "mission-b")

    assert flight_state.current_state("ac-1") == flight_state.AIRBORNE


def test_revert_on_failure_does_not_clobber_a_newer_command():
    flight_state.transition(["ac-1"], "TAKEOFF", "mission-a")
    # A newer, legitimate command already moved the aircraft on from what
    # mission-a wrote (e.g. the settlement sweep resolved it to AIRBORNE
    # before mission-a's failure was recorded).
    flight_state.transition(["ac-1"], "GOTO_POINT", "mission-c")
    assert flight_state.current_state("ac-1") == flight_state.AIRBORNE

    flight_state.revert_on_failure(["ac-1"], "mission-a")

    # Still AIRBORNE (from mission-c) — mission-a's revert must not fire
    # since the aircraft's current entry no longer belongs to mission-a.
    assert flight_state.current_state("ac-1") == flight_state.AIRBORNE


def test_revert_on_failure_is_a_noop_for_an_untracked_aircraft():
    flight_state.revert_on_failure(["never-seen"], "mission-a")  # does not raise
    assert flight_state.current_state("never-seen") is None


def test_settle_writes_directly_to_the_target_state():
    flight_state.transition(["ac-1"], "TAKEOFF", "mission-a")
    flight_state.settle("ac-1", flight_state.AIRBORNE)
    assert flight_state.current_state("ac-1") == flight_state.AIRBORNE


def test_settle_is_a_noop_when_already_in_the_target_state():
    flight_state.transition(["ac-1"], "GOTO_POINT", "mission-a")
    before = state.flight_state_by_aircraft_id["ac-1"]["updated_at"]
    flight_state.settle("ac-1", flight_state.AIRBORNE)
    after = state.flight_state_by_aircraft_id["ac-1"]["updated_at"]
    assert before == after


# ── current_command_type (telemetry-extra activeCommandType's source) ─────

def test_current_command_type_is_none_for_a_never_tracked_aircraft():
    assert flight_state.current_command_type("never-seen-3") is None


def test_transition_records_the_command_type_that_drove_it():
    flight_state.transition(["ac-1"], "GOTO_POINT", "mission-a")
    assert flight_state.current_command_type("ac-1") == "GOTO_POINT"

    flight_state.transition(["ac-1"], "LOITER", "mission-a")
    assert flight_state.current_command_type("ac-1") == "LOITER"


def test_settle_preserves_the_command_type_that_produced_the_settling_phase():
    # settle() is physics-driven (a route completing), not a new command —
    # "what's actively driving this aircraft" is still the same TAKEOFF that
    # started the phase being settled out of.
    flight_state.transition(["ac-1"], "TAKEOFF", "mission-a")
    assert flight_state.current_command_type("ac-1") == "TAKEOFF"
    flight_state.settle("ac-1", flight_state.AIRBORNE)
    assert flight_state.current_command_type("ac-1") == "TAKEOFF"


def test_revert_on_failure_clears_the_command_type():
    flight_state.transition(["ac-1"], "GOTO_POINT", "mission-a")
    assert flight_state.current_command_type("ac-1") == "GOTO_POINT"
    flight_state.revert_on_failure(["ac-1"], "mission-a")
    # Reverted — nothing is actively driving this aircraft anymore.
    assert flight_state.current_command_type("ac-1") is None


def test_reset_clears_the_command_type_along_with_the_state():
    flight_state.transition(["ac-1"], "GOTO_POINT", "mission-a")
    flight_state.reset("ac-1")
    assert flight_state.current_state("ac-1") is None
    assert flight_state.current_command_type("ac-1") is None


def test_flight_state_by_aircraft_id_is_capped():
    saved_max = state.FLIGHT_STATE_MAX_AIRCRAFT
    state.FLIGHT_STATE_MAX_AIRCRAFT = 3
    try:
        for i in range(5):
            state.record_flight_state(f"ac-{i}", flight_state.AIRBORNE, flight_state.GROUNDED, None)
        assert len(state.flight_state_by_aircraft_id) == 3
        # Oldest entries evicted first (insertion order).
        assert "ac-0" not in state.flight_state_by_aircraft_id
        assert "ac-4" in state.flight_state_by_aircraft_id
    finally:
        state.FLIGHT_STATE_MAX_AIRCRAFT = saved_max
