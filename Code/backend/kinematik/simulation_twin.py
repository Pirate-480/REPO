"""Backend-only digital-twin command state for Timeline operations.

This module deliberately has no MAVLink, serial, radio, or flight-controller
integration.  It is a deterministic in-memory simulation projection used by
the command queue, telemetry/map API and tests.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from threading import RLock
from typing import Any
import math


def _distance_m(a: dict[str, float], b: dict[str, float]) -> float:
    lat_scale = 111_320.0
    lon_scale = lat_scale * math.cos(math.radians((a["lat"] + b["lat"]) / 2))
    return math.hypot((a["lat"] - b["lat"]) * lat_scale, (a["lon"] - b["lon"]) * lon_scale)


def _point(value: dict[str, Any]) -> dict[str, float]:
    return {"lat": float(value["lat"]), "lon": float(value["lon"]), "alt": float(value.get("alt", 1200))}


@dataclass
class TwinVehicle:
    aircraft_id: str
    position: dict[str, float]
    state: str = "LOITERING"
    swarm_id: str | None = None
    route: list[dict[str, float]] = field(default_factory=list)
    route_index: int = 0
    active_command_id: str | None = None
    fault: str | None = None
    formation_status: str = "FORMATION_RESTORED"
    formation_slot: int | None = None
    formation_leader_id: str | None = None
    formation_offset_m: tuple[float, float] = (0.0, 0.0)  # forward, right
    heading_deg: float = 0.0

    def snapshot(self) -> dict[str, Any]:
        remaining = self.route[self.route_index:] if self.route else []
        return {
            "aircraft_id": self.aircraft_id, "position": dict(self.position), "state": self.state,
            "swarm_id": self.swarm_id, "route": [dict(point) for point in self.route],
            "active_waypoint_index": self.route_index, "remaining_route": [dict(point) for point in remaining],
            "active_command_id": self.active_command_id, "fault": self.fault,
            "formation_status": self.formation_status, "formation_slot": self.formation_slot,
            "formation_leader_id": self.formation_leader_id,
            "is_route_leader": self.formation_leader_id in (None, self.aircraft_id),
        }


class SimulationTwin:
    """Small, safe, backend-authoritative state machine for command effects."""

    MIN_DIVE_ALTITUDE_M = 120.0
    MIN_SEPARATION_M = 25.0
    FORMATION_EVENT_MAX = 2_000

    def __init__(self) -> None:
        self._lock = RLock()
        self._vehicles: dict[str, TwinVehicle] = {}
        self._audit: list[dict[str, Any]] = []
        self._formation_events: list[dict[str, Any]] = []

    def register(self, aircraft: list[dict[str, Any]]) -> list[dict[str, Any]]:
        with self._lock:
            for index, item in enumerate(aircraft):
                aircraft_id = str(item["aircraft_id"])
                position = _point(item.get("position") or {"lat": 40.976 + index * 0.0001, "lon": 28.814, "alt": 1200})
                current = self._vehicles.get(aircraft_id)
                if current is None:
                    self._vehicles[aircraft_id] = TwinVehicle(aircraft_id=aircraft_id, position=position, state=item.get("state", "LOITERING"))
                elif current.active_command_id is None:
                    current.position = position
            return self.snapshot()["aircraft"]

    def reset(self) -> None:
        with self._lock:
            self._vehicles.clear(); self._audit.clear(); self._formation_events.clear()

    def cancel_command(self, command_id: str) -> list[str]:
        """Stop a simulated route without preserving a stale route geometry.

        This is used for explicit cancellation and SAFE_REPLACE.  It affects
        only the in-memory digital twin and never sends a vehicle command.
        """
        with self._lock:
            affected: list[str] = []
            for vehicle in self._vehicles.values():
                if vehicle.active_command_id != command_id:
                    continue
                vehicle.active_command_id = None
                vehicle.route = []
                vehicle.route_index = 0
                vehicle.state = "LOITERING"
                affected.append(vehicle.aircraft_id)
            if affected:
                self._audit_event("COMMAND_CANCELLED", command_id=command_id, aircraft_ids=affected)
            return affected

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {"aircraft": [vehicle.snapshot() for vehicle in self._vehicles.values()], "audit": list(self._audit[-500:]), "formation_events": list(self._formation_events[-200:])}

    def _audit_event(self, kind: str, **payload: Any) -> None:
        self._audit.append({"type": kind, **payload})
        if len(self._audit) > 10_000: self._audit = self._audit[-10_000:]

    def _vehicle(self, aircraft_id: str) -> TwinVehicle | None:
        return self._vehicles.get(str(aircraft_id))

    def apply(self, command_id: str, command_type: str, aircraft_ids: list[str], parameters: dict[str, Any], *, swarm_id: str | None = None, swarm_context: dict[str, Any] | None = None, runway_lookup=None, join=None, leave=None) -> dict[str, str]:
        """Validate and apply a Timeline command; returns per-UAV outcomes."""
        with self._lock:
            outcomes: dict[str, str] = {}
            if swarm_id and swarm_context and command_type in {"FOLLOW_ROUTE", "GO_TO_POINT", "GO_TO_TARGET", "GO_TO_MARKER", "DIVE_NOW", "RETURN_TO_RUNWAY"}:
                return self._apply_swarm_route(command_id, command_type, aircraft_ids, parameters, swarm_id, swarm_context, runway_lookup)
            for aircraft_id in aircraft_ids:
                vehicle = self._vehicle(aircraft_id)
                if vehicle is None:
                    outcomes[str(aircraft_id)] = "NOT_REGISTERED_IN_SIMULATION"
                    continue
                if vehicle.fault == "MOTOR_FAILURE" and command_type not in {"RETURN_TO_RUNWAY"}:
                    outcomes[str(aircraft_id)] = "MOTOR_FAILURE_ACTIVE"
                    continue
                try:
                    if command_type == "FOLLOW_ROUTE":
                        route = self._route_from_current_position(vehicle, parameters["waypoints"])
                        self._set_route(vehicle, command_id, route, "FOLLOWING_ROUTE")
                    elif command_type in {"GO_TO_POINT", "GO_TO_TARGET", "GO_TO_MARKER"}:
                        target = parameters.get("point") or parameters.get("target") or parameters.get("marker")
                        if not target: raise ValueError("TARGET_COORDINATE_MISSING")
                        self._set_route(vehicle, command_id, [dict(vehicle.position), _point(target)], "GOING_TO_TARGET")
                    elif command_type == "DIVE_NOW":
                        target = _point(parameters["target"])
                        min_agl = max(self.MIN_DIVE_ALTITUDE_M, float(parameters["min_agl_m"]))
                        pullout = max(min_agl, float(parameters["pullout_altitude_msl"]))
                        target["alt"] = max(min_agl, target["alt"])
                        self._set_route(vehicle, command_id, [dict(vehicle.position), target, {**target, "alt": pullout}], "DIVING")
                    elif command_type == "RETURN_TO_RUNWAY":
                        runway = runway_lookup(parameters["airport_id"], parameters["runway_id"]) if runway_lookup else None
                        if not runway: raise ValueError("RUNWAY_UNAVAILABLE")
                        threshold = _point(runway)
                        approach = {**threshold, "alt": max(float(parameters["arrival_altitude_msl"]), threshold["alt"] + 150)}
                        self._set_route(vehicle, command_id, [dict(vehicle.position), approach, threshold], "RETURNING_TO_RUNWAY")
                    elif command_type == "JOIN_SWARM":
                        if join is None: raise ValueError("SWARM_REGISTRY_UNAVAILABLE")
                        join(str(aircraft_id), parameters["target_swarm_id"])
                        vehicle.swarm_id = parameters["target_swarm_id"]; vehicle.state = "RENDEZVOUS"
                        vehicle.active_command_id = command_id
                    elif command_type == "LEAVE_SWARM":
                        if leave is None: raise ValueError("SWARM_REGISTRY_UNAVAILABLE")
                        leave(str(aircraft_id), vehicle.swarm_id)
                        vehicle.swarm_id = None; vehicle.state = "LOITERING"; vehicle.active_command_id = None; vehicle.route = []
                    else:
                        outcomes[str(aircraft_id)] = "UNSUPPORTED_BY_TWIN"
                        continue
                    outcomes[str(aircraft_id)] = "APPLIED"
                except (KeyError, TypeError, ValueError) as exc:
                    outcomes[str(aircraft_id)] = str(exc)
            self._audit_event("COMMAND_APPLIED", command_id=command_id, command_type=command_type, outcomes=outcomes, swarm_id=swarm_id)
            return outcomes

    @staticmethod
    def _formation_offset(slot: int, formation: str, spacing: float) -> tuple[float, float]:
        """Return (forward, right) metres relative to the route leader."""
        if slot == 0:
            return (0.0, 0.0)
        kind = formation.upper()
        if kind in {"LINE", "COLUMN"}:
            return (-slot * spacing, 0.0)
        row = (slot + 1) // 2
        side = -1.0 if slot % 2 else 1.0
        # FREE still receives a deterministic safe echelon until an explicit
        # formation choice is made; it never gets an independent route.
        return (-row * spacing, side * row * spacing)

    @staticmethod
    def _offset_position(leader: TwinVehicle, forward_m: float, right_m: float) -> dict[str, float]:
        heading = math.radians(leader.heading_deg)
        north_m = forward_m * math.cos(heading) + right_m * math.sin(heading)
        east_m = forward_m * math.sin(heading) - right_m * math.cos(heading)
        lat_scale = 111_320.0
        lon_scale = max(lat_scale * math.cos(math.radians(leader.position["lat"])), 1e-9)
        return {"lat": leader.position["lat"] + north_m / lat_scale, "lon": leader.position["lon"] + east_m / lon_scale, "alt": leader.position["alt"]}

    def _route_for_command(self, vehicle: TwinVehicle, command_type: str, parameters: dict[str, Any], runway_lookup) -> tuple[list[dict[str, float]], str]:
        if command_type == "FOLLOW_ROUTE":
            return self._route_from_current_position(vehicle, parameters["waypoints"]), "FOLLOWING_ROUTE"
        if command_type in {"GO_TO_POINT", "GO_TO_TARGET", "GO_TO_MARKER"}:
            target = parameters.get("point") or parameters.get("target") or parameters.get("marker")
            if not target: raise ValueError("TARGET_COORDINATE_MISSING")
            # A target is direct; LOITERING is only the post-arrival wait state.
            return [dict(vehicle.position), _point(target)], "GOING_TO_TARGET"
        if command_type == "DIVE_NOW":
            target = _point(parameters["target"])
            min_agl = max(self.MIN_DIVE_ALTITUDE_M, float(parameters["min_agl_m"]))
            pullout = max(min_agl, float(parameters["pullout_altitude_msl"]))
            target["alt"] = max(min_agl, target["alt"])
            return [dict(vehicle.position), target, {**target, "alt": pullout}], "DIVING"
        if command_type == "RETURN_TO_RUNWAY":
            runway = runway_lookup(parameters["airport_id"], parameters["runway_id"]) if runway_lookup else None
            if not runway: raise ValueError("RUNWAY_UNAVAILABLE")
            threshold = _point(runway)
            approach = {**threshold, "alt": max(float(parameters["arrival_altitude_msl"]), threshold["alt"] + 150)}
            return [dict(vehicle.position), approach, threshold], "RETURNING_TO_RUNWAY"
        raise ValueError("UNSUPPORTED_BY_TWIN")

    def _apply_swarm_route(self, command_id: str, command_type: str, aircraft_ids: list[str], parameters: dict[str, Any], swarm_id: str, swarm_context: dict[str, Any], runway_lookup) -> dict[str, str]:
        requested = {str(value) for value in aircraft_ids}
        members = [str(item) for item in swarm_context.get("member_ids", []) if str(item) in requested]
        leader_id = str(swarm_context.get("leader_id") or (members[0] if members else ""))
        if leader_id in members:
            members = [leader_id, *[member for member in members if member != leader_id]]
        leader = self._vehicle(leader_id)
        if leader is None:
            return {member: "LEADER_NOT_REGISTERED_IN_SIMULATION" for member in members}
        if leader.fault == "MOTOR_FAILURE":
            return {member: "LEADER_MOTOR_FAILURE_ACTIVE" for member in members}
        try:
            route, state = self._route_for_command(leader, command_type, parameters, runway_lookup)
        except (KeyError, TypeError, ValueError) as exc:
            return {member: str(exc) for member in members}
        spacing = float(swarm_context.get("formation_spacing_m") or 15.0)
        formation = str(swarm_context.get("formation_type") or "FREE")
        self._set_route(leader, command_id, route, state)
        leader.swarm_id = swarm_id; leader.formation_leader_id = leader_id; leader.formation_slot = 0; leader.formation_offset_m = (0.0, 0.0)
        outcomes = {leader_id: "APPLIED"}
        for slot, aircraft_id in enumerate(members[1:], start=1):
            vehicle = self._vehicle(aircraft_id)
            if vehicle is None:
                outcomes[aircraft_id] = "NOT_REGISTERED_IN_SIMULATION"; continue
            if vehicle.fault == "MOTOR_FAILURE":
                outcomes[aircraft_id] = "MOTOR_FAILURE_ACTIVE"; continue
            vehicle.swarm_id = swarm_id; vehicle.formation_leader_id = leader_id; vehicle.formation_slot = slot
            vehicle.formation_offset_m = self._formation_offset(slot, formation, spacing)
            vehicle.route = []; vehicle.route_index = 0; vehicle.active_command_id = command_id; vehicle.state = state
            outcomes[aircraft_id] = "APPLIED_OFFSET_FOLLOWER"
        self._audit_event("SWARM_LEADER_ROUTE_APPLIED", command_id=command_id, command_type=command_type, swarm_id=swarm_id, leader_id=leader_id, outcomes=outcomes)
        return outcomes
    @staticmethod
    def _route_from_current_position(vehicle: TwinVehicle, raw_waypoints: list[dict[str, Any]]) -> list[dict[str, float]]:
        """Validate the selected route and attach it to the live backend pose.

        Saved map routes are destination geometry, never a position authority.
        The first leg therefore starts at the twin's current server-side pose;
        when the selected route already starts there, it is not duplicated.
        """
        selected = [_point(point) for point in raw_waypoints]
        if not selected:
            raise ValueError("ROUTE_EMPTY")
        current = dict(vehicle.position)
        if _distance_m(current, selected[0]) <= 1.0 and abs(current["alt"] - selected[0]["alt"]) <= 1.0:
            return [current, *selected[1:]] if len(selected) > 1 else [current]
        return [current, *selected]

    def _set_route(self, vehicle: TwinVehicle, command_id: str, route: list[dict[str, float]], state: str) -> None:
        vehicle.route = route; vehicle.route_index = 0; vehicle.active_command_id = command_id; vehicle.state = state

    def tick(self, dt: float) -> list[str]:
        """Advance routes at a fixed simulation speed and return completed command ids."""
        done: list[str] = []
        with self._lock:
            for vehicle in self._vehicles.values():
                if not vehicle.active_command_id or not vehicle.route: continue
                target = vehicle.route[min(vehicle.route_index, len(vehicle.route) - 1)]
                distance = _distance_m(vehicle.position, target)
                step = max(1.0, 28.0 * dt)
                if distance <= step:
                    north = target["lat"] - vehicle.position["lat"]
                    east = (target["lon"] - vehicle.position["lon"]) * math.cos(math.radians(vehicle.position["lat"]))
                    if abs(north) + abs(east) > 1e-10:
                        vehicle.heading_deg = (math.degrees(math.atan2(east, north)) + 360.0) % 360.0
                    vehicle.position = dict(target); vehicle.route_index += 1
                    if vehicle.route_index >= len(vehicle.route):
                        done.append(vehicle.active_command_id)
                        vehicle.active_command_id = None
                        vehicle.state = "LOITERING" if vehicle.state != "RETURNING_TO_RUNWAY" else "PARKED"
                        vehicle.route = []; vehicle.route_index = 0
                else:
                    north = target["lat"] - vehicle.position["lat"]
                    east = (target["lon"] - vehicle.position["lon"]) * math.cos(math.radians(vehicle.position["lat"]))
                    vehicle.heading_deg = (math.degrees(math.atan2(east, north)) + 360.0) % 360.0
                    ratio = step / distance
                    vehicle.position["lat"] += (target["lat"] - vehicle.position["lat"]) * ratio
                    vehicle.position["lon"] += (target["lon"] - vehicle.position["lon"]) * ratio
                    vehicle.position["alt"] += (target["alt"] - vehicle.position["alt"]) * ratio
            # Followers never get their own target route. Their authoritative
            # position is the leader's current position plus a backend-owned
            # formation offset, so one command produces one route geometry.
            for follower in self._vehicles.values():
                leader_id = follower.formation_leader_id
                if not leader_id or leader_id == follower.aircraft_id:
                    continue
                leader = self._vehicle(leader_id)
                if leader is None or follower.active_command_id is None:
                    continue
                if leader.active_command_id == follower.active_command_id:
                    follower.position = self._offset_position(leader, *follower.formation_offset_m)
                    follower.heading_deg = leader.heading_deg
                    follower.state = leader.state
                elif leader.active_command_id is None:
                    # The route has ended. Hold the achieved formation while
                    # waiting for the next command; do not append a loiter leg
                    # to a GO_TO_TARGET/FOLLOW_ROUTE route.
                    follower.position = self._offset_position(leader, *follower.formation_offset_m)
                    follower.heading_deg = leader.heading_deg
                    follower.active_command_id = None
                    follower.state = leader.state
            self._reform()
        completed_candidates = list(dict.fromkeys(done))
        return [command_id for command_id in completed_candidates if not any(vehicle.active_command_id == command_id for vehicle in self._vehicles.values())]

    def set_fault(self, aircraft_id: str, fault: str | None) -> None:
        with self._lock:
            vehicle = self._vehicle(aircraft_id)
            if vehicle is None: raise ValueError("NOT_REGISTERED_IN_SIMULATION")
            vehicle.fault = fault
            self._audit_event("FAULT_CHANGED", aircraft_id=aircraft_id, fault=fault)

    def _reform(self) -> None:
        swarms: dict[str, list[TwinVehicle]] = {}
        for vehicle in self._vehicles.values():
            if vehicle.swarm_id: swarms.setdefault(vehicle.swarm_id, []).append(vehicle)
        for swarm_id, members in swarms.items():
            degraded = [member for member in members if member.fault]
            status = "FORMATION_DEGRADED" if degraded else "FORMATION_RESTORED"
            for slot, member in enumerate(member for member in members if not member.fault):
                previous = member.formation_status; member.formation_slot = member.formation_slot if member.formation_slot is not None else slot; member.formation_status = status if not degraded else "FORMATION_REFORMING"
                if previous != member.formation_status:
                    event = {"type": member.formation_status, "swarm_id": swarm_id, "aircraft_id": member.aircraft_id}
                    self._formation_events.append(event)
                    if len(self._formation_events) > self.FORMATION_EVENT_MAX:
                        del self._formation_events[:len(self._formation_events) - self.FORMATION_EVENT_MAX]
                    self._audit_event("FORMATION_STATUS", **event)
