# kinematik/tests/test_session_logging.py
# console_logging.py's session-based file logging (logs/backend/session-
# <started-at>/*.log) — see that module's own "Session file logging" header
# comment for the design. write_session_line/log_trace_event both no-op
# during a real pytest run (PYTEST_CURRENT_TEST, see _in_test_run) so the
# ~270 other backend tests never litter the repo's real logs/ directory —
# these tests monkeypatch that guard off and redirect LOGS_ROOT to a tmp_path
# to exercise the actual file-writing behavior in isolation.
import os

import console_logging


def _isolate(monkeypatch, tmp_path):
    monkeypatch.setattr(console_logging, "LOGS_ROOT", tmp_path)
    monkeypatch.setattr(console_logging, "_session_dir_cache", None)
    monkeypatch.setattr(console_logging, "_component_session_dirs", {})
    monkeypatch.setattr(console_logging, "_in_test_run", lambda: False)
    return tmp_path


def test_log_verbosity_defaults_to_debug_and_reads_the_env_var(monkeypatch):
    monkeypatch.delenv("LOG_VERBOSITY", raising=False)
    assert console_logging.log_verbosity() == "DEBUG"

    monkeypatch.setenv("LOG_VERBOSITY", "trace")
    assert console_logging.log_verbosity() == "TRACE"

    monkeypatch.setenv("LOG_VERBOSITY", "not-a-real-level")
    assert console_logging.log_verbosity() == "DEBUG"


def test_write_session_line_creates_a_per_subsystem_file_and_a_debug_superset(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    monkeypatch.setenv("LOG_VERBOSITY", "DEBUG")

    console_logging.log_event("INFO", "mission", "plan.received", "test", mission_id="m1")

    session_dirs = list((tmp_path / "backend").iterdir())
    assert len(session_dirs) == 1
    session_dir = session_dirs[0]
    assert session_dir.name.startswith("session-")

    mission_log = (session_dir / "mission.log").read_text(encoding="utf-8")
    debug_log = (session_dir / "debug.log").read_text(encoding="utf-8")
    assert "plan.received" in mission_log
    assert "plan.received" in debug_log
    assert not (session_dir / "http.log").exists()


def test_minimal_verbosity_drops_info_but_keeps_warning(monkeypatch, tmp_path):
    session_dir_parent = _isolate(monkeypatch, tmp_path)
    monkeypatch.setenv("LOG_VERBOSITY", "MINIMAL")

    console_logging.log_event("INFO", "mission", "plan.received", "dropped")
    console_logging.log_event("WARNING", "mission", "plan.rejected_by_validation", "kept")

    debug_log = next((session_dir_parent / "backend").iterdir()) / "debug.log"
    content = debug_log.read_text(encoding="utf-8")
    assert "plan.received" not in content
    assert "plan.rejected_by_validation" in content


def test_information_verbosity_keeps_info_and_above(monkeypatch, tmp_path):
    session_dir_parent = _isolate(monkeypatch, tmp_path)
    monkeypatch.setenv("LOG_VERBOSITY", "INFORMATION")

    console_logging.log_event("DEBUG", "mission", "debug.only", "dropped")
    console_logging.log_event("INFO", "mission", "plan.received", "kept")

    debug_log = next((session_dir_parent / "backend").iterdir()) / "debug.log"
    content = debug_log.read_text(encoding="utf-8")
    assert "debug.only" not in content
    assert "plan.received" in content


def test_log_trace_event_is_a_noop_unless_verbosity_is_exactly_trace(monkeypatch, tmp_path):
    session_dir_parent = _isolate(monkeypatch, tmp_path)
    monkeypatch.setenv("LOG_VERBOSITY", "DEBUG")

    console_logging.log_trace_event("telemetry", "websocket.batch_sent", "should not appear")
    assert not (session_dir_parent / "backend").exists()

    monkeypatch.setenv("LOG_VERBOSITY", "TRACE")
    console_logging.log_trace_event("telemetry", "websocket.batch_sent", "should appear", mission_id="m1")

    session_dir = next((session_dir_parent / "backend").iterdir())
    trace_log = (session_dir / "trace.log").read_text(encoding="utf-8")
    telemetry_log = (session_dir / "telemetry.log").read_text(encoding="utf-8")
    assert "websocket.batch_sent" in trace_log
    assert "websocket.batch_sent" in telemetry_log


def test_file_logging_is_skipped_during_a_real_pytest_run():
    # No monkeypatching here — confirms the actual guard that keeps every
    # OTHER backend test from writing to the repo's real logs/ directory.
    assert "PYTEST_CURRENT_TEST" in os.environ
    assert console_logging._in_test_run() is True
