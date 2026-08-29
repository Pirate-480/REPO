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


def test_overlapping_task_for_same_aircraft_is_parked_waiting_not_rejected(store_path):
    # Was: raised TimelineTaskConflict outright. Now: parked WAITING with a
    # wait_reason naming the blocking task, so the operator can still see
    # and manage it (cancel/reschedule) instead of the schedule attempt just
    # failing — see timeline_store.py#_resolve_status_for_schedule.
    blocking = timeline_store.create_task(_payload(), now=1_000.0, path=store_path)
    assert blocking["status"] == "QUEUED"

    waiting = timeline_store.create_task(
        _payload(aircraft_ids=[18], scheduled_at=2_100.0),
        now=1_000.0,
        path=store_path,
    )
    assert waiting["status"] == "WAITING"
    assert blocking["id"] in waiting["wait_reason"]

    # Past BOTH prior windows now — [2000,2300) and the waiting task's own
    # [2100,2400) — not just the first one.
    non_overlapping = timeline_store.create_task(
        _payload(aircraft_ids=[18], scheduled_at=2_401.0),
        now=1_000.0,
        path=store_path,
    )
    assert non_overlapping["status"] == "QUEUED"


def test_waiting_task_resolves_once_its_blocker_clears(store_path):
    blocking = timeline_store.create_task(_payload(), now=1_000.0, path=store_path)
    waiting = timeline_store.create_task(
        _payload(aircraft_ids=[18], scheduled_at=2_100.0),
        now=1_000.0,
        path=store_path,
    )
    assert waiting["status"] == "WAITING"

    timeline_store.cancel_task(blocking["id"], now=1_050.0, path=store_path)
    [resolved] = [
        row for row in timeline_store.list_tasks(now=1_100.0, path=store_path)
        if row["id"] == waiting["id"]
    ]

    assert resolved["status"] == "QUEUED"
    assert resolved["wait_reason"] is None


def test_a_dispatched_task_no_longer_blocks_new_scheduling_on_its_duration_estimate(store_path):
    # _SCHEDULE_CONFLICT_STATUSES deliberately excludes PLANNED/EXECUTING —
    # once a command is actually flying, its duration_seconds was only ever
    # a scheduling ESTIMATE, so it should no longer be treated as occupying
    # its aircraft's schedule slot for new-task conflict purposes.
    task = timeline_store.create_task(_payload(scheduled_at=900.0), now=1_000.0, path=store_path)
    timeline_store.claim_task(task["id"], now=1_000.0, path=store_path)
    timeline_store.complete_task(
        task["id"], status="EXECUTING", mission_id="mission-1", now=1_000.0, path=store_path,
    )

    # Same aircraft, well within the original task's [900, 900+300] estimated window.
    follow_up = timeline_store.create_task(
        _payload(aircraft_ids=[17], scheduled_at=1_050.0),
        now=1_000.0,
        path=store_path,
    )

    assert follow_up["status"] != "WAITING"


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


def test_duplicate_client_command_id_returns_the_existing_task_instead_of_creating_another(store_path):
    first = timeline_store.create_task(
        _payload(client_command_id="cmd-1"), now=1_000.0, path=store_path,
    )
    replay = timeline_store.create_task(
        # A retried request need not even be byte-identical (a network
        # blip means the CALLER doesn't know whether the first attempt was
        # accepted) — the id match alone must short-circuit to the original.
        _payload(client_command_id="cmd-1", aircraft_ids=[99]), now=1_050.0, path=store_path,
    )

    assert replay["id"] == first["id"]
    assert replay["aircraft_ids"] == [17, 18]  # the ORIGINAL task, not a new one
    assert len(timeline_store.list_tasks(path=store_path)) == 1


def test_missing_client_command_id_never_dedupes(store_path):
    first = timeline_store.create_task(_payload(), now=1_000.0, path=store_path)
    second = timeline_store.create_task(
        _payload(aircraft_ids=[99]), now=1_000.0, path=store_path,
    )

    assert first["id"] != second["id"]
    assert len(timeline_store.list_tasks(path=store_path)) == 2


def test_stale_expected_state_version_is_rejected_with_a_version_conflict(store_path):
    task = timeline_store.create_task(_payload(), now=1_000.0, path=store_path)
    assert task["state_version"] == 1

    timeline_store.update_task(
        task["id"], {"duration_seconds": 400}, now=1_010.0, path=store_path,
        expected_state_version=1,
    )

    with pytest.raises(timeline_store.TimelineTaskVersionConflict):
        timeline_store.update_task(
            task["id"], {"duration_seconds": 500}, now=1_020.0, path=store_path,
            expected_state_version=1,  # stale — the update above already bumped it to 2
        )

    # A version conflict is a TimelineTaskConflict subclass, so it maps to
    # the SAME HTTP 409 as any other conflict without routes.py needing a
    # special case.
    assert isinstance(
        _expect_version_conflict(store_path, task["id"]), timeline_store.TimelineTaskConflict,
    )


def _expect_version_conflict(store_path, task_id):
    try:
        timeline_store.cancel_task(task_id, path=store_path, expected_state_version=999)
    except timeline_store.TimelineTaskVersionConflict as exc:
        return exc
    raise AssertionError("expected a TimelineTaskVersionConflict")


def test_expected_state_version_is_optional_and_bypasses_the_check_when_omitted(store_path):
    task = timeline_store.create_task(_payload(), now=1_000.0, path=store_path)

    updated = timeline_store.update_task(
        task["id"], {"duration_seconds": 400}, now=1_010.0, path=store_path,
    )

    assert updated["duration_seconds"] == 400
    assert updated["state_version"] == 2


def test_state_version_advances_on_claim_and_complete_too(store_path):
    task = timeline_store.create_task(_payload(scheduled_at=900.0), now=1_000.0, path=store_path)
    assert task["state_version"] == 1

    claimed = timeline_store.claim_task(task["id"], now=1_000.0, path=store_path)
    assert claimed["state_version"] == 2

    completed = timeline_store.complete_task(
        claimed["id"], status="COMPLETED", now=1_100.0, path=store_path,
        expected_state_version=2,
    )
    assert completed["state_version"] == 3


def test_rejected_is_a_distinct_terminal_status_from_failed(store_path):
    task = timeline_store.create_task(_payload(scheduled_at=900.0), now=1_000.0, path=store_path)
    timeline_store.claim_task(task["id"], now=1_000.0, path=store_path)

    rejected = timeline_store.complete_task(
        task["id"], status="REJECTED", mission_id="mission-9",
        error="Illegal flight-state transition.", now=1_010.0, path=store_path,
    )

    assert rejected["status"] == "REJECTED"
    assert rejected["status"] != "FAILED"
    assert rejected["completed_at"] == 1_010.0
    assert "REJECTED" in timeline_store.TERMINAL_STATUSES

    # Terminal, same as FAILED/COMPLETED — cannot be re-completed as something else.
    with pytest.raises(timeline_store.TimelineTaskError, match="already REJECTED"):
        timeline_store.complete_task(task["id"], status="FAILED", now=1_020.0, path=store_path)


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
