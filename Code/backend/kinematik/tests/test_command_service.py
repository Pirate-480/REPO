import unittest

from command_service import (
    CommandConflictError,
    CommandCreateRequest,
    CommandRescheduleRequest,
    CommandService,
    CommandStatus,
    CommandType,
)


def point(lat=41.0, lon=29.0, alt=1200):
    return {"lat": lat, "lon": lon, "alt": alt}


class CommandServiceTests(unittest.TestCase):
    def setUp(self):
        self.clock = [1_000.0]
        self.service = CommandService(sim_time=lambda: self.clock[0])

    def request(self, **overrides):
        payload = {
            "client_command_id": "client-1",
            "aircraft_ids": ["uav-1"],
            "type": "GO_TO_POINT",
            "parameters": {"point": point()},
        }
        payload.update(overrides)
        return CommandCreateRequest(**payload)

    def test_schedule_uses_simulation_clock(self):
        record = self.service.submit(self.request(execute_at=1_020.0))
        self.assertEqual(record.status, CommandStatus.SCHEDULED)
        self.clock[0] = 1_019.9
        self.service.process_due()
        self.assertEqual(self.service.get(record.command_id).status, CommandStatus.SCHEDULED)
        self.clock[0] = 1_020.0
        self.service.process_due()
        self.assertEqual(self.service.get(record.command_id).status, CommandStatus.EXECUTING)

    def test_repeated_client_command_id_is_idempotent_and_conflicts_when_payload_changes(self):
        first = self.service.submit(self.request(client_command_id="repeatable"))
        repeated = self.service.submit(self.request(client_command_id="repeatable"))
        self.assertEqual(repeated.command_id, first.command_id)
        self.assertEqual(len(self.service.records()), 1)
        with self.assertRaises(CommandConflictError):
            self.service.submit(self.request(
                client_command_id="repeatable",
                parameters={"point": point(lat=42.0)},
            ))

    def test_state_version_conflict_and_reschedule(self):
        record = self.service.submit(self.request(execute_at=1_020.0))
        with self.assertRaises(CommandConflictError):
            self.service.reschedule(record.command_id, CommandRescheduleRequest(execute_at=1_030.0, expected_state_version=0))
        updated = self.service.reschedule(
            record.command_id,
            CommandRescheduleRequest(execute_at=1_030.0, expected_state_version=record.state_version),
        )
        self.assertEqual(updated.scheduled_for, 1_030.0)
        self.assertTrue(any(event.type == "COMMAND_RESCHEDULED" for event in self.service.events()))

    def test_swarm_members_are_resolved_by_backend(self):
        service = CommandService(sim_time=lambda: self.clock[0], swarm_member_resolver=lambda swarm_id: ["uav-2", "uav-3"])
        request = CommandCreateRequest(
            client_command_id="swarm-1",
            swarm_id="swm_alpha",
            type=CommandType.CLIMB,
            parameters={"target_altitude_msl": 2000, "target_speed_mps": 25, "rate_limit_mps": 3},
        )
        record = service.submit(request)
        self.assertEqual(record.aircraft_ids, ["uav-2", "uav-3"])
        self.assertEqual(record.swarm_id, "swm_alpha")

    def test_debug_records_expose_current_command_state(self):
        first = self.service.submit(self.request(client_command_id="debug-first"))
        second = self.service.submit(self.request(client_command_id="debug-second", execute_at=1_100.0))
        records = self.service.records()
        self.assertEqual({record.command_id for record in records}, {first.command_id, second.command_id})
        self.assertEqual(self.service.records("unknown-mission"), [])

    def test_terminal_command_records_are_bounded_and_release_idempotency_keys(self):
        service = CommandService(sim_time=lambda: self.clock[0], record_max=2, record_retention_s=86_400)
        first = service.submit(self.request(client_command_id="bounded-1"))
        second = service.submit(self.request(client_command_id="bounded-2"))
        third = service.submit(self.request(client_command_id="bounded-3"))
        service.complete(first.command_id)
        service.complete(second.command_id)
        service.complete(third.command_id)

        records = service.records()
        self.assertEqual({record.command_id for record in records}, {second.command_id, third.command_id})
        self.assertNotIn("bounded-1", service._client_index)

    def test_terminal_command_records_expire_by_age(self):
        service = CommandService(sim_time=lambda: self.clock[0], record_max=100, record_retention_s=1)
        record = service.submit(self.request(client_command_id="aged"))
        service.complete(record.command_id)
        service._commands[record.command_id].updated_at = service._commands[record.command_id].updated_at.replace(year=2000)

        self.assertEqual(service.records(), [])
        self.assertNotIn("aged", service._client_index)

    def test_takeoff_waits_for_an_earlier_taxi_in_the_timeline(self):
        taxi = self.service.submit(CommandCreateRequest(
            client_command_id="taxi-first",
            aircraft_ids=["uav-1"],
            type=CommandType.TAXI,
            execute_at=1_000.0,
            parameters={
                "airport_id": "TR-MARMARA-01", "start_node_id": "APRON-A",
                "destination_node_id": "HOLD-09", "max_ground_speed_mps": 12,
            },
        ))
        takeoff = self.service.submit(CommandCreateRequest(
            client_command_id="takeoff-after-taxi",
            aircraft_ids=["uav-1"],
            type=CommandType.TAKEOFF,
            execute_at=1_000.0,
            parameters={
                "airport_id": "TR-MARMARA-01", "runway_id": "RWY-09-27",
                "target_altitude_msl": 1200, "initial_heading_deg": 90,
            },
        ))
        climb = self.service.submit(CommandCreateRequest(
            client_command_id="climb-after-takeoff",
            aircraft_ids=["uav-1"],
            type=CommandType.CLIMB,
            execute_at=1_000.0,
            parameters={"target_altitude_msl": 1800, "target_speed_mps": 25, "rate_limit_mps": 3},
        ))

        def can_start(command):
            predecessor = (
                CommandType.TAXI if command.type == CommandType.TAKEOFF
                else CommandType.TAKEOFF if command.type == CommandType.CLIMB
                else None
            )
            if predecessor is not None and self.service.has_pending_predecessor(command, predecessor):
                return f"AWAITING_{predecessor.value}_COMPLETION"
            return None

        self.assertTrue(self.service.has_pending_predecessor(takeoff, CommandType.TAXI))
        self.assertTrue(self.service.has_pending_predecessor(climb, CommandType.TAKEOFF))
        started = self.service.process_due(can_start)
        self.assertEqual([record.command_id for record in started], [taxi.command_id])
        self.assertEqual(self.service.get(takeoff.command_id).status, CommandStatus.WAITING_FOR_CONDITION)
        self.assertEqual(self.service.get(takeoff.command_id).wait_reason, "AWAITING_TAXI_COMPLETION")
        self.assertEqual(self.service.get(climb.command_id).status, CommandStatus.WAITING_FOR_CONDITION)
        self.assertEqual(self.service.get(climb.command_id).wait_reason, "AWAITING_TAKEOFF_COMPLETION")
        self.assertTrue(any(
            event.type == "COMMAND_WAITING" and event.command_id == takeoff.command_id
            for event in self.service.events()
        ))

        self.service.complete(taxi.command_id)
        started = self.service.process_due(can_start)
        self.assertEqual([record.command_id for record in started], [takeoff.command_id])
        self.assertIsNone(self.service.get(takeoff.command_id).wait_reason)

        self.service.complete(takeoff.command_id)
        started = self.service.process_due(can_start)
        self.assertEqual([record.command_id for record in started], [climb.command_id])
    def test_reject_sets_rejected_status_distinct_from_fail(self):
        record = self.service.submit(self.request(client_command_id="never-started"))
        self.service.reject(record.command_id, "NO_AIRCRAFT_ACCEPTED")
        updated = self.service.get(record.command_id)
        self.assertEqual(updated.status, CommandStatus.REJECTED)
        self.assertEqual(updated.failure_reason, "NO_AIRCRAFT_ACCEPTED")
        self.assertTrue(any(event.type == "COMMAND_REJECTED" for event in self.service.events()))

    def test_waiting_for_condition_does_not_spam_duplicate_events(self):
        record = self.service.submit(self.request(client_command_id="blocked", execute_at=1_000.0))
        blocked_events = lambda: [e for e in self.service.events() if e.type == "COMMAND_WAITING"]
        self.service.process_due(lambda command: "STILL_BLOCKED")
        self.assertEqual(len(blocked_events()), 1)
        self.service.process_due(lambda command: "STILL_BLOCKED")
        self.assertEqual(len(blocked_events()), 1)
        self.assertEqual(self.service.get(record.command_id).status, CommandStatus.WAITING_FOR_CONDITION)

    def test_sync_wait_reason_updates_record_and_dedupes(self):
        record = self.service.submit(self.request(client_command_id="in-flight"))
        self.service.process_due()
        self.assertEqual(self.service.get(record.command_id).status, CommandStatus.EXECUTING)
        self.service.sync_wait_reason(record.command_id, "RUNWAY_SEPARATION")
        self.assertEqual(self.service.get(record.command_id).wait_reason, "RUNWAY_SEPARATION")
        version_after_first_sync = self.service.get(record.command_id).state_version
        self.service.sync_wait_reason(record.command_id, "RUNWAY_SEPARATION")
        self.assertEqual(self.service.get(record.command_id).state_version, version_after_first_sync)
        self.service.sync_wait_reason(record.command_id, None)
        self.assertIsNone(self.service.get(record.command_id).wait_reason)

    def test_climb_parameters_enforce_altitude_and_rate_ceilings(self):
        with self.assertRaises(ValueError):
            CommandCreateRequest(
                client_command_id="too-high",
                aircraft_ids=["uav-1"],
                type=CommandType.CLIMB,
                parameters={"target_altitude_msl": 50_000, "target_speed_mps": 25, "rate_limit_mps": 3},
            )
        with self.assertRaises(ValueError):
            CommandCreateRequest(
                client_command_id="too-fast-rate",
                aircraft_ids=["uav-1"],
                type=CommandType.CLIMB,
                parameters={"target_altitude_msl": 2000, "target_speed_mps": 25, "rate_limit_mps": 999},
            )
        ok = CommandCreateRequest(
            client_command_id="with-heading",
            aircraft_ids=["uav-1"],
            type=CommandType.CLIMB,
            parameters={"target_altitude_msl": 2000, "target_speed_mps": 25, "rate_limit_mps": 3, "initial_heading_deg": 45},
        )
        self.assertEqual(ok.parameters["initial_heading_deg"], 45)

    def test_command_contract_rejects_legacy_enum_and_free_parameters(self):
        with self.assertRaises(ValueError):
            CommandCreateRequest(
                client_command_id="bad",
                aircraft_ids=["uav-1"],
                type="LOITER",
                parameters={},
            )
        with self.assertRaises(ValueError):
            CommandCreateRequest(
                client_command_id="bad-params",
                aircraft_ids=["uav-1"],
                type="GO_TO_POINT",
                parameters={"point": point(), "radius": 100},
            )


if __name__ == "__main__":
    unittest.main()

