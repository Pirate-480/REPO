# kinematik/tests/test_reset_flight_state.py
# POST /plan/reset-flight-state (routes.py#api_reset_flight_state) — the
# operator-declared "this aircraft is parked/staged now" signal that resets
# flight_state.py's mission-independent phase back to GROUNDED. Unlike every
# other /plan/* endpoint this one deliberately takes NO mission_id and NO
# legality check (see ResetFlightStatePayload's own docstring) — it's a
# direct fact declaration, not a flight command.
from fastapi.testclient import TestClient

import flight_state
from main import app

client = TestClient(app)


def test_reset_flight_state_returns_an_airborne_aircraft_to_grounded():
    flight_state.transition(["ac-1"], "GOTO_POINT", "mission-a")
    assert flight_state.current_state("ac-1") == flight_state.AIRBORNE

    response = client.post("/plan/reset-flight-state", json={"client_aircraft_ids": ["ac-1"]})

    assert response.status_code == 200
    assert flight_state.current_state("ac-1") == flight_state.GROUNDED


def test_reset_flight_state_accepts_multiple_ids_of_mixed_type():
    flight_state.transition(["ac-1"], "FOLLOW_ROUTE", "mission-a")
    flight_state.transition([2], "LOITER", "mission-a")

    response = client.post("/plan/reset-flight-state", json={"client_aircraft_ids": ["ac-1", 2]})

    assert response.status_code == 200
    assert flight_state.current_state("ac-1") == flight_state.GROUNDED
    assert flight_state.current_state(2) == flight_state.GROUNDED


def test_reset_flight_state_is_a_noop_for_a_never_tracked_aircraft():
    assert flight_state.current_state("never-seen") is None
    response = client.post("/plan/reset-flight-state", json={"client_aircraft_ids": ["never-seen"]})
    assert response.status_code == 200
    assert flight_state.current_state("never-seen") == flight_state.GROUNDED


def test_reset_flight_state_rejects_an_empty_id_list():
    response = client.post("/plan/reset-flight-state", json={"client_aircraft_ids": []})
    assert response.status_code == 422
