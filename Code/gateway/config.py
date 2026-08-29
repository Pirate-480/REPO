# config.py — gateway configuration.
#
# Read into one explicit GatewayConfig object rather than at module-import
# time (kinematik/main.py's own comments flag module-import-time env reads
# as an ordering hazard) — this makes the app trivially testable via
# create_app(config=...) with no real .env file or environment mutation
# needed (see main.py, tests/conftest.py).
from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Mapping

VALID_KINDS = ("udpin", "udpout", "tcp", "serial")


@dataclass(frozen=True)
class VehicleSpec:
    kind: str            # "udpin" | "udpout" | "tcp" | "serial"
    host_or_device: str  # IP/hostname, or serial device path (e.g. "COM5")
    port_or_baud: int    # UDP/TCP port, or serial baud rate
    label: str            # human label for logs — from an optional "@name" suffix, else "kind:addr"


@dataclass(frozen=True)
class GatewayConfig:
    ws_host: str
    ws_port: int
    vehicles: tuple[VehicleSpec, ...]
    log_level: str

    # ── transport/queue/backoff tuning (Tier-1 config-centralization pass) ──
    # Each default below is byte-for-byte the value that used to be a bare
    # module constant in its own file — see that file's own comment for WHY
    # the value is what it is; this is just where it's now read from.
    inbound_queue_max_size: int = 1024           # transports/udp_transport.py — per-vehicle inbound datagram queue depth
    hub_queue_max_size: int = 1024                # hub.py — per-browser-subscriber outbound queue depth
    vehicle_outbound_queue_max_size: int = 64      # vehicle.py — per-vehicle browser->vehicle command queue depth
    reconnect_initial_backoff_s: float = 0.5       # vehicle.py — initial reconnect delay, doubles up to reconnect_max_backoff_s
    reconnect_max_backoff_s: float = 10.0          # vehicle.py — ceiling on exponential reconnect backoff
    frame_max_buffer_bytes: int = 8192             # frame_scan.py — StreamFrameScanner reassembly buffer ceiling (TCP/serial)
    serial_read_timeout_s: float = 1.0             # transports/serial_transport.py — pyserial per-call read() timeout
    # Shared by both serial and TCP transports: both are "max bytes requested
    # per read() syscall" and both currently default to the same value (4096)
    # — one tunable, not two, per the inventory's own note.
    read_chunk_size: int = 4096                    # transports/serial_transport.py + transports/tcp_transport.py
    # gateway_resource_monitor.py — periodic CPU/RAM/thread usage logging,
    # same pattern/env-naming as Code/backend's RESOURCE_LOG_ENABLED/
    # RESOURCE_LOG_INTERVAL_SECONDS (see that file's own header comment).
    resource_log_enabled: bool = True
    resource_log_interval_s: float = 30.0


def parse_vehicle_spec(raw: str) -> VehicleSpec:
    """Parses one "kind:host_or_device:port_or_baud" or
    "kind:host_or_device:port_or_baud@label" entry from GATEWAY_VEHICLES.
    Examples: "udpin:127.0.0.1:14550", "serial:COM5:57600@rover1"."""
    entry, _, label = raw.strip().partition("@")
    parts = entry.split(":")
    if len(parts) != 3:
        raise ValueError(
            f"Invalid vehicle connection string {raw!r} — expected "
            f"'kind:host_or_device:port_or_baud' (kind one of {VALID_KINDS})."
        )
    kind, host_or_device, port_or_baud_raw = (part.strip() for part in parts)
    if kind not in VALID_KINDS:
        raise ValueError(f"Unknown vehicle connection kind {kind!r} in {raw!r} — expected one of {VALID_KINDS}.")
    try:
        port_or_baud = int(port_or_baud_raw)
    except ValueError as exc:
        raise ValueError(f"Invalid port/baud {port_or_baud_raw!r} in vehicle connection string {raw!r}.") from exc
    return VehicleSpec(
        kind=kind,
        host_or_device=host_or_device,
        port_or_baud=port_or_baud,
        label=label.strip() or f"{kind}:{host_or_device}:{port_or_baud}",
    )


def _parse_vehicles(raw: str) -> tuple[VehicleSpec, ...]:
    entries = [entry for entry in raw.split(",") if entry.strip()]
    return tuple(parse_vehicle_spec(entry) for entry in entries)


def load_gateway_config(env: Mapping[str, str] = os.environ) -> GatewayConfig:
    return GatewayConfig(
        ws_host=env.get("GATEWAY_WS_HOST", "127.0.0.1"),
        ws_port=int(env.get("GATEWAY_WS_PORT", "8765")),
        vehicles=_parse_vehicles(env.get("GATEWAY_VEHICLES", "udpin:127.0.0.1:14550")),
        log_level=env.get("GATEWAY_LOG_LEVEL", "INFO"),
        inbound_queue_max_size=int(env.get("GATEWAY_INBOUND_QUEUE_MAX_SIZE", "1024")),
        hub_queue_max_size=int(env.get("GATEWAY_HUB_QUEUE_MAX_SIZE", "1024")),
        vehicle_outbound_queue_max_size=int(env.get("GATEWAY_VEHICLE_OUTBOUND_QUEUE_MAX_SIZE", "64")),
        reconnect_initial_backoff_s=float(env.get("GATEWAY_RECONNECT_INITIAL_BACKOFF_S", "0.5")),
        reconnect_max_backoff_s=float(env.get("GATEWAY_RECONNECT_MAX_BACKOFF_S", "10.0")),
        frame_max_buffer_bytes=int(env.get("GATEWAY_FRAME_MAX_BUFFER_BYTES", "8192")),
        serial_read_timeout_s=float(env.get("GATEWAY_SERIAL_READ_TIMEOUT_S", "1.0")),
        read_chunk_size=int(env.get("GATEWAY_READ_CHUNK_SIZE", "4096")),
        resource_log_enabled=env.get("RESOURCE_LOG_ENABLED", "true").strip().lower() not in ("0", "false", "no"),
        resource_log_interval_s=float(env.get("RESOURCE_LOG_INTERVAL_SECONDS", "30.0")),
    )
