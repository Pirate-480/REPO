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
from console_logging import log_event

_TIMELINE_CONFIG = get_backend_config().timeline

ACTIVE_STATUSES = {"QUEUED", "READY", "WAITING", "DISPATCHING", "PLANNED", "EXECUTING"}
# Deliberately narrower than ACTIVE_STATUSES for schedule-conflict purposes:
# a PLANNED/EXECUTING task's duration_seconds was only ever an ESTIMATE made
# at scheduling time — once the command is actually flying, continuing to
# treat that guessed window as still occupying its aircraft's schedule slot
# is overly conservative and can block/park a genuinely fine follow-up
# command right after (e.g. a Timeline command scheduled right after Takeoff
# never getting a chance to run because Takeoff's own generous duration
# estimate was still "in the future"). QUEUED/READY/WAITING/DISPATCHING are
# all still pre-flight or not-yet-confirmed-flying, so they still count.
_SCHEDULE_CONFLICT_STATUSES = ACTIVE_STATUSES - {"PLANNED", "EXECUTING"}
TERMINAL_STATUSES = {"COMPLETED", "FAILED", "REJECTED", "CANCELLED"}
EDITABLE_STATUSES = {"QUEUED", "READY", "WAITING"}
VALID_COMMAND_TYPES = {
    "TAXI", "TAKEOFF", "CLIMB", "LANDING", "FOLLOW_ROUTE", "LOITER",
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
    state_version — the task moved (claimed, auto-transitioned, edited by
    another client) between the caller reading it and acting on it. A
    subclass of TimelineTaskConflict specifically so the EXISTING
    routes.py#_timeline_http_error mapping (isinstance check on
    TimelineTaskConflict -> HTTP 409) already covers this without needing
    its own special case — a version conflict is semantically the same kind
    of "you're acting on stale state" 409 as a scheduling conflict.
    """
    pass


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


def _bump_version(task: dict[str, Any], now: float) -> None:
    task["state_version"] = int(task.get("state_version") or 0) + 1
    task["updated_at"] = now


def _check_expected_version(task: dict[str, Any], expected_state_version: int | None) -> None:
    if expected_state_version is None:
        return
    current_version = int(task.get("state_version") or 0)
    if int(expected_state_version) != current_version:
        raise TimelineTaskVersionConflict(
            f"Task {task['id']} has moved to state_version {current_version} "
            f"(expected {expected_state_version}) — it changed since you last read it. "
            "Refresh and retry."
        )


def _refresh_due(now: float) -> bool:
    changed = False
    for task in _tasks.values():
        if task["status"] == "DISPATCHING" and float(task.get("claim_expires_at") or 0) <= now:
            task["status"] = "READY"
            task["started_at"] = None
            task["claim_expires_at"] = None
            task["error"] = "Previous dispatcher lease expired; task is ready to retry."
            _bump_version(task, now)
            changed = True
        if task["status"] == "QUEUED" and task["scheduled_at"] <= now:
            task["status"] = "READY"
            _bump_version(task, now)
            changed = True
        if task["status"] == "WAITING":
            status, wait_reason = _resolve_status_for_schedule(
                task["scheduled_at"], task["duration_seconds"], task["aircraft_ids"], now,
                exclude_id=task["id"],
            )
            if status != "WAITING":
                task["status"] = status
                task["wait_reason"] = None
                _bump_version(task, now)
                changed = True
            elif wait_reason != task.get("wait_reason"):
                task["wait_reason"] = wait_reason
                _bump_version(task, now)
                changed = True
    return changed


def _copy(task: dict[str, Any]) -> dict[str, Any]:
    return json.loads(json.dumps(task))


def _overlaps(left: dict[str, Any], right_start: float, right_duration: float, aircraft_ids: list[Any]) -> bool:
    # Pure geometry/aircraft-id overlap test — status eligibility is the
    # CALLER's concern (see _conflicting_task_id's `statuses` filter) so this
    # can be reused against any status subset, not just ACTIVE_STATUSES.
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
    statuses: set[str],
) -> str | None:
    for task in _tasks.values():
        if task["id"] == exclude_id or task["status"] not in statuses:
            continue
        if _overlaps(task, scheduled_at, duration_seconds, aircraft_ids):
            return task["id"]
    return None


def _resolve_status_for_schedule(
    scheduled_at: float,
    duration_seconds: float,
    aircraft_ids: list[Any],
    current: float,
    *,
    exclude_id: str | None = None,
) -> tuple[str, str | None]:
    """Returns (status, wait_reason) for a task being created/rescheduled
    with this schedule. A task whose aircraft/time window overlaps another
    still-pending task (see _SCHEDULE_CONFLICT_STATUSES) is parked WAITING
    with a human-readable wait_reason instead of the operation being
    rejected outright — _refresh_due re-resolves every WAITING task on each
    subsequent read, promoting it to READY/QUEUED once the blocker clears.
    """
    blocker_id = _conflicting_task_id(
        scheduled_at, duration_seconds, aircraft_ids,
        exclude_id=exclude_id, statuses=_SCHEDULE_CONFLICT_STATUSES,
    )
    if blocker_id:
        return "WAITING", f"Waiting for task {blocker_id}, which schedules an overlapping command for one or more of the same UAVs."
    return ("READY" if scheduled_at <= current else "QUEUED"), None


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
        # Idempotency: a dropped response to an earlier accepted create (a
        # network blip, or a double-click before the caller's own button
        # disables) must replay the SAME task, not mint a duplicate — a
        # client_command_id match short-circuits everything else, including
        # validation of the rest of the payload, since this is a REPLAY of an
        # already-accepted request, not a new one to (re-)validate.
        client_command_id = payload.get("client_command_id")
        if client_command_id:
            client_command_id = str(client_command_id)
            _assert_json_budget(client_command_id, "client_command_id")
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
        status, wait_reason = _resolve_status_for_schedule(scheduled_at, duration_seconds, aircraft_ids, current)
        _make_room_for_task()
        task_id = uuid.uuid4().hex
        task = {
            "id": task_id,
            "task_type_id": str(payload.get("task_type_id") or command_type),
            "command_type": command_type,
            "aircraft_ids": aircraft_ids,
            "swarm_id": payload.get("swarm_id"),
            "params": params,
            "status": status,
            "wait_reason": wait_reason,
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
        log_event(
            "INFO", "timeline", "task.created", "A Timeline task was created.",
            task_id=task_id, command_type=command_type, aircraft_ids=aircraft_ids,
            scheduled_at=scheduled_at, status=task["status"],
        )
        return _copy(task)


def update_task(
    task_id: str,
    patch: dict[str, Any],
    *,
    now: float | None = None,
    path: Path | None = None,
    expected_state_version: int | None = None,
) -> dict[str, Any]:
    with _lock:
        resolved = _ensure_loaded(path)
        current = time.time() if now is None else now
        _refresh_due(current)
        task = _tasks.get(task_id)
        if task is None:
            raise KeyError(task_id)
        _check_expected_version(task, expected_state_version)
        if task["status"] not in EDITABLE_STATUSES:
            raise TimelineTaskError(f"Task {task_id} cannot be edited while {task['status']}.")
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
        status, wait_reason = _resolve_status_for_schedule(
            scheduled_at, duration_seconds, aircraft_ids, current, exclude_id=task_id,
        )
        previous_task = _copy(task)
        next_version = int(task.get("state_version") or 0) + 1
        task.update({
            "scheduled_at": scheduled_at,
            "duration_seconds": duration_seconds,
            "aircraft_ids": aircraft_ids,
            "swarm_id": patch.get("swarm_id", task["swarm_id"]),
            "params": params,
            "status": status,
            "wait_reason": wait_reason,
            "updated_at": current,
            "error": "",
            "claim_expires_at": None,
            "state_version": next_version,
        })
        try:
            _persist(resolved)
        except Exception:
            _tasks[task_id] = previous_task
            raise
        return _copy(task)


def cancel_task(
    task_id: str,
    *,
    now: float | None = None,
    path: Path | None = None,
    expected_state_version: int | None = None,
) -> dict[str, Any]:
    with _lock:
        resolved = _ensure_loaded(path)
        current = time.time() if now is None else now
        task = _tasks.get(task_id)
        if task is None:
            raise KeyError(task_id)
        _check_expected_version(task, expected_state_version)
        if task["status"] not in EDITABLE_STATUSES:
            raise TimelineTaskError(f"Task {task_id} cannot be cancelled while {task['status']}.")
        next_version = int(task.get("state_version") or 0) + 1
        task.update(
            status="CANCELLED", completed_at=current, updated_at=current,
            claim_expires_at=None, wait_reason=None, state_version=next_version,
        )
        _persist(resolved)
        log_event(
            "INFO", "timeline", "task.cancelled", "A Timeline task was cancelled.",
            task_id=task_id, command_type=task["command_type"], aircraft_ids=task["aircraft_ids"],
        )
        return _copy(task)


def claim_task(
    task_id: str,
    *,
    now: float | None = None,
    path: Path | None = None,
    expected_state_version: int | None = None,
) -> dict[str, Any]:
    with _lock:
        resolved = _ensure_loaded(path)
        current = time.time() if now is None else now
        _refresh_due(current)
        task = _tasks.get(task_id)
        if task is None:
            raise KeyError(task_id)
        _check_expected_version(task, expected_state_version)
        if task["status"] != "READY":
            raise TimelineTaskError(f"Task {task_id} is {task['status']}, not READY.")
        next_version = int(task.get("state_version") or 0) + 1
        task.update(
            status="DISPATCHING",
            started_at=current,
            updated_at=current,
            claim_expires_at=current + CLAIM_LEASE_SECONDS,
            state_version=next_version,
        )
        _persist(resolved)
        log_event(
            "INFO", "timeline", "task.claimed", "A Timeline task was claimed for dispatch.",
            task_id=task_id, command_type=task["command_type"], aircraft_ids=task["aircraft_ids"],
        )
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
    expected_state_version: int | None = None,
) -> dict[str, Any]:
    normalized_status = str(status).upper()
    if normalized_status not in {"PLANNED", "EXECUTING", "COMPLETED", "FAILED", "REJECTED"}:
        raise TimelineTaskError(f"Unsupported completion status: {normalized_status}.")
    _assert_json_budget(result, "result")
    with _lock:
        resolved = _ensure_loaded(path)
        current = time.time() if now is None else now
        task = _tasks.get(task_id)
        if task is None:
            raise KeyError(task_id)
        _check_expected_version(task, expected_state_version)
        if task["status"] in TERMINAL_STATUSES and task["status"] != normalized_status:
            raise TimelineTaskError(f"Task {task_id} is already {task['status']}.")
        previous_task = _copy(task)
        next_version = int(task.get("state_version") or 0) + 1
        task.update({
            "status": normalized_status,
            "mission_id": mission_id or task["mission_id"],
            "error": str(error or "")[:MAX_ERROR_CHARS],
            "result": result,
            "updated_at": current,
            "claim_expires_at": None,
            "state_version": next_version,
        })
        if normalized_status == "EXECUTING" and task["started_at"] is None:
            task["started_at"] = current
        if normalized_status in {"COMPLETED", "FAILED", "REJECTED"}:
            task["completed_at"] = current
        try:
            _persist(resolved)
        except Exception:
            _tasks[task_id] = previous_task
            raise
        if normalized_status in {"COMPLETED", "FAILED", "REJECTED"}:
            log_event(
                "INFO" if normalized_status == "COMPLETED" else "WARNING",
                "timeline", f"task.{normalized_status.lower()}",
                f"A Timeline task reached a terminal state ({normalized_status}).",
                task_id=task_id, command_type=task["command_type"], mission_id=task["mission_id"],
                error=task["error"] or None,
            )
        return _copy(task)


def reset_for_tests(path: Path) -> None:
    global _loaded_path, _tasks
    with _lock:
        _loaded_path = None
        _tasks = {}
