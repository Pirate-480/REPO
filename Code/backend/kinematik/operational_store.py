"""SQLite-backed authoritative operational state with revisioned replay."""

from __future__ import annotations

import copy
import json
import math
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Callable

from config import get_backend_config
from console_logging import log_event

_OPERATIONAL_CONFIG = get_backend_config().operational

EVENT_RETENTION = _OPERATIONAL_CONFIG.event_retention
COMMAND_RETENTION = _OPERATIONAL_CONFIG.command_retention
MAX_REPLAY_EVENTS = _OPERATIONAL_CONFIG.max_replay_events
MAX_SNAPSHOT_BYTES = _OPERATIONAL_CONFIG.max_snapshot_bytes
MAX_EVENT_STATE_BYTES = _OPERATIONAL_CONFIG.max_event_state_bytes
MAX_FLEET_ENTITIES = _OPERATIONAL_CONFIG.max_fleet_entities
MAX_DRAWINGS = _OPERATIONAL_CONFIG.max_drawings
MAX_RUNTIME_ENTITIES = _OPERATIONAL_CONFIG.max_runtime_entities
# Shared with operational_runtime.py's own `commands[-N:]` slice — see
# config.py's OperationalConfig.max_commands docstring for the merge-rule
# note (these were two literals with the same value in two files before).
MAX_COMMANDS = _OPERATIONAL_CONFIG.max_commands
MAX_TRAIL_POINTS = _OPERATIONAL_CONFIG.max_trail_points
RUNTIME_OWNER_LEASE_SECONDS = _OPERATIONAL_CONFIG.runtime_owner_lease_seconds
FLEET_ENTITY_TYPES = {"aircraft", "swarm", "gcs"}
DRAWING_TYPES = {"zone", "route", "target", "measurement", "marker"}


class OperationalConflictError(RuntimeError):
    def __init__(self, current_revision: int):
        super().__init__(f"Operational state is at revision {current_revision}.")
        self.current_revision = current_revision


class OperationalMutationError(ValueError):
    pass


def default_snapshot() -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "fleet": {"version": 3, "entities": [], "history": [], "safetyRules": {}},
        "drawings": [],
        "aircraft": [],
        "missions": [],
        "commands": [],
        "trails": {},
        "simulation": {},
        "configuration": {},
        "_runtimeOwners": {},
    }


def default_store_path() -> Path:
    return Path(_OPERATIONAL_CONFIG.store_path).expanduser().resolve()


def _require_list(payload: dict[str, Any], field: str, limit: int) -> list:
    field_records = payload.get(field)
    if not isinstance(field_records, list):
        raise OperationalMutationError(f"{field}.replace requires a {field} array.")
    if len(field_records) > limit:
        raise OperationalMutationError(f"{field} exceeds the {limit}-record limit.")
    return copy.deepcopy(field_records)


def _finite_lat_lon(coordinates: Any) -> bool:
    return (
        isinstance(coordinates, list)
        and len(coordinates) == 2
        and all(
            isinstance(coordinate, (int, float))
            and not isinstance(coordinate, bool)
            and math.isfinite(coordinate)
            for coordinate in coordinates
        )
    )


def _valid_drawing_coordinates(coordinates: Any) -> bool:
    if _finite_lat_lon(coordinates):
        return True
    return (
        isinstance(coordinates, list)
        and bool(coordinates)
        and all(_finite_lat_lon(point) for point in coordinates)
    )


def _validate_unique_record_ids(records: list, domain: str) -> None:
    record_ids = []
    for record in records:
        if not isinstance(record, dict):
            raise OperationalMutationError(f"every {domain} record must be an object.")
        record_id = record.get("id")
        if not isinstance(record_id, (str, int)) or isinstance(record_id, bool):
            raise OperationalMutationError(f"every {domain} record requires a valid id.")
        record_ids.append(str(record_id))
    if len(record_ids) != len(set(record_ids)):
        raise OperationalMutationError(f"{domain} record ids must be unique.")


def _replace_fleet(snapshot: dict[str, Any], payload: dict[str, Any]) -> str:
    fleet = payload.get("fleet")
    if not isinstance(fleet, dict) or not isinstance(fleet.get("entities"), list):
        raise OperationalMutationError("fleet.replace requires a fleet object with an entities array.")
    if len(fleet["entities"]) > MAX_FLEET_ENTITIES:
        raise OperationalMutationError(f"fleet exceeds the {MAX_FLEET_ENTITIES}-entity limit.")
    _validate_unique_record_ids(fleet["entities"], "fleet")
    for entity in fleet["entities"]:
        if not isinstance(entity.get("id"), str) or entity.get("type") not in FLEET_ENTITY_TYPES:
            raise OperationalMutationError("fleet records require a string id and supported type.")
        if entity.get("position") is not None and not _finite_lat_lon(entity["position"]):
            raise OperationalMutationError("fleet positions must be finite [latitude, longitude] pairs.")
    if not isinstance(fleet.get("history", []), list):
        raise OperationalMutationError("fleet history must be an array.")
    if not isinstance(fleet.get("safetyRules", {}), dict):
        raise OperationalMutationError("fleet safetyRules must be an object.")
    normalized = copy.deepcopy(fleet)
    normalized["history"] = list(normalized.get("history") or [])[-500:]
    normalized["safetyRules"] = dict(normalized.get("safetyRules") or {})
    snapshot["fleet"] = normalized
    return "fleet"


def _replace_drawings(snapshot: dict[str, Any], payload: dict[str, Any]) -> str:
    drawings = _require_list(payload, "drawings", MAX_DRAWINGS)
    _validate_unique_record_ids(drawings, "drawing")
    for drawing in drawings:
        if drawing.get("type") not in DRAWING_TYPES:
            raise OperationalMutationError("drawing records require a supported type.")
        if not _valid_drawing_coordinates(drawing.get("coordinates")):
            raise OperationalMutationError("drawing coordinates must contain finite latitude/longitude pairs.")
    snapshot["drawings"] = drawings
    return "drawings"


def _replace_workspace(snapshot: dict[str, Any], payload: dict[str, Any]) -> str:
    _replace_fleet(snapshot, {"fleet": payload.get("fleet")})
    _replace_drawings(snapshot, {"drawings": payload.get("drawings")})
    return "workspace"


def _replace_aircraft(snapshot: dict[str, Any], payload: dict[str, Any]) -> str:
    snapshot["aircraft"] = _require_list(payload, "aircraft", MAX_RUNTIME_ENTITIES)
    return "aircraft"


def _replace_missions(snapshot: dict[str, Any], payload: dict[str, Any]) -> str:
    snapshot["missions"] = _require_list(payload, "missions", MAX_RUNTIME_ENTITIES)
    return "missions"


def _replace_commands(snapshot: dict[str, Any], payload: dict[str, Any]) -> str:
    snapshot["commands"] = _require_list(payload, "commands", MAX_COMMANDS)
    return "commands"


def _replace_trails(snapshot: dict[str, Any], payload: dict[str, Any]) -> str:
    trails = payload.get("trails")
    if not isinstance(trails, dict):
        raise OperationalMutationError("trails.replace requires a trails object.")
    total_points = 0
    for points in trails.values():
        if not isinstance(points, list):
            raise OperationalMutationError("every trail must be an array.")
        total_points += len(points)
    if total_points > MAX_TRAIL_POINTS:
        raise OperationalMutationError(f"trails exceed the {MAX_TRAIL_POINTS}-point limit.")
    snapshot["trails"] = copy.deepcopy(trails)
    return "trails"


def _replace_runtime(snapshot: dict[str, Any], payload: dict[str, Any]) -> str:
    owner_id = payload.get("owner_id")
    if not isinstance(owner_id, str) or not owner_id or len(owner_id) > 128:
        raise OperationalMutationError("runtime.replace requires a valid owner_id.")
    now = time.time()
    owners = snapshot.setdefault("_runtimeOwners", {})
    owners[owner_id] = {
        "updatedAt": now,
        "aircraft": _require_list(payload, "aircraft", MAX_RUNTIME_ENTITIES),
        "missions": _require_list(payload, "missions", MAX_RUNTIME_ENTITIES),
        "commands": _require_list(payload, "commands", MAX_COMMANDS),
        "trails": copy.deepcopy(payload.get("trails") or {}),
        "simulation": copy.deepcopy(payload.get("simulation") or {}),
    }
    for stale_owner, owner_snapshot in list(owners.items()):
        if now - float(owner_snapshot.get("updatedAt") or 0) > RUNTIME_OWNER_LEASE_SECONDS:
            owners.pop(stale_owner, None)

    aircraft_by_id = {}
    missions_by_id = {}
    commands = []
    trails = {}
    simulation = {}
    for owner in owners.values():
        for aircraft in owner["aircraft"]:
            aircraft_by_id[str(aircraft.get("id"))] = aircraft
        for mission in owner["missions"]:
            missions_by_id[str(mission.get("id"))] = mission
        commands.extend(owner["commands"])
        trails.update(owner["trails"])
        simulation = owner["simulation"]
    snapshot["aircraft"] = list(aircraft_by_id.values())
    snapshot["missions"] = list(missions_by_id.values())
    snapshot["commands"] = commands[-MAX_COMMANDS:]
    snapshot["trails"] = trails
    snapshot["simulation"] = simulation
    _replace_trails(snapshot, {"trails": trails})
    return "runtime"


def _replace_object(snapshot: dict[str, Any], payload: dict[str, Any], field: str) -> str:
    field_state = payload.get(field)
    if not isinstance(field_state, dict):
        raise OperationalMutationError(f"{field}.replace requires a {field} object.")
    snapshot[field] = copy.deepcopy(field_state)
    return field


def _replace_simulation(snapshot: dict[str, Any], payload: dict[str, Any]) -> str:
    return _replace_object(snapshot, payload, "simulation")


def _replace_configuration(snapshot: dict[str, Any], payload: dict[str, Any]) -> str:
    return _replace_object(snapshot, payload, "configuration")


def _bootstrap(snapshot: dict[str, Any], payload: dict[str, Any]) -> str:
    if snapshot != default_snapshot():
        raise OperationalMutationError("Operational state has already been initialized.")
    return _replace_workspace(snapshot, {
        "fleet": payload.get("fleet"),
        "drawings": payload.get("drawings", []),
    })


MUTATION_HANDLERS: dict[str, Callable[[dict[str, Any], dict[str, Any]], str]] = {
    "bootstrap": _bootstrap,
    "workspace.replace": _replace_workspace,
    "fleet.replace": _replace_fleet,
    "drawings.replace": _replace_drawings,
    "aircraft.replace": _replace_aircraft,
    "missions.replace": _replace_missions,
    "commands.replace": _replace_commands,
    "trails.replace": _replace_trails,
    "runtime.replace": _replace_runtime,
    "simulation.replace": _replace_simulation,
    "configuration.replace": _replace_configuration,
}


class OperationalStore:
    def __init__(self, path: Path | None = None):
        self.path = (path or default_store_path()).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._connection = sqlite3.connect(self.path, check_same_thread=False)
        self._connection.row_factory = sqlite3.Row
        self._configure()
        self._create_schema()
        size_bytes = self.path.stat().st_size
        journal_mode = str(
            self._connection.execute("PRAGMA journal_mode").fetchone()[0]
        ).upper()
        synchronous_level = int(
            self._connection.execute("PRAGMA synchronous").fetchone()[0]
        )
        synchronous_mode = {
            0: "OFF",
            1: "NORMAL",
            2: "FULL",
            3: "EXTRA",
        }.get(synchronous_level, f"UNKNOWN({synchronous_level})")
        foreign_keys_enabled = bool(
            self._connection.execute("PRAGMA foreign_keys").fetchone()[0]
        )
        busy_timeout_ms = int(
            self._connection.execute("PRAGMA busy_timeout").fetchone()[0]
        )
        log_event(
            "INFO",
            "database",
            "connection.opened",
            "The authoritative operational-state SQLite connection was opened.",
            role="operational_state",
            engine="sqlite",
            path=self.path,
            size_bytes=size_bytes,
            journal_mode=journal_mode,
            synchronous_mode=synchronous_mode,
            foreign_keys_enabled=foreign_keys_enabled,
            busy_timeout_ms=busy_timeout_ms,
            workspace_id=_OPERATIONAL_CONFIG.workspace_id,
        )

    def _configure(self) -> None:
        self._connection.execute("PRAGMA journal_mode=WAL")
        self._connection.execute("PRAGMA synchronous=NORMAL")
        self._connection.execute("PRAGMA foreign_keys=ON")
        self._connection.execute("PRAGMA busy_timeout=5000")

    def _create_schema(self) -> None:
        self._connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS workspace_state (
                workspace_id TEXT PRIMARY KEY,
                revision INTEGER NOT NULL,
                snapshot_json TEXT NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS operational_events (
                workspace_id TEXT NOT NULL,
                revision INTEGER NOT NULL,
                event_json TEXT NOT NULL,
                created_at REAL NOT NULL,
                PRIMARY KEY (workspace_id, revision)
            );
            CREATE TABLE IF NOT EXISTS operational_commands (
                workspace_id TEXT NOT NULL,
                command_id TEXT NOT NULL,
                result_json TEXT NOT NULL,
                created_at REAL NOT NULL,
                PRIMARY KEY (workspace_id, command_id)
            );
            """
        )
        self._connection.commit()

    def _snapshot_row(self, workspace_id: str) -> tuple[int, dict[str, Any]]:
        row = self._connection.execute(
            "SELECT revision, snapshot_json FROM workspace_state WHERE workspace_id = ?",
            (workspace_id,),
        ).fetchone()
        if row is None:
            return 0, default_snapshot()
        return int(row["revision"]), json.loads(row["snapshot_json"])

    def snapshot(self, workspace_id: str) -> dict[str, Any]:
        with self._lock:
            revision, snapshot = self._snapshot_row(workspace_id)
            return {"workspaceId": workspace_id, "revision": revision, "state": snapshot}

    def _existing_result(self, workspace_id: str, command_id: str) -> dict[str, Any] | None:
        row = self._connection.execute(
            "SELECT result_json FROM operational_commands WHERE workspace_id = ? AND command_id = ?",
            (workspace_id, command_id),
        ).fetchone()
        return json.loads(row["result_json"]) if row else None

    def mutate(self, mutation: dict[str, Any]) -> dict[str, Any]:
        workspace_id = mutation["workspace_id"]
        command_id = str(mutation["command_id"])
        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                existing = self._existing_result(workspace_id, command_id)
                if existing is not None:
                    self._connection.commit()
                    return existing
                event = self._apply_new_mutation(mutation, command_id)
                self._connection.commit()
                return event
            except Exception:
                self._connection.rollback()
                raise

    def _apply_new_mutation(self, mutation: dict[str, Any], command_id: str) -> dict[str, Any]:
        workspace_id = mutation["workspace_id"]
        revision, snapshot = self._snapshot_row(workspace_id)
        if mutation["expected_revision"] != revision:
            raise OperationalConflictError(revision)
        domain = MUTATION_HANDLERS[mutation["type"]](snapshot, mutation["payload"])
        next_revision = revision + 1
        snapshot_json = self._serialized_snapshot(snapshot)
        event = self._event(mutation, command_id, next_revision, domain, snapshot)
        now = event["timestamp"]
        self._connection.execute(
            """
            INSERT INTO workspace_state (workspace_id, revision, snapshot_json, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(workspace_id) DO UPDATE SET
                revision = excluded.revision,
                snapshot_json = excluded.snapshot_json,
                updated_at = excluded.updated_at
            """,
            (workspace_id, next_revision, snapshot_json, now),
        )
        event_json = json.dumps(event, ensure_ascii=False, separators=(",", ":"))
        self._connection.execute(
            "INSERT INTO operational_events VALUES (?, ?, ?, ?)",
            (workspace_id, next_revision, event_json, now),
        )
        command_result = event
        if mutation["type"] == "runtime.replace":
            command_result = {
                **event,
                "state": None,
                "requiresSnapshot": True,
            }
        self._connection.execute(
            "INSERT INTO operational_commands VALUES (?, ?, ?, ?)",
            (
                workspace_id,
                command_id,
                json.dumps(command_result, ensure_ascii=False, separators=(",", ":")),
                now,
            ),
        )
        self._trim(workspace_id, next_revision)
        return event

    @staticmethod
    def _serialized_snapshot(snapshot: dict[str, Any]) -> str:
        serialized = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
        if len(serialized.encode("utf-8")) > MAX_SNAPSHOT_BYTES:
            raise OperationalMutationError(
                f"Operational snapshot exceeds {MAX_SNAPSHOT_BYTES} bytes.",
            )
        return serialized

    @staticmethod
    def _event(
        mutation: dict[str, Any],
        command_id: str,
        revision: int,
        domain: str,
        snapshot: dict[str, Any],
    ) -> dict[str, Any]:
        if domain == "workspace":
            state = snapshot
        elif domain == "runtime":
            state = {
                field: snapshot[field]
                for field in ("aircraft", "missions", "commands", "trails", "simulation")
            }
        else:
            state = snapshot[domain]
        state_json = json.dumps(state, ensure_ascii=False, separators=(",", ":"))
        requires_snapshot = len(state_json.encode("utf-8")) > MAX_EVENT_STATE_BYTES
        return {
            "kind": "event",
            "workspaceId": mutation["workspace_id"],
            "revision": revision,
            "eventId": f"{mutation['workspace_id']}:{revision}",
            "commandId": command_id,
            "originClientId": mutation["client_id"],
            "type": mutation["type"],
            "domain": domain,
            "state": None if requires_snapshot else copy.deepcopy(state),
            "requiresSnapshot": requires_snapshot,
            "timestamp": time.time(),
        }

    def _trim(self, workspace_id: str, revision: int) -> None:
        self._connection.execute(
            "DELETE FROM operational_events WHERE workspace_id = ? AND revision <= ?",
            (workspace_id, max(0, revision - EVENT_RETENTION)),
        )
        self._connection.execute(
            """
            DELETE FROM operational_commands
            WHERE workspace_id = ? AND rowid NOT IN (
                SELECT rowid FROM operational_commands
                WHERE workspace_id = ?
                ORDER BY created_at DESC
                LIMIT ?
            )
            """,
            (workspace_id, workspace_id, COMMAND_RETENTION),
        )

    def events_after(self, workspace_id: str, revision: int) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._connection.execute(
                """
                SELECT event_json FROM operational_events
                WHERE workspace_id = ? AND revision > ?
                ORDER BY revision ASC
                LIMIT ?
                """,
                (workspace_id, revision, MAX_REPLAY_EVENTS + 1),
            ).fetchall()
            return [json.loads(row["event_json"]) for row in rows]

    def revisions(self) -> dict[str, int]:
        with self._lock:
            rows = self._connection.execute(
                "SELECT workspace_id, revision FROM workspace_state",
            ).fetchall()
            return {str(row["workspace_id"]): int(row["revision"]) for row in rows}

    def recovery(self, workspace_id: str, revision: int | None) -> dict[str, Any]:
        snapshot = self.snapshot(workspace_id)
        if revision is None:
            return {"kind": "snapshot", **snapshot}
        if revision == snapshot["revision"]:
            return {"kind": "ready", "workspaceId": workspace_id, "revision": revision}
        events = self.events_after(workspace_id, revision)
        contiguous = bool(events) and events[0]["revision"] == revision + 1
        replay_complete = (
            contiguous
            and len(events) <= MAX_REPLAY_EVENTS
            and events[-1]["revision"] == snapshot["revision"]
        )
        replay_self_contained = replay_complete and not any(
            event.get("requiresSnapshot") for event in events
        )
        if replay_self_contained:
            return {"kind": "replay", "workspaceId": workspace_id, "events": events}
        return {"kind": "snapshot", **snapshot}

    def health(self) -> dict[str, Any]:
        with self._lock:
            workspaces = self._connection.execute(
                "SELECT COUNT(*) FROM workspace_state",
            ).fetchone()[0]
            events = self._connection.execute(
                "SELECT COUNT(*) FROM operational_events",
            ).fetchone()[0]
            commands = self._connection.execute(
                "SELECT COUNT(*) FROM operational_commands",
            ).fetchone()[0]
        return {
            "database": str(self.path),
            "workspaces": workspaces,
            "retained_events": events,
            "retained_commands": commands,
            "event_retention": EVENT_RETENTION,
            "max_replay_events": MAX_REPLAY_EVENTS,
            "command_retention": COMMAND_RETENTION,
            "max_snapshot_bytes": MAX_SNAPSHOT_BYTES,
        }

    def close(self) -> None:
        with self._lock:
            self._connection.close()
        log_event(
            "INFO",
            "database",
            "connection.closed",
            "The authoritative operational-state SQLite connection was closed.",
            role="operational_state",
            engine="sqlite",
            path=self.path,
            workspace_id=_OPERATIONAL_CONFIG.workspace_id,
        )
