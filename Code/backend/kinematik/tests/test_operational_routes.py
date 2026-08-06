from concurrent.futures import CancelledError
from contextlib import suppress
from pathlib import Path
import time
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from operational_hub import OperationalHub
import operational_routes
from operational_routes import router
from operational_store import OperationalStore


def _app(tmp_path: Path) -> FastAPI:
    app = FastAPI()
    app.include_router(router)
    app.state.operational_store = OperationalStore(tmp_path / "operational.db")
    app.state.operational_hub = OperationalHub()
    return app


def test_websocket_snapshot_event_and_reconnect_replay(tmp_path):
    app = _app(tmp_path)
    with TestClient(app) as client:
        # Starlette's in-memory WebSocket session cancels its app future when
        # an endpoint returns promptly after receiving websocket.disconnect.
        with suppress(CancelledError):
            with client.websocket_connect("/ws/operational?workspace=test") as websocket:
                initial = websocket.receive_json()
                assert initial["kind"] == "snapshot"
                assert initial["revision"] == 0

                response = client.post("/operational/mutations", json={
                    "workspace_id": "test",
                    "command_id": str(uuid4()),
                    "client_id": "client-a",
                    "expected_revision": 0,
                    "type": "missions.replace",
                    "payload": {"missions": [{"id": "m1"}]},
                })
                assert response.status_code == 200
                event = websocket.receive_json()
                assert event["revision"] == 1
                assert event["state"] == [{"id": "m1"}]

        with suppress(CancelledError):
            with client.websocket_connect("/ws/operational?workspace=test&since=0") as websocket:
                replay = websocket.receive_json()
                assert replay["kind"] == "replay"
                assert replay["events"][0]["revision"] == 1

    app.state.operational_store.close()


def test_idle_websocket_disconnect_releases_subscription_immediately(tmp_path):
    app = _app(tmp_path)
    with TestClient(app) as client:
        with suppress(CancelledError):
            with client.websocket_connect("/ws/operational?workspace=test") as websocket:
                websocket.receive_json()
                assert app.state.operational_hub.health()["subscribers"] == 1
        deadline = time.monotonic() + 1
        while app.state.operational_hub.health()["subscribers"] and time.monotonic() < deadline:
            time.sleep(0.01)
        assert app.state.operational_hub.health()["subscribers"] == 0
    app.state.operational_store.close()


def test_http_conflict_and_health_expose_current_state(tmp_path):
    app = _app(tmp_path)
    command = {
        "workspace_id": "test",
        "client_id": "client-a",
        "type": "simulation.replace",
        "payload": {"simulation": {"scale": 1}},
    }
    with TestClient(app) as client:
        accepted = client.post("/operational/mutations", json={
            **command,
            "command_id": str(uuid4()),
            "expected_revision": 0,
        })
        conflict = client.post("/operational/mutations", json={
            **command,
            "command_id": str(uuid4()),
            "expected_revision": 0,
        })
        health = client.get("/operational/health")

    app.state.operational_store.close()
    assert accepted.status_code == 200
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["currentRevision"] == 1
    assert health.json()["store"]["retained_events"] == 1


def test_workspace_replace_is_accepted_by_the_api_contract(tmp_path):
    app = _app(tmp_path)
    fleet = {
        "version": 3,
        "entities": [{"id": "gcs-1", "type": "gcs"}],
        "history": [],
        "safetyRules": {},
    }
    drawings = [{
        "id": "zone-1",
        "type": "zone",
        "coordinates": [[41.0, 29.0], [41.1, 29.0], [41.0, 29.1]],
        "properties": {"zoneKind": "GROUND_START", "groundZoneId": "zone-1"},
    }]
    with TestClient(app) as client:
        response = client.post("/operational/mutations", json={
            "workspace_id": "test",
            "command_id": str(uuid4()),
            "client_id": "client-a",
            "expected_revision": 0,
            "type": "workspace.replace",
            "payload": {"fleet": fleet, "drawings": drawings},
        })
        snapshot = client.get("/operational/snapshot?workspace_id=test")
    app.state.operational_store.close()

    assert response.status_code == 200
    assert response.json()["domain"] == "workspace"
    assert snapshot.json()["state"]["fleet"] == fleet
    assert snapshot.json()["state"]["drawings"] == drawings


def test_invalid_workspace_and_mutation_contract_are_rejected(tmp_path):
    app = _app(tmp_path)
    with TestClient(app) as client:
        bad_workspace = client.get("/operational/snapshot?workspace_id=bad%20workspace")
        bad_mutation = client.post("/operational/mutations", json={
            "workspace_id": "test",
            "command_id": str(uuid4()),
            "client_id": "client-a",
            "expected_revision": 0,
            "type": "aircraft.replace",
            "payload": {"aircraft": "not-an-array"},
        })
    app.state.operational_store.close()

    assert bad_workspace.status_code == 400
    assert bad_mutation.status_code == 400


def test_configured_api_token_protects_snapshot_and_mutations(tmp_path, monkeypatch):
    app = _app(tmp_path)
    monkeypatch.setattr(operational_routes, "OPERATIONAL_API_TOKEN", "secret")
    with TestClient(app) as client:
        unauthorized = client.get("/operational/snapshot")
        authorized = client.get(
            "/operational/snapshot",
            headers={"Authorization": "Bearer secret"},
        )
    app.state.operational_store.close()

    assert unauthorized.status_code == 401
    assert authorized.status_code == 200
