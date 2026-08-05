import unittest

from ground_operations import (
    GroundOperationError,
    GroundOperationsService,
    GroundPhase,
    GroundEngageCommandRequest,
    StageAircraftRequest,
)


class GroundOperationsTests(unittest.TestCase):
    airport = "TR-MARMARA-01"

    def setUp(self):
        self.service = GroundOperationsService()
        self.service.stage_aircraft(StageAircraftRequest(aircraft_id="uav-1", staging_zone_id="stg-marmara-01"))
        self.service.stage_aircraft(StageAircraftRequest(aircraft_id="uav-2", staging_zone_id="stg-marmara-01"))

    def test_taxi_reaches_hold_short_on_simulation_time(self):
        events = self.service.start_taxi(
            "cmd-taxi", ["uav-1"], airport_id=self.airport,
            start_node_id="APRON-A", destination_node_id="HOLD-09",
            max_speed_mps=10, now=100,
        )
        self.assertEqual(events[0].phase, GroundPhase.TAXI_OUT)
        self.assertEqual(self.service.aircraft_states()[0].phase, GroundPhase.TAXI_OUT)
        self.assertEqual(self.service.tick(110), [])
        completed = self.service.tick(250)
        self.assertEqual(completed[-1].phase, GroundPhase.HOLD_SHORT)
        self.assertTrue(completed[-1].completed)

    def test_takeoff_is_sequential_and_waits_at_hold_short(self):
        self.service.start_taxi("cmd-taxi-1", ["uav-1"], airport_id=self.airport, start_node_id="APRON-A", destination_node_id="HOLD-09", max_speed_mps=100, now=0)
        self.service.start_taxi("cmd-taxi-2", ["uav-2"], airport_id=self.airport, start_node_id="APRON-A", destination_node_id="HOLD-09", max_speed_mps=100, now=0)
        self.service.tick(20)
        events = self.service.start_takeoff("cmd-takeoff", ["uav-1", "uav-2"], airport_id=self.airport, runway_id="RWY-09-27", target_altitude_msl=1200, separation_seconds=15, now=20)
        self.assertEqual([event.phase for event in events], [GroundPhase.QUEUED_FOR_TAKEOFF, GroundPhase.QUEUED_FOR_TAKEOFF])
        states = {state.aircraft_id: state for state in self.service.aircraft_states()}
        self.assertEqual(states["uav-1"].phase, GroundPhase.HOLD_SHORT)
        self.assertEqual(states["uav-2"].phase, GroundPhase.HOLD_SHORT)
        first_roll = self.service.tick(20)
        self.assertEqual([event.aircraft_id for event in first_roll], ["uav-1"])
        self.assertEqual(first_roll[0].phase, GroundPhase.TAKEOFF_ROLL)
        self.service.tick(32)
        second_roll = self.service.tick(35)
        self.assertEqual(second_roll[0].aircraft_id, "uav-2")
        self.assertEqual(second_roll[0].phase, GroundPhase.TAKEOFF_ROLL)

    def test_takeoff_completes_to_airborne_loiter_at_departure_position(self):
        self.service.start_taxi("cmd-taxi", ["uav-1"], airport_id=self.airport, start_node_id="APRON-A", destination_node_id="HOLD-09", max_speed_mps=100, now=0)
        self.service.tick(20)
        self.service.start_takeoff("cmd-takeoff", ["uav-1"], airport_id=self.airport, runway_id="RWY-09-27", target_altitude_msl=1200, separation_seconds=0, now=20)
        self.service.tick(20)
        events = self.service.tick(100)
        state = next(state for state in self.service.aircraft_states() if state.aircraft_id == "uav-1")
        self.assertEqual(events[-1].phase, GroundPhase.AIRBORNE_LOITER)
        self.assertTrue(events[-1].completed)
        self.assertEqual(state.phase, GroundPhase.AIRBORNE_LOITER)
        self.assertEqual(state.position.alt, 1200)
        self.assertIsNone(state.active_command_id)

    def test_takeoff_completion_chains_directly_into_pending_command_without_loiter(self):
        # KALKIS -> KOMUT_UYGULANIYOR: a Timeline task is already queued for
        # this aircraft when takeoff finishes, so it must skip LOITERING
        # entirely (see ground_operations.py#_finish_command_or_loiter).
        service = GroundOperationsService(pending_command_lookup=lambda aircraft_id: aircraft_id == "uav-1")
        service.stage_aircraft(StageAircraftRequest(aircraft_id="uav-1", staging_zone_id="stg-marmara-01"))
        service.start_taxi("cmd-taxi", ["uav-1"], airport_id=self.airport, start_node_id="APRON-A", destination_node_id="HOLD-09", max_speed_mps=100, now=0)
        service.tick(20)
        service.start_takeoff("cmd-takeoff", ["uav-1"], airport_id=self.airport, runway_id="RWY-09-27", target_altitude_msl=1200, separation_seconds=0, now=20)
        service.tick(20)
        events = service.tick(100)
        state = next(state for state in service.aircraft_states() if state.aircraft_id == "uav-1")
        self.assertEqual(events[-1].phase, GroundPhase.EXECUTING_COMMAND)
        self.assertTrue(events[-1].completed)
        self.assertEqual(state.phase, GroundPhase.EXECUTING_COMMAND)
        self.assertIsNone(state.active_command_id)
        self.assertEqual(state.wait_reason, "COMMAND_CHAIN_READY")

    def test_takeoff_completion_enters_loiter_when_no_command_is_pending(self):
        service = GroundOperationsService(pending_command_lookup=lambda aircraft_id: False)
        service.stage_aircraft(StageAircraftRequest(aircraft_id="uav-1", staging_zone_id="stg-marmara-01"))
        service.start_taxi("cmd-taxi", ["uav-1"], airport_id=self.airport, start_node_id="APRON-A", destination_node_id="HOLD-09", max_speed_mps=100, now=0)
        service.tick(20)
        service.start_takeoff("cmd-takeoff", ["uav-1"], airport_id=self.airport, runway_id="RWY-09-27", target_altitude_msl=1200, separation_seconds=0, now=20)
        service.tick(20)
        events = service.tick(100)
        self.assertEqual(events[-1].phase, GroundPhase.AIRBORNE_LOITER)

    def test_staging_apply_is_idempotent_and_reports_capacity(self):
        initial = self.service.stage_aircraft(StageAircraftRequest(aircraft_id="uav-1", staging_zone_id="stg-marmara-01"))
        repeated = self.service.stage_aircraft(StageAircraftRequest(aircraft_id="uav-1", staging_zone_id="stg-marmara-01"))
        self.assertEqual(initial.parking_slot_id, repeated.parking_slot_id)
        status = next(item for item in self.service.staging_zone_statuses() if item.staging_zone_id == "stg-marmara-01")
        self.assertEqual(status.occupied, 2)
        self.assertEqual(status.capacity, 64)
        self.assertTrue(status.valid)
        self.assertEqual(status.linked_runways[0].runway_id, "RWY-09-27")

    def test_default_loiter_transitions_idempotently_to_executing_command_and_audits(self):
        self.service.start_taxi("cmd-taxi", ["uav-1"], airport_id=self.airport, start_node_id="APRON-A", destination_node_id="HOLD-09", max_speed_mps=100, now=0)
        self.service.tick(20)
        self.service.start_takeoff("cmd-takeoff", ["uav-1"], airport_id=self.airport, runway_id="RWY-09-27", target_altitude_msl=1200, separation_seconds=0, now=20)
        self.service.tick(100)
        first = self.service.engage_command(GroundEngageCommandRequest(aircraft_ids=["uav-1"], command_label="ROUTE"))
        second = self.service.engage_command(GroundEngageCommandRequest(aircraft_ids=["uav-1"], command_label="ROUTE"))
        self.assertEqual(first[0].phase, GroundPhase.EXECUTING_COMMAND)
        self.assertEqual(second[0].phase, GroundPhase.EXECUTING_COMMAND)
        audit_types = [event.type for event in self.service.audit_history()]
        self.assertIn("STAGING_APPLIED", audit_types)
        self.assertIn("RUNWAY_QUEUE_ENTERED", audit_types)
        self.assertIn("COMMAND_EXECUTION_ENTERED", audit_types)
    def test_takeoff_returns_per_aircraft_reason_for_unlinked_runway(self):
        self.service.start_taxi("cmd-taxi", ["uav-1"], airport_id=self.airport, start_node_id="APRON-A", destination_node_id="HOLD-09", max_speed_mps=100, now=0)
        self.service.tick(20)
        self.service._zone("stg-marmara-01").linked_runway_ids = ["NOT-LINKED"]
        events = self.service.start_takeoff("cmd-takeoff", ["uav-1"], airport_id=self.airport, runway_id="RWY-09-27", target_altitude_msl=1200, separation_seconds=0, now=20)
        self.assertEqual(events, [])
        self.assertIn("STAGING_NOT_LINKED", self.service.command_outcomes("cmd-takeoff")["uav-1"])

    def test_taxi_rejects_browser_start_node_that_disagrees_with_backend_state(self):
        with self.assertRaises(GroundOperationError):
            self.service.start_taxi(
                "cmd-apron", ["uav-1"], airport_id=self.airport,
                start_node_id="APRON-B", destination_node_id="HOLD-09",
                max_speed_mps=8, now=0,
            )

    def test_cancel_taxi_stops_aircraft_at_current_ground_position(self):
        self.service.start_taxi(
            "cmd-cancel", ["uav-1"], airport_id=self.airport,
            start_node_id="APRON-A", destination_node_id="HOLD-09",
            max_speed_mps=10, now=0,
        )
        self.service.tick(1)
        events = self.service.cancel_command("cmd-cancel")
        state = next(state for state in self.service.aircraft_states() if state.aircraft_id == "uav-1")
        self.assertEqual(events[0].phase, GroundPhase.TAXI_HOLD)
        self.assertEqual(state.phase, GroundPhase.TAXI_HOLD)
        self.assertIsNone(state.active_command_id)
        self.assertEqual(self.service.tick(100), [])

    def test_taxi_auto_stages_and_updates_position(self):
        service = GroundOperationsService()
        events = service.start_taxi(
            "cmd-auto-stage", ["uav-new"], airport_id=self.airport,
            start_node_id="APRON-A", destination_node_id="HOLD-09",
            max_speed_mps=10, now=0,
        )
        self.assertEqual(events[0].phase, GroundPhase.TAXI_OUT)
        before = service.aircraft_states()[0].position
        service.tick(10)
        after = service.aircraft_states()[0].position
        self.assertNotEqual((before.lat, before.lon), (after.lat, after.lon))

    def test_climb_completes_to_loiter_at_requested_altitude(self):
        self.service.start_taxi("cmd-taxi", ["uav-1"], airport_id=self.airport, start_node_id="APRON-A", destination_node_id="HOLD-09", max_speed_mps=100, now=0)
        self.service.tick(20)
        self.service.start_takeoff("cmd-takeoff", ["uav-1"], airport_id=self.airport, runway_id="RWY-09-27", target_altitude_msl=1200, separation_seconds=0, now=20)
        self.service.tick(100)

        events = self.service.start_climb("cmd-climb", ["uav-1"], target_altitude_msl=1800, rate_limit_mps=100, now=100)
        self.assertEqual(events[0].phase, GroundPhase.CLIMBING)
        completed = self.service.tick(110)
        state = next(state for state in self.service.aircraft_states() if state.aircraft_id == "uav-1")
        self.assertEqual(completed[-1].phase, GroundPhase.LOITERING)
        self.assertTrue(completed[-1].completed)
        self.assertEqual(state.phase, GroundPhase.LOITERING)
        self.assertEqual(state.position.alt, 1800)

    def test_climb_with_heading_flies_a_horizontal_leg_before_the_vertical_segment(self):
        self.service.start_taxi("cmd-taxi", ["uav-1"], airport_id=self.airport, start_node_id="APRON-A", destination_node_id="HOLD-09", max_speed_mps=100, now=0)
        self.service.tick(20)
        self.service.start_takeoff("cmd-takeoff", ["uav-1"], airport_id=self.airport, runway_id="RWY-09-27", target_altitude_msl=1200, separation_seconds=0, now=20)
        self.service.tick(100)
        origin = next(state for state in self.service.aircraft_states() if state.aircraft_id == "uav-1").position

        self.service.start_climb("cmd-climb-heading", ["uav-1"], target_altitude_msl=1800, rate_limit_mps=100, now=100, initial_heading_deg=90)
        state = next(state for state in self.service.aircraft_states() if state.aircraft_id == "uav-1")
        self.assertEqual(len(state.active_route), 3)
        self.assertAlmostEqual(state.active_route[0].lat, origin.lat, places=5)
        # Heading 90 (east): longitude moves, latitude stays effectively flat.
        self.assertGreater(state.active_route[1].lon, origin.lon)
        self.assertAlmostEqual(state.active_route[1].lat, origin.lat, places=3)
        self.assertEqual(state.active_route[-1].alt, 1800)

        completed = self.service.tick(110)
        final_state = next(state for state in self.service.aircraft_states() if state.aircraft_id == "uav-1")
        self.assertEqual(completed[-1].phase, GroundPhase.LOITERING)
        self.assertEqual(final_state.position.alt, 1800)

    def test_climb_rejects_an_out_of_range_heading(self):
        self.service.start_taxi("cmd-taxi", ["uav-1"], airport_id=self.airport, start_node_id="APRON-A", destination_node_id="HOLD-09", max_speed_mps=100, now=0)
        self.service.tick(20)
        self.service.start_takeoff("cmd-takeoff", ["uav-1"], airport_id=self.airport, runway_id="RWY-09-27", target_altitude_msl=1200, separation_seconds=0, now=20)
        self.service.tick(100)
        with self.assertRaises(GroundOperationError):
            self.service.start_climb("cmd-climb-bad-heading", ["uav-1"], target_altitude_msl=1800, rate_limit_mps=100, now=100, initial_heading_deg=360)

    def test_taxi_chain_exposes_backend_waypoint_progress_and_stable_loiter(self):
        options = self.service.taxi_options(["uav-1"])
        self.assertIn("HOLD-09", options["aircraft"][0]["destination_node_ids"])
        self.service.start_taxi(
            "cmd-chain", ["uav-1"], airport_id=self.airport, start_node_id=None,
            waypoint_node_ids=["TAXI-1", "TAXI-2"], destination_node_id="HOLD-09",
            max_speed_mps=100, now=0,
        )
        self.service.tick(1)
        taxiing = next(item for item in self.service.aircraft_states() if item.aircraft_id == "uav-1")
        self.assertGreater(len(taxiing.remaining_route), 0)
        self.assertIsNotNone(taxiing.active_waypoint_node_id)
        self.service.tick(20)
        self.service.start_takeoff("cmd-takeoff", ["uav-1"], airport_id=self.airport, runway_id="RWY-09-27", target_altitude_msl=1200, separation_seconds=0, now=20)
        self.service.tick(100)
        loiter = next(item for item in self.service.aircraft_states() if item.aircraft_id == "uav-1")
        centre = loiter.loiter_center.model_dump()
        geometry = [point.model_dump() for point in loiter.loiter_route]
        self.assertEqual(loiter.phase, GroundPhase.LOITERING)
        self.assertEqual(loiter.wait_reason, "AWAITING_CLIMB_OR_ROUTE_COMMAND")
        self.service.tick(110)
        updated = next(item for item in self.service.aircraft_states() if item.aircraft_id == "uav-1")
        self.assertEqual(updated.loiter_center.model_dump(), centre)
        self.assertEqual([point.model_dump() for point in updated.loiter_route], geometry)

    def test_ten_uav_takeoff_uses_single_runway_queue_and_separation(self):
        service = GroundOperationsService()
        aircraft_ids = [f"uav-{index}" for index in range(10)]
        service.start_taxi(
            "cmd-taxi-ten", aircraft_ids, airport_id=self.airport, start_node_id=None,
            destination_node_id="HOLD-09", max_speed_mps=100, now=0,
        )
        service.tick(20)
        queued = service.start_takeoff(
            "cmd-takeoff-ten", aircraft_ids, airport_id=self.airport, runway_id="RWY-09-27",
            target_altitude_msl=1200, separation_seconds=15, now=20,
        )
        self.assertEqual(len(queued), 10)
        operations = [item for item in service._operations if item.command_id == "cmd-takeoff-ten"]
        self.assertEqual(len(operations), 10)
        self.assertEqual([operation.begin_at for operation in operations], [20 + 15 * index for index in range(10)])
        self.assertTrue(all(result == "APPLIED" for result in service.command_outcomes("cmd-takeoff-ten").values()))

if __name__ == "__main__":
    unittest.main()

