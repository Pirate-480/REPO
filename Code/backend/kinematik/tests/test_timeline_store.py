from pathlib import Path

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


def test_overlapping_task_for_same_aircraft_is_rejected(store_path):
    timeline_store.create_task(_payload(), now=1_000.0, path=store_path)

    with pytest.raises(timeline_store.TimelineTaskConflict):
        timeline_store.create_task(
            _payload(aircraft_ids=[18], scheduled_at=2_100.0),
            now=1_000.0,
            path=store_path,
        )

    non_overlapping = timeline_store.create_task(
        _payload(aircraft_ids=[18], scheduled_at=2_301.0),
        now=1_000.0,
        path=store_path,
    )
    assert non_overlapping["status"] == "QUEUED"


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
