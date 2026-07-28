import json

import pytest

import timeline_store


def test_terminal_tasks_are_pruned_before_aggregate_budget_is_exceeded(tmp_path, monkeypatch):
    path = tmp_path / "timeline.json"
    monkeypatch.setattr(timeline_store, "MAX_STORE_BYTES", 1_200)
    timeline_store.reset_for_tests(path)
    for index in range(8):
        task = timeline_store.create_task({
            "command_type": "LOITER",
            "scheduled_at": index + 1,
            "aircraft_ids": [index + 1],
            "params": {"padding": "x" * 100},
        }, now=0, path=path)
        timeline_store.cancel_task(task["id"], now=index + 0.5, path=path)

    stored = json.loads(path.read_text(encoding="utf-8"))["tasks"]
    assert len(stored) < 8
    assert path.stat().st_size <= timeline_store.MAX_STORE_BYTES


def test_active_task_that_exceeds_aggregate_budget_is_rolled_back(tmp_path, monkeypatch):
    path = tmp_path / "timeline.json"
    monkeypatch.setattr(timeline_store, "MAX_STORE_BYTES", 400)
    timeline_store.reset_for_tests(path)

    with pytest.raises(timeline_store.TimelineTaskConflict, match="aggregate limit"):
        timeline_store.create_task({
            "command_type": "LOITER",
            "scheduled_at": 1,
            "aircraft_ids": [1],
            "params": {"padding": "x" * 300},
        }, now=0, path=path)

    assert timeline_store.list_tasks(now=0, path=path) == []
