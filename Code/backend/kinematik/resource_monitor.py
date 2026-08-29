# kinematik/resource_monitor.py
# Periodic CPU/RAM/thread/disk usage logging — a background loop
# (main.py#start_simulation starts it the same way as simulation_loop/
# operational_runtime_loop) that logs a full resource snapshot on a fixed
# interval, printed to the console AND persisted to
# logs/backend/session-*/resources.log (see console_logging.py — a new
# `subsystem` string gets its own file automatically, no registration
# needed). Distinct from routes.py's /health `process_memory` field, which
# is a point-in-time snapshot only computed when something happens to poll
# /health — this runs unconditionally, so a resource trend (a slow leak, a
# worker stuck at 100% CPU, disk filling up) shows up in the logs even if no
# one ever checks /health during the session.
from __future__ import annotations

import asyncio
import shutil
from typing import Any

try:
    import psutil
except ImportError:  # pragma: no cover - matches routes.py's own optional-psutil handling
    psutil = None

import state
from console_logging import LOGS_ROOT, log_event
from mission_tasks import background_queue_stats


def _mb(byte_count: int | None) -> float | None:
    return round(byte_count / (1024 * 1024), 1) if byte_count is not None else None


def _gb(byte_count: int | None) -> float | None:
    return round(byte_count / (1024 ** 3), 2) if byte_count is not None else None


def _child_process_stats(process: "psutil.Process") -> list[dict[str, Any]]:
    rows = []
    for child in process.children(recursive=True):
        try:
            with child.oneshot():
                rows.append({
                    "pid": child.pid,
                    "rss_mb": _mb(child.memory_info().rss),
                    "cpu_percent": child.cpu_percent(interval=None),
                    "threads": child.num_threads(),
                })
        except (psutil.AccessDenied, psutil.NoSuchProcess):
            continue
    return rows


def collect_resource_snapshot() -> dict[str, Any] | None:
    """One full resource-usage snapshot — this process, its child worker
    processes (planning pool + followed-route pool), and the system as a
    whole. Returns None if psutil isn't installed (matches routes.py's own
    optional-dependency handling — logging must never require a hard
    dependency the rest of the backend doesn't already need). Best-effort:
    any single psutil call failing (a child process exiting mid-snapshot,
    permission denied on a sandboxed deployment) must not crash the whole
    monitor loop, so callers should treat a None return as "skip this tick,
    try again next interval," not a fatal condition.
    """
    if psutil is None:
        return None
    try:
        process = psutil.Process()
        with process.oneshot():
            memory = process.memory_info()
            cpu_percent = process.cpu_percent(interval=None)
            threads = process.num_threads()
        children = _child_process_stats(process)
        tree_rss_mb = round((_mb(memory.rss) or 0) + sum(row["rss_mb"] or 0 for row in children), 1)

        virtual_memory = psutil.virtual_memory()
        disk_usage = shutil.disk_usage(LOGS_ROOT.parent)
        queue_stats = background_queue_stats()

        return {
            "process": {
                "pid": process.pid,
                "rss_mb": _mb(memory.rss),
                "vms_mb": _mb(memory.vms),
                "cpu_percent": cpu_percent,
                "threads": threads,
            },
            "planning_workers": {
                "configured": state.PLANNING_POOL_WORKERS,
                "processes": children,
            },
            "tree_rss_mb": tree_rss_mb,
            "system": {
                "cpu_percent": psutil.cpu_percent(interval=None),
                "cpu_count_logical": psutil.cpu_count(logical=True),
                "mem_used_percent": virtual_memory.percent,
                "mem_available_mb": _mb(virtual_memory.available),
                "mem_total_mb": _mb(virtual_memory.total),
            },
            "disk": {
                "path": str(LOGS_ROOT.parent),
                "free_gb": _gb(disk_usage.free),
                "total_gb": _gb(disk_usage.total),
            },
            "app": {
                "active_missions": len(state.active_missions),
                "prefetch_pending": queue_stats.get("prefetch_pending"),
                "followed_route_pending": queue_stats.get("followed_route_pending"),
            },
        }
    except (psutil.AccessDenied, psutil.NoSuchProcess, OSError):
        return None


async def resource_monitor_loop(interval_seconds: float) -> None:
    """Runs until cancelled (see main.py's _stop_runtime_tasks) — logs one
    snapshot every `interval_seconds`. Sleeps FIRST, not before the first
    snapshot: a snapshot taken the instant the process starts is mostly
    startup noise (import-time allocations still settling, worker pool not
    yet warmed), the first genuinely useful reading is one interval in."""
    if psutil is None:
        log_event(
            "WARNING", "resources", "monitor.unavailable",
            "psutil is not installed — periodic resource-usage logging is disabled.",
        )
        return
    # Primes psutil's CPU-percent delta baseline — the FIRST call after
    # process/interpreter start always returns 0.0 (nothing to compare
    # against yet), so priming here means the first real snapshot already
    # reports a meaningful value instead of a misleading 0.0.
    psutil.cpu_percent(interval=None)
    try:
        psutil.Process().cpu_percent(interval=None)
    except (psutil.AccessDenied, psutil.NoSuchProcess):
        pass

    while True:
        await asyncio.sleep(interval_seconds)
        snapshot = collect_resource_snapshot()
        if snapshot is None:
            continue
        log_event(
            "INFO", "resources", "usage.snapshot",
            "Periodic resource usage snapshot.", **snapshot,
        )
