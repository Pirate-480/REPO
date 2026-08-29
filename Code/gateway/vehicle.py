# vehicle.py — pairs one Transport with a supervised reconnect/backoff loop.
#
# Runs independently of whether any browser is attached, so telemetry is
# never gated on a browser connection — a freshly (re)connected browser
# gets live data immediately, and vehicle traffic keeps flowing (into the
# hub, even with zero subscribers) the whole time the app is up.
from __future__ import annotations

import asyncio
import logging
import time

from config import VehicleSpec
from frame_scan import DEFAULT_MAX_BUFFER_BYTES, StreamFrameScanner, peek_datagram_sysid
from gateway_logging import log_event
from hub import BrowserHub
from transports import Transport, TransportClosed

logger = logging.getLogger("gateway.vehicle")

INITIAL_BACKOFF_S = 0.5
MAX_BACKOFF_S = 10.0
# Commands are low-frequency/bursty, unlike telemetry — a much smaller bound
# than the hub's own per-browser queue is appropriate here.
OUTBOUND_QUEUE_MAX_SIZE = 64


class VehicleConnection:
    def __init__(
        self,
        spec: VehicleSpec,
        transport: Transport,
        hub: BrowserHub,
        outbound_queue_max_size: int = OUTBOUND_QUEUE_MAX_SIZE,
        initial_backoff_s: float = INITIAL_BACKOFF_S,
        max_backoff_s: float = MAX_BACKOFF_S,
        frame_max_buffer_bytes: int = DEFAULT_MAX_BUFFER_BYTES,
    ) -> None:
        self.spec = spec
        self._transport = transport
        self._hub = hub
        self._initial_backoff_s = initial_backoff_s
        self._max_backoff_s = max_backoff_s
        self._scanner: StreamFrameScanner | None = (
            None if transport.is_datagram
            else StreamFrameScanner(max_buffer_bytes=frame_max_buffer_bytes, label=spec.label)
        )
        self._outbound: asyncio.Queue[bytes] = asyncio.Queue(maxsize=outbound_queue_max_size)
        self._tasks: list[asyncio.Task] = []

        # Operational visibility for GET /health.
        self.status: str = "connecting"  # "connecting" | "connected" | "reconnecting"
        self.last_seen_sysids: set[int] = set()
        self.last_rx_at: float | None = None
        self.last_tx_at: float | None = None

    def start(self) -> None:
        self._tasks = [
            asyncio.create_task(self._reader_loop(), name=f"vehicle-reader:{self.spec.label}"),
            asyncio.create_task(self._writer_loop(), name=f"vehicle-writer:{self.spec.label}"),
        ]

    async def stop(self) -> None:
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        await self._safe_close()

    def enqueue_outbound(self, data: bytes) -> None:
        try:
            self._outbound.put_nowait(data)
        except asyncio.QueueFull:
            try:
                self._outbound.get_nowait()
            except asyncio.QueueEmpty:
                pass
            try:
                self._outbound.put_nowait(data)
            except asyncio.QueueFull:
                logger.warning("Vehicle %s: outbound queue still full after eviction — dropped a command.", self.spec.label)
                log_event("WARNING", "vehicle", "outbound.dropped",
                          "Outbound queue still full after eviction — dropped a command.", vehicle=self.spec.label)

    def health(self) -> dict:
        return {
            "label": self.spec.label,
            "kind": self.spec.kind,
            "status": self.status,
            "last_seen_sysids": sorted(self.last_seen_sysids),
            "last_rx_at": self.last_rx_at,
            "last_tx_at": self.last_tx_at,
        }

    async def _reader_loop(self) -> None:
        backoff = self._initial_backoff_s
        first_attempt = True
        while True:
            try:
                self.status = "connecting" if first_attempt else "reconnecting"
                await self._transport.connect()
                first_attempt = False
                self.status = "connected"
                backoff = self._initial_backoff_s
                log_event("INFO", "vehicle", "status.connected", "Vehicle transport connected.",
                          vehicle=self.spec.label, kind=self.spec.kind)
                while True:
                    # TODO: no inbound-data staleness/keepalive timeout here — a
                    # vehicle that silently stops sending (esp. UDP, whose socket
                    # never errors) is never detected as stale. Flagged as a gap
                    # in .claude/scratch_gateway_config_inventory.md; needs a
                    # product decision + new logic, out of scope for this
                    # config-centralization pass.
                    chunk = await self._transport.read()
                    self._handle_inbound_chunk(chunk)
            except asyncio.CancelledError:
                raise
            except TransportClosed as exc:
                logger.warning("Vehicle %s: transport closed (%s) — retrying in %.1fs", self.spec.label, exc, backoff)
                log_event("WARNING", "vehicle", "status.transport_closed", "Vehicle transport closed — retrying.",
                          vehicle=self.spec.label, error=exc, retry_in_s=round(backoff, 1))
            except Exception as exc:
                logger.exception("Vehicle %s: reader loop error — retrying in %.1fs", self.spec.label, backoff)
                log_event("ERROR", "vehicle", "reader.error", "Vehicle reader loop raised an unhandled exception.",
                          vehicle=self.spec.label, error=exc, retry_in_s=round(backoff, 1))
            self.status = "reconnecting"
            await self._safe_close()
            await asyncio.sleep(backoff)
            backoff = min(self._max_backoff_s, backoff * 2)

    def _handle_inbound_chunk(self, chunk: bytes) -> None:
        if not chunk:
            return
        if self._scanner is None:
            # UDP: the OS already guarantees frame alignment — forward the
            # whole datagram unvalidated, exactly as received.
            sysid = peek_datagram_sysid(chunk)
            if sysid is not None:
                self.last_seen_sysids.add(sysid)
            self.last_rx_at = time.monotonic()
            self._hub.broadcast(chunk)
            return
        validated, sysids = self._scanner.feed(chunk)
        if sysids:
            self.last_seen_sysids.update(sysids)
        if validated:
            self.last_rx_at = time.monotonic()
            self._hub.broadcast(validated)

    async def _writer_loop(self) -> None:
        while True:
            data = await self._outbound.get()
            try:
                await self._transport.write(data)
                self.last_tx_at = time.monotonic()
            except TransportClosed as exc:
                # The reader loop owns reconnecting; a write that arrives
                # mid-reconnect is just dropped (matching the outbound
                # queue's own drop-oldest policy under backpressure).
                logger.warning("Vehicle %s: write failed, transport not ready (%s)", self.spec.label, exc)
                log_event("WARNING", "vehicle", "write.failed", "Vehicle write failed, transport not ready.",
                          vehicle=self.spec.label, error=exc)
            except Exception as exc:
                logger.exception("Vehicle %s: write failed", self.spec.label)
                log_event("ERROR", "vehicle", "write.error", "Vehicle write raised an unhandled exception.",
                          vehicle=self.spec.label, error=exc)

    async def _safe_close(self) -> None:
        try:
            await self._transport.close()
        except Exception as exc:
            logger.exception("Vehicle %s: error closing transport", self.spec.label)
            log_event("ERROR", "vehicle", "close.error", "Error closing vehicle transport.",
                      vehicle=self.spec.label, error=exc)
