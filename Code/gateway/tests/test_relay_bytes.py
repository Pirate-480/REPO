# test_relay_bytes.py — the core byte-relay contract, in both directions,
# against a REAL MAVLink v2 UDP peer (fake_vehicle.py), not a mocked
# transport. No frontend/browser involved — starlette's TestClient WS
# interface stands in for the browser side of the contract.
from __future__ import annotations

from fastapi.testclient import TestClient
from pymavlink.dialects.v20 import common as dialect

from tests.conftest import free_udp_port


def test_udp_vehicle_to_browser_byte_for_byte(make_gateway_app, make_fake_vehicle):
    gateway_port = free_udp_port()
    app = make_gateway_app([gateway_port])
    vehicle = make_fake_vehicle(gateway_port, sysid=7)

    with TestClient(app) as client:
        with client.websocket_connect("/") as ws:
            vehicle._send_heartbeat()
            received = ws.receive_bytes()
            assert received == vehicle.sent_log[-1]


def test_browser_to_udp_vehicle_byte_for_byte(make_gateway_app, make_fake_vehicle):
    gateway_port = free_udp_port()
    app = make_gateway_app([gateway_port])
    vehicle = make_fake_vehicle(gateway_port, sysid=3)

    with TestClient(app) as client:
        with client.websocket_connect("/") as ws:
            # Send one real heartbeat first so the gateway's udpin transport
            # learns the vehicle's peer address (see udp_transport.py) —
            # without this, an outbound write has nowhere to go yet.
            vehicle._send_heartbeat()
            ws.receive_bytes()

            # Build a genuine COMMAND_LONG frame exactly the way the
            # frontend's mavlinkCommandClient.js does (real MAVLink v2,
            # GCS-side sysid/compid), independent of any FakeVehicle
            # instance — this models a real browser->vehicle command.
            gcs_mav = dialect.MAVLink(file=None, srcSystem=254, srcComponent=190)
            command = gcs_mav.command_long_encode(
                target_system=3, target_component=1,
                command=dialect.MAV_CMD_COMPONENT_ARM_DISARM,
                confirmation=0, param1=1, param2=0, param3=0, param4=0, param5=0, param6=0, param7=0,
            )
            frame = command.pack(gcs_mav)

            ws.send_bytes(frame)
            # Poll the vehicle's raw socket until the relayed frame shows up
            # — this drives the fake vehicle's own recv loop directly rather
            # than running its full async run_forever().
            import time
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline and not vehicle.received_log:
                vehicle._process_incoming()
                time.sleep(0.01)
            assert vehicle.received_log, "gateway never relayed the outbound command to the vehicle"
            assert vehicle.received_log[-1] == frame


def test_multi_frame_concatenated_udp_datagram(make_gateway_app, make_fake_vehicle):
    """A real autopilot can (and often does) batch several MAVLink frames
    into one UDP datagram — confirm the gateway forwards the whole thing
    unsplit, and the concatenated bytes still decode as two independently
    valid frames."""
    gateway_port = free_udp_port()
    app = make_gateway_app([gateway_port])
    vehicle = make_fake_vehicle(gateway_port, sysid=9)

    heartbeat = vehicle._mav.heartbeat_encode(
        dialect.MAV_TYPE_QUADROTOR, dialect.MAV_AUTOPILOT_ARDUPILOTMEGA, 0, 0, dialect.MAV_STATE_ACTIVE,
    ).pack(vehicle._mav)
    position = vehicle._mav.global_position_int_encode(
        0, 409769000, 288146000, 100000, 100000, 0, 0, 0, 9000,
    ).pack(vehicle._mav)
    batch = heartbeat + position

    with TestClient(app) as client:
        with client.websocket_connect("/") as ws:
            vehicle._socket.sendto(batch, vehicle._gateway_addr)
            received = ws.receive_bytes()
            assert received == batch

            decode_mav = dialect.MAVLink(file=None)
            messages = decode_mav.parse_buffer(bytearray(received)) or []
            assert [m.get_type() for m in messages] == ["HEARTBEAT", "GLOBAL_POSITION_INT"]
