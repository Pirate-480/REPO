# registry.py — outbound (browser -> vehicle) routing policy.
#
# Fan-out, unconditionally, with zero payload parsing: a MAVLink frame's
# HEADER sysid is always the sender's own id (the GCS, e.g.
# VITE_GCS_SYSTEM_ID=254) — never the intended target — so it cannot be used
# to route a command to "the right" vehicle. The actual per-vehicle target
# lives in the PAYLOAD's target_system field, at a message-specific wire
# offset; extracting that safely would require full per-message field
# decoding, exactly the MAVLink awareness this gateway's byte-relay design
# avoids.
#
# Fan-out instead reproduces correct multi-vehicle behavior for free: real
# MAVLink-compliant autopilot firmware already checks target_system itself
# and ignores any command not addressed to it (target_system == 0 also means
# "broadcast, accept regardless") — exactly how a real shared-radio
# multi-vehicle MAVLink network already behaves. See tests/
# test_multi_vehicle_routing.py, which verifies this against two real fake
# vehicles: both receive every outbound frame, only the addressed one ACKs.
from __future__ import annotations

from gateway_logging import log_trace_event
from vehicle import VehicleConnection


class VehicleRegistry:
    def __init__(self, vehicles: list[VehicleConnection]) -> None:
        self.vehicles = vehicles

    def route_outbound(self, data: bytes) -> None:
        # TRACE-tier only (see gateway_logging.py) — this runs at full
        # browser->vehicle command rate, same reasoning as hub.py's own
        # per-frame relay logging; every other verbosity leaves this a
        # cheap no-op.
        log_trace_event(
            "registry", "outbound.fanned_out", "Fanned an outbound frame out to every configured vehicle.",
            bytes=len(data), vehicle_count=len(self.vehicles),
            vehicles=[v.spec.label for v in self.vehicles],
        )
        for vehicle in self.vehicles:
            vehicle.enqueue_outbound(data)
