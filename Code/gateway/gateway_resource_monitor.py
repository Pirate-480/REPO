# gateway_resource_monitor.py
# Periodic CPU/RAM/thread usage logging for the gateway process — same
# purpose/shape as Code/backend/kinematik/resource_monitor.py (see that
# file's header comment for the full rationale: distinct from GET /health's
# point-in-time snapshot, this runs unconditionally on a fixed interval so a
# resource trend shows up in the logs even if nothing ever polls /health).
# Kept as its own module rather than importing the backend's — Code/gateway
# is a fully separate deployable (its own venv, its own `python main.py`
# entry point), same reasoning as gateway_logging.py's own header comment.
from __future__ import annotations

import asyncio
from typing import Any

try:
    import psutil
except ImportError:  # pragma: no cover - optional dependency, see requirements.txt
    psutil = None

from gateway_logging import log_event
from hub import BrowserHub
from vehicle import VehicleConnection


def _mb(byte_count: int | None) -> float | None:
    return round(byte_count / (1024 * 1024), 1) if byte_count is not None else None


def collect_resource_snapshot(hub: "BrowserHub | None" = None, vehicles: "list[VehicleConnection] | None" = None) -> dict[str, Any] | None:
    """One resource-usage snapshot for this process + the system as a whole,
    plus app-level counters (browser subscriber count, per-vehicle connect
    status) when hub/vehicles are supplied. Returns None without psutil
    (matches gateway_logging's own best-effort-never-crashes-the-relay
    stance) — a logging failure must never take down live vehicle/browser
    traffic."""
    if psutil is None:
        return None
    try:
        process = psutil.Process()
        with process.oneshot():
            memory = process.memory_info()
            cpu_percent = process.cpu_percent(interval=None)
            threads = process.num_threads()
        virtual_memory = psutil.virtual_memory()

        snapshot: dict[str, Any] = {
            "process": {
                "pid": process.pid,
                "rss_mb": _mb(memory.rss),
                "vms_mb": _mb(memory.vms),
                "cpu_percent": cpu_percent,
                "threads": threads,
            },
            "system": {
                "cpu_percent": psutil.cpu_percent(interval=None),
                "mem_used_percent": virtual_memory.percent,
                "mem_available_mb": _mb(virtual_memory.available),
            },
        }
        if hub is not None:
            snapshot["browser_clients"] = hub.subscriber_count
        if vehicles is not None:
            snapshot["vehicles"] = [
                {"label": v.spec.label, "status": v.status} for v in vehicles
            ]
        return snapshot
    except (psutil.AccessDenied, psutil.NoSuchProcess):
        return None


async def resource_monitor_loop(
    interval_seconds: float,
    hub: "BrowserHub | None" = None,
    vehicles: "list[VehicleConnection] | None" = None,
) -> None:
    """Runs until cancelled (see main.py's shutdown handler, which cancels
    every task it started). Sleeps first — see resource_monitor.py's
    (backend) identical reasoning: a snapshot taken the instant the process
    starts is mostly import-time noise, not a useful reading."""
    if psutil is None:
        log_event(
            "WARNING", "resources", "monitor.unavailable",
            "psutil is not installed — periodic resource-usage logging is disabled.",
        )
        return
    psutil.cpu_percent(interval=None)  # prime the system-wide CPU-percent delta baseline
    try:
        psutil.Process().cpu_percent(interval=None)  # prime this process's own delta baseline
    except (psutil.AccessDenied, psutil.NoSuchProcess):
        pass

    while True:
        await asyncio.sleep(interval_seconds)
        snapshot = collect_resource_snapshot(hub, vehicles)
        if snapshot is None:
            continue
        log_event("INFO", "resources", "usage.snapshot", "Periodic resource usage snapshot.", **snapshot)
