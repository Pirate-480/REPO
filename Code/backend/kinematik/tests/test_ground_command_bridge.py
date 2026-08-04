"""Faz 0 acceptance tests — see docs/STAGING_ZONE_IMPORT_PLAN.md.

Before ground_command_bridge.py existed, POST /commands with type TAXI/
TAKEOFF/CLIMB validated and queued but never reached
GroundOperationsService.start_taxi/start_takeoff/start_climb, and nothing
ever called GroundOperationsService.tick() outside of tests. These tests
prove that gap is closed: a submitted CommandRecord actually drives the
ground state machine end to end, through CommandService's own COMPLETED/
FAILED status.
"""
import unittest

from command_service import CommandCreateRequest, CommandService, CommandStatus, CommandType
from ground_command_bridge import GroundCommandBridge
from ground_operations import GroundOperationsService, StageAircraftRequest


class GroundCommandBridgeTests(unittest.TestCase):
    airport = "TR-MARMARA-01"

    def setUp(self):
        self.clock = [1_000.0]
        self.command_service = CommandService(sim_time=lambda: self.clock[0])
        self.ground_operations = GroundOperationsService()
        self.ground_operations.stage_aircraft(StageAircraftRequest(aircraft_id="uav-1", staging_zone_id="stg-marmara-01"))
        self.bridge = GroundCommandBridge()

    def submit_taxi(self, **overrides):
        payload = {
            "client_command_id": "cmd-taxi",
            "aircraft_ids": ["uav-1"],
            "type": CommandType.TAXI,
            "parameters": {
                "airport_id": self.airport,
                "destination_node_id": "HOLD-09",
                "max_ground_speed_mps": 40,
            },
        }
        payload.update(overrides)
        return self.command_service.submit(CommandCreateRequest(**payload))

    def pump(self):
        self.bridge.pump(self.command_service, self.ground_operations, now=self.clock[0])

    def test_taxi_command_drives_ground_state_machine_to_completion(self):
        record = self.submit_taxi()
        self.assertEqual(record.status, CommandStatus.ACCEPTED)

        self.pump()
        # Dispatched: the aircraft is actually taxiing in ground_operations now,
        # and the command moved to EXECUTING (process_due) — this is the exact
        # bridge process_due() -> start_taxi() previously never made.
        self.assertEqual(self.command_service.get(record.command_id).status, CommandStatus.EXECUTING)
        state = self.ground_operations.aircraft_state("uav-1")
        self.assertEqual(state.active_command_id, record.command_id)

        self.clock[0] += 300.0  # comfortably past the taxi leg's completion time
        self.pump()

        completed = self.command_service.get(record.command_id)
        self.assertEqual(completed.status, CommandStatus.COMPLETED)
        self.assertEqual(completed.aircraft_outcomes.get("uav-1"), "APPLIED")
        state = self.ground_operations.aircraft_state("uav-1")
        self.assertIsNone(state.active_command_id)
        # GroundPhase.HOLD_SHORT is a StrEnum alias of QUEUED_FOR_TAKEOFF (same
        # value, see ground_operations.py) — that's the canonical .value.
        self.assertEqual(state.phase.value, "QUEUED_FOR_TAKEOFF")

    def test_unknown_destination_node_fails_the_command(self):
        record = self.submit_taxi(parameters={
            "airport_id": self.airport, "destination_node_id": "NOT-A-NODE", "max_ground_speed_mps": 10,
        })
        self.pump()
        failed = self.command_service.get(record.command_id)
        self.assertEqual(failed.status, CommandStatus.FAILED)
        self.assertIn("NOT-A-NODE", failed.failure_reason)

    def test_takeoff_waits_behind_a_pending_taxi_for_the_same_aircraft(self):
        taxi = self.submit_taxi(client_command_id="cmd-taxi-1")
        takeoff = self.command_service.submit(CommandCreateRequest(
            client_command_id="cmd-takeoff-1",
            aircraft_ids=["uav-1"],
            type=CommandType.TAKEOFF,
            parameters={
                "airport_id": self.airport, "runway_id": "RWY-09-27",
                "target_altitude_msl": 1200, "initial_heading_deg": 90,
            },
        ))

        self.pump()
        # Taxi started; takeoff must NOT have started yet — has_pending_predecessor
        # keeps it ACCEPTED behind the still-executing taxi for the same aircraft.
        self.assertEqual(self.command_service.get(taxi.command_id).status, CommandStatus.EXECUTING)
        self.assertEqual(self.command_service.get(takeoff.command_id).status, CommandStatus.ACCEPTED)

        self.clock[0] += 300.0
        self.pump()
        self.assertEqual(self.command_service.get(taxi.command_id).status, CommandStatus.COMPLETED)

        self.pump()
        # Taxi is done (HOLD_SHORT); takeoff is now free to start.
        self.assertEqual(self.command_service.get(takeoff.command_id).status, CommandStatus.EXECUTING)
        state = self.ground_operations.aircraft_state("uav-1")
        self.assertEqual(state.active_command_id, takeoff.command_id)

    def test_pump_with_no_due_commands_is_a_safe_no_op(self):
        self.pump()
        self.pump()
        self.assertEqual(self.command_service.records(), [])
