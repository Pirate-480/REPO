# test_multi_vehicle_routing.py — validates the fan-out design decision
# (registry.py's header comment) end to end against two real fake vehicles,
# not just in theory: a command addressed to one sysid reaches BOTH
# vehicles (fan-out, zero payload parsing), but only the addressed one
# ACKs (modeling real firmware's own target_system filter).
from __future__ import annotations

import time

from fastapi.testclient import TestClient
from pymavlink.dialects.v20 import common as dialect

from tests.conftest import free_udp_port


def test_fan_out_default_and_firmware_filters_correctly(make_gateway_app, make_fake_vehicle):
    port_a, port_b = free_udp_port(), free_udp_port()
    app = make_gateway_app([port_a, port_b])
    vehicle_a = make_fake_vehicle(port_a, sysid=1)
    vehicle_b = make_fake_vehicle(port_b, sysid=2)

    with TestClient(app) as client:
        with client.websocket_connect("/") as ws:
            # Both vehicles learn their peer (the gateway) via one heartbeat each.
            vehicle_a._send_heartbeat()
            ws.receive_bytes()
            vehicle_b._send_heartbeat()
            ws.receive_bytes()

            gcs_mav = dialect.MAVLink(file=None, srcSystem=254, srcComponent=190)
            command = gcs_mav.command_long_encode(
                target_system=2, target_component=1,
                command=dialect.MAV_CMD_COMPONENT_ARM_DISARM,
                confirmation=0, param1=1, param2=0, param3=0, param4=0, param5=0, param6=0, param7=0,
            )
            frame = command.pack(gcs_mav)
            ws.send_bytes(frame)

            deadline = time.monotonic() + 5
            while time.monotonic() < deadline and not (vehicle_a.received_log and vehicle_b.received_log):
                vehicle_a._process_incoming()
                vehicle_b._process_incoming()
                time.sleep(0.01)

            # Fan-out: BOTH vehicles received the raw command, unparsed.
            assert vehicle_a.received_log[-1] == frame
            assert vehicle_b.received_log[-1] == frame

            # Firmware-side filter: only sysid 2 (the addressed one) ACKs.
            ack_frame = ws.receive_bytes()
            decode_mav = dialect.MAVLink(file=None)
            messages = decode_mav.parse_buffer(bytearray(ack_frame)) or []
            acks = [m for m in messages if m.get_type() == "COMMAND_ACK"]
            assert len(acks) == 1
            assert acks[0].get_srcSystem() == 2


def test_inbound_tagging_distinguishes_two_vehicles(make_gateway_app, make_fake_vehicle):
    port_a, port_b = free_udp_port(), free_udp_port()
    app = make_gateway_app([port_a, port_b])
    vehicle_a = make_fake_vehicle(port_a, sysid=1)
    vehicle_b = make_fake_vehicle(port_b, sysid=2)

    with TestClient(app) as client:
        with client.websocket_connect("/") as ws:
            vehicle_a._send_heartbeat()
            vehicle_b._send_heartbeat()

            decode_mav = dialect.MAVLink(file=None)
            seen_sysids: set[int] = set()
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline and len(seen_sysids) < 2:
                data = ws.receive_bytes()
                for message in decode_mav.parse_buffer(bytearray(data)) or []:
                    seen_sysids.add(message.get_srcSystem())

            assert seen_sysids == {1, 2}
