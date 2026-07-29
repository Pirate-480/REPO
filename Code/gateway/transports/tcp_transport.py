# transports/tcp_transport.py — TCP vehicle transport (e.g. ArduPilot SITL's
# default tcp:127.0.0.1:5760, or a WiFi-bridged autopilot's TCP server).
#
# TCP is a byte stream, not frame-aligned — a MAVLink frame can legitimately
# be split across two read() calls. vehicle.py feeds every chunk this
# transport returns through a StreamFrameScanner before broadcasting.
from __future__ import annotations

import asyncio

from transports import Transport, TransportClosed

READ_CHUNK_SIZE = 4096


class TcpTransport(Transport):
    is_datagram = False

    def __init__(self, host: str, port: int, read_chunk_size: int = READ_CHUNK_SIZE) -> None:
        self._host = host
        self._port = port
        self._read_chunk_size = read_chunk_size
        self._reader: asyncio.StreamReader | None = None
        self._writer: asyncio.StreamWriter | None = None

    async def connect(self) -> None:
        # TODO: no explicit connect timeout — a dead/firewalled TCP peer can
        # block open_connection() far longer than reconnect backoff implies.
        # Flagged as a gap in .claude/scratch_gateway_config_inventory.md;
        # needs asyncio.wait_for(...), out of scope for this
        # config-centralization pass.
        self._reader, self._writer = await asyncio.open_connection(self._host, self._port)

    async def read(self) -> bytes:
        if self._reader is None:
            raise TransportClosed("TCP transport is not connected")
        chunk = await self._reader.read(self._read_chunk_size)
        if chunk == b"":
            raise TransportClosed("TCP connection closed by peer (EOF)")
        return chunk

    async def write(self, data: bytes) -> None:
        if self._writer is None:
            raise TransportClosed("TCP transport is not connected")
        try:
            self._writer.write(data)
            # TODO: no write/drain timeout — a stalled peer that never drains
            # its receive buffer can block this indefinitely. Flagged as a
            # gap; needs asyncio.wait_for(...), out of scope for this
            # config-centralization pass.
            await self._writer.drain()
        except (ConnectionError, OSError) as exc:
            raise TransportClosed(str(exc)) from exc

    async def close(self) -> None:
        if self._writer is not None:
            self._writer.close()
            try:
                await self._writer.wait_closed()
            except (ConnectionError, OSError):
                pass
            self._writer = None
        self._reader = None
