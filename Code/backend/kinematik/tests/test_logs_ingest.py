# kinematik/tests/test_logs_ingest.py
# POST /logs/ingest — frontend/browser log shipping (bkz. routes.py#
# api_logs_ingest, Code/frontend/src/engine/sessionLogger.js). A browser tab
# can't write files directly, so it batches events client-side and flushes
# them here; this persists them into logs/<component>/session-<id>/*.log via
# console_logging.py#write_remote_session_line — the SAME file tree the
# backend's own log_event calls write into (bkz. test_session_logging.py).
import console_logging
from fastapi.testclient import TestClient

from main import app


def _isolate(monkeypatch, tmp_path):
    monkeypatch.setattr(console_logging, "LOGS_ROOT", tmp_path)
    monkeypatch.setattr(console_logging, "_component_session_dirs", {})
    monkeypatch.setattr(console_logging, "_in_test_run", lambda: False)
    return tmp_path


def test_ingest_persists_entries_into_the_shipped_component_and_session(monkeypatch, tmp_path):
    logs_root = _isolate(monkeypatch, tmp_path)
    with TestClient(app) as client:
        response = client.post("/logs/ingest", json={
            "component": "frontend",
            "session_id": "2026-08-06T09-15-30",
            "entries": [
                {"level": "INFO", "category": "api", "event": "mission_dispatch.request",
                 "message": "frontend -> backend /plan request", "context": {"n": 3}},
            ],
        })
    assert response.status_code == 200
    assert response.json() == {"accepted": 1, "received": 1}

    session_dir = logs_root / "frontend" / "session-2026-08-06T09-15-30"
    api_log = (session_dir / "api.log").read_text(encoding="utf-8")
    debug_log = (session_dir / "debug.log").read_text(encoding="utf-8")
    assert "mission_dispatch.request" in api_log
    assert "| frontend | api | mission_dispatch.request |" in api_log
    assert "mission_dispatch.request" in debug_log


def test_ingest_skips_malformed_entries_without_failing_the_whole_batch(monkeypatch, tmp_path):
    logs_root = _isolate(monkeypatch, tmp_path)
    with TestClient(app) as client:
        response = client.post("/logs/ingest", json={
            "component": "frontend",
            "session_id": "s1",
            "entries": [
                {"level": "NOT_A_REAL_LEVEL", "category": "api", "event": "bad", "message": "x"},
                {"level": "INFO", "category": "api", "event": "good", "message": "ok"},
                "not-even-a-dict",
            ],
        })
    assert response.status_code == 200
    assert response.json()["accepted"] == 1
    assert response.json()["received"] == 3

    api_log = (logs_root / "frontend" / "session-s1" / "api.log").read_text(encoding="utf-8")
    assert "good" in api_log
    assert "bad" not in api_log


def test_ingest_rejects_a_non_list_entries_field():
    with TestClient(app) as client:
        response = client.post("/logs/ingest", json={"component": "frontend", "session_id": "s1", "entries": "nope"})
    assert response.status_code == 400


def test_ingest_caps_entries_per_request(monkeypatch, tmp_path):
    logs_root = _isolate(monkeypatch, tmp_path)
    import routes
    monkeypatch.setattr(routes, "_MAX_LOG_INGEST_ENTRIES", 3)
    entries = [{"level": "INFO", "category": "debug", "event": f"e{i}", "message": "x"} for i in range(10)]
    with TestClient(app) as client:
        response = client.post("/logs/ingest", json={"component": "frontend", "session_id": "s2", "entries": entries})
    assert response.status_code == 200
    assert response.json() == {"accepted": 3, "received": 10}

    debug_log = (logs_root / "frontend" / "session-s2" / "debug.log").read_text(encoding="utf-8")
    assert debug_log.count("\n") == 3
