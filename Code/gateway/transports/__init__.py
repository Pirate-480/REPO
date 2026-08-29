# transports/__init__.py — the Transport interface every backend implements
# identically, and its single dispatch point.
#
# "udp"/"tcp"/"serial" string literals appear NOWHERE else in this codebase
# outside create_transport()'s dispatch below — vehicle.py, hub.py,
# registry.py, and routes.py only ever talk to the Transport interface.
# That's what makes "point at real hardware later" a one-line config change
# (GATEWAY_VEHICLES) with zero code changes: swapping a fake/SITL UDP target
# for a real serial-connected autopilot never touches anything above this
# file.
from __future__ import annotations

import abc

from config import GatewayConfig, VehicleSpec


class TransportClosed(Exception):
    """Raised by read()/write() once the underlying connection is gone —
    the caller (vehicle.py's _reader_loop/_writer_loop) treats this as a
    signal to back off and reconnect, not a fatal error."""


class Transport(abc.ABC):
    @abc.abstractmethod
    async def connect(self) -> None:
        """Establishes the connection. Raises on failure — the caller
        retries with backoff, this method never retries internally."""

    @abc.abstractmethod
    async def read(self) -> bytes:
        """Awaits the next inbound chunk. Raises TransportClosed once the
        connection is gone."""

    @abc.abstractmethod
    async def write(self, data: bytes) -> None:
        """Sends bytes onward to the vehicle. Raises TransportClosed on
        failure."""

    @abc.abstractmethod
    async def close(self) -> None:
        """Releases the underlying connection/resources. Safe to call
        multiple times."""

    #: True for transports whose read() already returns frame-aligned
    #: chunks (UDP datagrams) — these skip StreamFrameScanner entirely and
    #: forward chunks unvalidated, since a real autopilot's own UDP
    #: datagrams are never split by the OS. False for byte-stream transports
    #: (TCP, serial) that need StreamFrameScanner's reassembly/CRC resync.
    is_datagram: bool = False


def create_transport(spec: VehicleSpec, config: GatewayConfig) -> Transport:
    """The ONLY place any transport "kind" string is dispatched on.

    `config` supplies the queue-size/read-chunk/timeout tunables that used to
    be bare module constants in each transport module — see GatewayConfig's
    own field comments for what each one means and where it came from."""
    if spec.kind == "udpin":
        from transports.udp_transport import UdpTransport
        return UdpTransport(
            spec.host_or_device, spec.port_or_baud, mode="listen",
            inbound_queue_max_size=config.inbound_queue_max_size,
        )
    if spec.kind == "udpout":
        from transports.udp_transport import UdpTransport
        return UdpTransport(
            spec.host_or_device, spec.port_or_baud, mode="connect",
            inbound_queue_max_size=config.inbound_queue_max_size,
        )
    if spec.kind == "tcp":
        from transports.tcp_transport import TcpTransport
        return TcpTransport(
            spec.host_or_device, spec.port_or_baud,
            read_chunk_size=config.read_chunk_size,
        )
    if spec.kind == "serial":
        from transports.serial_transport import SerialTransport
        return SerialTransport(
            spec.host_or_device, spec.port_or_baud,
            read_chunk_size=config.read_chunk_size,
            read_timeout_s=config.serial_read_timeout_s,
        )
    raise ValueError(f"Unknown vehicle connection kind: {spec.kind!r}")
