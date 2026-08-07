"""Bounded fan-out for revisioned operational events."""

from __future__ import annotations

import asyncio

from config import get_backend_config
from console_logging import log_event

MAX_CLIENT_QUEUE = get_backend_config().operational.hub_max_client_queue


class OperationalHub:
    def __init__(self, max_queue_size: int = MAX_CLIENT_QUEUE):
        self._queues: dict[str, set[asyncio.Queue[dict]]] = {}
        self._max_queue_size = max_queue_size
        self._slow_consumer_resyncs = 0
        self._latest_revision: dict[str, int] = {}
        self._duplicate_events_dropped = 0

    def subscribe(self, workspace_id: str) -> asyncio.Queue[dict]:
        queue: asyncio.Queue[dict] = asyncio.Queue(maxsize=self._max_queue_size)
        self._queues.setdefault(workspace_id, set()).add(queue)
        return queue

    def unsubscribe(self, workspace_id: str, queue: asyncio.Queue[dict]) -> None:
        subscribers = self._queues.get(workspace_id)
        if subscribers is None:
            return
        subscribers.discard(queue)
        if not subscribers:
            self._queues.pop(workspace_id, None)

    def broadcast(self, workspace_id: str, event: dict) -> None:
        revision = event.get("revision")
        if isinstance(revision, int):
            if revision <= self._latest_revision.get(workspace_id, -1):
                self._duplicate_events_dropped += 1
                return
            self._latest_revision[workspace_id] = revision
        for queue in list(self._queues.get(workspace_id, ())):
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                self._mark_for_resync(queue)

    def _mark_for_resync(self, queue: asyncio.Queue[dict]) -> None:
        while not queue.empty():
            queue.get_nowait()
        queue.put_nowait({"kind": "resync_required", "reason": "slow_consumer"})
        self._slow_consumer_resyncs += 1
        log_event(
            "WARNING", "operational", "hub.slow_consumer",
            "A subscriber's event queue filled up before it could be drained — forcing a resync.",
            queue_capacity=self._max_queue_size, total_slow_consumer_resyncs=self._slow_consumer_resyncs,
        )

    def require_resync(self, workspace_id: str, reason: str) -> None:
        subscriber_count = len(self._queues.get(workspace_id, ()))
        if subscriber_count > 0:
            log_event(
                "WARNING", "operational", "hub.resync_required",
                "Forcing every subscriber of a workspace to resync.",
                workspace_id=workspace_id, reason=reason, subscriber_count=subscriber_count,
            )
        for queue in list(self._queues.get(workspace_id, ())):
            while not queue.empty():
                queue.get_nowait()
            queue.put_nowait({"kind": "resync_required", "reason": reason})

    def health(self) -> dict[str, int]:
        return {
            "subscribers": sum(len(queues) for queues in self._queues.values()),
            "workspaces": len(self._queues),
            "queue_capacity": self._max_queue_size,
            "slow_consumer_resyncs": self._slow_consumer_resyncs,
            "duplicate_events_dropped": self._duplicate_events_dropped,
        }
