# fake_vehicle.py — a real MAVLink v2 peer, standing in for actual
# hardware/SITL so the gateway's relay can be verified end to end without
# needing ArduPilot/PX4 SITL (poor/awkward Windows support) or physical
# hardware. Dual-purpose: an importable `FakeVehicle` class for pytest, and
# a standalone CLI for a manual smoke test against the real gateway/frontend.
#
# Owns its own raw UDP socket rather than going through
# pymavlink.mavutil.mavlink_connection — this needs full control over both
# the exact bytes sent (test assertions compare them byte-for-byte against
# what the gateway relayed) and the exact bytes received, so a bare
# MAVLink(file=None, ...) encoder/decoder (pymavlink's own message
# pack()/parse_buffer(), no real socket attached) is used purely for
# building/reading genuine, spec-compliant frames.
from __future__ import annotations

import argparse
import asyncio
import socket
import time
from collections import deque

from pymavlink.dialects.v20 import common as dialect

DEFAULT_GATEWAY_HOST = "127.0.0.1"
DEFAULT_GATEWAY_PORT = 14550
FRAME_LOG_MAX = 1024


class FakeVehicle:
    def __init__(
        self,
        gateway_host: str = DEFAULT_GATEWAY_HOST,
        gateway_port: int = DEFAULT_GATEWAY_PORT,
        sysid: int = 1,
        component_id: int = 1,
        heartbeat_hz: float = 1.0,
        position_hz: float = 4.0,
        legacy_mission_request: bool = False,
    ) -> None:
        self.sysid = sysid
        self.component_id = component_id
        self.heartbeat_hz = heartbeat_hz
        self.position_hz = position_hz
        self.legacy_mission_request = legacy_mission_request

        self._gateway_addr = (gateway_host, gateway_port)
        self._socket = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self._socket.setblocking(False)
        self._mav = dialect.MAVLink(file=None, srcSystem=sysid, srcComponent=component_id)

        # Exact raw bytes, for byte-for-byte test assertions against what
        # the gateway relayed in either direction.
        self.sent_log: deque[bytes] = deque(maxlen=FRAME_LOG_MAX)
        self.received_log: deque[bytes] = deque(maxlen=FRAME_LOG_MAX)

        self._mission_count = 0
        self._mission_items: dict[int, object] = {}
        self._last_heartbeat_at = 0.0
        self._last_position_at = 0.0
        self._running = False

    # ── local port, for tests that need to bind an ephemeral one ──────────
    @property
    def local_port(self) -> int:
        return self._socket.getsockname()[1]

    def bind(self, host: str = "127.0.0.1", port: int = 0) -> None:
        self._socket.bind((host, port))

    # ── outbound ────────────────────────────────────────────────────────
    def _send(self, msg) -> bytes:
        packed = msg.pack(self._mav)
        self.sent_log.append(packed)
        self._socket.sendto(packed, self._gateway_addr)
        return packed

    def _send_heartbeat(self) -> None:
        self._send(self._mav.heartbeat_encode(
            dialect.MAV_TYPE_QUADROTOR, dialect.MAV_AUTOPILOT_ARDUPILOTMEGA, 0, 0, dialect.MAV_STATE_ACTIVE,
        ))

    def _send_sys_status(self) -> None:
        self._send(self._mav.sys_status_encode(0, 0, 0, 0, 0xFFFF, -1, 90, 0, 0, 0, 0, 0, 0))

    def _send_global_position_int(self) -> None:
        now_ms = int(time.time() * 1000) & 0xFFFFFFFF
        # Arbitrary but realistic fixed position — this test double doesn't
        # need to actually move for the gateway relay to be verified.
        self._send(self._mav.global_position_int_encode(now_ms, 409769000, 288146000, 100000, 100000, 0, 0, 0, 9000))

    def _send_attitude(self) -> None:
        now_ms = int(time.time() * 1000) & 0xFFFFFFFF
        self._send(self._mav.attitude_encode(now_ms, 0, 0, 0, 0, 0, 0))

    # ── inbound handling — models real firmware's target_system filter ──
    def _addressed_to_me(self, msg) -> bool:
        target = getattr(msg, "target_system", None)
        return target is None or target in (0, self.sysid)

    def _handle_command(self, msg) -> None:
        if not self._addressed_to_me(msg):
            return
        self._send(self._mav.command_ack_encode(msg.command, dialect.MAV_RESULT_ACCEPTED))

    def _handle_mission_count(self, msg) -> None:
        if not self._addressed_to_me(msg):
            return
        self._mission_count = msg.count
        self._mission_items = {}
        if self._mission_count == 0:
            self._send(self._mav.mission_ack_encode(msg.get_srcSystem(), msg.get_srcComponent(), dialect.MAV_MISSION_ACCEPTED))
            return
        self._request_mission_item(0, msg.get_srcSystem(), msg.get_srcComponent())

    def _request_mission_item(self, seq: int, target_system: int, target_component: int) -> None:
        if self.legacy_mission_request:
            self._send(self._mav.mission_request_encode(target_system, target_component, seq))
        else:
            self._send(self._mav.mission_request_int_encode(target_system, target_component, seq))

    def _handle_mission_item(self, msg) -> None:
        if not self._addressed_to_me(msg):
            return
        self._mission_items[msg.seq] = msg
        next_seq = msg.seq + 1
        if next_seq < self._mission_count:
            self._request_mission_item(next_seq, msg.get_srcSystem(), msg.get_srcComponent())
        else:
            self._send(self._mav.mission_ack_encode(msg.get_srcSystem(), msg.get_srcComponent(), dialect.MAV_MISSION_ACCEPTED))

    def _process_incoming(self) -> None:
        try:
            data, _addr = self._socket.recvfrom(65536)
        except (BlockingIOError, OSError):
            return
        if not data:
            return
        self.received_log.append(data)
        for msg in self._mav.parse_buffer(bytearray(data)) or []:
            name = msg.get_type()
            if name in ("COMMAND_LONG", "COMMAND_INT"):
                self._handle_command(msg)
            elif name == "MISSION_COUNT":
                self._handle_mission_count(msg)
            elif name in ("MISSION_ITEM_INT", "MISSION_ITEM"):
                self._handle_mission_item(msg)

    # ── run loop ────────────────────────────────────────────────────────
    async def run_forever(self, poll_interval_s: float = 0.02) -> None:
        self._running = True
        loop = asyncio.get_event_loop()
        while self._running:
            now = loop.time()
            if now - self._last_heartbeat_at >= 1.0 / self.heartbeat_hz:
                self._send_heartbeat()
                self._send_sys_status()
                self._last_heartbeat_at = now
            if now - self._last_position_at >= 1.0 / self.position_hz:
                self._send_global_position_int()
                self._send_attitude()
                self._last_position_at = now
            self._process_incoming()
            await asyncio.sleep(poll_interval_s)

    def stop(self) -> None:
        self._running = False

    def close(self) -> None:
        self._socket.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Fake MAVLink vehicle — a real UDP peer for testing the gateway.")
    parser.add_argument("--gateway-host", default=DEFAULT_GATEWAY_HOST)
    parser.add_argument("--gateway-port", type=int, default=DEFAULT_GATEWAY_PORT)
    parser.add_argument("--sysid", type=int, default=1)
    parser.add_argument("--component-id", type=int, default=1)
    parser.add_argument("--heartbeat-hz", type=float, default=1.0)
    parser.add_argument("--position-hz", type=float, default=4.0)
    parser.add_argument("--legacy-mission-request", action="store_true")
    args = parser.parse_args()

    vehicle = FakeVehicle(
        gateway_host=args.gateway_host, gateway_port=args.gateway_port,
        sysid=args.sysid, component_id=args.component_id,
        heartbeat_hz=args.heartbeat_hz, position_hz=args.position_hz,
        legacy_mission_request=args.legacy_mission_request,
    )
    print(f"Fake vehicle sysid={vehicle.sysid} sending to {args.gateway_host}:{args.gateway_port} — Ctrl+C to stop.")
    try:
        asyncio.run(vehicle.run_forever())
    except KeyboardInterrupt:
        pass
    finally:
        vehicle.close()
        print(f"Stopped. Sent {len(vehicle.sent_log)} frames, received {len(vehicle.received_log)} datagrams.")


if __name__ == "__main__":
    main()
