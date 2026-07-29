from __future__ import annotations

import json
import logging
import re
import sys

import pytest

from console_logging import (
    BackendConsoleFormatter,
    colorize_console_line,
    console_event_line,
    log_event,
)


def test_console_event_line_has_standard_fields_and_structured_context() -> None:
    line = console_event_line(
        "warning",
        "routing",
        "database.fallback",
        "The preferred routing database is unavailable.",
        database_path="C:/routing/global.db",
        retry_count=2,
    )

    assert re.match(
        r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"
        r" \| WARNING  \| backend \| routing \| database\.fallback \| ",
        line,
    )
    assert "The preferred routing database is unavailable." in line
    assert 'database_path="C:/routing/global.db"' in line
    assert "retry_count=2" in line
    assert "pid=" in line
    assert 'thread="MainThread"' in line
    assert "\n" not in line


def test_exception_context_is_serialized_without_breaking_the_log_line() -> None:
    line = console_event_line(
        "error",
        "database",
        "connection.failed",
        "The database connection failed.",
        error=RuntimeError("connection refused"),
    )

    error_json = re.search(r"error=(\{.*\})$", line)
    assert error_json is not None
    assert json.loads(error_json.group(1)) == {
        "type": "RuntimeError",
        "message": "connection refused",
    }


def test_multiline_messages_are_escaped_to_preserve_one_event_per_line() -> None:
    line = console_event_line(
        "error",
        "runtime",
        "message.multiline",
        "First line\nSecond line",
    )

    assert "First line\\nSecond line" in line
    assert "\n" not in line


def test_log_event_writes_one_flushed_line(capsys: pytest.CaptureFixture[str]) -> None:
    log_event(
        "info",
        "startup",
        "ready",
        "The backend is ready.",
        port=8000,
    )

    captured = capsys.readouterr()
    assert captured.err == ""
    assert captured.out.count("\n") == 1
    assert " | INFO     | backend | startup | ready | The backend is ready." in captured.out
    assert "port=8000" in captured.out
    assert "\x1b[" not in captured.out


@pytest.mark.parametrize(
    ("level", "expected_ansi"),
    [
        ("DEBUG", "\x1b[2;36m"),
        ("INFO", "\x1b[1;32m"),
        ("WARNING", "\x1b[1;33m"),
        ("ERROR", "\x1b[1;31m"),
        ("CRITICAL", "\x1b[1;97;41m"),
    ],
)
def test_colorized_event_assigns_a_distinct_style_to_each_level(
    level: str,
    expected_ansi: str,
) -> None:
    plain_line = console_event_line(
        level,
        "routing",
        "database.selected",
        "A routing database was selected.",
        region_id="turkey-01",
    )

    colored_line = colorize_console_line(plain_line)

    assert expected_ansi in colored_line
    assert "\x1b[1;94mbackend\x1b[0m" in colored_line
    assert "\x1b[1;36mrouting\x1b[0m" in colored_line
    assert "\x1b[1;35mdatabase.selected\x1b[0m" in colored_line
    assert re.sub(r"\x1b\[[0-9;]*m", "", colored_line) == plain_line


def test_unsupported_level_is_rejected() -> None:
    with pytest.raises(ValueError, match="Unsupported console log level"):
        console_event_line(
            "notice",
            "startup",
            "invalid",
            "This level is not supported.",
        )


def test_uvicorn_access_record_becomes_a_structured_http_event() -> None:
    record = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1:50000", "GET", "/health", "1.1", 200),
        None,
    )

    line = BackendConsoleFormatter().format(record)

    assert " | backend | http | request.completed | " in line
    assert "An HTTP request completed." in line
    assert 'client_address="127.0.0.1:50000"' in line
    assert 'method="GET"' in line
    assert 'path="/health"' in line
    assert 'http_version="1.1"' in line
    assert "status_code=200" in line


def test_uvicorn_lifecycle_record_becomes_a_structured_server_event() -> None:
    record = logging.LogRecord(
        "uvicorn.error",
        logging.INFO,
        __file__,
        1,
        "Application startup complete.",
        (),
        None,
    )

    line = BackendConsoleFormatter().format(record)

    assert " | backend | server | runtime.message | " in line
    assert "Application startup complete." in line
    assert 'logger="uvicorn.error"' in line


def test_uvicorn_exception_record_preserves_the_traceback_on_one_line() -> None:
    try:
        raise RuntimeError("worker initialization failed")
    except RuntimeError:
        exception_info = sys.exc_info()

    record = logging.LogRecord(
        "uvicorn.error",
        logging.ERROR,
        __file__,
        1,
        "Application startup failed.",
        (),
        exception_info,
    )

    line = BackendConsoleFormatter().format(record)

    assert "Application startup failed." in line
    assert "RuntimeError: worker initialization failed" in line
    assert "\\n" in line
    assert "\n" not in line
