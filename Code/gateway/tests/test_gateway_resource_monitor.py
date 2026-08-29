# tests/test_gateway_resource_monitor.py
# collect_resource_snapshot() is exercised against the REAL psutil (a real
# dependency now, see requirements.txt) rather than mocked.
from __future__ import annotations

import asyncio

import pytest

import gateway_resource_monitor


def test_collect_resource_snapshot_has_the_documented_shape():
    snapshot = gateway_resource_monitor.collect_resource_snapshot()
    assert snapshot is not None
    assert snapshot["process"]["pid"] > 0
    assert snapshot["process"]["rss_mb"] > 0
    assert snapshot["process"]["threads"] >= 1
    assert isinstance(snapshot["process"]["cpu_percent"], float)
    assert snapshot["system"]["mem_used_percent"] >= 0
    assert "browser_clients" not in snapshot
    assert "vehicles" not in snapshot


def test_collect_resource_snapshot_includes_hub_and_vehicle_stats_when_given():
    class _FakeHub:
        subscriber_count = 3

    class _FakeSpec:
        label = "rover1"

    class _FakeVehicle:
        spec = _FakeSpec()
        status = "connected"

    snapshot = gateway_resource_monitor.collect_resource_snapshot(_FakeHub(), [_FakeVehicle()])
    assert snapshot["browser_clients"] == 3
    assert snapshot["vehicles"] == [{"label": "rover1", "status": "connected"}]


def test_collect_resource_snapshot_returns_none_without_psutil(monkeypatch):
    monkeypatch.setattr(gateway_resource_monitor, "psutil", None)
    assert gateway_resource_monitor.collect_resource_snapshot() is None


def test_resource_monitor_loop_logs_one_snapshot_per_interval(monkeypatch):
    events = []
    monkeypatch.setattr(gateway_resource_monitor, "log_event", lambda *args, **kwargs: events.append((args, kwargs)))

    async def _run():
        task = asyncio.create_task(gateway_resource_monitor.resource_monitor_loop(interval_seconds=0.05))
        try:
            await asyncio.sleep(0.17)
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


def test_resource_monitor_loop_logs_a_warning_and_returns_without_psutil(monkeypatch):
    monkeypatch.setattr(gateway_resource_monitor, "psutil", None)
    events = []
    monkeypatch.setattr(gateway_resource_monitor, "log_event", lambda *args, **kwargs: events.append(args))

    asyncio.run(asyncio.wait_for(gateway_resource_monitor.resource_monitor_loop(interval_seconds=0.05), timeout=1.0))

    assert len(events) == 1
    assert events[0][:2] == ("WARNING", "resources")
