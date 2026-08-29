# test_reconnect_teardown.py — vehicle reader tasks run independently of
# browser connections (vehicle.py's own design goal), and multiple
# simultaneous browser clients are supported defensively.
from __future__ import annotations

import time

from fastapi.testclient import TestClient

from tests.conftest import free_udp_port


def test_browser_disconnect_does_not_kill_vehicle_reader(make_gateway_app, make_fake_vehicle):
    gateway_port = free_udp_port()
    app = make_gateway_app([gateway_port])
    vehicle = make_fake_vehicle(gateway_port, sysid=5)

    with TestClient(app) as client:
        with client.websocket_connect("/") as first_ws:
            vehicle._send_heartbeat()
            first_ws.receive_bytes()
        # first_ws is now closed — the vehicle reader task must still be
        # running (it never depended on a subscriber existing).

        with client.websocket_connect("/") as second_ws:
            vehicle._send_heartbeat()
            received = second_ws.receive_bytes()
            assert received == vehicle.sent_log[-1]


def test_multiple_simultaneous_browser_clients(make_gateway_app, make_fake_vehicle):
    gateway_port = free_udp_port()
    app = make_gateway_app([gateway_port])
    vehicle = make_fake_vehicle(gateway_port, sysid=6)

    with TestClient(app) as client:
        with client.websocket_connect("/") as ws_one, client.websocket_connect("/") as ws_two:
            vehicle._send_heartbeat()
            data_one = ws_one.receive_bytes()
            data_two = ws_two.receive_bytes()
            assert data_one == data_two == vehicle.sent_log[-1]


def test_app_shutdown_cancels_vehicle_tasks_cleanly(make_gateway_app, make_fake_vehicle):
    gateway_port = free_udp_port()
    app = make_gateway_app([gateway_port])
    make_fake_vehicle(gateway_port, sysid=8)

    # Entering and exiting the TestClient context runs the app's startup
    # and shutdown events — a clean exit (no hang, no unhandled exception)
    # is the assertion here.
    with TestClient(app) as client:
        health = client.get("/health").json()
        assert health["vehicles"][0]["label"] == "vehicle0"
    time.sleep(0.05)  # let shutdown's task cancellation fully settle
