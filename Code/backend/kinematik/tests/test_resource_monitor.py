# kinematik/tests/test_resource_monitor.py
# collect_resource_snapshot() is exercised against the REAL psutil (it's an
# installed dependency, see requirements.txt) rather than mocked — this is
# exactly the kind of "does the real call chain actually work" check that's
# worth a real call, not a mock of psutil's own API surface.
from __future__ import annotations

import asyncio

import pytest

import resource_monitor


def test_collect_resource_snapshot_has_the_documented_shape():
    snapshot = resource_monitor.collect_resource_snapshot()
    assert snapshot is not None

    assert snapshot["process"]["pid"] > 0
    assert snapshot["process"]["rss_mb"] > 0
    assert snapshot["process"]["threads"] >= 1
    assert isinstance(snapshot["process"]["cpu_percent"], float)

    assert snapshot["planning_workers"]["configured"] >= 1
    assert isinstance(snapshot["planning_workers"]["processes"], list)

    assert snapshot["tree_rss_mb"] >= snapshot["process"]["rss_mb"]

    assert snapshot["system"]["mem_total_mb"] > 0
    assert 0 <= snapshot["system"]["mem_used_percent"] <= 100
    assert snapshot["system"]["cpu_count_logical"] >= 1

    assert snapshot["disk"]["total_gb"] > 0
    assert snapshot["disk"]["free_gb"] >= 0

    assert snapshot["app"]["active_missions"] >= 0
    assert snapshot["app"]["prefetch_pending"] >= 0
    assert snapshot["app"]["followed_route_pending"] >= 0


def test_collect_resource_snapshot_returns_none_without_psutil(monkeypatch):
    monkeypatch.setattr(resource_monitor, "psutil", None)
    assert resource_monitor.collect_resource_snapshot() is None


def test_resource_monitor_loop_logs_one_snapshot_per_interval(monkeypatch):
    events = []
    monkeypatch.setattr(resource_monitor, "log_event", lambda *args, **kwargs: events.append((args, kwargs)))

    async def _run():
        task = asyncio.create_task(resource_monitor.resource_monitor_loop(interval_seconds=0.05))
        try:
            await asyncio.sleep(0.17)  # ~3 ticks at 0.05s each
        finally:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

    asyncio.run(_run())

    assert len(events) >= 2
    level, subsystem, event_name = events[0][0][:3]
    assert level == "INFO"
    assert subsystem == "resources"
    assert event_name == "usage.snapshot"
    assert "process" in events[0][1]
    assert "system" in events[0][1]


def test_resource_monitor_loop_logs_a_warning_and_returns_without_psutil(monkeypatch):
    monkeypatch.setattr(resource_monitor, "psutil", None)
    events = []
    monkeypatch.setattr(resource_monitor, "log_event", lambda *args, **kwargs: events.append(args))

    # Must return promptly (not hang forever) — no timeout wrapper needed if
    # this is correct, which itself is part of what's being verified.
    asyncio.run(asyncio.wait_for(resource_monitor.resource_monitor_loop(interval_seconds=0.05), timeout=1.0))

    assert len(events) == 1
    assert events[0][:2] == ("WARNING", "resources")
