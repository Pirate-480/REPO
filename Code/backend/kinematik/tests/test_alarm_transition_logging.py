# kinematik/tests/test_alarm_transition_logging.py
# physics.py#SwarmEngine._evaluate_alarms logs a before/after diff of active
# alarm codes on every tick, but only ACTUALLY emits a log line on a genuine
# transition (new alarm / cleared alarm) — AlarmManager itself deliberately
# doesn't know which aircraft/mission an alarm belongs to (see its own
# docstring), so the diffing (and the aircraft_id/mission_id context) lives
# here instead. Built directly against SwarmEngine, same lightweight
# no-DEM-dependency fixture pattern as test_immediate_dive.py.
from __future__ import annotations

import physics


def _make_swarm(tmp_path, *, mission_id="test-mission", n=1):
    route_path = tmp_path / "route.csv"
    route_path.write_text(
        "x,y,z\n"
        "500000,4500000,1000\n"
        "505000,4500000,1000\n"
        "510000,4500000,1000\n",
        encoding="utf-8",
    )
    return physics.SwarmEngine(
        str(route_path), N=n, formation_name="LINE", d=15.0, crs="EPSG:32635",
        mission_id=mission_id,
    )


def test_evaluate_alarms_logs_a_raise_then_a_clear(tmp_path, monkeypatch):
    events = []
    monkeypatch.setattr(physics, "log_event", lambda *args, **kwargs: events.append((args, kwargs)))

    swarm = _make_swarm(tmp_path)
    swarm.start_flight()
    uav = swarm.uavs[0]
    uav.status = "FLYING"
    uav.motor_rpm = 0  # satisfies MotorFailureRule (is_flying + motor_rpm == 0)

    swarm._evaluate_alarms()

    raised = [e for e in events if e[0][2] == "alarm.raised"]
    assert len(raised) == 1
    level, subsystem, event_name = raised[0][0][:3]
    assert level == "WARNING"
    assert subsystem == "alarms"
    context = raised[0][1]
    assert context["mission_id"] == "test-mission"
    assert context["aircraft_id"] == 1
    assert context["code"] == "MOTOR_FAILURE"
    assert context["severity"] == "CRITICAL"

    # A second tick with the SAME condition still active must NOT re-log —
    # only the transition itself is newsworthy, not every steady-state tick.
    events.clear()
    swarm._evaluate_alarms()
    assert events == []

    # Clearing the condition (motor recovers) must log alarm.cleared.
    uav.motor_rpm = 2500
    swarm._evaluate_alarms()
    cleared = [e for e in events if e[0][2] == "alarm.cleared"]
    assert len(cleared) == 1
    assert cleared[0][0][0] == "INFO"
    assert cleared[0][1]["code"] == "MOTOR_FAILURE"
    assert cleared[0][1]["aircraft_id"] == 1
    assert cleared[0][1]["mission_id"] == "test-mission"


def test_evaluate_alarms_logs_nothing_when_no_condition_is_met(tmp_path, monkeypatch):
    events = []
    monkeypatch.setattr(physics, "log_event", lambda *args, **kwargs: events.append((args, kwargs)))

    swarm = _make_swarm(tmp_path)
    swarm.start_flight()
    swarm.uavs[0].status = "FLYING"
    swarm.uavs[0].motor_rpm = 2500  # healthy

    swarm._evaluate_alarms()

    assert events == []


def test_mission_id_defaults_to_none_when_not_provided(tmp_path, monkeypatch):
    events = []
    monkeypatch.setattr(physics, "log_event", lambda *args, **kwargs: events.append((args, kwargs)))

    route_path = tmp_path / "route.csv"
    route_path.write_text(
        "x,y,z\n500000,4500000,1000\n505000,4500000,1000\n510000,4500000,1000\n",
        encoding="utf-8",
    )
    swarm = physics.SwarmEngine(str(route_path), N=1, formation_name="LINE", d=15.0, crs="EPSG:32635")
    assert swarm.mission_id is None

    swarm.start_flight()
    swarm.uavs[0].status = "FLYING"
    swarm.uavs[0].motor_rpm = 0
    swarm._evaluate_alarms()

    raised = [e for e in events if e[0][2] == "alarm.raised"]
    assert len(raised) == 1
    assert raised[0][1]["mission_id"] is None
