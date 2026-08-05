from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import state
from main import app
from physics import SwarmEngine


class _FaultAwareSwarm:
    def __init__(self):
        self.calls = []
        self.alarms = []

    def inject_fault(self, aircraft_id, failure, value=None):
        if aircraft_id != 2:
            raise ValueError("aircraft_id 1..3 araliginda olmali.")
        self.calls.append((aircraft_id, failure, value))
        self.alarms = [] if failure == "CLEAR" else [{
            "aircraftId": aircraft_id,
            "severity": "ERROR",
            "code": failure,
            "message": "injected",
        }]

    def get_active_alarms(self):
        return self.alarms


@pytest.fixture(autouse=True)
def _restore_debug_state():
    saved_clock = dict(state.sim_clock)
    saved_missions = dict(state.active_missions)
    state.sim_clock.update({"scale": 1.0, "paused": False})
    state.active_missions.clear()
    yield
    state.sim_clock.clear()
    state.sim_clock.update(saved_clock)
    state.active_missions.clear()
    state.active_missions.update(saved_missions)


def test_simulation_time_endpoint_changes_speed_pause_and_resume():
    with TestClient(app) as client:
        initial = client.get("/sim/time").json()
        assert initial["scale"] == 1.0
        assert initial["paused"] is False
        assert isinstance(initial["time"], float)

        accelerated = client.post("/sim/time", json={"scale": 20, "paused": False})
        assert accelerated.status_code == 200
        assert accelerated.json()["scale"] == 20.0
        assert accelerated.json()["paused"] is False
        assert state.sim_clock["scale"] == 20.0
        assert state.sim_clock["paused"] is False

        paused = client.post("/sim/time", json={"paused": True})
        assert paused.json()["scale"] == 20.0
        assert paused.json()["paused"] is True

        resumed = client.post("/sim/time", json={"paused": False})
        assert resumed.json()["scale"] == 20.0
        assert resumed.json()["paused"] is False


def test_simulation_time_advances_with_the_tick_loop_and_freezes_while_paused():
    # sim_clock["time"] is the real, ever-advancing sim clock backing the
    # Timeline's "now" line — it must move forward on its own (driven by
    # simulation_loop, not by the HTTP layer) and must stop moving while
    # paused, distinct from scale/paused which only change on request.
    import time as time_module

    with TestClient(app) as client:
        before = client.get("/sim/time").json()["time"]
        time_module.sleep(0.15)
        after = client.get("/sim/time").json()["time"]
        assert after > before

        client.post("/sim/time", json={"paused": True})
        frozen_at = client.get("/sim/time").json()["time"]
        time_module.sleep(0.15)
        still_frozen = client.get("/sim/time").json()["time"]
        assert still_frozen == frozen_at


@pytest.mark.parametrize("invalid_scale", [0, -1, "not-a-number", "Infinity"])
def test_simulation_time_endpoint_rejects_invalid_scale(invalid_scale):
    with TestClient(app) as client:
        response = client.post("/sim/time", json={"scale": invalid_scale})
    assert response.status_code == 400
    assert state.sim_clock["scale"] == 1.0


def test_fault_endpoint_targets_the_selected_mission_and_alarm_endpoint_reflects_it():
    swarm = _FaultAwareSwarm()
    state.active_missions["eligible-mission"] = swarm

    with TestClient(app) as client:
        injected = client.post(
            "/debug/inject/eligible-mission",
            json={"aircraft_id": 2, "failure": "GPS_LOSS"},
        )
        alarms = client.get("/alarms/eligible-mission")
        cleared = client.post(
            "/debug/inject/eligible-mission",
            json={"aircraft_id": 2, "failure": "CLEAR"},
        )
        alarms_after_clear = client.get("/alarms/eligible-mission")

    assert injected.status_code == 200
    assert injected.json()["status"] == "injected"
    assert swarm.calls == [(2, "GPS_LOSS", None), (2, "CLEAR", None)]
    assert alarms.json()["alarms"][0]["aircraftId"] == 2
    assert cleared.status_code == 200
    assert alarms_after_clear.json()["alarms"] == []


def test_swarm_fault_mutations_cover_every_dashboard_action():
    swarm = object.__new__(SwarmEngine)
    swarm.N = 1
    swarm.uavs = [
        SimpleNamespace(
            fault_motor=False,
            fault_gps=False,
            battery=80.0,
        ),
    ]

    swarm.inject_fault(1, "MOTOR_FAILURE")
    assert swarm.uavs[0].fault_motor is True
    swarm.inject_fault(1, "GPS_LOSS")
    assert swarm.uavs[0].fault_gps is True
    swarm.inject_fault(1, "BATTERY_DROP")
    assert swarm.uavs[0].battery == 12.0
    swarm.inject_fault(1, "CLEAR")
    assert swarm.uavs[0].fault_motor is False
    assert swarm.uavs[0].fault_gps is False


def test_dashboard_keeps_existing_inspectors_and_wires_new_control_contracts():
    with TestClient(app) as client:
        response = client.get("/debug/missions")

    assert response.status_code == 200
    html = response.text
    for existing_control in (
        'id="f-search"',
        'id="f-status"',
        'id="f-formation"',
        'id="f-alarms-only"',
        'id="pv-ac-filter"',
        'id="pv-livetail"',
        'id="pv-export"',
        'id="pv-latency"',
        'id="am-mission"',
        "route_cache_stats",
        "corridor_widening",
    ):
        assert existing_control in html
    for scale in ("0.5", "1", "5", "20"):
        assert f'data-scale="{scale}"' in html
    for failure in ("MOTOR_FAILURE", "GPS_LOSS", "BATTERY_DROP", "CLEAR"):
        assert f'data-failure="{failure}"' in html
    assert 'id="sim-pause"' in html
    assert 'id="sim-resume"' in html
    assert 'id="fault-mission"' in html
    assert 'id="fault-aircraft"' in html
    assert 'status.startsWith("FAILED")' in html
    assert 'status.startsWith("REJECTED")' in html
    assert 'fetch(`/debug/inject/${missionId}`' in html
    assert 'fetch(`/alarms/${missionId}`)' in html
    assert "setInterval(faultLoadAlarms, 2000)" in html
