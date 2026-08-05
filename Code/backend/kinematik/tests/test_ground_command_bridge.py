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
from simulation_twin import SimulationTwin
from swarm_registry import CreateSwarmRequest, SwarmRegistry


class GroundCommandBridgeTests(unittest.TestCase):
    airport = "TR-MARMARA-01"

    def setUp(self):
        self.clock = [1_000.0]
        self.command_service = CommandService(sim_time=lambda: self.clock[0])
        self.ground_operations = GroundOperationsService()
        self.ground_operations.stage_aircraft(StageAircraftRequest(aircraft_id="uav-1", staging_zone_id="stg-marmara-01"))
        self.simulation_twin = SimulationTwin()
        self.swarm_registry = SwarmRegistry()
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
        self.bridge.pump(
            self.command_service, self.ground_operations,
            self.simulation_twin, self.swarm_registry, now=self.clock[0],
        )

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

    def test_unknown_destination_node_rejects_the_command(self):
        # A structural GroundOperationError (never dispatched for any
        # aircraft) is REJECTED, not FAILED — FAILED is reserved for a
        # command that started and then had to be aborted mid-flight.
        record = self.submit_taxi(parameters={
            "airport_id": self.airport, "destination_node_id": "NOT-A-NODE", "max_ground_speed_mps": 10,
        })
        self.pump()
        rejected = self.command_service.get(record.command_id)
        self.assertEqual(rejected.status, CommandStatus.REJECTED)
        self.assertIn("NOT-A-NODE", rejected.failure_reason)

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
        # keeps it WAITING_FOR_CONDITION behind the still-executing taxi for
        # the same aircraft, with a wait_reason the Timeline can render.
        self.assertEqual(self.command_service.get(taxi.command_id).status, CommandStatus.EXECUTING)
        self.assertEqual(self.command_service.get(takeoff.command_id).status, CommandStatus.WAITING_FOR_CONDITION)
        self.assertEqual(self.command_service.get(takeoff.command_id).wait_reason, "AWAITING_TAXI_COMPLETION")

        self.clock[0] += 300.0
        self.pump()
        self.assertEqual(self.command_service.get(taxi.command_id).status, CommandStatus.COMPLETED)

        self.pump()
        # Taxi is done (HOLD_SHORT); takeoff is now free to start.
        self.assertEqual(self.command_service.get(takeoff.command_id).status, CommandStatus.EXECUTING)
        state = self.ground_operations.aircraft_state("uav-1")
        self.assertEqual(state.active_command_id, takeoff.command_id)

    def test_airborne_command_for_a_parked_aircraft_is_rejected_not_failed(self):
        # uav-1 is staged but still PARKED (never taxied/took off) — begin_
        # airborne_command declines it structurally (REJECTED: PHASE_PARKED)
        # without ever handing it to the twin, so this never "started".
        record = self.command_service.submit(CommandCreateRequest(
            client_command_id="cmd-marker-parked",
            aircraft_ids=["uav-1"],
            type=CommandType.GO_TO_MARKER,
            parameters={"marker_id": "mk-1", "marker": {"lat": 41.01, "lon": 29.0, "alt": 1200}},
        ))
        self.pump()
        rejected = self.command_service.get(record.command_id)
        self.assertEqual(rejected.status, CommandStatus.REJECTED)
        self.assertIn("PHASE_PARKED", rejected.failure_reason)

    def test_pump_with_no_due_commands_is_a_safe_no_op(self):
        self.pump()
        self.pump()
        self.assertEqual(self.command_service.records(), [])


class GroundCommandBridgeTwinDispatchTests(unittest.TestCase):
    """FOLLOW_ROUTE/GO_TO_MARKER/JOIN_SWARM/etc: SimulationTwin.apply() had
    zero production callers before this wiring (only its own unit test
    invoked it), so these command types validated, queued, and sat at
    EXECUTING forever. These tests prove the bridge now hands a loitering
    aircraft to GroundOperationsService.begin_airborne_command(), drives it
    through SimulationTwin, and reaps completion the same way TAXI/TAKEOFF/
    CLIMB already do.
    """
    airport = "TR-MARMARA-01"

    def setUp(self):
        self.clock = [1_000.0]
        self.command_service = CommandService(sim_time=lambda: self.clock[0])
        self.ground_operations = GroundOperationsService()
        self.ground_operations.stage_aircraft(StageAircraftRequest(aircraft_id="uav-1", staging_zone_id="stg-marmara-01"))
        # Taxi + takeoff to a real LOITERING state — begin_airborne_command
        # only accepts LOITERING/AIRBORNE/EXECUTING_COMMAND aircraft, matching
        # test_ground_operations.py's own recipe for reaching that phase.
        self.ground_operations.start_taxi(
            "cmd-taxi-setup", ["uav-1"], airport_id=self.airport,
            start_node_id="APRON-A", destination_node_id="HOLD-09",
            max_speed_mps=100, now=0,
        )
        self.ground_operations.tick(20)
        self.ground_operations.start_takeoff(
            "cmd-takeoff-setup", ["uav-1"], airport_id=self.airport, runway_id="RWY-09-27",
            target_altitude_msl=1200, separation_seconds=0, now=20,
        )
        self.ground_operations.tick(20)
        self.ground_operations.tick(100)
        loitering = self.ground_operations.aircraft_state("uav-1")
        self.assertEqual(loitering.phase.value, "LOITERING")
        self.assertIsNone(loitering.active_command_id)

        self.simulation_twin = SimulationTwin()
        self.swarm_registry = SwarmRegistry()
        self.bridge = GroundCommandBridge()

    def pump(self):
        self.bridge.pump(
            self.command_service, self.ground_operations,
            self.simulation_twin, self.swarm_registry, now=self.clock[0],
        )

    def test_go_to_marker_command_drives_the_twin_to_completion(self):
        loitering = self.ground_operations.aircraft_state("uav-1")
        origin = loitering.position
        marker = {"lat": origin.lat + 0.01, "lon": origin.lon, "alt": origin.alt}
        record = self.command_service.submit(CommandCreateRequest(
            client_command_id="cmd-marker-1",
            aircraft_ids=["uav-1"],
            type=CommandType.GO_TO_MARKER,
            parameters={"marker_id": "mk-1", "marker": marker},
        ))

        self.pump()
        # Dispatched: begin_airborne_command flips ground_operations to
        # EXECUTING_COMMAND, and SimulationTwin.apply() accepted the route —
        # this is the exact hand-off that never happened before this wiring.
        self.assertEqual(self.command_service.get(record.command_id).status, CommandStatus.EXECUTING)
        state = self.ground_operations.aircraft_state("uav-1")
        self.assertEqual(state.phase.value, "EXECUTING_COMMAND")
        self.assertEqual(state.active_command_id, record.command_id)

        # ~1.1km at ~28 m/s (SimulationTwin.tick's fixed cruise speed):
        # a few dozen seconds of ticking, well inside the pumps below.
        for _ in range(50):
            self.clock[0] += 1.0
            self.pump()
            if self.command_service.get(record.command_id).status != CommandStatus.EXECUTING:
                break

        completed = self.command_service.get(record.command_id)
        self.assertEqual(completed.status, CommandStatus.COMPLETED)
        self.assertEqual(completed.aircraft_outcomes.get("uav-1"), "APPLIED")
        final_state = self.ground_operations.aircraft_state("uav-1")
        self.assertIsNone(final_state.active_command_id)
        # sync_twin_aircraft mirrored the twin's arrival position back into
        # the backend-authoritative ground_operations state — this is the
        # part that makes movement visible on /ground/aircraft.
        self.assertAlmostEqual(final_state.position.lat, marker["lat"], delta=0.001)

    def test_go_to_marker_without_a_marker_point_is_rejected_and_reverts_to_loiter(self):
        record = self.command_service.submit(CommandCreateRequest(
            client_command_id="cmd-marker-2",
            aircraft_ids=["uav-1"],
            type=CommandType.GO_TO_MARKER,
            parameters={"marker_id": "mk-orphaned"},
        ))

        self.pump()

        rejected = self.command_service.get(record.command_id)
        # SimulationTwin.apply() catches the missing-target ValueError itself
        # and returns a per-aircraft rejection outcome instead of raising —
        # no aircraft was ever APPLIED, so this never started: REJECTED.
        self.assertEqual(rejected.status, CommandStatus.REJECTED)
        # abort_airborne_command must have reverted the hand-off — otherwise
        # this aircraft would sit in EXECUTING_COMMAND with no route forever.
        state = self.ground_operations.aircraft_state("uav-1")
        self.assertIsNone(state.active_command_id)
        self.assertEqual(state.phase.value, "LOITERING")

    def test_join_swarm_command_updates_the_swarm_registry(self):
        swarm = self.swarm_registry.create_manual(CreateSwarmRequest(
            member_ids=["uav-2", "uav-3"], leader_id="uav-2",
        ))
        record = self.command_service.submit(CommandCreateRequest(
            client_command_id="cmd-join-1",
            aircraft_ids=["uav-1"],
            type=CommandType.JOIN_SWARM,
            parameters={"target_mission_id": "m-1", "target_swarm_id": swarm.swarm_id},
        ))

        self.pump()

        completed = self.command_service.get(record.command_id)
        self.assertEqual(completed.status, CommandStatus.COMPLETED)
        self.assertEqual(completed.aircraft_outcomes.get("uav-1"), "APPLIED")
        updated = self.swarm_registry.get(swarm.swarm_id)
        self.assertIn("uav-1", updated.member_ids)
