# tests/test_gateway_session_logging.py
# gateway_logging.py's session-based file logging (logs/gateway/session-
# <started-at>/*.log) — mirrors kinematik/tests/test_session_logging.py
# field-for-field, since gateway_logging.py mirrors console_logging.py's
# design. write_session_line/log_trace_event both no-op during a real
# pytest run (PYTEST_CURRENT_TEST, see _in_test_run) so the rest of this
# test suite never litters the repo's real logs/ directory — these tests
# monkeypatch that guard off and redirect LOGS_ROOT to a tmp_path to
# exercise the actual file-writing behavior in isolation.
from __future__ import annotations

import os

import gateway_logging
from fastapi.testclient import TestClient

from tests.conftest import free_udp_port


def _isolate(monkeypatch, tmp_path):
    monkeypatch.setattr(gateway_logging, "LOGS_ROOT", tmp_path)
    monkeypatch.setattr(gateway_logging, "_session_dir_cache", None)
    monkeypatch.setattr(gateway_logging, "_in_test_run", lambda: False)
    return tmp_path


def test_log_verbosity_defaults_to_debug_and_reads_the_env_var(monkeypatch):
    monkeypatch.delenv("LOG_VERBOSITY", raising=False)
    assert gateway_logging.log_verbosity() == "DEBUG"

    monkeypatch.setenv("LOG_VERBOSITY", "trace")
    assert gateway_logging.log_verbosity() == "TRACE"

    monkeypatch.setenv("LOG_VERBOSITY", "not-a-real-level")
    assert gateway_logging.log_verbosity() == "DEBUG"


def test_write_session_line_creates_a_per_subsystem_file_and_a_debug_superset(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    monkeypatch.setenv("LOG_VERBOSITY", "DEBUG")

    gateway_logging.log_event("INFO", "vehicle", "status.connected", "test", vehicle="v0")

    session_dirs = list((tmp_path / "gateway").iterdir())
    assert len(session_dirs) == 1
    session_dir = session_dirs[0]
    assert session_dir.name.startswith("session-")

    vehicle_log = (session_dir / "vehicle.log").read_text(encoding="utf-8")
    debug_log = (session_dir / "debug.log").read_text(encoding="utf-8")
    assert "status.connected" in vehicle_log
    assert "| gateway | vehicle | status.connected |" in vehicle_log
    assert "status.connected" in debug_log
    assert not (session_dir / "http.log").exists()


def test_minimal_verbosity_drops_info_but_keeps_warning(monkeypatch, tmp_path):
    session_dir_parent = _isolate(monkeypatch, tmp_path)
    monkeypatch.setenv("LOG_VERBOSITY", "MINIMAL")

    gateway_logging.log_event("INFO", "vehicle", "status.connected", "dropped")
    gateway_logging.log_event("WARNING", "vehicle", "write.failed", "kept")

    debug_log = next((session_dir_parent / "gateway").iterdir()) / "debug.log"
    content = debug_log.read_text(encoding="utf-8")
    assert "status.connected" not in content
    assert "write.failed" in content


def test_information_verbosity_keeps_info_and_above(monkeypatch, tmp_path):
    session_dir_parent = _isolate(monkeypatch, tmp_path)
    monkeypatch.setenv("LOG_VERBOSITY", "INFORMATION")

    gateway_logging.log_event("DEBUG", "vehicle", "debug.only", "dropped")
    gateway_logging.log_event("INFO", "vehicle", "status.connected", "kept")

    debug_log = next((session_dir_parent / "gateway").iterdir()) / "debug.log"
    content = debug_log.read_text(encoding="utf-8")
    assert "debug.only" not in content
    assert "status.connected" in content


def test_log_trace_event_is_a_noop_unless_verbosity_is_exactly_trace(monkeypatch, tmp_path):
    session_dir_parent = _isolate(monkeypatch, tmp_path)
    monkeypatch.setenv("LOG_VERBOSITY", "DEBUG")

    gateway_logging.log_trace_event("websocket", "frame.vehicle_to_browser", "should not appear")
    assert not (session_dir_parent / "gateway").exists()

    monkeypatch.setenv("LOG_VERBOSITY", "TRACE")
    gateway_logging.log_trace_event("websocket", "frame.vehicle_to_browser", "should appear", bytes=64)

    session_dir = next((session_dir_parent / "gateway").iterdir())
    trace_log = (session_dir / "trace.log").read_text(encoding="utf-8")
    ws_log = (session_dir / "websocket.log").read_text(encoding="utf-8")
    assert "frame.vehicle_to_browser" in trace_log
    assert "frame.vehicle_to_browser" in ws_log


def test_file_logging_is_skipped_during_a_real_pytest_run():
    # No monkeypatching here — confirms the actual guard that keeps every
    # OTHER gateway test from writing to the repo's real logs/ directory.
    assert "PYTEST_CURRENT_TEST" in os.environ
    assert gateway_logging._in_test_run() is True


def test_health_endpoint_logs_http_traffic(monkeypatch, tmp_path, make_gateway_app):
    _isolate(monkeypatch, tmp_path)
    monkeypatch.setenv("LOG_VERBOSITY", "DEBUG")
    app = make_gateway_app([free_udp_port()])

    with TestClient(app) as client:
        response = client.get("/health")
    assert response.status_code == 200

    session_dir = next((tmp_path / "gateway").iterdir())
    http_log = (session_dir / "http.log").read_text(encoding="utf-8")
    assert "request.traffic" in http_log
    assert 'method="GET" path="/health" status_code=200' in http_log


def test_websocket_connect_and_disconnect_are_logged(monkeypatch, tmp_path, make_gateway_app, make_fake_vehicle):
    _isolate(monkeypatch, tmp_path)
    monkeypatch.setenv("LOG_VERBOSITY", "DEBUG")
    gateway_port = free_udp_port()
    app = make_gateway_app([gateway_port])
    make_fake_vehicle(gateway_port, sysid=1)

    with TestClient(app) as client:
        with client.websocket_connect("/"):
            pass

    session_dir = next((tmp_path / "gateway").iterdir())
    ws_log = (session_dir / "websocket.log").read_text(encoding="utf-8")
    assert "browser.connected" in ws_log
    assert "browser.disconnected" in ws_log
