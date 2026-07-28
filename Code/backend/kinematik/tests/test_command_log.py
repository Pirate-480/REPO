# kinematik/tests/test_command_log.py
# Timeline swim-lane komut gecmisi (state.py#record_command,
# simulation.py#_advance_command_log) regresyon guvencesi. Gercek SwarmEngine
# GEREKMEZ — _advance_command_log SADECE mission_statuses/mission_arrived_at/
# swarm.center_uav.status okur, test_mission_arrival.py'nin sahte (fake)
# nesne desenini izliyoruz.
import asyncio
from types import SimpleNamespace

import pytest

import routes
import simulation
import state
from models import GeoPoint, MissionPayload


class _FakeCenterUav:
    def __init__(self, status="READY"):
        self.status = status


class _FakeSwarm:
    def __init__(self, status="READY"):
        self.center_uav = _FakeCenterUav(status)


class _FakeRequest:
    async def body(self):
        return b"{}"


@pytest.fixture(autouse=True)
def _clean_state():
    saved = (
        dict(state.active_missions), dict(state.mission_statuses),
        dict(state.mission_arrived_at), dict(state.mission_command_log),
        dict(state.mission_orphaned_at),
    )
    state.active_missions.clear()
    state.mission_statuses.clear()
    state.mission_arrived_at.clear()
    state.mission_command_log.clear()
    state.mission_orphaned_at.clear()
    yield
    (am, ms, ma, cl, mo) = saved
    state.active_missions.clear()
    state.active_missions.update(am)
    state.mission_statuses.clear()
    state.mission_statuses.update(ms)
    state.mission_arrived_at.clear()
    state.mission_arrived_at.update(ma)
    state.mission_command_log.clear()
    state.mission_command_log.update(cl)
    state.mission_orphaned_at.clear()
    state.mission_orphaned_at.update(mo)


def test_new_command_is_recorded_as_planned():
    entry = state.record_command("m1", [1, 2, 3], "GOTO_POINT", {"goal": "x"})
    assert entry["mission_id"] == "m1"
    assert entry["aircraft_ids"] == [1, 2, 3]
    assert entry["command_type"] == "GOTO_POINT"
    assert entry["status"] == "PLANNED"
    assert entry["started_at"] is None
    assert entry["completed_at"] is None
    assert list(state.mission_command_log["m1"]) == [entry]


@pytest.mark.parametrize(
    ("payload_overrides", "expected"),
    [
        ({}, {
            "checkpoint_mode": "PASS_THROUGH",
            "checkpoint_capture_radius_m": 250.0,
            "mission_ceiling_msl": None,
        }),
        ({
            "checkpoint_mode": "PASS_THROUGH",
            "checkpoint_capture_radius_m": 425.0,
            "mission_ceiling_msl": 1200.0,
        }, {
            "checkpoint_mode": "PASS_THROUGH",
            "checkpoint_capture_radius_m": 425.0,
            "mission_ceiling_msl": 1200.0,
        }),
    ],
)
def test_plan_command_history_preserves_effective_mission_constraints(
    payload_overrides,
    expected,
):
    payload = MissionPayload(
        start=GeoPoint(lat=40.9, lon=28.8, alt=0),
        goal=GeoPoint(lat=41.0, lon=29.0, alt=0),
        formation="V",
        N=1,
        **payload_overrides,
    )
    background_tasks = SimpleNamespace(add_task=lambda *_args, **_kwargs: None)
    response = asyncio.run(routes.api_plan(payload, _FakeRequest(), background_tasks))
    mission_id = response["mission_id"]
    try:
        [entry] = state.mission_command_log[mission_id]
        assert {key: entry["params"][key] for key in expected} == expected
    finally:
        state.mission_command_log.pop(mission_id, None)
        state.mission_requests.pop(mission_id, None)
        state.mission_statuses.pop(mission_id, None)


def test_terminal_command_records_completion_time():
    entry = state.record_command("m1", [1], "REFORM", {}, status="COMPLETED")
    assert entry["status"] == "COMPLETED"
    assert entry["completed_at"] is not None


def test_command_log_evicts_oldest_entries_at_capacity():
    for i in range(state.COMMAND_LOG_MAX_PER_MISSION + 5):
        state.record_command("m1", [1], "GOTO_POINT", {"i": i})
    log = state.mission_command_log["m1"]
    assert len(log) == state.COMMAND_LOG_MAX_PER_MISSION
    assert log[0]["params"]["i"] == 5  # ilk 5 kayit atildi
    assert log[-1]["params"]["i"] == state.COMMAND_LOG_MAX_PER_MISSION + 4


def test_planned_command_becomes_executing_when_flight_starts():
    state.mission_statuses["m1"] = "READY"
    state.active_missions["m1"] = _FakeSwarm(status="FLYING")
    state.record_command("m1", [1], "GOTO_POINT", {})
    simulation._advance_command_log()
    entry = state.mission_command_log["m1"][0]
    assert entry["status"] == "EXECUTING"
    assert entry["started_at"] is not None


def test_planned_command_stays_planned_before_flight_starts():
    state.mission_statuses["m1"] = "PLANNING_GLOBAL_PATH"
    state.active_missions["m1"] = _FakeSwarm(status="READY")  # henuz start_flight() cagrilmadi
    state.record_command("m1", [1], "GOTO_POINT", {})
    simulation._advance_command_log()
    assert state.mission_command_log["m1"][0]["status"] == "PLANNED"


def test_executing_command_completes_at_recorded_arrival_time():
    state.mission_statuses["m1"] = "ARRIVED"
    state.active_missions["m1"] = _FakeSwarm(status="FLYING")
    state.mission_arrived_at["m1"] = 12345.0
    state.record_command("m1", [1], "GOTO_POINT", {})
    simulation._advance_command_log()
    entry = state.mission_command_log["m1"][0]
    assert entry["status"] == "COMPLETED"
    assert entry["completed_at"] == 12345.0


@pytest.mark.parametrize("mission_status", ["FAILED: yol bulunamadi", "REJECTED: gecersiz N"])
def test_failed_or_rejected_mission_marks_command_failed(mission_status):
    state.mission_statuses["m1"] = mission_status
    state.record_command("m1", [1], "GOTO_POINT", {})
    simulation._advance_command_log()
    assert state.mission_command_log["m1"][0]["status"] == "FAILED"


def test_terminal_command_timestamp_is_not_overwritten():
    # COMPLETED/FAILED zaten isaretlenmis bir kaydin uzerine sonraki
    # tick'lerde YENIDEN yazilmamali (idempotent, _mark_arrived_missions
    # ile AYNI ruhta).
    state.mission_statuses["m1"] = "ARRIVED"
    state.mission_arrived_at["m1"] = 999.0
    entry = state.record_command("m1", [1], "GOTO_POINT", {}, status="COMPLETED")
    original_completed_at = entry["completed_at"]
    simulation._advance_command_log()
    assert state.mission_command_log["m1"][0]["completed_at"] == original_completed_at


def test_orphan_cleanup_removes_command_history():
    state.active_missions["eski"] = object()
    state.mission_orphaned_at["eski"] = 1000.0 - state.MISSION_ORPHAN_GRACE_S - 1
    state.record_command("eski", [1], "GOTO_POINT", {})
    removed = simulation.cleanup_orphaned_missions(now=1000.0)
    assert removed == ["eski"]
    assert "eski" not in state.mission_command_log
