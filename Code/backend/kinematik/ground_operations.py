"""Backend-authoritative static staging, taxi and runway operations.

The ground model is intentionally separate from browser drawing state.  A staging
zone is an apron/parking area; runways and taxi links are static infrastructure
owned by this service.  Commands reference stable IDs and every state change is
driven by simulation time.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from enum import StrEnum
from threading import RLock
from typing import Callable, Literal
import math
import time

from pydantic import BaseModel, ConfigDict, Field, field_validator


class GroundOperationError(Exception):
    pass


class GroundPhase(StrEnum):
    PARKED = "PARKED"
    TAXIING = "TAXIING"
    # Compatibility aliases keep existing clients/tests readable while the
    # public phase value uses the operator-facing state machine vocabulary.
    TAXI_OUT = "TAXIING"
    # A taxi may be cancelled between nodes. This must not claim that the
    # aircraft is parked or has reached hold-short when neither is true.
    TAXI_HOLD = "TAXI_HOLD"
    QUEUED_FOR_TAKEOFF = "QUEUED_FOR_TAKEOFF"
    HOLD_SHORT = "QUEUED_FOR_TAKEOFF"
    TAKING_OFF = "TAKING_OFF"
    TAKEOFF_ROLL = "TAKING_OFF"
    INITIAL_CLIMB = "INITIAL_CLIMB"
    CLIMBING = "CLIMBING"
    AIRBORNE = "AIRBORNE"
    LOITERING = "LOITERING"
    # Completed departure state. No route/target is pending, so the default
    # staging-zone loiter owns the simulated aircraft until a new command.
    AIRBORNE_LOITER = "LOITERING"
    EXECUTING_COMMAND = "EXECUTING_COMMAND"


class GeoPoint(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    alt: float = Field(default=0, ge=-1000, le=100000)

    @field_validator("lat", "lon", "alt")
    @classmethod
    def finite(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("coordinates must be finite")
        return value


# Length of the horizontal leg flown on the operator-drawn heading before a
# CLIMB command's vertical segment begins (see start_climb's initial_heading_deg).
CLIMB_INITIAL_LEG_M = 400.0


def _point_at_heading(origin: GeoPoint, heading_deg: float, distance_m: float) -> GeoPoint:
    """Same flat-earth approximation as _path_distances/_point_along_path
    below (lat_scale=111_320 m/deg, lon scaled by cos(lat)) — good enough for
    the short (hundreds-of-meters) initial climb leg this is used for."""
    lat_scale = 111_320.0
    lon_scale = lat_scale * math.cos(math.radians(origin.lat))
    heading_rad = math.radians(heading_deg)
    d_lat = (distance_m * math.cos(heading_rad)) / lat_scale
    d_lon = (distance_m * math.sin(heading_rad)) / lon_scale if lon_scale else 0.0
    return GeoPoint(lat=origin.lat + d_lat, lon=origin.lon + d_lon, alt=origin.alt)


class DefaultLoiterPattern(BaseModel):
    """Configurable post-takeoff holding behavior for a staging zone."""
    model_config = ConfigDict(extra="forbid")
    radius_m: float = Field(default=300, gt=25, le=20_000)
    altitude_msl: float = Field(default=1200, gt=0, le=100_000)
    direction: Literal["CW", "CCW"] = "CW"
    # When omitted, the final departure point becomes the loiter center.
    center: GeoPoint | None = None


class ParkingSlot(BaseModel):
    slot_id: str
    point: GeoPoint
    taxi_node_id: str


class TaxiNode(BaseModel):
    node_id: str
    point: GeoPoint


class TaxiSegment(BaseModel):
    segment_id: str
    from_node_id: str
    to_node_id: str
    length_m: float = Field(gt=0)


class StaticRunway(BaseModel):
    runway_id: str
    airport_id: str
    threshold_a: GeoPoint
    threshold_b: GeoPoint
    hold_short_node_id: str
    takeoff_entry_node_id: str
    heading_deg: float = Field(ge=0, lt=360)
    length_m: float = Field(gt=100)
    takeoff_roll_seconds: float = Field(default=12, gt=0)
    rotation_fraction: float = Field(default=0.65, gt=0.3, lt=0.9)
    departure_corridor_m: float = Field(default=1500, gt=100)
    initial_climb_rate_mps: float = Field(default=20, gt=0)
    active: bool = True
    max_queue: int = Field(default=8, ge=1, le=128)


class StagingZoneRecord(BaseModel):
    staging_zone_id: str
    airport_id: str
    name: str
    boundary: list[GeoPoint] = Field(min_length=3)
    parking_slots: list[ParkingSlot] = Field(min_length=1)
    linked_runway_ids: list[str] = Field(min_length=1)
    default_loiter_pattern: DefaultLoiterPattern = Field(default_factory=DefaultLoiterPattern)


class AirportGroundSite(BaseModel):
    airport_id: str
    name: str
    staging_zones: list[StagingZoneRecord]
    taxi_nodes: list[TaxiNode]
    taxi_segments: list[TaxiSegment]
    runways: list[StaticRunway]


class GroundAircraftState(BaseModel):
    aircraft_id: str
    airport_id: str
    # Canonical backend swarm identity for map colour grouping. It is optional
    # because individually-operated aircraft have no swarm assignment.
    swarm_id: str | None = None
    staging_zone_id: str
    parking_slot_id: str
    current_node_id: str
    # Authoritative map position for the Cesium ground-operation overlay.
    position: GeoPoint
    phase: GroundPhase = GroundPhase.PARKED
    active_command_id: str | None = None
    post_takeoff_behavior: str = "LOITER"
    loiter_pattern: DefaultLoiterPattern | None = None
    # Authoritative, map-facing profile. The frontend only renders these; it
    # never computes a route or advances an aircraft by itself.
    active_route: list[GeoPoint] = Field(default_factory=list)
    remaining_route: list[GeoPoint] = Field(default_factory=list)
    active_waypoint_index: int | None = None
    active_waypoint_node_id: str | None = None
    route_progress: float = Field(default=0.0, ge=0.0, le=1.0)
    wait_reason: str | None = None
    loiter_center: GeoPoint | None = None
    loiter_route: list[GeoPoint] = Field(default_factory=list)


class StageAircraftRequest(BaseModel):
    aircraft_id: str = Field(min_length=1)
    staging_zone_id: str = Field(min_length=1)
    parking_slot_id: str | None = None


class StagingZoneUpdateRequest(BaseModel):
    """Design/config update only. It never moves an aircraft by itself."""
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1)
    linked_runway_ids: list[str] | None = Field(default=None, min_length=1)
    default_loiter_pattern: DefaultLoiterPattern | None = None


class GroundEngageCommandRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    aircraft_ids: list[str] = Field(min_length=1, max_length=50)
    command_label: str = Field(default="ROUTE", min_length=1, max_length=80)


class RunwayOperationalStatus(BaseModel):
    runway_id: str
    airport_id: str
    active: bool
    queue_length: int
    active_takeoffs: int
    capacity: int
    available: bool
    reason: str | None = None


class StagingZoneOperationalStatus(BaseModel):
    staging_zone_id: str
    airport_id: str
    capacity: int
    occupied: int
    available_parking: int
    linked_runways: list[RunwayOperationalStatus]
    valid: bool
    validation_errors: list[str] = Field(default_factory=list)


class GroundAuditEvent(BaseModel):
    event_id: int
    timestamp: float
    type: str
    aircraft_ids: list[str] = Field(default_factory=list)
    staging_zone_id: str | None = None
    runway_id: str | None = None
    details: dict[str, object] = Field(default_factory=dict)


@dataclass
class _TimedGroundOperation:
    command_id: str
    aircraft_id: str
    target_phase: GroundPhase
    complete_at: float
    next_node_id: str
    begin_at: float = 0.0
    began: bool = True
    climb_started: bool = False
    complete_command: bool = False
    runway_id: str | None = None
    post_takeoff_behavior: str = "LOITER"
    loiter_pattern: DefaultLoiterPattern | None = None
    path_points: list[GeoPoint] = field(default_factory=list)
    path_distances_m: list[float] = field(default_factory=list)
    route_node_ids: list[str | None] = field(default_factory=list)
    kind: str = "taxi"
    target_altitude_msl: float | None = None


@dataclass
class GroundLifecycleEvent:
    command_id: str
    aircraft_id: str
    phase: GroundPhase
    completed: bool = False
    runway_id: str | None = None


def default_ground_sites() -> list[AirportGroundSite]:
    """One explicit, configurable Turkey training base.

    Coordinates are a project seed, not a published aerodrome dataset.  Product
    deployments must replace this configuration with surveyed local geometry.
    """
    airport_id = "TR-MARMARA-01"
    return [AirportGroundSite(
        airport_id=airport_id,
        name="Marmara Static Operations Base",
        staging_zones=[StagingZoneRecord(
            staging_zone_id="stg-marmara-01",
            airport_id=airport_id,
            name="Marmara Staging Apron",
            # A 240 x 240 m square apron with a 64-aircraft launch grid.
            # A full swarm can enter static ground operations in one TAXI command.
            boundary=[
                GeoPoint(lat=40.97555, lon=28.81330),
                GeoPoint(lat=40.97555, lon=28.81615),
                GeoPoint(lat=40.97771, lon=28.81615),
                GeoPoint(lat=40.97771, lon=28.81330),
            ],
            linked_runway_ids=["RWY-09-27"],
            default_loiter_pattern=DefaultLoiterPattern(radius_m=300, altitude_msl=1200),
            parking_slots=[
                ParkingSlot(
                    slot_id=f"PARK-{row * 8 + col + 1:02d}",
                    point=GeoPoint(lat=40.97582 + row * 0.00026, lon=28.81362 + col * 0.00033),
                    taxi_node_id="APRON-A" if row < 4 else "APRON-B",
                )
                for row in range(8) for col in range(8)
            ],
        )],
        taxi_nodes=[
            TaxiNode(node_id="APRON-A", point=GeoPoint(lat=40.97670, lon=28.81495)),
            TaxiNode(node_id="APRON-B", point=GeoPoint(lat=40.97710, lon=28.81495)),
            TaxiNode(node_id="TAXI-1", point=GeoPoint(lat=40.97520, lon=28.81655)),
            TaxiNode(node_id="TAXI-2", point=GeoPoint(lat=40.97210, lon=28.81755)),
            TaxiNode(node_id="HOLD-09", point=GeoPoint(lat=40.96800, lon=28.81870)),
            TaxiNode(node_id="RWY-09-ENTRY", point=GeoPoint(lat=40.96800, lon=28.81900)),
        ],
        taxi_segments=[
            TaxiSegment(segment_id="TX-A-1", from_node_id="APRON-A", to_node_id="TAXI-1", length_m=58),
            TaxiSegment(segment_id="TX-B-1", from_node_id="APRON-B", to_node_id="TAXI-1", length_m=58),
            TaxiSegment(segment_id="TX-1-2", from_node_id="TAXI-1", to_node_id="TAXI-2", length_m=370),
            TaxiSegment(segment_id="TX-2-H", from_node_id="TAXI-2", to_node_id="HOLD-09", length_m=460),
            TaxiSegment(segment_id="TX-H-R", from_node_id="HOLD-09", to_node_id="RWY-09-ENTRY", length_m=22),
        ],
        runways=[StaticRunway(
            runway_id="RWY-09-27", airport_id=airport_id,
            threshold_a=GeoPoint(lat=40.96800, lon=28.81900),
            threshold_b=GeoPoint(lat=40.96800, lon=28.83100),
            hold_short_node_id="HOLD-09", takeoff_entry_node_id="RWY-09-ENTRY",
            heading_deg=90, length_m=1000, takeoff_roll_seconds=12,
            rotation_fraction=0.65, departure_corridor_m=1500, initial_climb_rate_mps=20,
            active=True, max_queue=64,
        )],
    )]


class GroundOperationsService:
    def __init__(
        self,
        sites: list[AirportGroundSite] | None = None,
        pending_command_lookup: Callable[[str], bool] | None = None,
    ) -> None:
        self._lock = RLock()
        self._sites = {site.airport_id: site for site in (default_ground_sites() if sites is None else sites)}
        self._aircraft: dict[str, GroundAircraftState] = {}
        self._operations: list[_TimedGroundOperation] = []
        self._runway_available_at: dict[str, float] = {}
        # (centre, start time) for each backend-owned holding pattern. This
        # is simulation state, not UI animation: every /ground/status frame
        # carries the resulting authoritative aircraft position.
        self._loiter_origins: dict[str, tuple[GeoPoint, float]] = {}
        self._audit: list[GroundAuditEvent] = []
        self._next_audit_id = 0
        self._command_outcomes: dict[str, dict[str, str]] = {}
        # (aircraft_id) -> bool: is a QUEUED/READY Timeline task already
        # waiting for this aircraft? Injected (rather than importing
        # timeline_store directly) to avoid a module-level dependency from
        # this ground-truth simulation service onto the operator task
        # ledger — see _finish_command_or_loiter.
        self._pending_command_lookup = pending_command_lookup

    def infrastructure(self) -> list[AirportGroundSite]:
        with self._lock:
            return [site.model_copy(deep=True) for site in self._sites.values()]

    def aircraft_states(self) -> list[GroundAircraftState]:
        with self._lock:
            return [state.model_copy(deep=True) for state in self._aircraft.values()]

    def aircraft_state(self, aircraft_id: str) -> GroundAircraftState | None:
        """Read one backend-owned operational snapshot for command auditing."""
        with self._lock:
            state = self._aircraft.get(str(aircraft_id))
            return state.model_copy(deep=True) if state is not None else None

    def set_command_swarm(self, aircraft_ids: list[str], swarm_id: str | None) -> None:
        """Attach the backend swarm identity to map-facing operation state."""
        with self._lock:
            for aircraft_id in aircraft_ids:
                state = self._aircraft.get(str(aircraft_id))
                if state is not None:
                    state.swarm_id = str(swarm_id) if swarm_id is not None else None

    def taxi_options(self, aircraft_ids: list[str] | None = None) -> dict[str, object]:
        """Return backend-owned selectable taxi graph data and valid hold-shorts.

        This is intentionally an operation API, not a frontend graph cache: the
        current node and available destinations are derived from server state.
        """
        with self._lock:
            requested = {str(item) for item in aircraft_ids or []}
            airports = []
            for site in self._sites.values():
                hold_short_nodes = [runway.hold_short_node_id for runway in site.runways if runway.active]
                airports.append({
                    "airport_id": site.airport_id,
                    "nodes": [{"node_id": node.node_id, "point": node.point.model_dump()} for node in site.taxi_nodes],
                    "segments": [{"segment_id": segment.segment_id, "from_node_id": segment.from_node_id, "to_node_id": segment.to_node_id} for segment in site.taxi_segments],
                    "hold_short_nodes": hold_short_nodes,
                })
            aircraft = []
            for state in self._aircraft.values():
                if requested and state.aircraft_id not in requested:
                    continue
                site = self._sites.get(state.airport_id)
                destinations = [] if site is None else [
                    runway.hold_short_node_id for runway in site.runways
                    if runway.active and runway.runway_id in self._zone(state.staging_zone_id).linked_runway_ids
                ]
                aircraft.append({
                    "aircraft_id": state.aircraft_id,
                    "airport_id": state.airport_id,
                    "current_node_id": state.current_node_id,
                    "phase": state.phase.value,
                    "destination_node_ids": destinations,
                })
            return {"airports": airports, "aircraft": aircraft}

    def command_outcomes(self, command_id: str) -> dict[str, str]:
        with self._lock:
            return dict(self._command_outcomes.get(command_id, {}))

    def runway_threshold(self, airport_id: str, runway_id: str) -> dict[str, float] | None:
        """Plain-dict runway arrival point for SimulationTwin.apply's
        RETURN_TO_RUNWAY handling — the twin has no knowledge of static
        ground infrastructure, so this is its only window into it."""
        with self._lock:
            try:
                runway = self._runway(airport_id, runway_id)
            except GroundOperationError:
                return None
            return {"lat": runway.threshold_a.lat, "lon": runway.threshold_a.lon, "alt": runway.threshold_a.alt}

    def _record_command_outcomes(self, command_id: str, outcomes: dict[str, str]) -> None:
        self._command_outcomes[command_id] = dict(outcomes)
        if len(self._command_outcomes) > 10_000:
            self._command_outcomes.pop(next(iter(self._command_outcomes)), None)

    def begin_airborne_command(self, command_id: str, aircraft_ids: list[str], command_label: str) -> list[GroundAircraftState]:
        """Hand eligible loitering aircraft to the twin without trusting the UI.

        A swarm can contain an unavailable member.  Keep valid members in the
        backend route handoff and retain a precise per-aircraft rejection for
        the Timeline instead of failing the whole request before it can be
        audited.
        """
        with self._lock:
            result: list[GroundAircraftState] = []
            outcomes: dict[str, str] = {}
            for aircraft_id in [str(item) for item in aircraft_ids]:
                state = self._aircraft.get(aircraft_id)
                if state is None:
                    outcomes[aircraft_id] = "REJECTED: NOT_STAGED_IN_SIMULATION"
                    continue
                if state.phase not in (GroundPhase.LOITERING, GroundPhase.AIRBORNE, GroundPhase.EXECUTING_COMMAND):
                    outcomes[aircraft_id] = f"REJECTED: PHASE_{state.phase.value}"
                    continue
                if state.phase == GroundPhase.EXECUTING_COMMAND and state.active_command_id not in (None, command_id):
                    outcomes[aircraft_id] = f"REJECTED: COMMAND_{state.active_command_id}_ALREADY_EXECUTING"
                    continue
                state.phase = GroundPhase.EXECUTING_COMMAND
                state.active_command_id = command_id
                state.active_route = []
                state.remaining_route = []
                state.active_waypoint_index = None
                state.active_waypoint_node_id = None
                state.route_progress = 0.0
                state.wait_reason = None
                state.loiter_route = []
                self._loiter_origins.pop(aircraft_id, None)
                outcomes[aircraft_id] = "APPLIED"
                self._audit_event(
                    "COMMAND_EXECUTION_ENTERED", aircraft_ids=[aircraft_id],
                    staging_zone_id=state.staging_zone_id, command_id=command_id,
                    command_label=command_label,
                )
                result.append(state.model_copy(deep=True))
            self._record_command_outcomes(command_id, outcomes)
            return result

    def abort_airborne_command(self, command_id: str, aircraft_ids: list[str], now: float, reason: str) -> None:
        """Safely return rejected twin handoffs to backend-controlled loiter."""
        with self._lock:
            for aircraft_id in {str(item) for item in aircraft_ids}:
                state = self._aircraft.get(aircraft_id)
                if state is None or state.active_command_id != command_id:
                    continue
                self._enter_loiter(state, now, reason)
                self._audit_event(
                    "COMMAND_EXECUTION_REVERTED", aircraft_ids=[aircraft_id],
                    staging_zone_id=state.staging_zone_id, command_id=command_id, reason=reason,
                )

    def complete_airborne_command(self, command_id: str, aircraft_ids: list[str], now: float) -> None:
        """Close out a twin command that completes synchronously in
        SimulationTwin.apply() itself (JOIN_SWARM: membership changes
        immediately, no route/tick-based progress to wait for) instead of
        over several sync_twin_aircraft() calls like a route does. Goes
        through _finish_command_or_loiter so a queued next command is still
        chained without an unnecessary LOITERING detour, same as every other
        completion path."""
        with self._lock:
            for aircraft_id in {str(item) for item in aircraft_ids}:
                state = self._aircraft.get(aircraft_id)
                if state is None or state.active_command_id != command_id:
                    continue
                self._finish_command_or_loiter(state, now, "COMMAND_APPLIED_INSTANTLY")

    def sync_twin_aircraft(self, aircraft: list[dict[str, object]], now: float) -> None:
        """Mirror the backend twin's route result into authoritative operation state."""
        with self._lock:
            for item in aircraft:
                state = self._aircraft.get(str(item.get("aircraft_id")))
                if state is None or state.phase != GroundPhase.EXECUTING_COMMAND:
                    continue
                if "swarm_id" in item:
                    raw_swarm_id = item.get("swarm_id")
                    state.swarm_id = str(raw_swarm_id) if raw_swarm_id is not None else None
                position = item.get("position")
                if isinstance(position, dict):
                    try:
                        state.position = GeoPoint(**position)
                    except (TypeError, ValueError):
                        continue
                route = item.get("route")
                if isinstance(route, list):
                    state.active_route = [GeoPoint(**point) for point in route if isinstance(point, dict)]
                    index = item.get("active_waypoint_index")
                    state.active_waypoint_index = int(index) if isinstance(index, int) else None
                    state.active_waypoint_node_id = (
                        f"ROUTE_WP_{state.active_waypoint_index}"
                        if state.active_waypoint_index is not None else None
                    )
                    state.remaining_route = state.active_route[state.active_waypoint_index or 0:]
                if state.active_route:
                    route_index = state.active_waypoint_index or 0
                    state.route_progress = min(1.0, max(0.0, route_index / max(1, len(state.active_route) - 1)))
                else:
                    state.route_progress = 1.0
                if not item.get("active_command_id") and str(item.get("state")) == GroundPhase.LOITERING.value:
                    state.active_command_id = None
                    self._finish_command_or_loiter(state, now, "AWAITING_ROUTE_COMMAND")

    def audit_history(self, limit: int = 500) -> list[GroundAuditEvent]:
        with self._lock:
            return [event.model_copy(deep=True) for event in self._audit[-max(1, limit):]]

    def _audit_event(self, event_type: str, *, aircraft_ids: list[str] | None = None, staging_zone_id: str | None = None, runway_id: str | None = None, **details: object) -> None:
        self._next_audit_id += 1
        self._audit.append(GroundAuditEvent(
            event_id=self._next_audit_id, timestamp=time.time(), type=event_type,
            aircraft_ids=list(aircraft_ids or []), staging_zone_id=staging_zone_id,
            runway_id=runway_id, details=details,
        ))
        if len(self._audit) > 10_000:
            self._audit = self._audit[-10_000:]

    def runway_statuses(self) -> list[RunwayOperationalStatus]:
        with self._lock:
            statuses: list[RunwayOperationalStatus] = []
            for site in self._sites.values():
                for runway in site.runways:
                    operations = [item for item in self._operations if item.runway_id == runway.runway_id]
                    queue_length = len(operations)
                    active_takeoffs = sum(1 for item in operations if item.began)
                    reason = None
                    if not runway.active:
                        reason = "RUNWAY_INACTIVE"
                    elif queue_length >= runway.max_queue:
                        reason = "RUNWAY_QUEUE_FULL"
                    statuses.append(RunwayOperationalStatus(
                        runway_id=runway.runway_id, airport_id=site.airport_id,
                        active=runway.active, queue_length=queue_length,
                        active_takeoffs=active_takeoffs, capacity=runway.max_queue,
                        available=reason is None, reason=reason,
                    ))
            return statuses

    def staging_zone_statuses(self) -> list[StagingZoneOperationalStatus]:
        with self._lock:
            runway_by_id = {status.runway_id: status for status in self.runway_statuses()}
            statuses: list[StagingZoneOperationalStatus] = []
            for site in self._sites.values():
                for zone in site.staging_zones:
                    occupied = sum(1 for state in self._aircraft.values() if state.staging_zone_id == zone.staging_zone_id)
                    linked = [runway_by_id[runway_id] for runway_id in zone.linked_runway_ids if runway_id in runway_by_id]
                    errors: list[str] = []
                    if not linked:
                        errors.append("NO_LINKED_RUNWAY")
                    elif not any(status.active for status in linked):
                        errors.append("NO_ACTIVE_LINKED_RUNWAY")
                    statuses.append(StagingZoneOperationalStatus(
                        staging_zone_id=zone.staging_zone_id, airport_id=site.airport_id,
                        capacity=len(zone.parking_slots), occupied=occupied,
                        available_parking=max(0, len(zone.parking_slots) - occupied),
                        linked_runways=linked, valid=not errors, validation_errors=errors,
                    ))
            return statuses

    def update_staging_zone(self, staging_zone_id: str, request: StagingZoneUpdateRequest) -> StagingZoneRecord:
        """Persist only design/configuration. Aircraft states are untouched."""
        with self._lock:
            site, index, zone = self._zone_with_site(staging_zone_id)
            linked_runway_ids = request.linked_runway_ids if request.linked_runway_ids is not None else zone.linked_runway_ids
            known_runways = {runway.runway_id for runway in site.runways}
            invalid = [runway_id for runway_id in linked_runway_ids if runway_id not in known_runways]
            if invalid:
                raise GroundOperationError(f"Staging zone {staging_zone_id} references unknown runway(s): {', '.join(invalid)}.")
            updated = zone.model_copy(update={
                "name": request.name if request.name is not None else zone.name,
                "linked_runway_ids": list(dict.fromkeys(linked_runway_ids)),
                "default_loiter_pattern": request.default_loiter_pattern or zone.default_loiter_pattern,
            })
            site.staging_zones[index] = updated
            self._audit_event("STAGING_DESIGN_UPDATED", staging_zone_id=staging_zone_id, linked_runway_ids=updated.linked_runway_ids, default_loiter_pattern=updated.default_loiter_pattern.model_dump())
            return updated.model_copy(deep=True)

    def engage_command(self, request: GroundEngageCommandRequest) -> list[GroundAircraftState]:
        """Mark an airborne loiter as executing a new simulated route/target.

        This is idempotent and deliberately does not contact a flight controller.
        """
        with self._lock:
            result: list[GroundAircraftState] = []
            for aircraft_id in request.aircraft_ids:
                state = self._aircraft.get(aircraft_id)
                if state is None:
                    raise GroundOperationError(f"Aircraft {aircraft_id} is not staged in the simulation.")
                if state.phase not in (GroundPhase.LOITERING, GroundPhase.AIRBORNE, GroundPhase.EXECUTING_COMMAND):
                    raise GroundOperationError(f"Aircraft {aircraft_id} cannot execute {request.command_label} from {state.phase.value}.")
                state.phase = GroundPhase.EXECUTING_COMMAND
                state.active_command_id = None
                state.active_route = []
                state.remaining_route = []
                state.active_waypoint_index = None
                state.active_waypoint_node_id = None
                state.route_progress = 0.0
                state.wait_reason = None
                state.loiter_route = []
                self._loiter_origins.pop(aircraft_id, None)
                self._audit_event("COMMAND_EXECUTION_ENTERED", aircraft_ids=[aircraft_id], staging_zone_id=state.staging_zone_id, command_label=request.command_label)
                result.append(state.model_copy(deep=True))
            return result

    def stage_aircraft(self, request: StageAircraftRequest) -> GroundAircraftState:
        with self._lock:
            zone = self._zone(request.staging_zone_id)
            existing = self._aircraft.get(request.aircraft_id)
            # Repeating the same explicit apply is safe and leaves the parked
            # slot untouched, which gives the UI idempotent assignment semantics.
            if existing and existing.staging_zone_id == zone.staging_zone_id and existing.phase == GroundPhase.PARKED:
                return existing.model_copy(deep=True)
            if existing and existing.phase not in (GroundPhase.PARKED, GroundPhase.TAXI_HOLD):
                raise GroundOperationError(f"Aircraft {request.aircraft_id} is {existing.phase.value}; it cannot be re-staged while moving.")
            occupied = {state.parking_slot_id for state in self._aircraft.values() if state.staging_zone_id == zone.staging_zone_id and state.aircraft_id != request.aircraft_id}
            slot = next((item for item in zone.parking_slots if item.slot_id == request.parking_slot_id), None) if request.parking_slot_id else None
            if slot is None:
                slot = next((item for item in zone.parking_slots if item.slot_id not in occupied), None)
            if slot is None or slot.slot_id in occupied:
                raise GroundOperationError(f"Staging zone {zone.staging_zone_id} has no free parking slot (capacity {len(zone.parking_slots)}).")
            state = GroundAircraftState(
                aircraft_id=request.aircraft_id, airport_id=zone.airport_id,
                staging_zone_id=zone.staging_zone_id, parking_slot_id=slot.slot_id,
                current_node_id=slot.taxi_node_id, position=slot.point.model_copy(deep=True),
                loiter_pattern=zone.default_loiter_pattern.model_copy(deep=True),
            )
            self._aircraft[state.aircraft_id] = state
            self._audit_event("STAGING_APPLIED", aircraft_ids=[state.aircraft_id], staging_zone_id=zone.staging_zone_id, parking_slot_id=slot.slot_id)
            return state.model_copy(deep=True)

    def start_taxi(self, command_id: str, aircraft_ids: list[str], *, airport_id: str, start_node_id: str | None, waypoint_node_ids: list[str] | None = None, destination_node_id: str, max_speed_mps: float, now: float, hold_short: bool = True) -> list[GroundLifecycleEvent]:
        with self._lock:
            site = self._site(airport_id)
            known_nodes = {node.node_id: node for node in site.taxi_nodes}
            if start_node_id is not None and start_node_id not in known_nodes:
                raise GroundOperationError(f"Taxi start {start_node_id} is not part of airport {airport_id}.")
            if destination_node_id not in known_nodes:
                raise GroundOperationError(f"Taxi destination {destination_node_id} is not part of airport {airport_id}.")
            requested_chain = [str(node_id) for node_id in (waypoint_node_ids or [])]
            unknown_chain_nodes = [node_id for node_id in requested_chain if node_id not in known_nodes]
            if unknown_chain_nodes:
                raise GroundOperationError(f"Taxi waypoint(s) are not part of airport {airport_id}: {', '.join(unknown_chain_nodes)}.")
            hold_short_nodes = {runway.hold_short_node_id for runway in site.runways}
            if hold_short and destination_node_id not in hold_short_nodes:
                raise GroundOperationError(f"Taxi destination {destination_node_id} is not a valid hold-short node at {airport_id}.")
            events: list[GroundLifecycleEvent] = []
            for aircraft_id in aircraft_ids:
                state = self._aircraft.get(aircraft_id)
                if state is None:
                    # TAXI hands selected map aircraft to the static site.  A
                    # valid command must not leave aircraft at unrelated old map locations.
                    state = self._auto_stage_aircraft(aircraft_id, site)
                if state.airport_id != airport_id:
                    raise GroundOperationError(f"Aircraft {aircraft_id} is staged at {state.airport_id}, not {airport_id}.")
                if state.phase != GroundPhase.PARKED:
                    raise GroundOperationError(f"Aircraft {aircraft_id} must be {GroundPhase.PARKED.value}; current phase is {state.phase.value}.")
                if state.active_command_id:
                    raise GroundOperationError(f"Aircraft {aircraft_id} already has ground command {state.active_command_id}.")
                # A batch may occupy APRON-A and APRON-B. The current backend
                # state is authoritative; any echoed browser start node must
                # agree with it. The selected node chain is connected with
                # server-planned safe graph legs, never client geometry.
                if start_node_id and start_node_id != state.current_node_id:
                    raise GroundOperationError(f"Aircraft {aircraft_id} is at {state.current_node_id}, not requested taxi start {start_node_id}.")
                route = self._taxi_route_through_nodes(site, state.current_node_id, [*requested_chain, destination_node_id])
                if route is None:
                    raise GroundOperationError(f"No static taxi path exists through the selected node chain for aircraft {aircraft_id}.")
                path_points = [state.position.model_copy(deep=True), *[known_nodes[node_id].point.model_copy(deep=True) for node_id in route]]
                path_distances = self._path_distances(path_points)
                distance = path_distances[-1] if path_distances else 0.0
                state.phase = GroundPhase.TAXI_OUT
                state.active_command_id = command_id
                state.active_route = [point.model_copy(deep=True) for point in path_points]
                state.remaining_route = [point.model_copy(deep=True) for point in path_points[1:]]
                state.active_waypoint_index = 1 if len(path_points) > 1 else None
                state.active_waypoint_node_id = route[0] if route else None
                state.route_progress = 0.0
                state.wait_reason = None
                self._operations.append(_TimedGroundOperation(
                    command_id=command_id, aircraft_id=aircraft_id, target_phase=GroundPhase.HOLD_SHORT,
                    complete_at=now + max(distance / max(max_speed_mps, 0.1), 0.1), next_node_id=destination_node_id,
                    begin_at=now, path_points=path_points, path_distances_m=path_distances,
                    route_node_ids=[state.current_node_id, *route],
                ))
                events.append(GroundLifecycleEvent(command_id, aircraft_id, GroundPhase.TAXI_OUT))
                self._audit_event("GROUND_PHASE_CHANGED", aircraft_ids=[aircraft_id], staging_zone_id=state.staging_zone_id, phase=GroundPhase.TAXIING.value, command_id=command_id, route_node_ids=route)
            self._record_command_outcomes(command_id, {aircraft_id: "APPLIED" for aircraft_id in aircraft_ids})
            return events

    def start_takeoff(self, command_id: str, aircraft_ids: list[str], *, airport_id: str, runway_id: str, target_altitude_msl: float, separation_seconds: float, now: float) -> list[GroundLifecycleEvent]:
        with self._lock:
            runway = self._runway(airport_id, runway_id)
            if not runway.active:
                raise GroundOperationError(f"Runway {runway_id} is inactive.")
            existing_queue = sum(1 for operation in self._operations if operation.runway_id == runway_id)
            outcomes: dict[str, str] = {}
            states: list[tuple[str, GroundAircraftState]] = []
            for aircraft_id in aircraft_ids:
                try:
                    state = self._require_aircraft(aircraft_id, airport_id, GroundPhase.QUEUED_FOR_TAKEOFF)
                    zone = self._zone(state.staging_zone_id)
                    if runway_id not in zone.linked_runway_ids:
                        raise GroundOperationError(f"STAGING_NOT_LINKED_TO_{runway_id}")
                    if state.current_node_id != runway.hold_short_node_id:
                        raise GroundOperationError(f"NOT_AT_HOLD_SHORT_{runway.hold_short_node_id}")
                    states.append((aircraft_id, state))
                except GroundOperationError as exc:
                    outcomes[aircraft_id] = f"REJECTED: {exc}"
            available_slots = max(0, runway.max_queue - existing_queue)
            if len(states) > available_slots:
                accepted, rejected = states[:available_slots], states[available_slots:]
                states = accepted
                for aircraft_id, _ in rejected:
                    outcomes[aircraft_id] = f"REJECTED: RUNWAY_QUEUE_FULL ({existing_queue}/{runway.max_queue})"
            if not states:
                self._record_command_outcomes(command_id, outcomes or {aircraft_id: "REJECTED: RUNWAY_UNAVAILABLE" for aircraft_id in aircraft_ids})
                return []
            events: list[GroundLifecycleEvent] = []
            available_at = max(now, self._runway_available_at.get(runway.runway_id, now))
            target_altitude = max(float(target_altitude_msl), 1.0)
            climb_seconds = max(12.0, target_altitude / runway.initial_climb_rate_mps)
            rotation = GeoPoint(
                lat=runway.threshold_a.lat + (runway.threshold_b.lat - runway.threshold_a.lat) * runway.rotation_fraction,
                lon=runway.threshold_a.lon + (runway.threshold_b.lon - runway.threshold_a.lon) * runway.rotation_fraction,
                alt=0,
            )
            runway_end_altitude = min(target_altitude, 120.0)
            runway_end = runway.threshold_b.model_copy(update={"alt": runway_end_altitude})
            extension_ratio = runway.departure_corridor_m / runway.length_m
            departure = GeoPoint(
                lat=runway.threshold_b.lat + (runway.threshold_b.lat - runway.threshold_a.lat) * extension_ratio,
                lon=runway.threshold_b.lon + (runway.threshold_b.lon - runway.threshold_a.lon) * extension_ratio,
                alt=target_altitude,
            )
            for aircraft_id, state in states:
                zone = self._zone(state.staging_zone_id)
                roll_at = available_at
                available_at = roll_at + max(separation_seconds, runway.takeoff_roll_seconds)
                path_points = [
                    state.position.model_copy(deep=True),
                    runway.threshold_a.model_copy(deep=True),
                    rotation,
                    runway_end,
                    departure,
                ]
                state.active_command_id = command_id
                state.active_route = [point.model_copy(deep=True) for point in path_points]
                state.remaining_route = [point.model_copy(deep=True) for point in path_points[1:]]
                state.active_waypoint_index = 1 if len(path_points) > 1 else None
                state.active_waypoint_node_id = runway.takeoff_entry_node_id
                state.route_progress = 0.0
                state.wait_reason = "RUNWAY_SEPARATION"
                self._operations.append(_TimedGroundOperation(
                    command_id=command_id, aircraft_id=aircraft_id, target_phase=GroundPhase.AIRBORNE_LOITER,
                    complete_at=roll_at + runway.takeoff_roll_seconds + climb_seconds,
                    next_node_id=f"{runway.runway_id}-DEPARTURE",
                    begin_at=roll_at, began=False, runway_id=runway.runway_id,
                    post_takeoff_behavior="LOITER",
                    loiter_pattern=zone.default_loiter_pattern.model_copy(deep=True),
                    path_points=path_points, path_distances_m=self._path_distances(path_points),
                    route_node_ids=[runway.hold_short_node_id, runway.takeoff_entry_node_id, "ROTATION", "RUNWAY_END", f"{runway.runway_id}-DEPARTURE"],
                ))
                state.post_takeoff_behavior = "LOITER"
                state.loiter_pattern = zone.default_loiter_pattern.model_copy(deep=True)
                outcomes[aircraft_id] = "APPLIED"
                events.append(GroundLifecycleEvent(command_id, aircraft_id, GroundPhase.QUEUED_FOR_TAKEOFF, runway_id=runway.runway_id))
                self._audit_event("RUNWAY_QUEUE_ENTERED", aircraft_ids=[aircraft_id], staging_zone_id=state.staging_zone_id, runway_id=runway.runway_id, command_id=command_id)
            self._record_command_outcomes(command_id, outcomes)
            self._runway_available_at[runway.runway_id] = available_at
            return events

    def start_climb(self, command_id: str, aircraft_ids: list[str], *, target_altitude_msl: float, rate_limit_mps: float, now: float, initial_heading_deg: float | None = None) -> list[GroundLifecycleEvent]:
        """Climb from post-takeoff loiter, then resume loiter at the new altitude.

        ``initial_heading_deg`` (optional — the heading the operator drew on
        the map via Timeline's Climb "Pick Heading on Map") orients a short
        horizontal leg before the vertical climb; omitted, the aircraft
        climbs straight up from its current position, as before. Start
        position/altitude always come from the aircraft's live GroundAircraftState
        above (``state.position``), never from the request.
        """
        with self._lock:
            target_altitude = float(target_altitude_msl)
            rate = float(rate_limit_mps)
            if not math.isfinite(target_altitude) or target_altitude <= 0:
                raise GroundOperationError("Climb target altitude must be positive.")
            if not math.isfinite(rate) or rate <= 0:
                raise GroundOperationError("Climb rate must be positive.")
            heading = None
            if initial_heading_deg is not None:
                heading = float(initial_heading_deg)
                if not math.isfinite(heading) or not (0 <= heading < 360):
                    raise GroundOperationError("Climb initial heading must be within [0, 360) degrees.")
            states: list[GroundAircraftState] = []
            for aircraft_id in aircraft_ids:
                current = self._aircraft.get(aircraft_id)
                if current is None:
                    raise GroundOperationError(f"Aircraft {aircraft_id} is not staged at a backend ground site.")
                state = self._require_aircraft(aircraft_id, current.airport_id, GroundPhase.LOITERING)
                if state.active_command_id:
                    raise GroundOperationError(f"Aircraft {aircraft_id} already has ground command {state.active_command_id}.")
                if target_altitude <= state.position.alt:
                    raise GroundOperationError(f"Aircraft {aircraft_id} is already at or above {target_altitude:.0f} m MSL.")
                states.append(state)
            events: list[GroundLifecycleEvent] = []
            for state in states:
                duration = max((target_altitude - state.position.alt) / rate, 0.1)
                state.phase = GroundPhase.CLIMBING
                state.active_command_id = command_id
                if heading is not None:
                    leg_point = _point_at_heading(state.position, heading, CLIMB_INITIAL_LEG_M)
                    path_points = [
                        state.position.model_copy(deep=True),
                        leg_point,
                        leg_point.model_copy(update={"alt": target_altitude}),
                    ]
                else:
                    path_points = [
                        state.position.model_copy(deep=True),
                        state.position.model_copy(update={"alt": target_altitude}),
                    ]
                state.active_route = [point.model_copy(deep=True) for point in path_points]
                state.remaining_route = [point.model_copy(deep=True) for point in path_points[1:]]
                state.active_waypoint_index = 1
                state.active_waypoint_node_id = "CLIMB_TARGET"
                state.route_progress = 0.0
                state.wait_reason = "CLIMBING_TO_ASSIGNED_ALTITUDE"
                self._operations.append(_TimedGroundOperation(
                    command_id=command_id, aircraft_id=state.aircraft_id,
                    target_phase=GroundPhase.LOITERING, complete_at=now + duration,
                    next_node_id=state.current_node_id, begin_at=now, kind="climb",
                    target_altitude_msl=target_altitude,
                    path_points=[point.model_copy(deep=True) for point in path_points],
                    route_node_ids=[state.current_node_id, "CLIMB_TARGET"],
                ))
                events.append(GroundLifecycleEvent(command_id, state.aircraft_id, GroundPhase.CLIMBING))
                self._audit_event("GROUND_PHASE_CHANGED", aircraft_ids=[state.aircraft_id], staging_zone_id=state.staging_zone_id, phase=GroundPhase.CLIMBING.value, command_id=command_id, target_altitude_msl=target_altitude, rate_limit_mps=rate)
            self._record_command_outcomes(command_id, {state.aircraft_id: "APPLIED" for state in states})
            return events

    def tick(self, now: float) -> list[GroundLifecycleEvent]:
        with self._lock:
            events: list[GroundLifecycleEvent] = []
            remaining: list[_TimedGroundOperation] = []
            for operation in self._operations:
                state = self._aircraft.get(operation.aircraft_id)
                if state is None or state.active_command_id != operation.command_id:
                    continue

                if operation.kind == "climb":
                    duration = max(operation.complete_at - operation.begin_at, 0.001)
                    progress = min(max((now - operation.begin_at) / duration, 0.0), 1.0)
                    self._update_route_snapshot(state, operation, progress)
                    start_altitude = operation.path_points[0].alt if operation.path_points else state.position.alt
                    target_altitude = operation.target_altitude_msl if operation.target_altitude_msl is not None else start_altitude
                    state.position = state.position.model_copy(update={"alt": start_altitude + (target_altitude - start_altitude) * progress})
                    if operation.complete_at <= now:
                        state.position = state.position.model_copy(update={"alt": target_altitude})
                        chained = self._finish_command_or_loiter(state, now, "AWAITING_ROUTE_COMMAND")
                        events.append(GroundLifecycleEvent(
                            operation.command_id, operation.aircraft_id,
                            GroundPhase.EXECUTING_COMMAND if chained else GroundPhase.LOITERING,
                            completed=True,
                        ))
                    else:
                        remaining.append(operation)
                    continue

                if operation.runway_id is None:
                    # Taxi path: no airborne sub-phases. Completion moves the
                    # aircraft into the takeoff queue/hold-short state.
                    if operation.complete_at <= now:
                        state.current_node_id = operation.next_node_id
                        if operation.path_points:
                            state.position = operation.path_points[-1].model_copy(deep=True)
                        state.route_progress = 1.0
                        state.phase = operation.target_phase
                        state.active_command_id = None
                        state.remaining_route = []
                        state.active_waypoint_index = None
                        state.active_waypoint_node_id = None
                        state.wait_reason = "AWAITING_TAKEOFF_COMMAND"
                        events.append(GroundLifecycleEvent(
                            operation.command_id, operation.aircraft_id, operation.target_phase,
                            completed=True,
                        ))
                    else:
                        if operation.path_points:
                            duration = max(operation.complete_at - operation.begin_at, 0.001)
                            progress = min(max((now - operation.begin_at) / duration, 0.0), 1.0)
                            self._update_route_snapshot(state, operation, progress)
                            state.position = self._point_along_path(
                                operation.path_points, operation.path_distances_m, progress,
                            )
                        remaining.append(operation)
                    continue

                # Takeoff path: queue -> taking off -> initial climb ->
                # airborne -> default loiter. Only runway-bound operations
                # travel through these aviation phases.
                if not operation.began and operation.begin_at <= now:
                    operation.began = True
                    state.phase = GroundPhase.TAKING_OFF
                    state.wait_reason = None
                    events.append(GroundLifecycleEvent(
                        operation.command_id, operation.aircraft_id, GroundPhase.TAKING_OFF,
                        runway_id=operation.runway_id,
                    ))
                runway = self._runway(state.airport_id, operation.runway_id)
                climb_start = operation.begin_at + runway.takeoff_roll_seconds
                if operation.began and not operation.climb_started and climb_start <= now:
                    operation.climb_started = True
                    state.phase = GroundPhase.INITIAL_CLIMB
                    events.append(GroundLifecycleEvent(
                        operation.command_id, operation.aircraft_id, GroundPhase.INITIAL_CLIMB,
                        runway_id=operation.runway_id,
                    ))
                if operation.began and operation.complete_at <= now:
                    state.current_node_id = operation.next_node_id
                    if operation.path_points:
                        state.position = operation.path_points[-1].model_copy(deep=True)
                    state.route_progress = 1.0
                    state.phase = GroundPhase.AIRBORNE
                    events.append(GroundLifecycleEvent(
                        operation.command_id, operation.aircraft_id, GroundPhase.AIRBORNE,
                        runway_id=operation.runway_id,
                    ))
                    state.loiter_pattern = operation.loiter_pattern or state.loiter_pattern
                    chained = self._finish_command_or_loiter(state, now, "AWAITING_CLIMB_OR_ROUTE_COMMAND")
                    events.append(GroundLifecycleEvent(
                        operation.command_id, operation.aircraft_id,
                        GroundPhase.EXECUTING_COMMAND if chained else GroundPhase.LOITERING,
                        completed=True, runway_id=operation.runway_id,
                    ))
                else:
                    if operation.began and operation.path_points:
                        duration = max(operation.complete_at - operation.begin_at, 0.001)
                        progress = min(max((now - operation.begin_at) / duration, 0.0), 1.0)
                        self._update_route_snapshot(state, operation, progress)
                        state.position = self._point_along_path(
                            operation.path_points, operation.path_distances_m, progress,
                        )
                    remaining.append(operation)
            self._operations = remaining
            # A loiter is an active simulated flight profile, not a static
            # terminal marker. Advance it here so map consumers receive
            # movement even when no mission WebSocket is active.
            for aircraft_id, state in self._aircraft.items():
                if state.phase != GroundPhase.LOITERING or state.active_command_id:
                    continue
                pattern = state.loiter_pattern
                if pattern is None:
                    continue
                centre, began_at = self._loiter_origins.setdefault(
                    aircraft_id,
                    ((pattern.center or state.position).model_copy(deep=True), now),
                )
                state.loiter_center = centre.model_copy(deep=True)
                elapsed = max(0.0, now - began_at)
                # A 75-second circuit is slow enough to inspect yet visibly
                # advances between status frames. Stable per-aircraft phase
                # offsets prevent a swarm's members from overlapping.
                phase_offset = (sum(ord(char) for char in aircraft_id) % 360) * math.pi / 180.0
                direction = -1.0 if pattern.direction == "CW" else 1.0
                angle = phase_offset + direction * (elapsed / 75.0) * 2.0 * math.pi
                radius = pattern.radius_m
                lat_scale = 111_320.0
                lon_scale = lat_scale * math.cos(math.radians(centre.lat))
                state.position = GeoPoint(
                    lat=centre.lat + math.cos(angle) * radius / lat_scale,
                    lon=centre.lon + math.sin(angle) * radius / max(lon_scale, 1e-9),
                    alt=state.position.alt,
                )
            for event in events:
                self._audit_event("GROUND_PHASE_CHANGED", aircraft_ids=[event.aircraft_id], runway_id=event.runway_id, phase=event.phase.value, command_id=event.command_id, completed=event.completed)
            return events
    def command_complete(self, command_id: str) -> bool:
        with self._lock:
            return not any(operation.command_id == command_id for operation in self._operations)

    def cancel_command(self, command_id: str) -> list[GroundLifecycleEvent]:
        """Stop a cancellable ground operation without leaving it in motion.

        Takeoff roll is deliberately non-cancellable: pretending to cancel an
        aircraft already rolling on a runway would make the command record and
        ground state disagree. A caller can still cancel a queued takeoff
        before its roll begins.
        """
        with self._lock:
            operations = [operation for operation in self._operations if operation.command_id == command_id]
            if any(operation.target_phase == GroundPhase.AIRBORNE_LOITER and operation.began for operation in operations):
                raise GroundOperationError("Takeoff roll has started and cannot be cancelled safely.")

            events: list[GroundLifecycleEvent] = []
            for operation in operations:
                state = self._aircraft.get(operation.aircraft_id)
                if state is None or state.active_command_id != command_id:
                    continue
                state.active_command_id = None
                state.phase = GroundPhase.TAXI_HOLD if operation.target_phase == GroundPhase.HOLD_SHORT else GroundPhase.HOLD_SHORT
                events.append(GroundLifecycleEvent(
                    command_id=command_id,
                    aircraft_id=operation.aircraft_id,
                    phase=state.phase,
                    runway_id=operation.runway_id,
                ))
            self._operations = [operation for operation in self._operations if operation.command_id != command_id]
            return events
    def _enter_loiter(self, state: GroundAircraftState, now: float, reason: str) -> None:
        base_pattern = state.loiter_pattern or DefaultLoiterPattern(altitude_msl=max(state.position.alt, 1.0))
        # The hold altitude follows the authoritative completed maneuver (for
        # example a CLIMB target), while its centre remains fixed for the full
        # wait period and never follows the moving aircraft symbol.
        pattern = base_pattern.model_copy(update={"altitude_msl": max(state.position.alt, 1.0)})
        centre = (pattern.center.model_copy(deep=True) if pattern.center else state.position.model_copy(deep=True))
        state.phase = GroundPhase.LOITERING
        state.active_command_id = None
        state.active_route = []
        state.remaining_route = []
        state.active_waypoint_index = None
        state.active_waypoint_node_id = None
        state.route_progress = 1.0
        state.wait_reason = reason
        state.loiter_pattern = pattern
        state.loiter_center = centre.model_copy(deep=True)
        state.loiter_route = self._loiter_geometry(centre, pattern)
        self._loiter_origins[state.aircraft_id] = (centre, now)

    def _finish_command_or_loiter(self, state: GroundAircraftState, now: float, reason: str) -> bool:
        """KOMUT_UYGULANIYOR/KALKIS bitince: sırada komut varsa LOITER'a
        uğramadan zincirle, yoksa normal loiter'a gir.

        Returns True when a queued command was found (caller should NOT also
        emit a LOITERING lifecycle event for this completion). The aircraft is
        left in EXECUTING_COMMAND with no active_command_id — the Timeline
        dispatcher's next claim_task()/begin_airborne_command() call picks it
        straight back up, so the operator never observes a LOITERING frame in
        between two chained commands.
        """
        if self._pending_command_lookup is not None and self._pending_command_lookup(state.aircraft_id):
            state.phase = GroundPhase.EXECUTING_COMMAND
            state.active_command_id = None
            state.active_route = []
            state.remaining_route = []
            state.active_waypoint_index = None
            state.active_waypoint_node_id = None
            state.route_progress = 1.0
            state.wait_reason = "COMMAND_CHAIN_READY"
            self._audit_event(
                "COMMAND_CHAIN_READY", aircraft_ids=[state.aircraft_id],
                staging_zone_id=state.staging_zone_id, reason=reason,
            )
            return True
        self._enter_loiter(state, now, reason)
        return False

    @staticmethod
    def _loiter_geometry(centre: GeoPoint, pattern: DefaultLoiterPattern, segments: int = 48) -> list[GeoPoint]:
        direction = -1.0 if pattern.direction == "CW" else 1.0
        lat_scale = 111_320.0
        lon_scale = max(lat_scale * math.cos(math.radians(centre.lat)), 1e-9)
        return [GeoPoint(
            lat=centre.lat + math.cos(direction * (index / segments) * 2.0 * math.pi) * pattern.radius_m / lat_scale,
            lon=centre.lon + math.sin(direction * (index / segments) * 2.0 * math.pi) * pattern.radius_m / lon_scale,
            alt=pattern.altitude_msl,
        ) for index in range(segments + 1)]

    @staticmethod
    def _taxi_route_through_nodes(site: AirportGroundSite, start: str, stops: list[str]) -> list[str] | None:
        full_route = [start]
        current = start
        for stop in stops:
            leg = GroundOperationsService._shortest_taxi_route(site, current, stop)
            if leg is None:
                return None
            full_route.extend(leg[1:])
            current = stop
        return full_route

    @staticmethod
    def _update_route_snapshot(state: GroundAircraftState, operation: _TimedGroundOperation, progress: float) -> None:
        state.route_progress = progress
        points = operation.path_points
        if not points:
            state.active_waypoint_index = None
            state.active_waypoint_node_id = None
            state.remaining_route = []
            return
        distances = operation.path_distances_m
        total = distances[-1] if distances else 0.0
        travelled = total * progress
        waypoint = len(points) - 1
        for index in range(1, len(points)):
            if not distances or travelled <= distances[index]:
                waypoint = index
                break
        state.active_waypoint_index = waypoint
        state.active_waypoint_node_id = operation.route_node_ids[waypoint] if waypoint < len(operation.route_node_ids) else None
        state.remaining_route = [point.model_copy(deep=True) for point in points[waypoint:]]

    def _site(self, airport_id: str) -> AirportGroundSite:
        site = self._sites.get(airport_id)
        if site is None:
            raise GroundOperationError(f"Static ground site {airport_id} was not found.")
        return site

    def _zone_with_site(self, staging_zone_id: str) -> tuple[AirportGroundSite, int, StagingZoneRecord]:
        for site in self._sites.values():
            for index, zone in enumerate(site.staging_zones):
                if zone.staging_zone_id == staging_zone_id:
                    return site, index, zone
        raise GroundOperationError(f"Staging zone {staging_zone_id} was not found.")

    def _zone(self, staging_zone_id: str) -> StagingZoneRecord:
        return self._zone_with_site(staging_zone_id)[2]

    def _runway(self, airport_id: str, runway_id: str) -> StaticRunway:
        runway = next((item for item in self._site(airport_id).runways if item.runway_id == runway_id), None)
        if runway is None:
            raise GroundOperationError(f"Runway {runway_id} is not part of airport {airport_id}.")
        return runway

    def _require_aircraft(self, aircraft_id: str, airport_id: str, phase: GroundPhase) -> GroundAircraftState:
        state = self._aircraft.get(aircraft_id)
        if state is None:
            raise GroundOperationError(f"Aircraft {aircraft_id} is not staged at a backend ground site.")
        if state.airport_id != airport_id:
            raise GroundOperationError(f"Aircraft {aircraft_id} is staged at {state.airport_id}, not {airport_id}.")
        if state.phase != phase:
            raise GroundOperationError(f"Aircraft {aircraft_id} must be {phase.value}; current phase is {state.phase.value}.")
        return state

    def _auto_stage_aircraft(self, aircraft_id: str, site: AirportGroundSite) -> GroundAircraftState:
        zone = next(iter(site.staging_zones), None)
        if zone is None:
            raise GroundOperationError(f"Airport {site.airport_id} has no static staging zone.")
        occupied = {state.parking_slot_id for state in self._aircraft.values() if state.staging_zone_id == zone.staging_zone_id}
        slot = next((item for item in zone.parking_slots if item.slot_id not in occupied), None)
        if slot is None:
            raise GroundOperationError(f"Staging zone {zone.staging_zone_id} has no free parking slot.")
        state = GroundAircraftState(aircraft_id=aircraft_id, airport_id=site.airport_id, staging_zone_id=zone.staging_zone_id, parking_slot_id=slot.slot_id, current_node_id=slot.taxi_node_id, position=slot.point.model_copy(deep=True))
        self._aircraft[aircraft_id] = state
        return state

    @staticmethod
    def _shortest_taxi_route(site: AirportGroundSite, start: str, goal: str) -> list[str] | None:
        graph: dict[str, list[str]] = {}
        for segment in site.taxi_segments:
            graph.setdefault(segment.from_node_id, []).append(segment.to_node_id)
            graph.setdefault(segment.to_node_id, []).append(segment.from_node_id)
        queue: deque[list[str]] = deque([[start]])
        seen = {start}
        while queue:
            path = queue.popleft()
            node = path[-1]
            if node == goal:
                return path
            for neighbor in graph.get(node, []):
                if neighbor not in seen:
                    seen.add(neighbor)
                    queue.append([*path, neighbor])
        return None

    @staticmethod
    def _path_distances(points: list[GeoPoint]) -> list[float]:
        distances = [0.0]
        for start, end in zip(points, points[1:]):
            lat_scale = 111_320.0
            lon_scale = lat_scale * math.cos(math.radians((start.lat + end.lat) / 2.0))
            distances.append(distances[-1] + math.hypot((end.lat - start.lat) * lat_scale, (end.lon - start.lon) * lon_scale))
        return distances

    @staticmethod
    def _point_along_path(points: list[GeoPoint], distances: list[float], progress: float) -> GeoPoint:
        if len(points) <= 1 or not distances or distances[-1] <= 0:
            return points[-1].model_copy(deep=True)
        target = distances[-1] * progress
        for index in range(1, len(points)):
            if target <= distances[index]:
                start, end = points[index - 1], points[index]
                span = max(distances[index] - distances[index - 1], 1e-9)
                ratio = (target - distances[index - 1]) / span
                return GeoPoint(lat=start.lat + (end.lat - start.lat) * ratio, lon=start.lon + (end.lon - start.lon) * ratio, alt=start.alt + (end.alt - start.alt) * ratio)
        return points[-1].model_copy(deep=True)