# transports/serial_transport.py — real hardware, connected via a USB/UART
# serial link (e.g. "serial:COM5:57600" on Windows, "serial:/dev/ttyACM0:921600"
# on Linux).
#
# pyserial has no native asyncio support — every blocking call is offloaded
# to asyncio's default executor (a thread pool), which is the actual
# "dedicated background thread" this transport relies on; unlike a
# hand-rolled thread+queue, this needs no extra locking/state since
# run_in_executor already hands each blocking call to a worker thread and
# awaits its result back on the event loop.
#
# A short read timeout is configured so read() polls responsively rather
# than blocking indefinitely — pyserial's own read(size) with a timeout set
# returns EITHER once `size` bytes arrive OR once the timeout elapses,
# whichever is first, so an idle port still returns (empty) periodically
# instead of hanging read() forever. Empty reads are NOT "closed" here
# (unlike TCP's EOF-on-empty-read semantics) — a genuinely closed/removed
# device raises serial.SerialException instead, which is what actually
# signals TransportClosed.
from __future__ import annotations

import asyncio

import serial
from serial import SerialException

from transports import Transport, TransportClosed

READ_CHUNK_SIZE = 4096
READ_TIMEOUT_S = 1.0


class SerialTransport(Transport):
    is_datagram = False

    def __init__(
        self,
        device: str,
        baudrate: int,
        read_chunk_size: int = READ_CHUNK_SIZE,
        read_timeout_s: float = READ_TIMEOUT_S,
    ) -> None:
        self._device = device
        self._baudrate = baudrate
        self._read_chunk_size = read_chunk_size
        self._read_timeout_s = read_timeout_s
        self._serial: serial.Serial | None = None

    async def connect(self) -> None:
        loop = asyncio.get_running_loop()
        self._serial = await loop.run_in_executor(
            None, lambda: serial.Serial(self._device, self._baudrate, timeout=self._read_timeout_s)
        )

    async def read(self) -> bytes:
        if self._serial is None:
            raise TransportClosed("Serial transport is not connected")
        loop = asyncio.get_running_loop()
        while True:
            try:
                chunk = await loop.run_in_executor(None, self._serial.read, self._read_chunk_size)
            except SerialException as exc:
                raise TransportClosed(str(exc)) from exc
            if chunk:
                return chunk
            # Empty == read timeout elapsed with nothing available — not a
            # closed connection, just an idle port. Loop again.

    async def write(self, data: bytes) -> None:
        if self._serial is None:
            raise TransportClosed("Serial transport is not connected")
        loop = asyncio.get_running_loop()
        try:
            await loop.run_in_executor(None, self._serial.write, data)
        except SerialException as exc:
            raise TransportClosed(str(exc)) from exc

    async def close(self) -> None:
        if self._serial is not None:
            loop = asyncio.get_running_loop()
            serial_obj = self._serial
            self._serial = None
            await loop.run_in_executor(None, serial_obj.close)
