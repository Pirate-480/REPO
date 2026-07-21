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
    )
