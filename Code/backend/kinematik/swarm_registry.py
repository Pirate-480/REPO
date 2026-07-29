"""Backend-authoritative, process-lifetime swarm registry.

A swarm is an operational aggregate, independent from an individual planned
mission.  This module deliberately owns membership so browser-local state
cannot become a competing source of truth.
"""
from __future__ import annotations

from datetime import datetime, timezone
from enum import StrEnum
from threading import RLock
from typing import Literal
import uuid

from pydantic import BaseModel, Field, field_validator, model_validator


class SwarmLifecycle(StrEnum):
    DRAFT = "DRAFT"
    ASSEMBLING = "ASSEMBLING"
    ACTIVE = "ACTIVE"
    RECONFIGURING = "RECONFIGURING"
    DISSOLVING = "DISSOLVING"
    DISBANDED = "DISBANDED"


class MemberTask(BaseModel):
    aircraft_id: str
    task_type: str
    parameters: dict = Field(default_factory=dict)

    @field_validator("aircraft_id", "task_type")
    @classmethod
    def non_empty(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("empty values are not allowed")
        return value


class CreateSwarmRequest(BaseModel):
    name: str | None = None
    member_ids: list[str] = Field(min_length=2, max_length=50)
    leader_id: str | None = None
    backup_leader_id: str | None = None
    formation_type: str = "FREE"
    formation_spacing_m: float = Field(default=15.0, gt=0, le=500)
    member_tasks: list[MemberTask] = Field(default_factory=list)

    @field_validator("member_ids")
    @classmethod
    def normalize_members(cls, members: list[str]) -> list[str]:
        normalized = [str(member).strip() for member in members]
        if any(not member for member in normalized):
            raise ValueError("member_ids cannot contain empty values")
        if len(set(normalized)) != len(normalized):
            raise ValueError("member_ids must be unique")
        return normalized

    @model_validator(mode="after")
    def validate_references(self):
        members = set(self.member_ids)
        if self.leader_id is not None and self.leader_id not in members:
            raise ValueError("leader_id must be a member")
        if self.backup_leader_id is not None and self.backup_leader_id not in members:
            raise ValueError("backup_leader_id must be a member")
        if self.leader_id is not None and self.leader_id == self.backup_leader_id:
            raise ValueError("leader_id and backup_leader_id must differ")
        task_members = [task.aircraft_id for task in self.member_tasks]
        if len(set(task_members)) != len(task_members):
            raise ValueError("only one task per member is allowed")
        if not set(task_members).issubset(members):
            raise ValueError("member_tasks may only target swarm members")
        return self


class UpdateSwarmRequest(BaseModel):
    name: str | None = None
    leader_id: str | None = None
    backup_leader_id: str | None = None
    formation_type: str | None = None
    formation_spacing_m: float | None = Field(default=None, gt=0, le=500)
    expected_state_version: int | None = Field(default=None, ge=1)


class ReplaceSwarmMembersRequest(BaseModel):
    """Desired full membership for an idle swarm; applied atomically."""
    member_ids: list[str] = Field(min_length=2, max_length=50)
    leader_id: str | None = None
    backup_leader_id: str | None = None
    expected_state_version: int = Field(ge=1)

    @field_validator("member_ids")
    @classmethod
    def normalize_members(cls, members: list[str]) -> list[str]:
        normalized = [str(member).strip() for member in members]
        if any(not member for member in normalized):
            raise ValueError("member_ids cannot contain empty values")
        if len(set(normalized)) != len(normalized):
            raise ValueError("member_ids must be unique")
        return normalized

    @model_validator(mode="after")
    def validate_references(self):
        members = set(self.member_ids)
        if self.leader_id is not None and self.leader_id not in members:
            raise ValueError("leader_id must be a member")
        if self.backup_leader_id is not None and self.backup_leader_id not in members:
            raise ValueError("backup_leader_id must be a member")
        if self.leader_id == self.backup_leader_id and self.leader_id is not None:
            raise ValueError("leader_id and backup_leader_id must differ")
        return self

class TransferSwarmMemberRequest(BaseModel):
    source_swarm_id: str
    target_swarm_id: str
    aircraft_id: str
    expected_source_version: int = Field(ge=1)
    expected_target_version: int = Field(ge=1)

    @model_validator(mode="after")
    def validate_distinct_swarms(self):
        if not self.source_swarm_id.strip() or not self.target_swarm_id.strip() or not self.aircraft_id.strip():
            raise ValueError("source, target, and aircraft ids are required")
        if self.source_swarm_id == self.target_swarm_id:
            raise ValueError("source and target swarms must differ")
        return self

class SwarmRecord(BaseModel):
    swarm_id: str
    name: str
    creation_mode: Literal["MANUAL", "AUTO"]
    leader_id: str
    backup_leader_id: str | None = None
    member_ids: list[str]
    formation_type: str
    formation_spacing_m: float
    lifecycle_state: SwarmLifecycle = SwarmLifecycle.DRAFT
    member_tasks: list[MemberTask] = Field(default_factory=list)
    active_mission_id: str | None = None
    state_version: int = 1
    created_at: datetime
    updated_at: datetime


class SwarmRegistryError(Exception):
    pass


class SwarmNotFoundError(SwarmRegistryError):
    pass


class SwarmConflictError(SwarmRegistryError):
    pass


class SwarmStateVersionConflict(SwarmConflictError):
    pass


class SwarmRegistry:
    def __init__(self) -> None:
        self._lock = RLock()
        self._swarms: dict[str, SwarmRecord] = {}
        self._member_owner: dict[str, str] = {}

    @staticmethod
    def _now() -> datetime:
        return datetime.now(timezone.utc)

    @staticmethod
    def _copy(record: SwarmRecord) -> SwarmRecord:
        return record.model_copy(deep=True)

    def list(self) -> list[SwarmRecord]:
        """Return operational swarms only; disbanded records are no longer UI targets."""
        with self._lock:
            return [
                self._copy(record) for record in self._swarms.values()
                if record.lifecycle_state is not SwarmLifecycle.DISBANDED
            ]

    def get(self, swarm_id: str) -> SwarmRecord:
        with self._lock:
            record = self._swarms.get(swarm_id)
            if record is None:
                raise SwarmNotFoundError(f"Swarm {swarm_id} was not found.")
            return self._copy(record)

    def create_manual(self, request: CreateSwarmRequest) -> SwarmRecord:
        with self._lock:
            owners = {
                member: self._member_owner[member]
                for member in request.member_ids
                if member in self._member_owner
            }
            if owners:
                details = ", ".join(f"{member}→{swarm_id}" for member, swarm_id in sorted(owners.items()))
                raise SwarmConflictError(f"Members already belong to an active swarm: {details}")

            swarm_id = f"swm_{uuid.uuid4().hex[:12]}"
            now = self._now()
            leader_id = request.leader_id or request.member_ids[0]
            record = SwarmRecord(
                swarm_id=swarm_id,
                name=request.name.strip() if request.name and request.name.strip() else f"Swarm-{swarm_id[-4:].upper()}",
                creation_mode="MANUAL",
                leader_id=leader_id,
                backup_leader_id=request.backup_leader_id,
                member_ids=list(request.member_ids),
                formation_type=request.formation_type,
                formation_spacing_m=request.formation_spacing_m,
                member_tasks=request.member_tasks,
                created_at=now,
                updated_at=now,
            )
            self._swarms[swarm_id] = record
            for member in record.member_ids:
                self._member_owner[member] = swarm_id
            return self._copy(record)

    def update(self, swarm_id: str, request: UpdateSwarmRequest) -> SwarmRecord:
        with self._lock:
            record = self._swarms.get(swarm_id)
            if record is None:
                raise SwarmNotFoundError(f"Swarm {swarm_id} was not found.")
            if request.expected_state_version is not None and request.expected_state_version != record.state_version:
                raise SwarmStateVersionConflict(
                    f"Expected version {request.expected_state_version}, current version is {record.state_version}."
                )
            updates = request.model_dump(exclude_unset=True, exclude={"expected_state_version"})
            if "leader_id" in updates and updates["leader_id"] not in record.member_ids:
                raise SwarmConflictError("leader_id must be a current member")
            if "backup_leader_id" in updates and updates["backup_leader_id"] is not None and updates["backup_leader_id"] not in record.member_ids:
                raise SwarmConflictError("backup_leader_id must be a current member")
            prospective_leader = updates.get("leader_id", record.leader_id)
            prospective_backup = updates.get("backup_leader_id", record.backup_leader_id)
            if prospective_leader == prospective_backup:
                raise SwarmConflictError("leader_id and backup_leader_id must differ")
            if "name" in updates:
                updates["name"] = updates["name"].strip() or record.name
            for field, value in updates.items():
                setattr(record, field, value)
            record.state_version += 1
            record.updated_at = self._now()
            return self._copy(record)

    def disband(self, swarm_id: str, expected_state_version: int | None = None) -> SwarmRecord:
        with self._lock:
            record = self._swarms.get(swarm_id)
            if record is None:
                raise SwarmNotFoundError(f"Swarm {swarm_id} was not found.")
            if expected_state_version is not None and expected_state_version != record.state_version:
                raise SwarmStateVersionConflict(
                    f"Expected version {expected_state_version}, current version is {record.state_version}."
                )
            record.lifecycle_state = SwarmLifecycle.DISBANDED
            record.state_version += 1
            record.updated_at = self._now()
            for member in record.member_ids:
                self._member_owner.pop(member, None)
            return self._copy(record)
    def bind_mission(self, swarm_id: str, mission_id: str) -> SwarmRecord:
        """Atomically reserve a swarm for one backend-managed mission."""
        with self._lock:
            record = self._swarms.get(swarm_id)
            if record is None:
                raise SwarmNotFoundError(f"Swarm {swarm_id} was not found.")
            if record.lifecycle_state == SwarmLifecycle.DISBANDED:
                raise SwarmConflictError("A disbanded swarm cannot receive a mission")
            if record.active_mission_id is not None:
                raise SwarmConflictError(
                    f"Swarm {swarm_id} already has active mission {record.active_mission_id}."
                )
            record.active_mission_id = mission_id
            record.lifecycle_state = SwarmLifecycle.ASSEMBLING
            record.state_version += 1
            record.updated_at = self._now()
            return self._copy(record)

    def complete_mission(self, swarm_id: str, mission_id: str, *, ready: bool) -> SwarmRecord:
        """Publish the planner result without allowing an old job to overwrite newer state."""
        with self._lock:
            record = self._swarms.get(swarm_id)
            if record is None:
                raise SwarmNotFoundError(f"Swarm {swarm_id} was not found.")
            if record.active_mission_id != mission_id:
                raise SwarmConflictError(
                    f"Mission {mission_id} is not the active mission of swarm {swarm_id}."
                )
            if ready:
                record.lifecycle_state = SwarmLifecycle.ACTIVE
            else:
                record.active_mission_id = None
                record.lifecycle_state = SwarmLifecycle.DRAFT
            record.state_version += 1
            record.updated_at = self._now()
            return self._copy(record)



    def replace_members(self, swarm_id: str, request: ReplaceSwarmMembersRequest) -> SwarmRecord:
        """Replace idle-swarm membership in one locked transaction.

        This is intentionally unavailable while a mission is bound. A live
        transfer requires coordinated re-planning, not a registry-only edit.
        """
        with self._lock:
            record = self._swarms.get(swarm_id)
            if record is None:
                raise SwarmNotFoundError(f"Swarm {swarm_id} was not found.")
            if record.state_version != request.expected_state_version:
                raise SwarmStateVersionConflict(
                    f"Expected version {request.expected_state_version}, current version is {record.state_version}."
                )
            if record.lifecycle_state in (SwarmLifecycle.DISBANDED, SwarmLifecycle.ASSEMBLING, SwarmLifecycle.ACTIVE):
                raise SwarmConflictError("Membership can only change while the swarm is idle.")
            requested = set(request.member_ids)
            for member in requested:
                owner = self._member_owner.get(member)
                if owner is not None and owner != swarm_id:
                    raise SwarmConflictError(f"Member {member} already belongs to active swarm {owner}.")
            previous = set(record.member_ids)
            for member in previous - requested:
                self._member_owner.pop(member, None)
            for member in requested:
                self._member_owner[member] = swarm_id
            record.member_ids = list(request.member_ids)
            record.leader_id = request.leader_id or (record.leader_id if record.leader_id in requested else record.member_ids[0])
            record.backup_leader_id = request.backup_leader_id
            if record.backup_leader_id == record.leader_id:
                record.backup_leader_id = None
            record.member_tasks = [task for task in record.member_tasks if task.aircraft_id in requested]
            record.state_version += 1
            record.updated_at = self._now()
            return self._copy(record)

    def simulation_join_member(self, aircraft_id: str, target_swarm_id: str) -> SwarmRecord:
        """Safe digital-twin membership update used only by Timeline commands."""
        with self._lock:
            target = self._swarms.get(target_swarm_id)
            if target is None or target.lifecycle_state == SwarmLifecycle.DISBANDED:
                raise SwarmNotFoundError(f"Swarm {target_swarm_id} was not found.")
            current_id = self._member_owner.get(aircraft_id)
            if current_id == target_swarm_id:
                return self._copy(target)
            if current_id is not None:
                source = self._swarms.get(current_id)
                if source is not None and aircraft_id in source.member_ids:
                    source.member_ids.remove(aircraft_id)
                    if source.leader_id == aircraft_id and source.member_ids:
                        source.leader_id = source.member_ids[0]
                    source.state_version += 1
                    source.updated_at = self._now()
            if aircraft_id not in target.member_ids:
                target.member_ids.append(aircraft_id)
            self._member_owner[aircraft_id] = target_swarm_id
            target.lifecycle_state = SwarmLifecycle.RECONFIGURING
            target.state_version += 1
            target.updated_at = self._now()
            return self._copy(target)

    def simulation_leave_member(self, aircraft_id: str, source_swarm_id: str | None) -> SwarmRecord | None:
        """Detach one vehicle without deleting the surrounding digital-twin swarm."""
        with self._lock:
            swarm_id = source_swarm_id or self._member_owner.get(aircraft_id)
            if swarm_id is None:
                return None
            source = self._swarms.get(swarm_id)
            if source is None:
                return None
            if aircraft_id in source.member_ids:
                source.member_ids.remove(aircraft_id)
            self._member_owner.pop(aircraft_id, None)
            if source.leader_id == aircraft_id and source.member_ids:
                source.leader_id = source.member_ids[0]
            source.lifecycle_state = SwarmLifecycle.RECONFIGURING
            source.state_version += 1
            source.updated_at = self._now()
            return self._copy(source)
    def transfer_member(self, request: TransferSwarmMemberRequest) -> tuple[SwarmRecord, SwarmRecord]:
        """Move one member across two idle swarms in one registry transaction."""
        with self._lock:
            source = self._swarms.get(request.source_swarm_id)
            target = self._swarms.get(request.target_swarm_id)
            if source is None:
                raise SwarmNotFoundError(f"Swarm {request.source_swarm_id} was not found.")
            if target is None:
                raise SwarmNotFoundError(f"Swarm {request.target_swarm_id} was not found.")
            if source.state_version != request.expected_source_version or target.state_version != request.expected_target_version:
                raise SwarmStateVersionConflict("Source or target swarm version is stale.")
            for record in (source, target):
                if record.lifecycle_state in (SwarmLifecycle.DISBANDED, SwarmLifecycle.ASSEMBLING, SwarmLifecycle.ACTIVE):
                    raise SwarmConflictError("Membership transfer requires both swarms to be idle.")
            if request.aircraft_id not in source.member_ids:
                raise SwarmConflictError(f"Member {request.aircraft_id} does not belong to source swarm.")
            if request.aircraft_id in target.member_ids:
                raise SwarmConflictError(f"Member {request.aircraft_id} already belongs to target swarm.")
            if len(source.member_ids) <= 2:
                raise SwarmConflictError("Transfer would leave the source swarm below its two-member minimum.")
            source.member_ids.remove(request.aircraft_id)
            target.member_ids.append(request.aircraft_id)
            self._member_owner[request.aircraft_id] = target.swarm_id
            if source.leader_id == request.aircraft_id:
                source.leader_id = source.member_ids[0]
            if source.backup_leader_id == request.aircraft_id:
                source.backup_leader_id = None
            source.member_tasks = [task for task in source.member_tasks if task.aircraft_id != request.aircraft_id]
            now = self._now()
            for record in (source, target):
                record.state_version += 1
                record.updated_at = now
            return self._copy(source), self._copy(target)
