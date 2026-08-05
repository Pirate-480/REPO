# kinematik/tests/test_timeline_task_reconciliation.py
# routes.py#_reconcile_timeline_tasks copies authoritative mission lifecycle
# state (state.mission_statuses/mission_command_log) onto durable
# timeline_store.py task rows. It must keep REJECTED (never started, e.g.
# validate_mission_payload/flight_state.check_command_legal rejected it
# before dispatch) distinct from FAILED (started, then broke mid-flight) -
# collapsing both into FAILED would erase that distinction for the Timeline
# UI, exactly like the old command_service.CommandStatus.REJECTED did for
# the previous architecture.
from pathlib import Path

import pytest

import routes
import state
import timeline_store


@pytest.fixture(autouse=True)
def _clean_mission_state():
    saved_statuses = dict(state.mission_statuses)
    saved_log = {key: list(value) for key, value in state.mission_command_log.items()}
    state.mission_statuses.clear()
    state.mission_command_log.clear()
    yield
    state.mission_statuses.clear()
    state.mission_statuses.update(saved_statuses)
    state.mission_command_log.clear()
    state.mission_command_log.update(saved_log)


@pytest.fixture
def store_path(tmp_path: Path, monkeypatch) -> Path:
    # routes.py never passes a `path` to timeline_store (it always uses the
    # module's default store location), so _reconcile_timeline_tasks's own
    # timeline_store.list_tasks()/complete_task() calls need the default
    # resolved to this tmp_path too, not just the explicit-path calls below.
    path = tmp_path / "timeline.json"
    monkeypatch.setattr(timeline_store, "_default_path", lambda: path)
    timeline_store.reset_for_tests(path)
    return path


def _linked_task(store_path, mission_id):
    task = timeline_store.create_task(
        {
            "command_type": "GOTO_POINT",
            "aircraft_ids": [17],
            "params": {},
            "scheduled_at": 1_000.0,
        },
        now=1_000.0,
    )
    timeline_store.claim_task(task["id"], now=1_000.0)
    timeline_store.complete_task(
        task["id"], status="PLANNED", mission_id=mission_id, now=1_000.0,
    )
    return task["id"]


def test_reconcile_marks_a_task_rejected_not_failed_when_the_mission_was_rejected(store_path):
    task_id = _linked_task(store_path, "mission-rej")
    state.mission_statuses["mission-rej"] = "REJECTED: destination waypoint is unknown"

    routes._reconcile_timeline_tasks()

    task = timeline_store.get_task(task_id, path=store_path)
    assert task["status"] == "REJECTED"
    assert task["error"] == "destination waypoint is unknown"


def test_reconcile_still_marks_a_task_failed_when_the_mission_failed_after_starting(store_path):
    task_id = _linked_task(store_path, "mission-fail")
    state.mission_statuses["mission-fail"] = "FAILED: simulation update: engine crashed"

    routes._reconcile_timeline_tasks()

    task = timeline_store.get_task(task_id, path=store_path)
    assert task["status"] == "FAILED"
    assert "engine crashed" in task["error"]


def test_rejected_task_is_terminal_and_no_longer_editable_or_claimable(store_path):
    task_id = _linked_task(store_path, "mission-rej-2")
    state.mission_statuses["mission-rej-2"] = "REJECTED: no path found"
    routes._reconcile_timeline_tasks()

    assert "REJECTED" in timeline_store.TERMINAL_STATUSES
    with pytest.raises(timeline_store.TimelineTaskError):
        timeline_store.update_task(task_id, {"scheduled_at": 2_000.0}, now=1_001.0, path=store_path)
