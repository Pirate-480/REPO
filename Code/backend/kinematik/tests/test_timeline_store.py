from pathlib import Path
import json

import pytest

import timeline_store


@pytest.fixture
def store_path(tmp_path: Path) -> Path:
    path = tmp_path / "timeline.json"
    timeline_store.reset_for_tests(path)
    return path


def _payload(**overrides):
    return {
        "task_type_id": "NOKTAYA_GIT",
        "command_type": "GOTO_POINT",
        "aircraft_ids": [17, 18],
        "params": {"coordinate": [41.0, 29.0]},
        "scheduled_at": 2_000.0,
        "duration_seconds": 300,
        **overrides,
    }


def test_task_survives_store_reload(store_path):
    created = timeline_store.create_task(_payload(), now=1_000.0, path=store_path)

    timeline_store.reset_for_tests(store_path)
    rows = timeline_store.list_tasks(now=1_001.0, path=store_path)

    assert [row["id"] for row in rows] == [created["id"]]
    assert rows[0]["aircraft_ids"] == [17, 18]
    assert rows[0]["status"] == "QUEUED"


def test_due_task_can_only_be_claimed_once(store_path):
    task = timeline_store.create_task(
        _payload(scheduled_at=900.0),
        now=1_000.0,
        path=store_path,
    )

    claimed = timeline_store.claim_task(task["id"], now=1_000.0, path=store_path)

    assert claimed["status"] == "DISPATCHING"
    with pytest.raises(timeline_store.TimelineTaskError, match="DISPATCHING"):
        timeline_store.claim_task(task["id"], now=1_001.0, path=store_path)


def test_expired_dispatch_lease_returns_task_to_ready(store_path):
    task = timeline_store.create_task(
        _payload(scheduled_at=900.0),
        now=1_000.0,
        path=store_path,
    )
    timeline_store.claim_task(task["id"], now=1_000.0, path=store_path)

    [recovered] = timeline_store.list_tasks(
        now=1_000.0 + timeline_store.CLAIM_LEASE_SECONDS + 1,
        path=store_path,
    )

    assert recovered["status"] == "READY"
    assert "lease expired" in recovered["error"]


def test_overlapping_task_for_same_aircraft_waits_instead_of_being_rejected(store_path):
    blocker = timeline_store.create_task(_payload(), now=1_000.0, path=store_path)

    waiting = timeline_store.create_task(
        _payload(aircraft_ids=[18], scheduled_at=2_100.0),
        now=1_000.0,
        path=store_path,
    )
    assert waiting["status"] == "WAITING"
    assert blocker["id"] in waiting["wait_reason"]

    # A WAITING task still occupies its aircraft's schedule (it's active,
    # just blocked) - a third task landing inside its window chains behind
    # it too, so this has to clear both the blocker's window (2000-2300)
    # AND the waiting task's own window (2100-2400).
    non_overlapping = timeline_store.create_task(
        _payload(aircraft_ids=[18], scheduled_at=2_401.0),
        now=1_000.0,
        path=store_path,
    )
    assert non_overlapping["status"] == "QUEUED"


def test_a_dispatched_task_does_not_block_a_later_overlapping_task_for_the_same_aircraft(store_path):
    # Regression: PLANNED/EXECUTING used to still count as "occupying" their
    # (often just a guessed, default-5-minute) duration window, so a
    # follow-up command scheduled anywhere inside a just-dispatched Takeoff's
    # window got stuck WAITING forever even though Takeoff had already
    # dispatched fine — real ordering for an already-dispatched aircraft is
    # flight_state.py's job now (see timeline_store.py's _SCHEDULE_CONFLICT_STATUSES
    # comment). Only undispatched tasks (QUEUED/READY/WAITING/DISPATCHING)
    # should still race each other for the same aircraft/time.
    dispatched = timeline_store.create_task(_payload(scheduled_at=900.0), now=1_000.0, path=store_path)
    timeline_store.claim_task(dispatched["id"], now=1_000.0, path=store_path)
    timeline_store.complete_task(
        dispatched["id"], status="PLANNED", mission_id="mission-1", now=1_001.0, path=store_path,
    )

    follow_up = timeline_store.create_task(
        _payload(aircraft_ids=[17], scheduled_at=1_001.0),
        now=1_002.0,
        path=store_path,
    )

    assert follow_up["status"] == "READY"


def test_waiting_task_recovers_to_ready_once_its_blocker_clears(store_path):
    blocker = timeline_store.create_task(_payload(scheduled_at=900.0), now=1_000.0, path=store_path)
    waiting = timeline_store.create_task(
        _payload(aircraft_ids=[18], scheduled_at=950.0),
        now=1_000.0,
        path=store_path,
    )
    assert waiting["status"] == "WAITING"

    timeline_store.cancel_task(blocker["id"], now=1_001.0, path=store_path)
    [recovered] = [
        row for row in timeline_store.list_tasks(now=1_002.0, path=store_path)
        if row["id"] == waiting["id"]
    ]

    assert recovered["status"] == "READY"
    assert recovered["wait_reason"] == ""


def test_waiting_task_is_editable_and_cancellable_like_a_queued_one(store_path):
    timeline_store.create_task(_payload(), now=1_000.0, path=store_path)
    waiting = timeline_store.create_task(
        _payload(aircraft_ids=[18], scheduled_at=2_100.0),
        now=1_000.0,
        path=store_path,
    )

    moved = timeline_store.update_task(
        waiting["id"], {"scheduled_at": 2_400.0}, now=1_000.0, path=store_path,
    )
    assert moved["status"] == "QUEUED"
    assert moved["wait_reason"] == ""

    cancelled = timeline_store.cancel_task(waiting["id"], now=1_001.0, path=store_path)
    assert cancelled["status"] == "CANCELLED"


def test_create_task_with_repeated_client_command_id_is_idempotent(store_path):
    first = timeline_store.create_task(
        _payload(client_command_id="retry-1"), now=1_000.0, path=store_path,
    )
    second = timeline_store.create_task(
        _payload(client_command_id="retry-1", scheduled_at=9_999.0), now=1_050.0, path=store_path,
    )

    assert second["id"] == first["id"]
    # The replayed create must return the ORIGINAL task, not re-apply the
    # retried request's (different) fields.
    assert second["scheduled_at"] == first["scheduled_at"] == 2_000.0
    assert len(timeline_store.list_tasks(now=1_050.0, path=store_path)) == 1


def test_create_task_without_client_command_id_is_not_deduplicated(store_path):
    timeline_store.create_task(_payload(), now=1_000.0, path=store_path)
    timeline_store.create_task(_payload(aircraft_ids=[99]), now=1_000.0, path=store_path)

    assert len(timeline_store.list_tasks(now=1_000.0, path=store_path)) == 2


def test_update_task_rejects_a_stale_expected_state_version(store_path):
    task = timeline_store.create_task(_payload(), now=1_000.0, path=store_path)
    assert task["state_version"] == 1

    timeline_store.update_task(
        task["id"], {"scheduled_at": 2_100.0}, now=1_001.0, path=store_path,
    )

    with pytest.raises(timeline_store.TimelineTaskVersionConflict):
        timeline_store.update_task(
            task["id"],
            {"scheduled_at": 2_200.0, "expected_state_version": 1},
            now=1_002.0,
            path=store_path,
        )


def test_update_task_succeeds_with_the_current_expected_state_version(store_path):
    task = timeline_store.create_task(_payload(), now=1_000.0, path=store_path)

    updated = timeline_store.update_task(
        task["id"],
        {"scheduled_at": 2_100.0, "expected_state_version": task["state_version"]},
        now=1_001.0,
        path=store_path,
    )

    assert updated["scheduled_at"] == 2_100.0
    assert updated["state_version"] == task["state_version"] + 1


def test_cancel_task_rejects_a_stale_expected_state_version(store_path):
    task = timeline_store.create_task(_payload(), now=1_000.0, path=store_path)
    timeline_store.update_task(task["id"], {"scheduled_at": 2_100.0}, now=1_001.0, path=store_path)

    with pytest.raises(timeline_store.TimelineTaskVersionConflict):
        timeline_store.cancel_task(
            task["id"], expected_state_version=task["state_version"], now=1_002.0, path=store_path,
        )


def test_goto_marker_is_a_valid_timeline_command_type(store_path):
    task = timeline_store.create_task(
        _payload(command_type="GOTO_MARKER", params={"marker_id": "m-1", "coordinate": [41.0, 29.0]}),
        now=1_000.0,
        path=store_path,
    )
    assert task["command_type"] == "GOTO_MARKER"
    assert task["params"]["marker_id"] == "m-1"


def test_waiting_task_cannot_be_claimed(store_path):
    timeline_store.create_task(_payload(), now=1_000.0, path=store_path)
    waiting = timeline_store.create_task(
        _payload(aircraft_ids=[18], scheduled_at=2_100.0),
        now=1_000.0,
        path=store_path,
    )

    with pytest.raises(timeline_store.TimelineTaskError, match="WAITING"):
        timeline_store.claim_task(waiting["id"], now=1_000.0, path=store_path)


def test_reschedule_reassign_and_cancel_are_durable(store_path):
    task = timeline_store.create_task(_payload(), now=1_000.0, path=store_path)

    updated = timeline_store.update_task(
        task["id"],
        {"scheduled_at": 2_500.0, "duration_seconds": 600, "aircraft_ids": [21]},
        now=1_100.0,
        path=store_path,
    )
    cancelled = timeline_store.cancel_task(task["id"], now=1_200.0, path=store_path)

    assert updated["aircraft_ids"] == [21]
    assert updated["duration_seconds"] == 600
    assert cancelled["status"] == "CANCELLED"
    assert cancelled["completed_at"] == 1_200.0


def test_claim_result_keeps_backend_mission_link(store_path):
    task = timeline_store.create_task(
        _payload(scheduled_at=900.0),
        now=1_000.0,
        path=store_path,
    )
    timeline_store.claim_task(task["id"], now=1_000.0, path=store_path)

    planned = timeline_store.complete_task(
        task["id"],
        status="PLANNED",
        mission_id="mission-7",
        result={"acknowledged": True},
        now=1_001.0,
        path=store_path,
    )
    completed = timeline_store.complete_task(
        task["id"],
        status="COMPLETED",
        mission_id="mission-7",
        now=1_100.0,
        path=store_path,
    )

    assert planned["mission_id"] == "mission-7"
    assert completed["status"] == "COMPLETED"
    assert completed["completed_at"] == 1_100.0


def test_capacity_rejects_new_task_when_all_rows_are_active(store_path, monkeypatch):
    monkeypatch.setattr(timeline_store, "MAX_TASKS", 2)
    timeline_store.create_task(
        _payload(aircraft_ids=[1], scheduled_at=2_000.0),
        now=1_000.0,
        path=store_path,
    )
    timeline_store.create_task(
        _payload(aircraft_ids=[2], scheduled_at=2_000.0),
        now=1_000.0,
        path=store_path,
    )

    with pytest.raises(timeline_store.TimelineTaskConflict, match="capacity"):
        timeline_store.create_task(
            _payload(aircraft_ids=[3], scheduled_at=2_000.0),
            now=1_000.0,
            path=store_path,
        )


def test_params_and_results_have_serialized_size_limits(store_path, monkeypatch):
    monkeypatch.setattr(timeline_store, "MAX_TASK_VALUE_BYTES", 64)
    with pytest.raises(timeline_store.TimelineTaskError, match="storage limit"):
        timeline_store.create_task(
            _payload(params={"payload": "x" * 100}),
            now=1_000.0,
            path=store_path,
        )

    task = timeline_store.create_task(
        _payload(params={}),
        now=1_000.0,
        path=store_path,
    )
    with pytest.raises(timeline_store.TimelineTaskError, match="storage limit"):
        timeline_store.complete_task(
            task["id"],
            status="COMPLETED",
            result={"payload": "x" * 100},
            now=1_100.0,
            path=store_path,
        )


def test_reload_caps_legacy_store_that_exceeds_capacity(store_path, monkeypatch):
    monkeypatch.setattr(timeline_store, "MAX_TASKS", 2)
    store_path.write_text(json.dumps({
        "tasks": [
            {"id": "old", "status": "COMPLETED", "scheduled_at": 1, "created_at": 1, "updated_at": 1},
            {"id": "middle", "status": "COMPLETED", "scheduled_at": 2, "created_at": 2, "updated_at": 2},
            {"id": "new", "status": "COMPLETED", "scheduled_at": 3, "created_at": 3, "updated_at": 3},
        ],
    }), encoding="utf-8")
    timeline_store.reset_for_tests(store_path)

    with pytest.warns(RuntimeWarning, match="retaining the newest 2"):
        rows = timeline_store.list_tasks(path=store_path)

    assert {row["id"] for row in rows} == {"middle", "new"}
