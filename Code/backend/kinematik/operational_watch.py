"""Bridge SQLite revisions committed by another backend process to local WS clients."""

from __future__ import annotations

import asyncio

from config import get_backend_config

WATCH_INTERVAL_SECONDS = get_backend_config().operational.watch_poll_interval_seconds


def publish_external_changes(store, hub, known_revisions: dict[str, int]) -> dict[str, int]:
    current_revisions = store.revisions()
    for workspace_id, current_revision in current_revisions.items():
        known_revision = known_revisions.get(workspace_id, 0)
        if current_revision <= known_revision:
            continue
        events = store.events_after(workspace_id, known_revision)
        contiguous = (
            bool(events)
            and events[0]["revision"] == known_revision + 1
            and events[-1]["revision"] == current_revision
            and not any(event.get("requiresSnapshot") for event in events)
        )
        if contiguous:
            for event in events:
                hub.broadcast(workspace_id, event)
        else:
            hub.require_resync(workspace_id, "external_revision_gap")
    return current_revisions


async def operational_database_watch_loop(store, hub) -> None:
    known_revisions = store.revisions()
    while True:
        await asyncio.sleep(WATCH_INTERVAL_SECONDS)
        known_revisions = publish_external_changes(store, hub, known_revisions)
