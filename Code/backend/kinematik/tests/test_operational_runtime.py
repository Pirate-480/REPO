from collections import deque

import flight_state
import state
from mavlink_codec import encode_route_packet
from operational_runtime import (
    PLANNED_ROUTE_POINTS_TOTAL,
    ROUTE_POINTS_PER_MISSION,
    TRAIL_POINTS_PER_AIRCRAFT,
    _route_limit,
    runtime_snapshot,
)


class FakeSwarm:
    formation_name = "V"

    def __init__(self, rows):
        self._rows = rows

    def telemetry_rows(self):
        return self._rows


def test_runtime_snapshot_preserves_client_aircraft_ids_and_bounds_trails():
    saved_missions = dict(state.active_missions)
    saved_statuses = dict(state.mission_statuses)
    saved_ids = dict(state.mission_client_aircraft_ids)
    saved_commands = dict(state.mission_command_log)
    try:
        state.active_missions.clear()
        state.mission_statuses.clear()
        state.mission_client_aircraft_ids.clear()
        state.mission_command_log.clear()
        state.active_missions["mission-a"] = FakeSwarm([
            [1, "V", 41.0, 29.0, 100.0, 90.0, 20.0],
            [2, "V", 41.1, 29.1, 110.0, 91.0, 21.0],
        ])
        state.mission_statuses["mission-a"] = "READY"
        state.mission_client_aircraft_ids["mission-a"] = ["aircraft-7", "aircraft-9"]
        trails = {
            "aircraft-7": deque(
                ([41.0, 29.0, float(index)] for index in range(TRAIL_POINTS_PER_AIRCRAFT)),
                maxlen=TRAIL_POINTS_PER_AIRCRAFT,
            ),
            "stale-aircraft": deque([[0, 0, 0]], maxlen=TRAIL_POINTS_PER_AIRCRAFT),
        }

        snapshot = runtime_snapshot(trails)

        assert [aircraft["id"] for aircraft in snapshot["aircraft"]] == [
            "aircraft-7",
            "aircraft-9",
        ]
        assert snapshot["missions"][0]["aircraftIds"] == ["aircraft-7", "aircraft-9"]
        assert len(snapshot["trails"]["aircraft-7"]) == TRAIL_POINTS_PER_AIRCRAFT
        assert "stale-aircraft" not in snapshot["trails"]
    finally:
        state.active_missions.clear()
        state.active_missions.update(saved_missions)
        state.mission_statuses.clear()
        state.mission_statuses.update(saved_statuses)
        state.mission_client_aircraft_ids.clear()
        state.mission_client_aircraft_ids.update(saved_ids)
        state.mission_command_log.clear()
        state.mission_command_log.update(saved_commands)


def test_runtime_snapshot_carries_flight_state_and_active_command_type_additively():
    # Telemetry-extra (see flight_state.py#current_state/current_command_type)
    # — additive fields on the existing per-aircraft record, sourced
    # entirely from flight_state.py's own tracked store.
    saved_missions = dict(state.active_missions)
    saved_statuses = dict(state.mission_statuses)
    saved_ids = dict(state.mission_client_aircraft_ids)
    saved_commands = dict(state.mission_command_log)
    try:
        state.active_missions.clear()
        state.mission_statuses.clear()
        state.mission_client_aircraft_ids.clear()
        state.mission_command_log.clear()
        state.active_missions["mission-a"] = FakeSwarm([
            [1, "V", 41.0, 29.0, 100.0, 90.0, 20.0],
            [2, "V", 41.1, 29.1, 110.0, 91.0, 21.0],
        ])
        state.mission_statuses["mission-a"] = "READY"
        state.mission_client_aircraft_ids["mission-a"] = ["aircraft-tracked", "aircraft-untracked"]
        flight_state.transition(["aircraft-tracked"], "GOTO_POINT", "mission-a")
        # "aircraft-untracked" is deliberately left with no tracked state.

        snapshot = runtime_snapshot({})

        by_id = {aircraft["id"]: aircraft for aircraft in snapshot["aircraft"]}
        assert by_id["aircraft-tracked"]["flightState"] == flight_state.AIRBORNE
        assert by_id["aircraft-tracked"]["activeCommandType"] == "GOTO_POINT"
        assert by_id["aircraft-untracked"]["flightState"] is None
        assert by_id["aircraft-untracked"]["activeCommandType"] is None
    finally:
        state.active_missions.clear()
        state.active_missions.update(saved_missions)
        state.mission_statuses.clear()
        state.mission_statuses.update(saved_statuses)
        state.mission_client_aircraft_ids.clear()
        state.mission_client_aircraft_ids.update(saved_ids)
        state.mission_command_log.clear()
        state.mission_command_log.update(saved_commands)


def test_runtime_snapshot_projects_bounded_routes_with_endpoints_and_signatures():
    saved_missions = dict(state.active_missions)
    saved_routes = dict(state.mission_route_packets)
    saved_followed = dict(state.mission_followed_route_packets)
    try:
        state.active_missions.clear()
        state.mission_route_packets.clear()
        state.mission_followed_route_packets.clear()
        state.active_missions["route-mission"] = FakeSwarm([])
        rows = [
            {"latitude": 40 + index / 10_000, "longitude": 29.0, "altitude_msl": 100 + index}
            for index in range(ROUTE_POINTS_PER_MISSION + 25)
        ]
        state.mission_route_packets["route-mission"] = encode_route_packet(rows)
        state.mission_followed_route_packets["route-mission"] = encode_route_packet(rows[:10])

        mission = runtime_snapshot({})["missions"][0]

        assert len(mission["routeWaypoints"]) == ROUTE_POINTS_PER_MISSION
        assert mission["routeWaypoints"][0] == [40.0, 29.0, 100.0]
        assert mission["routeWaypoints"][-1] == [
            rows[-1]["latitude"],
            rows[-1]["longitude"],
            float(rows[-1]["altitude_msl"]),
        ]
        assert len(mission["followedWaypoints"]) == 10
        assert mission["routeSignature"]
        assert mission["followedRouteSignature"]
    finally:
        state.active_missions.clear()
        state.active_missions.update(saved_missions)
        state.mission_route_packets.clear()
        state.mission_route_packets.update(saved_routes)
        state.mission_followed_route_packets.clear()
        state.mission_followed_route_packets.update(saved_followed)


def test_runtime_snapshot_distributes_route_budget_across_active_missions():
    saved_missions = dict(state.active_missions)
    saved_routes = dict(state.mission_route_packets)
    try:
        state.active_missions.clear()
        state.mission_route_packets.clear()
        mission_count = 10
        rows = [
            {"latitude": 40 + index / 10_000, "longitude": 29.0, "altitude_msl": 100.0}
            for index in range(ROUTE_POINTS_PER_MISSION + 1)
        ]
        packet = encode_route_packet(rows)
        for index in range(mission_count):
            mission_id = f"mission-{index}"
            state.active_missions[mission_id] = FakeSwarm([])
            state.mission_route_packets[mission_id] = packet

        snapshot = runtime_snapshot({})

        assert sum(len(mission["routeWaypoints"]) for mission in snapshot["missions"]) <= (
            PLANNED_ROUTE_POINTS_TOTAL
        )
    finally:
        state.active_missions.clear()
        state.active_missions.update(saved_missions)
        state.mission_route_packets.clear()
        state.mission_route_packets.update(saved_routes)


def test_route_limit_never_exceeds_the_aggregate_budget():
    assert _route_limit(10, 3) == 3
    assert _route_limit(10, 6) == 0
