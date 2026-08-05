"""Backend-authoritative command queue and replayable timeline events."""
from __future__ import annotations

from datetime import datetime, timezone
from enum import StrEnum
from threading import RLock
from typing import Any, Callable
import hashlib
import json
import logging
import math
import time
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


logger = logging.getLogger("skypath.commands")


COMMAND_RECORD_MAX = 10_000
COMMAND_RECORD_RETENTION_S = 3_600.0


class CommandType(StrEnum):
    TAXI = "TAXI"
    TAKEOFF = "TAKEOFF"
    CLIMB = "CLIMB"
    FOLLOW_ROUTE = "FOLLOW_ROUTE"
    JOIN_SWARM = "JOIN_SWARM"
    LEAVE_SWARM = "LEAVE_SWARM"
    GO_TO_POINT = "GO_TO_POINT"
    GO_TO_TARGET = "GO_TO_TARGET"
    GO_TO_MARKER = "GO_TO_MARKER"
    DIVE_NOW = "DIVE_NOW"
    RETURN_TO_RUNWAY = "RETURN_TO_RUNWAY"


class CommandPriority(StrEnum):
    NORMAL = "NORMAL"
    HIGH = "HIGH"
    EMERGENCY = "EMERGENCY"


class CommandStatus(StrEnum):
    ACCEPTED = "ACCEPTED"
    SCHEDULED = "SCHEDULED"
    WAITING_FOR_CONDITION = "WAITING_FOR_CONDITION"
    EXECUTING = "EXECUTING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"
    CANCELLED = "CANCELLED"
    REJECTED = "REJECTED"


class GeoPoint(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    alt: float = Field(ge=-1000, le=100000)

    @field_validator("lat", "lon", "alt")
    @classmethod
    def finite(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("coordinates must be finite")
        return value


class _CommandParameters(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TaxiParameters(_CommandParameters):
    airport_id: str = Field(min_length=1)
    # The browser may echo a known node for operator context, but the backend
    # verifies it against the aircraft's current authoritative ground state.
    start_node_id: str | None = Field(default=None, min_length=1)
    waypoint_node_ids: list[str] = Field(default_factory=list, max_length=64)
    destination_node_id: str = Field(min_length=1)
    max_ground_speed_mps: float = Field(default=7, gt=0, le=40)
    hold_short: bool = True


class TakeoffParameters(_CommandParameters):
    airport_id: str = Field(min_length=1)
    runway_id: str = Field(min_length=1)
    target_altitude_msl: float = Field(gt=0)
    initial_heading_deg: float = Field(ge=0, lt=360)
    formation_takeoff_mode: str = "SEQUENTIAL"
    separation_seconds: float = Field(default=8, ge=0)


CLIMB_MAX_ALTITUDE_MSL = 12_000.0
CLIMB_MAX_RATE_LIMIT_MPS = 30.0


class ClimbParameters(_CommandParameters):
    target_altitude_msl: float = Field(gt=0, le=CLIMB_MAX_ALTITUDE_MSL)
    target_speed_mps: float = Field(gt=0)
    rate_limit_mps: float = Field(gt=0, le=CLIMB_MAX_RATE_LIMIT_MPS)
    resume_route: bool = True
    # Optional heading the operator drew on the map (Timeline "Pick Heading on
    # Map") for the initial leg of the climb — start position/altitude always
    # come from live backend telemetry (see ground_operations.start_climb),
    # never from this request; this only orients the horizontal component.
    initial_heading_deg: float | None = Field(default=None, ge=0, lt=360)


class FollowRouteParameters(_CommandParameters):
    route_id: str | None = None
    waypoints: list[GeoPoint] = Field(min_length=1)
    restricted_areas: list[dict[str, Any]] = Field(default_factory=list)
    formation: str = Field(default="V", min_length=1)
    replan_policy: str = "SAFE_REPLACE"


class JoinSwarmParameters(_CommandParameters):
    target_mission_id: str = Field(min_length=1)
    target_swarm_id: str = Field(min_length=1)
    formation: str = Field(default="V", min_length=1)
    join_strategy: str = "REAR_SAFE_SLOT"
    rendezvous_timeout_s: float = Field(default=180, gt=0)


class LeaveSwarmParameters(_CommandParameters):
    exit_direction: str = Field(min_length=1)
    separation_distance_m: float = Field(gt=0)
    next_action: str = Field(min_length=1)


class GoToPointParameters(_CommandParameters):
    point: GeoPoint
    arrival_radius_m: float = Field(default=80, gt=0)
    hold_after_arrival: bool = False
    allow_auto_launch: bool = False


class GoToTargetParameters(_CommandParameters):
    target_id: str = Field(min_length=1)
    target: GeoPoint | None = None
    approach_mode: str = "STANDOFF"
    standoff_distance_m: float = Field(default=300, ge=0)
    heading_constraint_deg: float | None = Field(default=None, ge=0, lt=360)
    hold_after_arrival: bool = True


class GoToMarkerParameters(_CommandParameters):
    marker_id: str = Field(min_length=1)
    marker: GeoPoint | None = None
    arrival_radius_m: float = Field(default=80, gt=0)
    hold_after_arrival: bool = True


class DiveNowParameters(_CommandParameters):
    target: GeoPoint
    min_agl_m: float = Field(gt=0)
    max_descent_rate_mps: float = Field(gt=0)
    pullout_altitude_msl: float = Field(gt=0)
    post_dive_action: str = Field(min_length=1)


class ReturnToRunwayParameters(_CommandParameters):
    airport_id: str = Field(min_length=1)
    runway_id: str = Field(min_length=1)
    arrival_altitude_msl: float = Field(gt=0)
    go_around_policy: str = "AUTO"
    land_sequentially: bool = True


_PARAMETER_MODELS: dict[CommandType, type[_CommandParameters]] = {
    CommandType.TAXI: TaxiParameters,
    CommandType.TAKEOFF: TakeoffParameters,
    CommandType.CLIMB: ClimbParameters,
    CommandType.FOLLOW_ROUTE: FollowRouteParameters,
    CommandType.JOIN_SWARM: JoinSwarmParameters,
    CommandType.LEAVE_SWARM: LeaveSwarmParameters,
    CommandType.GO_TO_POINT: GoToPointParameters,
    CommandType.GO_TO_TARGET: GoToTargetParameters,
    CommandType.GO_TO_MARKER: GoToMarkerParameters,
    CommandType.DIVE_NOW: DiveNowParameters,
    CommandType.RETURN_TO_RUNWAY: ReturnToRunwayParameters,
}


class CommandCreateRequest(BaseModel):
    client_command_id: str = Field(min_length=1, max_length=160)
    mission_id: str | None = None
    aircraft_ids: list[str] = Field(default_factory=list, max_length=50)
    swarm_id: str | None = Field(default=None, min_length=1, max_length=160)
    type: CommandType
    execute_at: float | None = None
    priority: CommandPriority = CommandPriority.NORMAL
    parameters: dict[str, Any] = Field(default_factory=dict)
    expected_state_version: int | None = Field(default=None, ge=0)

    @field_validator("aircraft_ids")
    @classmethod
    def validate_aircraft_ids(cls, value: list[str]) -> list[str]:
        result = [str(item).strip() for item in value]
        if any(not item for item in result) or len(set(result)) != len(result):
            raise ValueError("aircraft_ids must be non-empty and unique")
        return result

    @field_validator("execute_at")
    @classmethod
    def validate_execute_at(cls, value: float | None) -> float | None:
        if value is not None and not math.isfinite(value):
            raise ValueError("execute_at must be finite")
        return value

    @model_validator(mode="after")
    def validate_contract(self) -> "CommandCreateRequest":
        if not self.aircraft_ids and self.swarm_id is None:
            raise ValueError("aircraft_ids or swarm_id is required")
        parameter_model = _PARAMETER_MODELS[self.type]
        self.parameters = parameter_model.model_validate(self.parameters).model_dump(mode="json")
        return self


class CommandRescheduleRequest(BaseModel):
    execute_at: float
    expected_state_version: int | None = Field(default=None, ge=0)

    @field_validator("execute_at")
    @classmethod
    def validate_execute_at(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("execute_at must be finite")
        return value


class CommandRecord(BaseModel):
    command_id: str
    client_command_id: str
    mission_id: str | None
    aircraft_ids: list[str]
    swarm_id: str | None = None
    type: CommandType
    status: CommandStatus
    priority: CommandPriority
    parameters: dict[str, Any]
    scheduled_for: float
    state_version: int
    created_at: datetime
    updated_at: datetime
    cancel_requested: bool = False
    failure_reason: str | None = None
    wait_reason: str | None = None
    aircraft_outcomes: dict[str, str] = Field(default_factory=dict)
    request_fingerprint: str = Field(exclude=True)


class CommandEvent(BaseModel):
    event_id: int
    timestamp: float
    sim_time: float
    mission_id: str | None
    command_id: str
    type: str
    severity: str = "info"
    aircraft_ids: list[str]
    payload: dict[str, Any] = Field(default_factory=dict)


class CommandConflictError(Exception):
    pass


class CommandStateVersionConflict(CommandConflictError):
    pass


class CommandNotFoundError(Exception):
    pass


class CommandService:
    """Locked command state whose replay log is the UI's canonical timeline."""

    def __init__(
        self,
        *,
        sim_time: Callable[[], float] | None = None,
        swarm_member_resolver: Callable[[str], list[str]] | None = None,
        record_max: int = COMMAND_RECORD_MAX,
        record_retention_s: float = COMMAND_RECORD_RETENTION_S,
    ) -> None:
        self._lock = RLock()
        self._commands: dict[str, CommandRecord] = {}
        self._client_index: dict[str, str] = {}
        self._events: list[CommandEvent] = []
        self._event_id = 0
        self._state_version = 0
        self._sim_time = sim_time or time.time
        self._swarm_member_resolver = swarm_member_resolver
        self._record_max = max(0, int(record_max))
        self._record_retention_s = max(0.0, float(record_retention_s))

    @staticmethod
    def _now() -> datetime:
        return datetime.now(timezone.utc)

    @staticmethod
    def _fingerprint(request: CommandCreateRequest) -> str:
        envelope = request.model_dump(mode="json", exclude={"client_command_id", "expected_state_version"})
        return hashlib.sha256(json.dumps(envelope, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

    def _sim_now(self) -> float:
        value = float(self._sim_time())
        if not math.isfinite(value):
            raise RuntimeError("simulation clock returned a non-finite time")
        return value

    def _touch(self, record: CommandRecord) -> None:
        self._state_version += 1
        record.state_version = self._state_version
        record.updated_at = self._now()

    def _event(self, record: CommandRecord, event_type: str, **payload: Any) -> None:
        self._event_id += 1
        sim_time = self._sim_now()
        logger.info("command=%s event=%s status=%s aircraft=%s", record.command_id, event_type, record.status.value, ",".join(record.aircraft_ids))
        self._events.append(CommandEvent(
            event_id=self._event_id, timestamp=time.time(), sim_time=sim_time,
            mission_id=record.mission_id, command_id=record.command_id, type=event_type,
            aircraft_ids=list(record.aircraft_ids),
            payload={**payload, "command_status": record.status.value, "state_version": record.state_version},
        ))
        if len(self._events) > 10_000:
            self._events = self._events[-10_000:]

    def _prune_records_locked(self) -> None:
        """Retain only a bounded window of terminal command records.

        Pending and executing commands are operational state, so they are never
        discarded by retention. Their client idempotency keys disappear together
        with their terminal record, preventing the index from outliving it.
        """
        terminal = {CommandStatus.COMPLETED, CommandStatus.FAILED, CommandStatus.CANCELLED, CommandStatus.REJECTED}
        cutoff = self._now().timestamp() - self._record_retention_s
        removable = [
            record for record in self._commands.values()
            if record.status in terminal and record.updated_at.timestamp() <= cutoff
        ] if self._record_retention_s > 0 else []

        remaining = len(self._commands) - len(removable)
        if self._record_max > 0 and remaining > self._record_max:
            already_selected = {record.command_id for record in removable}
            overflow = sorted(
                (record for record in self._commands.values() if record.status in terminal and record.command_id not in already_selected),
                key=lambda record: (record.updated_at, record.command_id),
            )[:remaining - self._record_max]
            removable.extend(overflow)

        for record in removable:
            self._commands.pop(record.command_id, None)
            if self._client_index.get(record.client_command_id) == record.command_id:
                self._client_index.pop(record.client_command_id, None)

    def _resolve_aircraft_ids(self, request: CommandCreateRequest) -> list[str]:
        if request.swarm_id is None:
            return list(request.aircraft_ids)
        if self._swarm_member_resolver is None:
            raise CommandConflictError("Swarm-targeted commands are unavailable because no swarm registry is configured.")
        members = [str(item).strip() for item in self._swarm_member_resolver(request.swarm_id)]
        if not members or any(not member for member in members) or len(set(members)) != len(members):
            raise CommandConflictError(f"Swarm {request.swarm_id} has no valid commandable members.")
        if request.aircraft_ids and set(request.aircraft_ids) != set(members):
            raise CommandConflictError("aircraft_ids must be omitted for a swarm command; the backend resolves swarm membership.")
        return members

    def _assert_expected_version(self, expected: int | None) -> None:
        if expected is not None and expected != self._state_version:
            raise CommandStateVersionConflict(f"STATE_VERSION_CONFLICT: expected {expected}, current version is {self._state_version}.")

    def submit(self, request: CommandCreateRequest) -> CommandRecord:
        with self._lock:
            self._prune_records_locked()
            fingerprint = self._fingerprint(request)
            existing_id = self._client_index.get(request.client_command_id)
            if existing_id:
                existing = self._commands[existing_id]
                if existing.request_fingerprint != fingerprint:
                    raise CommandConflictError("IDEMPOTENCY_KEY_REUSED: client_command_id was already used for a different command.")
                return existing.model_copy(deep=True)

            self._assert_expected_version(request.expected_state_version)
            scheduled_for = request.execute_at if request.execute_at is not None else self._sim_now()
            status = CommandStatus.SCHEDULED if scheduled_for > self._sim_now() else CommandStatus.ACCEPTED
            record = CommandRecord(
                command_id=f"cmd_{uuid.uuid4().hex[:16]}", client_command_id=request.client_command_id,
                mission_id=request.mission_id, aircraft_ids=self._resolve_aircraft_ids(request),
                swarm_id=request.swarm_id, type=request.type, status=status, priority=request.priority,
                parameters=request.parameters, scheduled_for=scheduled_for, state_version=self._state_version,
                created_at=self._now(), updated_at=self._now(), request_fingerprint=fingerprint,
            )
            self._touch(record)
            self._commands[record.command_id] = record
            self._client_index[record.client_command_id] = record.command_id
            self._event(record, "COMMAND_ACCEPTED", scheduled_for=scheduled_for, execute_immediately=scheduled_for <= self._sim_now(), command_type=record.type.value, swarm_id=record.swarm_id, parameters=record.parameters)
            if status == CommandStatus.SCHEDULED:
                self._event(record, "COMMAND_SCHEDULED", scheduled_for=scheduled_for)
            return record.model_copy(deep=True)

    def bind_mission(self, command_id: str, mission_id: str) -> CommandRecord:
        with self._lock:
            record = self._commands.get(command_id)
            if record is None:
                raise CommandNotFoundError(command_id)
            record.mission_id = mission_id
            self._touch(record)
            self._event(record, "COMMAND_REPLANNING", mission_id=mission_id)
            return record.model_copy(deep=True)

    def reschedule(self, command_id: str, request: CommandRescheduleRequest) -> CommandRecord:
        with self._lock:
            record = self._commands.get(command_id)
            if record is None:
                raise CommandNotFoundError(command_id)
            if record.status not in (CommandStatus.ACCEPTED, CommandStatus.SCHEDULED, CommandStatus.WAITING_FOR_CONDITION):
                raise CommandConflictError("Only ACCEPTED, SCHEDULED, or WAITING_FOR_CONDITION commands can be rescheduled.")
            self._assert_expected_version(request.expected_state_version)
            record.scheduled_for = request.execute_at
            record.status = CommandStatus.SCHEDULED if request.execute_at > self._sim_now() else CommandStatus.ACCEPTED
            record.wait_reason = None
            self._touch(record)
            self._event(record, "COMMAND_RESCHEDULED", scheduled_for=record.scheduled_for)
            return record.model_copy(deep=True)

    def complete(self, command_id: str) -> None:
        with self._lock:
            record = self._commands.get(command_id)
            if record is None or record.status == CommandStatus.CANCELLED:
                return
            record.status = CommandStatus.COMPLETED
            self._touch(record)
            self._event(record, "COMMAND_COMPLETED")
            self._prune_records_locked()

    def fail(self, command_id: str, reason: str) -> None:
        with self._lock:
            record = self._commands.get(command_id)
            if record is None or record.status == CommandStatus.CANCELLED:
                return
            record.status = CommandStatus.FAILED
            record.failure_reason = reason
            self._touch(record)
            self._event(record, "COMMAND_FAILED", reason=reason)
            self._prune_records_locked()

    def reject(self, command_id: str, reason: str) -> None:
        """Mark a command REJECTED: it never started for any aircraft (a
        structural validation failure at dispatch time, e.g. unknown taxi
        node/runway, or every targeted aircraft was ineligible) — distinct
        from fail(), which is for a command that started and then failed."""
        with self._lock:
            record = self._commands.get(command_id)
            if record is None or record.status == CommandStatus.CANCELLED:
                return
            record.status = CommandStatus.REJECTED
            record.failure_reason = reason
            self._touch(record)
            self._event(record, "COMMAND_REJECTED", reason=reason)
            self._prune_records_locked()

    def outcomes(self, command_id: str, outcomes: dict[str, str]) -> CommandRecord:
        """Persist per-aircraft validation/execution results in audit history."""
        with self._lock:
            record = self._commands.get(command_id)
            if record is None:
                raise CommandNotFoundError(command_id)
            record.aircraft_outcomes = dict(outcomes)
            self._touch(record)
            self._event(record, "COMMAND_AIRCRAFT_OUTCOMES", outcomes=dict(outcomes))
            return record.model_copy(deep=True)

    def reset(self) -> None:
        """Erase volatile simulation command state; static infrastructure remains."""
        with self._lock:
            self._commands.clear()
            self._client_index.clear()
            self._events.clear()
            self._event_id = 0
            self._state_version = 0
    def get(self, command_id: str) -> CommandRecord:
        with self._lock:
            record = self._commands.get(command_id)
            if record is None:
                raise CommandNotFoundError(command_id)
            return record.model_copy(deep=True)

    def records(self, mission_id: str | None = None) -> list[CommandRecord]:
        """Return command snapshots for operational/debug views.

        The event log remains the source of transition history; this method
        exposes the current authoritative record for every command, including
        commands that have not yet been bound to a mission.
        """
        with self._lock:
            self._prune_records_locked()
            records = [
                record.model_copy(deep=True)
                for record in self._commands.values()
                if mission_id is None or record.mission_id == mission_id
            ]
        return sorted(records, key=lambda record: (record.updated_at, record.command_id), reverse=True)

    def cancel(self, command_id: str) -> CommandRecord:
        with self._lock:
            record = self._commands.get(command_id)
            if record is None:
                raise CommandNotFoundError(command_id)
            if record.status in (CommandStatus.COMPLETED, CommandStatus.CANCELLED, CommandStatus.FAILED):
                raise CommandConflictError("Terminal commands cannot be cancelled.")
            record.status = CommandStatus.CANCELLED
            record.cancel_requested = True
            self._touch(record)
            self._event(record, "COMMAND_CANCELLED")
            self._prune_records_locked()
            return record.model_copy(deep=True)

    def phase(self, command_id: str, flight_phase: str, **payload: Any) -> None:
        """Publish a backend-produced operational phase without browser state."""
        with self._lock:
            record = self._commands.get(command_id)
            if record is None or record.status in (CommandStatus.CANCELLED, CommandStatus.FAILED, CommandStatus.REJECTED):
                return
            self._event(record, "COMMAND_PHASE_CHANGED", flight_phase=flight_phase, **payload)

    def sync_wait_reason(self, command_id: str, wait_reason: str | None) -> None:
        """Mirror GroundAircraftState.wait_reason onto the owning command.

        Called every ground_command_bridge.pump() tick (~0.5s) for every
        aircraft with an active command — a no-op unless the reason actually
        changed, so the replay log/timeline isn't flooded with duplicate
        events for a condition that hasn't moved.
        """
        with self._lock:
            record = self._commands.get(command_id)
            if record is None or record.status in (CommandStatus.CANCELLED, CommandStatus.FAILED, CommandStatus.REJECTED, CommandStatus.COMPLETED):
                return
            if record.wait_reason == wait_reason:
                return
            record.wait_reason = wait_reason
            self._touch(record)
            self._event(record, "COMMAND_PHASE_CHANGED", wait_reason=wait_reason)

    def has_pending_predecessor(self, record: CommandRecord, command_type: CommandType) -> bool:
        """Whether a compatible earlier command must finish before ``record``.

        Timeline operators commonly schedule a taxi and its takeoff together.
        The takeoff must remain queued while that earlier taxi owns the ground
        state, instead of being marked failed merely because both commands are
        already due.
        """
        pending = {CommandStatus.ACCEPTED, CommandStatus.SCHEDULED, CommandStatus.WAITING_FOR_CONDITION, CommandStatus.EXECUTING}
        with self._lock:
            target_ids = set(record.aircraft_ids)
            return any(
                candidate.command_id != record.command_id
                and candidate.type == command_type
                and candidate.status in pending
                and candidate.scheduled_for <= record.scheduled_for
                and target_ids.issubset(set(candidate.aircraft_ids))
                for candidate in self._commands.values()
            )

    def process_due(self, can_start: Callable[[CommandRecord], str | None] | None = None) -> list[CommandRecord]:
        """Start due commands whose operational prerequisites are satisfied.

        ``can_start`` is evaluated while the command lock is held so a deferred
        command stays queued and remains editable in the Timeline. It returns
        ``None`` when the command may start, or a short reason string when it
        must wait — a due-but-blocked command is moved to
        WAITING_FOR_CONDITION (with that reason recorded) instead of sitting
        silently at ACCEPTED/SCHEDULED, so the Timeline can render it as
        amber/blocked rather than indistinguishable from "not yet due".
        """
        started: list[CommandRecord] = []
        with self._lock:
            now = self._sim_now()
            for record in self._commands.values():
                if record.status not in (CommandStatus.ACCEPTED, CommandStatus.SCHEDULED, CommandStatus.WAITING_FOR_CONDITION):
                    continue
                if record.scheduled_for > now:
                    continue
                snapshot = record.model_copy(deep=True)
                reason = can_start(snapshot) if can_start is not None else None
                if reason is not None:
                    if record.status != CommandStatus.WAITING_FOR_CONDITION or record.wait_reason != reason:
                        record.status = CommandStatus.WAITING_FOR_CONDITION
                        record.wait_reason = reason
                        self._touch(record)
                        self._event(record, "COMMAND_WAITING", wait_reason=reason)
                    continue
                record.status = CommandStatus.EXECUTING
                record.wait_reason = None
                self._touch(record)
                self._event(record, "COMMAND_STARTED")
                started.append(record.model_copy(deep=True))
        return started

    def events(self, mission_id: str | None = None, after_event_id: int = 0) -> list[CommandEvent]:
        with self._lock:
            return [event.model_copy(deep=True) for event in self._events if event.event_id > after_event_id and (mission_id is None or event.mission_id == mission_id)]

    def state_version(self) -> int:
        with self._lock:
            return self._state_version

