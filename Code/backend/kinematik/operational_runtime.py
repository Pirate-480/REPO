"""Project live mission/simulation state into the shared operational store."""

from __future__ import annotations

import asyncio
import json
import struct
import time
import zlib
from collections import deque
from uuid import uuid4

import flight_state
import state
from console_logging import log_event
from operational_store import OperationalConflictError, OperationalMutationError

_OPERATIONAL_CONFIG = state.CONFIG.operational

RUNTIME_PUBLISH_SECONDS = _OPERATIONAL_CONFIG.runtime_publish_interval_seconds
TRAIL_POINTS_PER_AIRCRAFT = _OPERATIONAL_CONFIG.runtime_trail_points_per_aircraft
ROUTE_POINTS_PER_MISSION = _OPERATIONAL_CONFIG.runtime_route_points_per_mission
PLANNED_ROUTE_POINTS_TOTAL = _OPERATIONAL_CONFIG.runtime_planned_route_points_total
FOLLOWED_ROUTE_POINTS_TOTAL = _OPERATIONAL_CONFIG.runtime_followed_route_points_total
RUNTIME_OWNER_ID = _OPERATIONAL_CONFIG.runtime_instance_id
RUNTIME_WORKSPACE_ID = _OPERATIONAL_CONFIG.workspace_id
_route_projection_cache: dict[
    tuple[str, str],
    tuple[bytes | None, int, tuple[list[list[float]], str | None]],
] = {}


def _client_ids(mission_id: str, aircraft_count: int) -> list[int | str]:
    configured = state.mission_client_aircraft_ids.get(mission_id)
    if configured is None or len(configured) != aircraft_count:
        return list(range(1, aircraft_count + 1))
    return list(configured)


def _route_projection(packet: bytes | None, max_points: int) -> tuple[list[list[float]], str | None]:
    if not packet or max_points < 2 or len(packet) < 7:
        return [], None
    magic, version, count = struct.unpack_from("<4sBH", packet)
    expected_size = 7 + count * 12
    if magic != b"GPLN" or version != 1 or count < 2 or len(packet) < expected_size:
        return [], None
    selected = (
        range(count)
        if count <= max_points
        else (round(index * (count - 1) / (max_points - 1)) for index in range(max_points))
    )
    points = []
    for index in selected:
        lat_i, lon_i, altitude_msl = struct.unpack_from("<iif", packet, 7 + index * 12)
        points.append([lat_i / 1e7, lon_i / 1e7, float(altitude_msl)])
    signature = f"{len(packet)}:{zlib.crc32(packet):08x}"
    return points, signature


def _route_limit(total_budget: int, mission_count: int) -> int:
    if mission_count <= 0:
        return 0
    per_mission = min(ROUTE_POINTS_PER_MISSION, total_budget // mission_count)
    return per_mission if per_mission >= 2 else 0


def _cached_route_projection(
    mission_id: str,
    kind: str,
    packet: bytes | None,
    max_points: int,
) -> tuple[list[list[float]], str | None]:
    key = (mission_id, kind)
    cached = _route_projection_cache.get(key)
    if cached and cached[0] is packet and cached[1] == max_points:
        return cached[2]
    projection = _route_projection(packet, max_points)
    _route_projection_cache[key] = (packet, max_points, projection)
    return projection


def runtime_snapshot(trails: dict[str, deque]) -> dict:
    aircraft_by_id = {}
    missions = []
    active_trail_ids = set()
    commands = []
    active_mission_ids = set(state.active_missions)
    for key in list(_route_projection_cache):
        if key[0] not in active_mission_ids:
            _route_projection_cache.pop(key, None)
    mission_count = len(active_mission_ids)
    planned_limit = _route_limit(PLANNED_ROUTE_POINTS_TOTAL, mission_count)
    followed_limit = _route_limit(FOLLOWED_ROUTE_POINTS_TOTAL, mission_count)

    for mission_id, swarm in list(state.active_missions.items()):
        rows = swarm.telemetry_rows()
        client_ids = _client_ids(mission_id, len(rows))
        mission_aircraft_ids = []
        for index, row in enumerate(rows):
            aircraft_id = client_ids[index]
            mission_aircraft_ids.append(aircraft_id)
            stable_key = str(aircraft_id)
            active_trail_ids.add(stable_key)
            point = [float(row[2]), float(row[3]), float(row[4])]
            trail = trails.setdefault(stable_key, deque(maxlen=TRAIL_POINTS_PER_AIRCRAFT))
            if not trail or trail[-1] != point:
                trail.append(point)
            aircraft_by_id[stable_key] = {
                "id": aircraft_id,
                "systemId": index + 1,
                "missionId": mission_id,
                "formation": row[1],
                "currentCoords": point[:2],
                "altitudeMslM": point[2],
                "headingDeg": float(row[5]),
                "speedMps": float(row[6]),
                "status": state.mission_statuses.get(mission_id, "READY"),
                "updatedAt": time.time(),
                # Telemetry-extra (additive) — flight_state.py's tracked
                # phase/driving-command for this aircraft, both None if it
                # was never flight-state-tracked (see flight_state.py's own
                # backward-compat header comment).
                "flightState": flight_state.current_state(aircraft_id),
                "activeCommandType": flight_state.current_command_type(aircraft_id),
            }
        route_waypoints, route_signature = _cached_route_projection(
            mission_id,
            "planned",
            state.mission_route_packets.get(mission_id),
            planned_limit,
        )
        followed_waypoints, followed_route_signature = _cached_route_projection(
            mission_id,
            "followed",
            state.mission_followed_route_packets.get(mission_id),
            followed_limit,
        )
        mission = {
            "id": mission_id,
            "status": state.mission_statuses.get(mission_id, "UNKNOWN"),
            "aircraftIds": mission_aircraft_ids,
            "aircraftCount": len(mission_aircraft_ids),
            "formation": getattr(swarm, "formation_name", None),
        }
        if route_waypoints:
            mission["routeWaypoints"] = route_waypoints
            mission["routeSignature"] = route_signature
        if followed_waypoints:
            mission["followedWaypoints"] = followed_waypoints
            mission["followedRouteSignature"] = followed_route_signature
        missions.append(mission)
        for command in state.mission_command_log.get(mission_id, ()):
            mapped = dict(command)
            mapped["aircraft_ids"] = [
                client_ids[sysid - 1]
                for sysid in command.get("aircraft_ids", ())
                if isinstance(sysid, int) and 0 < sysid <= len(client_ids)
            ]
            commands.append(mapped)

    for stable_key in list(trails):
        if stable_key not in active_trail_ids:
            trails.pop(stable_key, None)

    return {
        "aircraft": list(aircraft_by_id.values()),
        "missions": missions,
        # Consolidated: this used to be a separate hardcoded literal
        # (2,000) duplicating operational_store.py's own MAX_COMMANDS —
        # same concept, same value, two files. Both now reference
        # config.py's single OperationalConfig.max_commands field.
        "commands": commands[-_OPERATIONAL_CONFIG.max_commands:],
        "trails": {key: list(points) for key, points in trails.items()},
        "simulation": dict(state.sim_clock),
    }


async def operational_runtime_loop(store, hub) -> None:
    trails: dict[str, deque] = {}
    last_payload_signature = None
    while True:
        await asyncio.sleep(RUNTIME_PUBLISH_SECONDS)
        payload = runtime_snapshot(trails)
        payload_signature = json.dumps(payload, sort_keys=True, separators=(",", ":"))
        if payload_signature == last_payload_signature:
            continue
        payload["owner_id"] = RUNTIME_OWNER_ID
        current = store.snapshot(RUNTIME_WORKSPACE_ID)
        try:
            event = store.mutate({
                "workspace_id": RUNTIME_WORKSPACE_ID,
                "command_id": str(uuid4()),
                "client_id": "backend-runtime",
                "expected_revision": current["revision"],
                "type": "runtime.replace",
                "payload": payload,
            })
        except OperationalConflictError:
            continue
        except OperationalMutationError as error:
            log_event(
                "ERROR",
                "operational_state",
                "runtime_snapshot.rejected",
                "The operational store rejected a generated runtime snapshot.",
                workspace_id=RUNTIME_WORKSPACE_ID,
                runtime_owner_id=RUNTIME_OWNER_ID,
                error=error,
            )
            continue
        last_payload_signature = payload_signature
        hub.broadcast("default", event)
