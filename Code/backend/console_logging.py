"""Consistent one-line console events for backend processes and workers.

Also persists every event to a session-based file tree under the repo's
top-level logs/ directory (logs/backend/session-<started-at>/*.log) — see
the "Session file logging" section below. Console output (this file's
original purpose) is completely unaffected; file writes are an additional,
silent side effect of log_event/log_trace_event.
"""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_LEVELS = {"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"}
_LEVEL_ALIASES = {"TRACE": "DEBUG", "WARN": "WARNING", "FATAL": "CRITICAL"}
_UVICORN_LOGGERS = ("uvicorn", "uvicorn.error", "uvicorn.access")
_ANSI_RESET = "\x1b[0m"
_ANSI_SEPARATOR = "2;90"
_ANSI_LEVELS = {
    "DEBUG": "2;36",
    "INFO": "1;32",
    "WARNING": "1;33",
    "ERROR": "1;31",
    "CRITICAL": "1;97;41",
}


def _utc_timestamp() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def _serializable_context(context_value: Any) -> Any:
    if isinstance(context_value, BaseException):
        return {
            "type": type(context_value).__name__,
            "message": str(context_value),
        }
    return context_value


def _one_line_text(value: Any) -> str:
    return str(value).replace("\r", "\\r").replace("\n", "\\n")


def _ansi(style: str, text: str) -> str:
    return f"\x1b[{style}m{text}{_ANSI_RESET}"


def _message_style(level: str) -> str:
    if level in {"WARNING", "ERROR", "CRITICAL"}:
        return _ANSI_LEVELS[level]
    return "97"


def colorize_console_line(line: str) -> str:
    """Apply hierarchy colors to a standard backend event line."""
    fields = line.split(" | ", 6)
    if len(fields) != 7:
        return line
    timestamp, padded_level, runtime, subsystem, event, message, context = fields
    level = padded_level.strip()
    colored_fields = (
        _ansi("2;90", timestamp),
        _ansi(_ANSI_LEVELS.get(level, "97"), padded_level),
        _ansi("1;94", runtime),
        _ansi("1;36", subsystem),
        _ansi("1;35", event),
        _ansi(_message_style(level), message),
        _ansi("2;90", context),
    )
    return _ansi(_ANSI_SEPARATOR, " | ").join(colored_fields)


def _console_line_for_stream(line: str, stream: Any) -> str:
    supports_color = bool(getattr(stream, "isatty", lambda: False)())
    return colorize_console_line(line) if supports_color else line


def _context_fields(context: dict[str, Any]) -> str:
    event_context = {
        "pid": os.getpid(),
        "thread": threading.current_thread().name,
        **context,
    }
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
    component: str = "backend",
    **context: Any,
) -> str:
    # component: defaults to "backend" (every EXISTING call site in this
    # codebase logs backend-originated events, and relies on that default —
    # unchanged for them). Only api_logs_ingest (routes.py) passes a
    # different value, for a line describing a REMOTE (browser/frontend)
    # event it's persisting on that component's behalf (see
    # write_remote_session_line) — the line should say where the event
    # actually happened, not where it happened to be written down.
    normalized_level = _LEVEL_ALIASES.get(level.upper(), level.upper())
    if normalized_level not in _LEVELS:
        raise ValueError(f"Unsupported console log level: {level!r}")
    return (
        f"{_utc_timestamp()} | {normalized_level:<8} | {component} | "
        f"{subsystem} | {event} | {_one_line_text(message)} | "
        f"{_context_fields(context)}"
    )


def log_event(
    level: str,
    subsystem: str,
    event: str,
    message: str,
    **context: Any,
) -> None:
    line = console_event_line(level, subsystem, event, message, **context)
    emit_console_line(line)
    write_session_line(level, subsystem, line)


def emit_console_line(line: str) -> None:
    """Write an already formatted event line immediately."""
    print(_console_line_for_stream(line, sys.stdout), flush=True)


# ---------------------------------------------------------------------------
# Session file logging: logs/backend/session-<started-at>/*.log
#
# One directory per backend process run (uvicorn's own process, NOT each
# ProcessPoolExecutor planning worker — see main.py's PLANNING_POOL_WORKERS;
# workers never import this module standalone the way the main process
# does, and even if they did, mixing writers into one shared file across
# process boundaries without coordination isn't worth the complexity for a
# debug aid). Every log_event call already carries a `subsystem` — reused
# directly as the file name, so a new subsystem string automatically gets
# its own file with no mapping table to maintain. debug.log is the ALWAYS-
# populated superset of every subsystem file, for "just show me everything."
#
# LOG_VERBOSITY (env var, one of MINIMAL/INFORMATION/DEBUG/VERBOSE/TRACE,
# default DEBUG) gates what reaches the files: MINIMAL keeps WARNING+ only,
# INFORMATION keeps INFO+, DEBUG/VERBOSE both keep everything log_event
# itself ever sends (VERBOSE has no additional call sites yet — reserved for
# future finer-grained instrumentation without another env var). TRACE is
# the one tier with real extra content: log_trace_event (below) is a no-op
# unless verbosity is exactly TRACE, for genuinely high-frequency events
# (e.g. one line per outgoing telemetry batch, 20-50Hz) that would otherwise
# flood every other tier's files for no benefit.
# ---------------------------------------------------------------------------

REPO_ROOT = Path(__file__).resolve().parents[2]
LOGS_ROOT = REPO_ROOT / "logs"
_SESSION_STARTED_AT = datetime.now().strftime("%Y-%m-%d-%H-%M-%S")

_VERBOSITY_LEVELS = ("MINIMAL", "INFORMATION", "DEBUG", "VERBOSE", "TRACE")
# None (DEBUG/VERBOSE/TRACE) = no severity floor, every log_event call passes.
_SEVERITY_FLOOR = {
    "MINIMAL": {"WARNING", "ERROR", "CRITICAL"},
    "INFORMATION": {"INFO", "WARNING", "ERROR", "CRITICAL"},
}

_session_file_lock = threading.Lock()
_session_dir_cache: Path | None = None
# Other components (currently just "frontend" — see routes.py#api_logs_ingest)
# ship their OWN session id (computed client-side, once per page load) rather
# than sharing the backend process's _SESSION_STARTED_AT — a browser tab's
# session has nothing to do with when THIS uvicorn process happened to boot,
# and two tabs open against the same backend must not interleave into one
# directory. Keyed by (component, session_id); unbounded but tiny (one entry
# per distinct browser tab session ever seen by this process, cleared on
# restart) — nowhere near worth a bounded-cache mechanism.
_component_session_dirs: dict[tuple[str, str], Path] = {}


def log_verbosity() -> str:
    raw = os.environ.get("LOG_VERBOSITY", "DEBUG").strip().upper()
    return raw if raw in _VERBOSITY_LEVELS else "DEBUG"


def trace_logging_enabled() -> bool:
    return log_verbosity() == "TRACE"


def _in_test_run() -> bool:
    # pytest sets this automatically for the duration of every test session —
    # a standard, dependency-free way to skip writing real log files to the
    # repo's logs/ directory on every one of the ~270 backend test runs,
    # without any test file needing to know this module exists.
    return "PYTEST_CURRENT_TEST" in os.environ


_SAFE_SESSION_ID_CHARS = frozenset(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_."
)


def _sanitize_session_id(session_id: str) -> str:
    # session_id can arrive over HTTP from a browser (see api_logs_ingest) —
    # never build a filesystem path out of it unsanitized. Restricted to a
    # safe charset rather than escaped, since this is a DIRECTORY NAME, not
    # displayed text — anything outside the safe set (path separators, "..",
    # null bytes, ...) is simply dropped rather than needing to be correctly
    # escaped for a context that doesn't really have an escaping mechanism.
    cleaned = "".join(ch for ch in str(session_id) if ch in _SAFE_SESSION_ID_CHARS)
    return cleaned[:120] or "unknown"


def _component_session_dir(component: str, session_id: str) -> Path:
    safe_component = _sanitize_session_id(component)
    safe_session_id = _sanitize_session_id(session_id)
    key = (safe_component, safe_session_id)
    cached = _component_session_dirs.get(key)
    if cached is not None:
        return cached
    directory = LOGS_ROOT / safe_component / f"session-{safe_session_id}"
    directory.mkdir(parents=True, exist_ok=True)
    _component_session_dirs[key] = directory
    return directory


def _backend_session_dir() -> Path:
    global _session_dir_cache
    if _session_dir_cache is None:
        _session_dir_cache = _component_session_dir("backend", _SESSION_STARTED_AT)
    return _session_dir_cache


def _append_to_session_file(directory: Path, category: str, line: str) -> None:
    with _session_file_lock:
        with (directory / f"{category}.log").open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")


def write_session_line(level: str, subsystem: str, line: str) -> None:
    """Persist an already-formatted event line to its session log files —
    called by log_event for every event; best-effort (a logging failure must
    never take down the request/mission it was describing)."""
    if _in_test_run():
        return
    floor = _SEVERITY_FLOOR.get(log_verbosity())
    if floor is not None and level.upper() not in floor:
        return
    try:
        directory = _backend_session_dir()
        _append_to_session_file(directory, subsystem, line)
        if subsystem != "debug":  # avoid writing the same line twice into debug.log
            _append_to_session_file(directory, "debug", line)
    except OSError:
        pass


def log_trace_event(subsystem: str, event: str, message: str, **context: Any) -> None:
    """High-frequency, TRACE-tier-only event — see this section's header
    comment. Checking trace_logging_enabled() first keeps this a cheap no-op
    (skips building the line/context at all) at every other verbosity, so
    it's safe to call from a hot loop (e.g. once per outgoing telemetry
    batch) without a separate feature flag at each call site."""
    if not trace_logging_enabled() or _in_test_run():
        return
    line = console_event_line("DEBUG", subsystem, event, message, **context)
    try:
        directory = _backend_session_dir()
        _append_to_session_file(directory, subsystem, line)
        if subsystem != "debug":
            _append_to_session_file(directory, "debug", line)
        if subsystem != "trace":
            _append_to_session_file(directory, "trace", line)
    except OSError:
        pass


def write_remote_session_line(component: str, session_id: str, level: str, category: str, line: str) -> None:
    """Same persistence path as write_session_line, for a REMOTE component
    that can't write its own files (a browser tab — see api_logs_ingest,
    Code/frontend/src/engine/sessionLogger.js) and ships already-formatted
    lines over HTTP instead. Still subject to the same LOG_VERBOSITY
    severity floor as backend-originated events, for one consistent
    verbosity knob across every component."""
    if _in_test_run():
        return
    floor = _SEVERITY_FLOOR.get(log_verbosity())
    if floor is not None and level.upper() not in floor:
        return
    try:
        directory = _component_session_dir(component, session_id)
        _append_to_session_file(directory, category, line)
        if category != "debug":
            _append_to_session_file(directory, "debug", line)
    except OSError:
        pass


class BackendConsoleFormatter(logging.Formatter):
    """Translate standard-library and Uvicorn records into the event contract."""

    def _record_context(self, record: logging.LogRecord) -> dict[str, Any]:
        context: dict[str, Any] = {"logger": record.name}
        if record.exc_info:
            context["exception"] = self.formatException(record.exc_info)
        if record.stack_info:
            context["stack_info"] = self.formatStack(record.stack_info)
        return context

    def format(self, record: logging.LogRecord) -> str:
        if record.name == "uvicorn.access" and len(record.args) == 5:
            client_address, method, path, http_version, status_code = record.args
            line = console_event_line(
                record.levelname,
                "http",
                "request.completed",
                "An HTTP request completed.",
                client_address=client_address,
                method=method,
                path=path,
                http_version=http_version,
                status_code=status_code,
            )
            return _console_line_for_stream(line, sys.stdout)
        line = console_event_line(
            record.levelname, "server", "runtime.message",
            record.getMessage(), **self._record_context(record),
        )
        return _console_line_for_stream(line, sys.stderr)


def configure_backend_console_logging() -> None:
    """Apply the backend event format to Uvicorn-owned console handlers."""
    formatter = BackendConsoleFormatter()
    for logger_name in _UVICORN_LOGGERS:
        for handler in logging.getLogger(logger_name).handlers:
            handler.setFormatter(formatter)
