from pathlib import Path
from uuid import uuid4

import pytest

import operational_store as store_module
from operational_store import (
    OperationalConflictError,
    OperationalMutationError,
    OperationalStore,
)


@pytest.fixture
def store(tmp_path: Path):
    instance = OperationalStore(tmp_path / "operational.db")
    yield instance
    instance.close()


def mutation(expected_revision: int, mutation_type: str, payload: dict, command_id=None) -> dict:
    return {
        "workspace_id": "test",
        "command_id": str(command_id or uuid4()),
        "client_id": "client-a",
        "expected_revision": expected_revision,
        "type": mutation_type,
        "payload": payload,
    }


def test_state_survives_database_reopen(tmp_path):
    database_path = tmp_path / "operational.db"
    first = OperationalStore(database_path)
    first.mutate(mutation(0, "fleet.replace", {
        "fleet": {
            "version": 3,
            "entities": [{"id": "aircraft-1", "type": "aircraft"}],
            "history": [],
            "safetyRules": {},
        },
    }))
    first.close()

    reopened = OperationalStore(database_path)
    snapshot = reopened.snapshot("test")
    reopened.close()

    assert snapshot["revision"] == 1
    assert snapshot["state"]["fleet"]["entities"][0]["id"] == "aircraft-1"


def test_stale_mutation_is_rejected_without_overwriting_state(store):
    store.mutate(mutation(0, "simulation.replace", {"simulation": {"paused": False}}))

    with pytest.raises(OperationalConflictError) as conflict:
        store.mutate(mutation(0, "simulation.replace", {"simulation": {"paused": True}}))

    assert conflict.value.current_revision == 1
    assert store.snapshot("test")["state"]["simulation"]["paused"] is False


def test_duplicate_command_returns_original_result_without_reexecution(store):
    command_id = uuid4()
    first = store.mutate(mutation(
        0,
        "configuration.replace",
        {"configuration": {"units": "metric"}},
        command_id,
    ))
    duplicate = store.mutate(mutation(
        0,
        "configuration.replace",
        {"configuration": {"units": "imperial"}},
        command_id,
    ))

    assert duplicate == first
    assert store.snapshot("test")["revision"] == 1
    assert store.snapshot("test")["state"]["configuration"]["units"] == "metric"


def test_two_store_instances_share_one_transactional_revision(tmp_path):
    database_path = tmp_path / "operational.db"
    first = OperationalStore(database_path)
    second = OperationalStore(database_path)
    first.mutate(mutation(0, "missions.replace", {"missions": [{"id": "m1"}]}))

    with pytest.raises(OperationalConflictError):
        second.mutate(mutation(0, "missions.replace", {"missions": [{"id": "m2"}]}))

    assert second.snapshot("test")["revision"] == 1
    first.close()
    second.close()


def test_recovery_replays_contiguous_events_and_falls_back_for_large_events(store, monkeypatch):
    store.mutate(mutation(0, "missions.replace", {"missions": [{"id": "m1"}]}))
    store.mutate(mutation(1, "missions.replace", {"missions": [{"id": "m2"}]}))
    assert [event["revision"] for event in store.recovery("test", 1)["events"]] == [2]

    monkeypatch.setattr(store_module, "MAX_EVENT_STATE_BYTES", 1)
    store.mutate(mutation(2, "missions.replace", {"missions": [{"id": "large"}]}))
    recovery = store.recovery("test", 2)
    assert recovery["kind"] == "snapshot"
    assert recovery["revision"] == 3


def test_recovery_uses_snapshot_instead_of_materializing_an_oversized_backlog(
    store,
    monkeypatch,
):
    monkeypatch.setattr(store_module, "MAX_REPLAY_EVENTS", 1)
    store.mutate(mutation(0, "missions.replace", {"missions": [{"id": "m1"}]}))
    store.mutate(mutation(1, "missions.replace", {"missions": [{"id": "m2"}]}))

    recovery = store.recovery("test", 0)

    assert recovery["kind"] == "snapshot"
    assert recovery["revision"] == 2


def test_snapshot_and_domain_limits_are_enforced(store, monkeypatch):
    with pytest.raises(OperationalMutationError, match="record limit"):
        store.mutate(mutation(
            0,
            "aircraft.replace",
            {"aircraft": [{}] * (store_module.MAX_RUNTIME_ENTITIES + 1)},
        ))

    monkeypatch.setattr(store_module, "MAX_SNAPSHOT_BYTES", 64)
    with pytest.raises(OperationalMutationError, match="snapshot exceeds"):
        store.mutate(mutation(
            0,
            "configuration.replace",
            {"configuration": {"large": "x" * 200}},
        ))


def test_malformed_shared_fleet_and_drawing_records_are_rejected(store):
    with pytest.raises(OperationalMutationError, match="fleet records"):
        store.mutate(mutation(0, "fleet.replace", {
            "fleet": {
                "entities": [{"id": "aircraft-1", "type": "unknown"}],
                "history": [],
                "safetyRules": {},
            },
        }))
    with pytest.raises(OperationalMutationError, match="drawing coordinates"):
        store.mutate(mutation(0, "drawings.replace", {
            "drawings": [{"id": "route-1", "type": "route", "points": [[41, 29]]}],
        }))


def test_runtime_owners_are_merged_instead_of_overwriting_each_other(store):
    first = {
        "owner_id": "backend-a",
        "aircraft": [{"id": "a1"}],
        "missions": [{"id": "m1"}],
        "commands": [],
        "trails": {"a1": [[1, 2, 3]]},
        "simulation": {"scale": 1},
    }
    second = {
        "owner_id": "backend-b",
        "aircraft": [{"id": "a2"}],
        "missions": [{"id": "m2"}],
        "commands": [],
        "trails": {"a2": [[4, 5, 6]]},
        "simulation": {"scale": 1},
    }

    store.mutate(mutation(0, "runtime.replace", first))
    store.mutate(mutation(1, "runtime.replace", second))
    state = store.snapshot("test")["state"]

    assert {aircraft["id"] for aircraft in state["aircraft"]} == {"a1", "a2"}
    assert {mission["id"] for mission in state["missions"]} == {"m1", "m2"}
    assert set(state["trails"]) == {"a1", "a2"}
