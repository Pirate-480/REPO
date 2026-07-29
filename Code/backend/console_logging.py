"""Consistent one-line console events for backend processes and workers."""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
from datetime import datetime, timezone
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
    **context: Any,
) -> str:
    normalized_level = _LEVEL_ALIASES.get(level.upper(), level.upper())
    if normalized_level not in _LEVELS:
        raise ValueError(f"Unsupported console log level: {level!r}")
    return (
        f"{_utc_timestamp()} | {normalized_level:<8} | backend | "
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
    emit_console_line(
        console_event_line(level, subsystem, event, message, **context)
    )


def emit_console_line(line: str) -> None:
    """Write an already formatted event line immediately."""
    print(_console_line_for_stream(line, sys.stdout), flush=True)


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
