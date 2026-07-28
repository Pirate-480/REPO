"""Backend-authoritative command queue and mission event replay buffer."""
from __future__ import annotations
import logging
from datetime import datetime, timezone
from enum import StrEnum
from threading import RLock
from typing import Any
import time
import uuid
from pydantic import BaseModel, Field, field_validator


logger = logging.getLogger("skypath.commands")
class CommandType(StrEnum):
    TAXI = "TAXI"
    TAKEOFF = "TAKEOFF"
    GO_TO_POINT = "GO_TO_POINT"
    RETURN_TO_BASE = "RETURN_TO_BASE"
    LOITER = "LOITER"
    DIVE = "DIVE"
    JOIN_SWARM = "JOIN_SWARM"
    LEAVE_SWARM = "LEAVE_SWARM"

class CommandStatus(StrEnum):
    ACCEPTED = "ACCEPTED"
    SCHEDULED = "SCHEDULED"
    EXECUTING = "EXECUTING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"
    CANCELLED = "CANCELLED"
    REJECTED = "REJECTED"

class CommandCreateRequest(BaseModel):
    client_command_id: str = Field(min_length=1, max_length=160)
    mission_id: str | None = None
    aircraft_ids: list[str] = Field(min_length=1, max_length=50)
    type: CommandType
    execute_at: float | None = None
    priority: str = "NORMAL"
    parameters: dict[str, Any] = Field(default_factory=dict)
    expected_state_version: int | None = Field(default=None, ge=1)

    @field_validator("aircraft_ids")
    @classmethod
    def validate_aircraft_ids(cls, value: list[str]) -> list[str]:
        result = [str(item).strip() for item in value]
        if any(not item for item in result) or len(set(result)) != len(result):
            raise ValueError("aircraft_ids must be non-empty and unique")
        return result

class CommandRecord(BaseModel):
    command_id: str
    client_command_id: str
    mission_id: str | None
    aircraft_ids: list[str]
    type: CommandType
    status: CommandStatus
    priority: str
    parameters: dict[str, Any]
    scheduled_for: float
    created_at: datetime
    updated_at: datetime
    cancel_requested: bool = False

class CommandEvent(BaseModel):
    event_id: int
    timestamp: float
    mission_id: str | None
    command_id: str
    type: str
    aircraft_ids: list[str]
    payload: dict[str, Any] = Field(default_factory=dict)

class CommandConflictError(Exception): pass
class CommandNotFoundError(Exception): pass

class CommandService:
    def __init__(self) -> None:
        self._lock = RLock()
        self._commands: dict[str, CommandRecord] = {}
        self._client_index: dict[str, str] = {}
        self._events: list[CommandEvent] = []
        self._event_id = 0

    @staticmethod
    def _now() -> datetime:
        return datetime.now(timezone.utc)

    def _event(self, record: CommandRecord, event_type: str, **payload: Any) -> None:
        self._event_id += 1
        logger.info("command=%s event=%s status=%s aircraft=%s", record.command_id, event_type, record.status.value, ",".join(record.aircraft_ids))
        self._events.append(CommandEvent(event_id=self._event_id, timestamp=time.time(), mission_id=record.mission_id, command_id=record.command_id, type=event_type, aircraft_ids=record.aircraft_ids, payload=payload))
        if len(self._events) > 10_000:
            self._events = self._events[-10_000:]

    def submit(self, request: CommandCreateRequest) -> CommandRecord:
        with self._lock:
            existing_id = self._client_index.get(request.client_command_id)
            if existing_id:
                return self._commands[existing_id].model_copy(deep=True)
            scheduled_for = request.execute_at if request.execute_at is not None else time.time()
            status = CommandStatus.SCHEDULED if scheduled_for > time.time() else CommandStatus.ACCEPTED
            record = CommandRecord(command_id=f"cmd_{uuid.uuid4().hex[:16]}", client_command_id=request.client_command_id, mission_id=request.mission_id, aircraft_ids=request.aircraft_ids, type=request.type, status=status, priority=request.priority, parameters=request.parameters, scheduled_for=scheduled_for, created_at=self._now(), updated_at=self._now())
            self._commands[record.command_id] = record
            self._client_index[record.client_command_id] = record.command_id
            self._event(record, "COMMAND_ACCEPTED", command_status=record.status)
            if status == CommandStatus.SCHEDULED:
                self._event(record, "COMMAND_SCHEDULED", scheduled_for=scheduled_for)
            return record.model_copy(deep=True)

    def bind_mission(self, command_id: str, mission_id: str) -> CommandRecord:
        with self._lock:
            record = self._commands.get(command_id)
            if record is None: raise CommandNotFoundError(command_id)
            record.mission_id = mission_id
            record.updated_at = self._now()
            self._event(record, "COMMAND_REPLANNING", mission_id=mission_id)
            return record.model_copy(deep=True)

    def complete(self, command_id: str) -> None:
        with self._lock:
            record = self._commands.get(command_id)
            if record is None or record.status == CommandStatus.CANCELLED: return
            record.status = CommandStatus.COMPLETED
            record.updated_at = self._now()
            self._event(record, "COMMAND_COMPLETED")

    def fail(self, command_id: str, reason: str) -> None:
        with self._lock:
            record = self._commands.get(command_id)
            if record is None or record.status == CommandStatus.CANCELLED: return
            record.status = CommandStatus.FAILED
            record.updated_at = self._now()
            self._event(record, "COMMAND_FAILED", reason=reason)
    def get(self, command_id: str) -> CommandRecord:
        with self._lock:
            record = self._commands.get(command_id)
            if record is None: raise CommandNotFoundError(command_id)
            return record.model_copy(deep=True)

    def cancel(self, command_id: str) -> CommandRecord:
        with self._lock:
            record = self._commands.get(command_id)
            if record is None: raise CommandNotFoundError(command_id)
            if record.status in (CommandStatus.COMPLETED, CommandStatus.CANCELLED):
                raise CommandConflictError("Completed or cancelled commands cannot be cancelled.")
            record.status = CommandStatus.CANCELLED
            record.cancel_requested = True
            record.updated_at = self._now()
            self._event(record, "COMMAND_CANCELLED")
            return record.model_copy(deep=True)

    def process_due(self) -> None:
        with self._lock:
            now = time.time()
            for record in self._commands.values():
                if record.status not in (CommandStatus.ACCEPTED, CommandStatus.SCHEDULED) or record.scheduled_for > now:
                    continue
                record.status = CommandStatus.EXECUTING
                record.updated_at = self._now()
                self._event(record, "COMMAND_STARTED", command_status=record.status)

    def events(self, mission_id: str | None, after_event_id: int = 0) -> list[CommandEvent]:
        with self._lock:
            return [event.model_copy(deep=True) for event in self._events if event.event_id > after_event_id and (mission_id is None or event.mission_id == mission_id)]

