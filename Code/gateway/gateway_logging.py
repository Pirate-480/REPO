# gateway_logging.py — structured one-line events for the gateway process,
# persisted to logs/gateway/session-<started-at>/*.log.
#
# Mirrors kinematik/console_logging.py's "Session file logging" design
# field-for-field (same line shape — timestamp | level | component |
# subsystem | event | message | context — same LOGS_ROOT layout, same
# LOG_VERBOSITY env var/semantics, same subsystem-name-is-the-filename
# convention, same debug.log superset) so grepping across gateway/backend/
# frontend logs works the same way regardless of which process wrote a
# given line. Kept as its own module rather than importing kinematik's —
# Code/gateway is a fully separate deployable (its own venv, its own
# `python main.py` entry point) and does not share sys.path with
# Code/backend/kinematik.
from __future__ import annotations

import json
import os
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_LEVELS = {"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"}
_LEVEL_ALIASES = {"TRACE": "DEBUG", "WARN": "WARNING", "FATAL": "CRITICAL"}


def _utc_timestamp() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def _serializable_context(context_value: Any) -> Any:
    if isinstance(context_value, BaseException):
        return {"type": type(context_value).__name__, "message": str(context_value)}
    return context_value


def _one_line_text(value: Any) -> str:
    return str(value).replace("\r", "\\r").replace("\n", "\\n")


def _context_fields(context: dict[str, Any]) -> str:
    event_context = {"pid": os.getpid(), "thread": threading.current_thread().name, **context}
    return " ".join(
        f"{field_name}="
        f"{json.dumps(_serializable_context(field_value), ensure_ascii=False, default=str, separators=(',', ':'))}"
        for field_name, field_value in event_context.items()
    )


def console_event_line(
    level: str,
    subsystem: str,
    event: str,
    message: str,
    component: str = "gateway",
    **context: Any,
) -> str:
    normalized_level = _LEVEL_ALIASES.get(level.upper(), level.upper())
    if normalized_level not in _LEVELS:
        raise ValueError(f"Unsupported console log level: {level!r}")
    return (
        f"{_utc_timestamp()} | {normalized_level:<8} | {component} | "
        f"{subsystem} | {event} | {_one_line_text(message)} | "
        f"{_context_fields(context)}"
    )


def emit_console_line(line: str) -> None:
    print(line, flush=True)


def log_event(level: str, subsystem: str, event: str, message: str, **context: Any) -> None:
    line = console_event_line(level, subsystem, event, message, **context)
    emit_console_line(line)
    write_session_line(level, subsystem, line)


# ---------------------------------------------------------------------------
# Session file logging: logs/gateway/session-<started-at>/*.log
#
# One directory per gateway process run. Every log_event call carries a
# `subsystem` — reused directly as the file name, so a new subsystem string
# automatically gets its own file with no mapping table to maintain.
# debug.log is the ALWAYS-populated superset of every subsystem file.
#
# LOG_VERBOSITY (env var, one of MINIMAL/INFORMATION/DEBUG/VERBOSE/TRACE,
# default DEBUG, shared with the backend/frontend so one knob covers every
# component) gates what reaches the files: MINIMAL keeps WARNING+ only,
# INFORMATION keeps INFO+, DEBUG/VERBOSE keep everything log_event sends.
# TRACE additionally unlocks log_trace_event (below), a no-op at every other
# tier, for the one genuinely high-frequency case here — per-frame WS relay
# events (each vehicle<->browser hop) that would otherwise flood every other
# tier's files for no benefit.
# ---------------------------------------------------------------------------

REPO_ROOT = Path(__file__).resolve().parents[2]
LOGS_ROOT = REPO_ROOT / "logs"
_SESSION_STARTED_AT = datetime.now().strftime("%Y-%m-%d-%H-%M-%S")

_VERBOSITY_LEVELS = ("MINIMAL", "INFORMATION", "DEBUG", "VERBOSE", "TRACE")
_SEVERITY_FLOOR = {
    "MINIMAL": {"WARNING", "ERROR", "CRITICAL"},
    "INFORMATION": {"INFO", "WARNING", "ERROR", "CRITICAL"},
}

_session_file_lock = threading.Lock()
_session_dir_cache: Path | None = None


def log_verbosity() -> str:
    raw = os.environ.get("LOG_VERBOSITY", "DEBUG").strip().upper()
    return raw if raw in _VERBOSITY_LEVELS else "DEBUG"


def trace_logging_enabled() -> bool:
    return log_verbosity() == "TRACE"


def _in_test_run() -> bool:
    # pytest sets this automatically for the duration of every test session —
    # skips writing real log files to the repo's logs/ directory on every
    # gateway test run, without any test needing to know this module exists.
    return "PYTEST_CURRENT_TEST" in os.environ


def _gateway_session_dir() -> Path:
    global _session_dir_cache
    if _session_dir_cache is None:
        directory = LOGS_ROOT / "gateway" / f"session-{_SESSION_STARTED_AT}"
        directory.mkdir(parents=True, exist_ok=True)
        _session_dir_cache = directory
    return _session_dir_cache


def _append_to_session_file(directory: Path, category: str, line: str) -> None:
    with _session_file_lock:
        with (directory / f"{category}.log").open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")


def write_session_line(level: str, subsystem: str, line: str) -> None:
    """Persist an already-formatted event line to its session log files —
    called by log_event for every event; best-effort (a logging failure must
    never take down the vehicle/browser traffic it was describing)."""
    if _in_test_run():
        return
    floor = _SEVERITY_FLOOR.get(log_verbosity())
    if floor is not None and level.upper() not in floor:
        return
    try:
        directory = _gateway_session_dir()
        _append_to_session_file(directory, subsystem, line)
        if subsystem != "debug":
            _append_to_session_file(directory, "debug", line)
    except OSError:
        pass


def log_trace_event(subsystem: str, event: str, message: str, **context: Any) -> None:
    """High-frequency, TRACE-tier-only event — see this section's header
    comment. Checking trace_logging_enabled() first keeps this a cheap no-op
    at every other verbosity, so it's safe to call from the WS relay pump
    loops without a separate feature flag at each call site."""
    if not trace_logging_enabled() or _in_test_run():
        return
    line = console_event_line("DEBUG", subsystem, event, message, **context)
    try:
        directory = _gateway_session_dir()
        _append_to_session_file(directory, subsystem, line)
        if subsystem != "debug":
            _append_to_session_file(directory, "debug", line)
        if subsystem != "trace":
            _append_to_session_file(directory, "trace", line)
    except OSError:
        pass
