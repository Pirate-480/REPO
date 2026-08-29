# transports/udp_transport.py — UDP vehicle transport.
#
# UDP datagrams are already frame-aligned by the OS (a real autopilot never
# has one MAVLink frame split across two datagrams, and the kernel never
# merges/splits UDP datagrams) — so this transport forwards each received
# datagram as one whole chunk, unvalidated. is_datagram=True tells
# vehicle.py to skip StreamFrameScanner entirely for this transport.
from __future__ import annotations

import asyncio

from transports import Transport, TransportClosed

INBOUND_QUEUE_MAX_SIZE = 1024


class _DatagramProtocol(asyncio.DatagramProtocol):
    def __init__(self, on_datagram, on_error) -> None:
        self._on_datagram = on_datagram
        self._on_error = on_error

    def datagram_received(self, data: bytes, addr) -> None:
        self._on_datagram(data, addr)

    def error_received(self, exc: Exception) -> None:
        self._on_error(exc)

    def connection_lost(self, exc: Exception | None) -> None:
        self._on_error(exc or ConnectionError("UDP transport closed"))


class UdpTransport(Transport):
    is_datagram = True

    def __init__(
        self,
        host: str,
        port: int,
        mode: str,
        inbound_queue_max_size: int = INBOUND_QUEUE_MAX_SIZE,
    ) -> None:
        """mode="listen" (udpin): binds locally, learns the peer address
        from the first received datagram — matches SITL's own
        `--out=udp:<gateway_ip>:<port>` behavior and most real-hardware
        "vehicle pushes telemetry to a fixed GCS address" setups. mode=
        "connect" (udpout): connects out to a fixed remote peer immediately
        — matches a companion computer or radio bridge already listening as
        a UDP server."""
        if mode not in ("listen", "connect"):
            raise ValueError(f"Invalid UDP mode: {mode!r}")
        self._host = host
        self._port = port
        self._mode = mode
        self._transport: asyncio.DatagramTransport | None = None
        self._queue: asyncio.Queue[bytes] = asyncio.Queue(maxsize=inbound_queue_max_size)
        self._peer_addr: tuple[str, int] | None = None
        self._closed_exc: Exception | None = None

    def _on_datagram(self, data: bytes, addr) -> None:
        if self._mode == "listen" and self._peer_addr is None:
            self._peer_addr = addr
        self._enqueue_latest(data)

    def _enqueue_latest(self, data: bytes) -> None:
        try:
            self._queue.put_nowait(data)
            return
        except asyncio.QueueFull:
            pass
        try:
            self._queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
        try:
            self._queue.put_nowait(data)
        except asyncio.QueueFull:
            pass

    def _on_error(self, exc: Exception) -> None:
        self._closed_exc = exc
        # Unblocks a pending read() with a sentinel it recognizes as closed.
        self._enqueue_latest(b"")

    async def connect(self) -> None:
        loop = asyncio.get_running_loop()
        self._closed_exc = None
        while not self._queue.empty():
            self._queue.get_nowait()
        local_addr = (self._host, self._port) if self._mode == "listen" else None
        remote_addr = (self._host, self._port) if self._mode == "connect" else None
        self._transport, _ = await loop.create_datagram_endpoint(
            lambda: _DatagramProtocol(self._on_datagram, self._on_error),
            local_addr=local_addr,
            remote_addr=remote_addr,
        )
        if self._mode == "connect":
            self._peer_addr = (self._host, self._port)

    async def read(self) -> bytes:
        chunk = await self._queue.get()
        if chunk == b"" and self._closed_exc is not None:
            raise TransportClosed(str(self._closed_exc))
        return chunk

    async def write(self, data: bytes) -> None:
        if self._transport is None:
            raise TransportClosed("UDP transport is not connected")
        if self._peer_addr is None:
            # udpin mode with no datagram received yet — nothing learned to
            # send to. Not an error (the vehicle may connect any moment),
            # just a silent no-op; the caller (registry.py) logs this.
            return
        try:
            self._transport.sendto(data, self._peer_addr)
        except OSError as exc:
            raise TransportClosed(str(exc)) from exc

    async def close(self) -> None:
        if self._transport is not None:
            self._transport.close()
            self._transport = None
        while not self._queue.empty():
            self._queue.get_nowait()
