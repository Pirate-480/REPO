import asyncio

from operational_hub import OperationalHub


def test_slow_consumer_is_replaced_with_one_resync_marker():
    hub = OperationalHub(max_queue_size=2)
    queue = hub.subscribe("test")
    hub.broadcast("test", {"kind": "event", "revision": 1})
    hub.broadcast("test", {"kind": "event", "revision": 2})
    hub.broadcast("test", {"kind": "event", "revision": 3})

    assert queue.qsize() == 1
    assert queue.get_nowait() == {"kind": "resync_required", "reason": "slow_consumer"}
    assert hub.health()["slow_consumer_resyncs"] == 1
    hub.unsubscribe("test", queue)
    assert hub.health()["subscribers"] == 0


def test_same_revision_from_database_watcher_is_not_broadcast_twice():
    hub = OperationalHub()
    queue = hub.subscribe("test")
    event = {"kind": "event", "revision": 7}

    hub.broadcast("test", event)
    hub.broadcast("test", event)

    assert queue.qsize() == 1
    assert queue.get_nowait() == event
    assert hub.health()["duplicate_events_dropped"] == 1
