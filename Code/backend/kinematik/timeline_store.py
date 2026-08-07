"""Durable operator task ledger for the Mission Timeline.

The flight simulator remains mission-oriented, while the UI is asset-oriented.
This module is the small durable boundary between those models: operator UAV
IDs, schedule, duration, parameters, and terminal results survive browser and
backend restarts. Flight execution is still performed by the existing command
transport; a timeline task never pretends that a command succeeded.
"""

from __future__ import annotations

import json
import math
import os
import threading
import time
import uuid
import warnings
from pathlib import Path
from typing import Any

from config import get_backend_config

_TIMELINE_CONFIG = get_backend_config().timeline

ACTIVE_STATUSES = {"QUEUED", "READY", "WAITING", "DISPATCHING", "PLANNED", "EXECUTING"}
# _overlaps' schedule-conflict check deliberately uses this NARROWER set, not
# ACTIVE_STATUSES: once a task has actually dispatched (PLANNED/EXECUTING),
# real command-vs-command ordering for that aircraft is already the flight_state.py
# legality check's job (routes.py's /plan family), and the frontend's own
# busy-retry wrapper (proxy/backendMissionClient.js#withFlightStateRetry)
# already waits out a "committed" phase (TAKING_OFF/DIVING) precisely, using
# the aircraft's REAL state. Treating PLANNED/EXECUTING as still "occupying"
# their (often just-a-guess, default-5-minute) duration window meant a
# a follow-up command scheduled anywhere inside that window got stuck WAITING
# indefinitely even though the earlier command had already dispatched fine —
# reported as "a Timeline command right after Takeoff never happens". Only
# tasks that HAVEN'T dispatched yet can still race each other for the same
# aircraft/time, so only those need to stay mutually exclusive here.
_SCHEDULE_CONFLICT_STATUSES = {"QUEUED", "READY", "WAITING", "DISPATCHING"}
TERMINAL_STATUSES = {"COMPLETED", "FAILED", "CANCELLED", "REJECTED"}
# WAITING is included here (not just QUEUED/READY): a task blocked on another
# task's schedule for the same aircraft is still just proposed scheduling —
# the operator can drag it to a non-conflicting time exactly like a QUEUED
# one (see _resolve_waiting below).
EDITABLE_STATUSES = {"QUEUED", "READY", "WAITING"}
VALID_COMMAND_TYPES = {
    "TAXI", "TAKEOFF", "CLIMB", "FOLLOW_ROUTE", "LOITER",
    "JOIN_SWARM", "LEAVE_SWARM", "GOTO_POINT", "GOTO_TARGET", "GOTO_MARKER",
    "IMMEDIATE_DIVE", "RTB", "REFORM",
}
MAX_TASKS = _TIMELINE_CONFIG.max_tasks
MAX_TASK_VALUE_BYTES = _TIMELINE_CONFIG.max_task_value_bytes
MAX_STORE_BYTES = _TIMELINE_CONFIG.max_store_bytes
MAX_ERROR_CHARS = _TIMELINE_CONFIG.max_error_chars
CLAIM_LEASE_SECONDS = _TIMELINE_CONFIG.claim_lease_seconds
DEFAULT_DURATION_SECONDS = _TIMELINE_CONFIG.default_duration_seconds
MIN_DURATION_SECONDS = _TIMELINE_CONFIG.min_duration_seconds
MAX_DURATION_SECONDS = _TIMELINE_CONFIG.max_duration_seconds


class TimelineTaskError(ValueError):
    pass


class TimelineTaskConflict(TimelineTaskError):
    pass


class TimelineTaskVersionConflict(TimelineTaskConflict):
    """Raised when expected_state_version doesn't match the task's current
    state_version - the same optimistic-concurrency guard the old
    command_service.py had via CommandStateVersionConflict/
    expected_state_version, now restored here so two operators (or a
    stale UI tab) editing the same task can't silently clobber each
    other's change."""

    def __init__(self, task_id: str, expected: int, actual: int):
        super().__init__(
            f"Task {task_id} is at state_version {actual}, not the expected {expected}."
        )
        self.task_id = task_id
        self.expected = expected
        self.actual = actual


_lock = threading.RLock()
_loaded_path: Path | None = None
_tasks: dict[str, dict[str, Any]] = {}


def _default_path() -> Path:
    return Path(_TIMELINE_CONFIG.store_path).expanduser().resolve()


def _finite_number(value: Any, field: str) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise TimelineTaskError(f"{field} must be a finite number.") from exc
    if not math.isfinite(number):
        raise TimelineTaskError(f"{field} must be a finite number.")
    return number


def _normalize_aircraft_ids(values: Any) -> list[int | str]:
    if not isinstance(values, list) or not values:
        raise TimelineTaskError("aircraft_ids must contain at least one UAV id.")
    normalized: list[int | str] = []
    seen: set[str] = set()
    for value in values:
        if isinstance(value, bool) or not isinstance(value, (int, str)):
            raise TimelineTaskError("aircraft_ids may only contain integer or string ids.")
        key = str(value).strip()
        if not key:
            raise TimelineTaskError("aircraft_ids may not contain blank ids.")
        if key in seen:
            continue
        seen.add(key)
        normalized.append(value)
    if not normalized:
        raise TimelineTaskError("aircraft_ids must contain at least one UAV id.")
    return normalized


def _assert_json_budget(value: Any, field: str) -> None:
    try:
        byte_count = len(json.dumps(value, ensure_ascii=False).encode("utf-8"))
    except (TypeError, ValueError) as exc:
        raise TimelineTaskError(f"{field} must be JSON serializable.") from exc
    if byte_count > MAX_TASK_VALUE_BYTES:
        raise TimelineTaskError(
            f"{field} exceeds the {MAX_TASK_VALUE_BYTES}-byte storage limit."
        )


def _load(path: Path) -> dict[str, dict[str, Any]]:
    if not path.exists():
        return {}
    if path.stat().st_size > MAX_STORE_BYTES * 2:
        raise TimelineTaskError(
            f"Timeline store exceeds the {MAX_STORE_BYTES * 2}-byte safe-load limit."
        )
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    rows = payload.get("tasks", []) if isinstance(payload, dict) else []
    if not isinstance(rows, list):
        return {}
    valid_rows = [row for row in rows if isinstance(row, dict) and row.get("id")]
    if len(valid_rows) > MAX_TASKS:
        warnings.warn(
            f"Timeline store contained {len(valid_rows)} rows; retaining the newest {MAX_TASKS}.",
            RuntimeWarning,
            stacklevel=2,
        )
        valid_rows = sorted(
            valid_rows,
            key=lambda row: float(row.get("updated_at") or row.get("created_at") or 0),
            reverse=True,
        )[:MAX_TASKS]
    loaded = {str(row["id"]): row for row in valid_rows}
    _prune_terminal_tasks_to_budget(loaded)
    if _tasks_payload_bytes(loaded) > MAX_STORE_BYTES:
        raise TimelineTaskError(
            f"Active timeline tasks exceed the {MAX_STORE_BYTES}-byte aggregate limit."
        )
    return loaded


def _ensure_loaded(path: Path | None = None) -> Path:
    global _loaded_path, _tasks
    resolved = (path or _default_path()).resolve()
    if _loaded_path != resolved:
        _tasks = _load(resolved)
        _loaded_path = resolved
    return resolved


_REPLACE_RETRY_ATTEMPTS = _TIMELINE_CONFIG.persist_retry_attempts
_REPLACE_RETRY_DELAY_SECONDS = _TIMELINE_CONFIG.persist_retry_delay_seconds


def _persist(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    _prune_terminal_tasks_to_budget(_tasks)
    payload = {
        "version": 1,
        "tasks": sorted(_tasks.values(), key=lambda task: (task["scheduled_at"], task["created_at"])),
    }
    temporary = path.with_suffix(f"{path.suffix}.tmp")
    serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    serialized_bytes = len(serialized.encode("utf-8"))
    if serialized_bytes > MAX_STORE_BYTES:
        raise TimelineTaskConflict(
            f"Active timeline tasks exceed the {MAX_STORE_BYTES}-byte aggregate limit."
        )
    temporary.write_text(serialized, encoding="utf-8")
    # os.replace onto an existing timeline.json can transiently fail on
    # Windows with "PermissionError: [WinError 5] Access is denied" — this
    # deployment's working tree lives under a OneDrive-synced Desktop folder,
    # and OneDrive's sync engine briefly opens a just-written file the moment
    # a previous _persist created/updated it. Confirmed reproducible here
    # (30-60% of consecutive saves under a tight write burst), and it gets
    # WORSE under load, consistent with OneDrive's own scan/upload queue
    # backing up rather than a fixed-duration lock — so even a multi-second
    # retry budget occasionally isn't enough. A task ledger surviving as a
    # slightly-delayed direct write beats an operator's claim/complete/cancel
    # outright failing, so once retries are exhausted this falls back to
    # writing straight over `path` (still safe: `payload` is the same full,
    # already-serialized snapshot either way, just without the rename's
    # crash-mid-write guarantee — an acceptable trade for a task ledger,
    # not a financial one).
    for attempt in range(_REPLACE_RETRY_ATTEMPTS):
        try:
            os.replace(temporary, path)
            return
        except PermissionError:
            if attempt == _REPLACE_RETRY_ATTEMPTS - 1:
                path.write_text(serialized, encoding="utf-8")
                temporary.unlink(missing_ok=True)
                return
            time.sleep(_REPLACE_RETRY_DELAY_SECONDS)


def _tasks_payload_bytes(tasks: dict[str, dict[str, Any]]) -> int:
    return len(json.dumps(
        {"version": 1, "tasks": list(tasks.values())},
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8"))


def _prune_terminal_tasks_to_budget(tasks: dict[str, dict[str, Any]]) -> None:
    terminal = sorted(
        (row for row in tasks.values() if row.get("status") in TERMINAL_STATUSES),
        key=lambda row: float(row.get("updated_at") or row.get("created_at") or 0),
    )
    while _tasks_payload_bytes(tasks) > MAX_STORE_BYTES and terminal:
        tasks.pop(str(terminal.pop(0)["id"]), None)


def _make_room_for_task() -> None:
    terminal = sorted(
        (row for row in _tasks.values() if row["status"] in TERMINAL_STATUSES),
        key=lambda row: row["updated_at"],
    )
    while len(_tasks) >= MAX_TASKS and terminal:
        _tasks.pop(terminal.pop(0)["id"], None)
    if len(_tasks) >= MAX_TASKS:
        raise TimelineTaskConflict(
            f"Timeline capacity is {MAX_TASKS} active tasks; complete or cancel a task first."
        )


def _refresh_due(now: float) -> bool:
    changed = False
    for task in _tasks.values():
        if task["status"] == "DISPATCHING" and float(task.get("claim_expires_at") or 0) <= now:
            task["status"] = "READY"
            task["started_at"] = None
            task["claim_expires_at"] = None
            task["error"] = "Previous dispatcher lease expired; task is ready to retry."
            _bump(task, now)
            changed = True
        if task["status"] == "QUEUED" and task["scheduled_at"] <= now:
            task["status"] = "READY"
            _bump(task, now)
            changed = True
        if task["status"] == "WAITING":
            if _resolve_waiting(task, now):
                changed = True
    return changed


def _resolve_waiting(task: dict[str, Any], now: float) -> bool:
    """Re-check a WAITING task's schedule conflict; unblock it once clear.

    Mirrors the old command_service.process_due(can_start=...) polling
    model: a blocked task never silently disappears, it just keeps its
    wait_reason (naming the still-conflicting task) until that task
    completes/is cancelled/moves, at which point the next poll (list_tasks,
    called every ~1s by the frontend) flips it back to QUEUED/READY.
    """
    blocker_id = _conflicting_task_id(
        task["scheduled_at"], task["duration_seconds"], task["aircraft_ids"], exclude_id=task["id"],
    )
    if blocker_id is None:
        task["status"] = "READY" if task["scheduled_at"] <= now else "QUEUED"
        task["wait_reason"] = ""
        _bump(task, now)
        return True
    reason = _wait_reason_for(blocker_id)
    if task.get("wait_reason") != reason:
        task["wait_reason"] = reason
        _bump(task, now)
        return True
    return False


def _wait_reason_for(blocker_id: str) -> str:
    blocker = _tasks.get(blocker_id)
    if blocker is None:
        return f"Waiting for task {blocker_id} to clear its schedule."
    return (
        f"Waiting for {blocker['command_type']} task {blocker_id} "
        f"({blocker['status']}) to clear its schedule for a shared aircraft."
    )


def _copy(task: dict[str, Any]) -> dict[str, Any]:
    return json.loads(json.dumps(task))


def _bump(task: dict[str, Any], now: float) -> None:
    task["updated_at"] = now
    task["state_version"] = int(task.get("state_version") or 1) + 1


def _check_expected_version(task: dict[str, Any], expected: Any) -> None:
    if expected is None:
        return
    try:
        expected_int = int(expected)
    except (TypeError, ValueError) as exc:
        raise TimelineTaskError("expected_state_version must be an integer.") from exc
    actual = int(task.get("state_version") or 1)
    if expected_int != actual:
        raise TimelineTaskVersionConflict(task["id"], expected_int, actual)


def _overlaps(left: dict[str, Any], right_start: float, right_duration: float, aircraft_ids: list[Any]) -> bool:
    if left["status"] not in _SCHEDULE_CONFLICT_STATUSES:
        return False
    left_ids = {str(value) for value in left["aircraft_ids"]}
    if left_ids.isdisjoint(str(value) for value in aircraft_ids):
        return False
    left_start = float(left["scheduled_at"])
    left_end = left_start + float(left["duration_seconds"])
    right_end = right_start + right_duration
    return left_start < right_end and right_start < left_end


def _conflicting_task_id(
    scheduled_at: float,
    duration_seconds: float,
    aircraft_ids: list[Any],
    *,
    exclude_id: str | None = None,
) -> str | None:
    for task in _tasks.values():
        if task["id"] != exclude_id and _overlaps(task, scheduled_at, duration_seconds, aircraft_ids):
            return task["id"]
    return None


def list_tasks(*, now: float | None = None, path: Path | None = None) -> list[dict[str, Any]]:
    with _lock:
        resolved = _ensure_loaded(path)
        current = time.time() if now is None else now
        if _refresh_due(current):
            _persist(resolved)
        return [_copy(task) for task in sorted(_tasks.values(), key=lambda row: row["scheduled_at"])]


def get_task(task_id: str, *, path: Path | None = None) -> dict[str, Any] | None:
    with _lock:
        _ensure_loaded(path)
        task = _tasks.get(task_id)
        return _copy(task) if task else None


def create_task(payload: dict[str, Any], *, now: float | None = None, path: Path | None = None) -> dict[str, Any]:
    with _lock:
        resolved = _ensure_loaded(path)
        current = time.time() if now is None else now
        # Idempotency: a client retrying a submit after a dropped response
        # (network blip, double-click) must not create a second task. Same
        # fingerprint-dedupe idea as the old command_service.py's
        # client_command_id, just re-homed here since this is now where
        # tasks are actually created.
        client_command_id = payload.get("client_command_id")
        if client_command_id:
            client_command_id = str(client_command_id)
            for existing in _tasks.values():
                if existing.get("client_command_id") == client_command_id:
                    return _copy(existing)
        command_type = str(payload.get("command_type", "")).upper()
        if command_type not in VALID_COMMAND_TYPES:
            raise TimelineTaskError(f"Unsupported timeline command_type: {command_type or '(blank)'}.")
        scheduled_at = _finite_number(payload.get("scheduled_at"), "scheduled_at")
        duration_seconds = _finite_number(
            payload.get("duration_seconds", DEFAULT_DURATION_SECONDS),
            "duration_seconds",
        )
        if not MIN_DURATION_SECONDS <= duration_seconds <= MAX_DURATION_SECONDS:
            raise TimelineTaskError("duration_seconds must be between 1 second and 24 hours.")
        aircraft_ids = _normalize_aircraft_ids(payload.get("aircraft_ids"))
        params = payload.get("params") or {}
        if not isinstance(params, dict):
            raise TimelineTaskError("params must be an object.")
        _assert_json_budget(params, "params")
        _refresh_due(current)
        blocker_id = _conflicting_task_id(scheduled_at, duration_seconds, aircraft_ids)
        _make_room_for_task()
        task_id = uuid.uuid4().hex
        status = "WAITING" if blocker_id else ("READY" if scheduled_at <= current else "QUEUED")
        task = {
            "id": task_id,
            "task_type_id": str(payload.get("task_type_id") or command_type),
            "command_type": command_type,
            "aircraft_ids": aircraft_ids,
            "swarm_id": payload.get("swarm_id"),
            "params": params,
            "status": status,
            "wait_reason": _wait_reason_for(blocker_id) if blocker_id else "",
            "scheduled_at": scheduled_at,
            "duration_seconds": duration_seconds,
            "created_at": current,
            "updated_at": current,
            "started_at": None,
            "completed_at": None,
            "mission_id": None,
            "error": "",
            "result": None,
            "claim_expires_at": None,
            "client_command_id": client_command_id or None,
            "state_version": 1,
        }
        _tasks[task_id] = task
        try:
            _persist(resolved)
        except Exception:
            _tasks.pop(task_id, None)
            raise
        return _copy(task)


def update_task(task_id: str, patch: dict[str, Any], *, now: float | None = None, path: Path | None = None) -> dict[str, Any]:
    with _lock:
        resolved = _ensure_loaded(path)
        current = time.time() if now is None else now
        _refresh_due(current)
        task = _tasks.get(task_id)
        if task is None:
            raise KeyError(task_id)
        if task["status"] not in EDITABLE_STATUSES:
            raise TimelineTaskError(f"Task {task_id} cannot be edited while {task['status']}.")
        _check_expected_version(task, patch.get("expected_state_version"))
        scheduled_at = _finite_number(patch.get("scheduled_at", task["scheduled_at"]), "scheduled_at")
        duration_seconds = _finite_number(
            patch.get("duration_seconds", task["duration_seconds"]),
            "duration_seconds",
        )
        if not MIN_DURATION_SECONDS <= duration_seconds <= MAX_DURATION_SECONDS:
            raise TimelineTaskError("duration_seconds must be between 1 second and 24 hours.")
        aircraft_ids = _normalize_aircraft_ids(patch.get("aircraft_ids", task["aircraft_ids"]))
        params = patch.get("params", task["params"])
        if not isinstance(params, dict):
            raise TimelineTaskError("params must be an object.")
        _assert_json_budget(params, "params")
        blocker_id = _conflicting_task_id(scheduled_at, duration_seconds, aircraft_ids, exclude_id=task_id)
        previous_task = _copy(task)
        task.update({
            "scheduled_at": scheduled_at,
            "duration_seconds": duration_seconds,
            "aircraft_ids": aircraft_ids,
            "swarm_id": patch.get("swarm_id", task["swarm_id"]),
            "params": params,
            "status": "WAITING" if blocker_id else ("READY" if scheduled_at <= current else "QUEUED"),
            "wait_reason": _wait_reason_for(blocker_id) if blocker_id else "",
            "error": "",
            "claim_expires_at": None,
        })
        _bump(task, current)
        try:
            _persist(resolved)
        except Exception:
            _tasks[task_id] = previous_task
            raise
        return _copy(task)


def cancel_task(
    task_id: str, *, expected_state_version: Any = None, now: float | None = None, path: Path | None = None,
) -> dict[str, Any]:
    with _lock:
        resolved = _ensure_loaded(path)
        current = time.time() if now is None else now
        task = _tasks.get(task_id)
        if task is None:
            raise KeyError(task_id)
        if task["status"] not in EDITABLE_STATUSES:
            raise TimelineTaskError(f"Task {task_id} cannot be cancelled while {task['status']}.")
        _check_expected_version(task, expected_state_version)
        task.update(
            status="CANCELLED", completed_at=current,
            claim_expires_at=None,
        )
        _bump(task, current)
        _persist(resolved)
        return _copy(task)


def claim_task(task_id: str, *, now: float | None = None, path: Path | None = None) -> dict[str, Any]:
    with _lock:
        resolved = _ensure_loaded(path)
        current = time.time() if now is None else now
        _refresh_due(current)
        task = _tasks.get(task_id)
        if task is None:
            raise KeyError(task_id)
        if task["status"] != "READY":
            raise TimelineTaskError(f"Task {task_id} is {task['status']}, not READY.")
        task.update(
            status="DISPATCHING",
            started_at=current,
            claim_expires_at=current + CLAIM_LEASE_SECONDS,
        )
        _bump(task, current)
        _persist(resolved)
        return _copy(task)


def complete_task(
    task_id: str,
    *,
    status: str,
    mission_id: str | None = None,
    error: str = "",
    result: Any = None,
    now: float | None = None,
    path: Path | None = None,
) -> dict[str, Any]:
    normalized_status = str(status).upper()
    # REJECTED: the underlying mission never started for ANY aircraft (e.g.
    # validate_mission_payload/flight_state.check_command_legal rejected it
    # before dispatch) - distinct from FAILED, where it started and then
    # broke mid-flight. See routes.py#_reconcile_timeline_tasks.
    if normalized_status not in {"PLANNED", "EXECUTING", "COMPLETED", "FAILED", "REJECTED"}:
        raise TimelineTaskError(f"Unsupported completion status: {normalized_status}.")
    _assert_json_budget(result, "result")
    with _lock:
        resolved = _ensure_loaded(path)
        current = time.time() if now is None else now
        task = _tasks.get(task_id)
        if task is None:
            raise KeyError(task_id)
        if task["status"] in TERMINAL_STATUSES and task["status"] != normalized_status:
            raise TimelineTaskError(f"Task {task_id} is already {task['status']}.")
        previous_task = _copy(task)
        task.update({
            "status": normalized_status,
            "mission_id": mission_id or task["mission_id"],
            "error": str(error or "")[:MAX_ERROR_CHARS],
            "result": result,
            "claim_expires_at": None,
        })
        if normalized_status == "EXECUTING" and task["started_at"] is None:
            task["started_at"] = current
        if normalized_status in {"COMPLETED", "FAILED", "REJECTED"}:
            task["completed_at"] = current
        _bump(task, current)
        try:
            _persist(resolved)
        except Exception:
            _tasks[task_id] = previous_task
            raise
        return _copy(task)


def reset_for_tests(path: Path) -> None:
    global _loaded_path, _tasks
    with _lock:
        _loaded_path = None
        _tasks = {}
