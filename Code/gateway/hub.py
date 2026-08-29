# hub.py — inbound (vehicle -> browser) fan-out.
#
# The frontend only ever opens one WebSocket connection today, but this
# supports multiple simultaneous browser clients defensively (e.g. a second
# operator tab, or a future dashboard) rather than assuming exactly one.
from __future__ import annotations

import asyncio
import logging

from gateway_logging import log_event

logger = logging.getLogger("gateway.hub")

# Telemetry is inherently "latest state wins" tolerant (the same philosophy
# kinematik's own simulation loop already accepts — see its own tick-drop
# handling) — a slow/stalled browser client should have its oldest queued
# bytes dropped rather than apply unbounded backpressure to every other
# vehicle/browser in the system.
DEFAULT_MAX_QUEUE_SIZE = 1024


class BrowserHub:
    def __init__(self, max_queue_size: int = DEFAULT_MAX_QUEUE_SIZE) -> None:
        self._subscribers: set[asyncio.Queue[bytes]] = set()
        self._max_queue_size = max_queue_size

    def subscribe(self) -> "asyncio.Queue[bytes]":
        queue: asyncio.Queue[bytes] = asyncio.Queue(maxsize=self._max_queue_size)
        self._subscribers.add(queue)
        return queue

    def unsubscribe(self, queue: "asyncio.Queue[bytes]") -> None:
        self._subscribers.discard(queue)

    @property
    def subscriber_count(self) -> int:
        return len(self._subscribers)

    def broadcast(self, data: bytes) -> None:
        """Synchronous by design — every operation here is a non-blocking
        queue put, so callers (vehicle.py's reader loop) can call this
        directly without an await or a fire-and-forget task."""
        for queue in list(self._subscribers):
            try:
                queue.put_nowait(data)
            except asyncio.QueueFull:
                # Drop-oldest: discard one stale item, then place the fresh
                # one — never blocks the vehicle reader loop waiting on a
                # slow browser.
                try:
                    queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
                try:
                    queue.put_nowait(data)
                except asyncio.QueueFull:
                    logger.warning("Dropped a browser-bound frame: subscriber queue still full after eviction.")
                    log_event("WARNING", "hub", "browser.frame_dropped",
                              "Dropped a browser-bound frame: subscriber queue still full after eviction.")
