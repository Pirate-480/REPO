# tests/conftest.py
# Code/gateway is not a real Python package (no top-level __init__.py,
# mirroring kinematik's own non-package style) — adds it to sys.path so
# pytest can find main.py/config.py/etc. as plain top-level modules.
from __future__ import annotations

import socket
import sys
from pathlib import Path

import pytest

GATEWAY_ROOT = Path(__file__).resolve().parent.parent
if str(GATEWAY_ROOT) not in sys.path:
    sys.path.insert(0, str(GATEWAY_ROOT))

from config import GatewayConfig, VehicleSpec  # noqa: E402
from fake_vehicle import FakeVehicle  # noqa: E402
from main import create_app  # noqa: E402


def free_udp_port() -> int:
    """Reserves an ephemeral local UDP port by binding then immediately
    closing — the same "find a free port" pattern used throughout this kind
    of test infrastructure. A small, accepted race (another process could
    grab it before the real bind) rather than a real flakiness source in
    practice."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
    probe.close()
    return port


@pytest.fixture
def make_gateway_app():
    """make_gateway_app(vehicle_ports) -> FastAPI app, one udpin vehicle per
    port, config injected directly (no real .env file/env vars needed)."""
    def _make(vehicle_ports: list[int]):
        specs = tuple(
            VehicleSpec(kind="udpin", host_or_device="127.0.0.1", port_or_baud=port, label=f"vehicle{i}")
            for i, port in enumerate(vehicle_ports)
        )
        config = GatewayConfig(ws_host="127.0.0.1", ws_port=0, vehicles=specs, log_level="INFO")
        return create_app(config=config)
    return _make


@pytest.fixture
def make_fake_vehicle():
    """make_fake_vehicle(gateway_port, sysid=1) -> FakeVehicle, bound to its
    own ephemeral local port and closed automatically at teardown."""
    created: list[FakeVehicle] = []

    def _make(gateway_port: int, sysid: int = 1, component_id: int = 1) -> FakeVehicle:
        vehicle = FakeVehicle(gateway_host="127.0.0.1", gateway_port=gateway_port, sysid=sysid, component_id=component_id)
        vehicle.bind("127.0.0.1", 0)
        created.append(vehicle)
        return vehicle

    yield _make
    for vehicle in created:
        vehicle.close()
