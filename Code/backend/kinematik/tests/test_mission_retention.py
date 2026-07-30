import unittest

import main


class MissionRetentionTests(unittest.TestCase):
    _maps = (
        "active_missions",
        "mission_route_packets",
        "mission_followed_route_packets",
        "mission_statuses",
        "mission_packet_log",
        "mission_planning_seconds",
        "mission_planning_metrics",
        "mission_requests",
        "mission_failure_geometry",
        "mission_swarm_ids",
        "mission_terminal_states",
        "mission_ws_connections",
        "mission_expired_tombstones",
    )

    def setUp(self):
        self.saved_maps = {name: dict(getattr(main, name)) for name in self._maps}
        for name in self._maps:
            getattr(main, name).clear()
        self.saved_stats = dict(main.mission_eviction_stats)
        main.mission_eviction_stats.clear()
        main.mission_eviction_stats.update(total=0, retention=0, memory_budget=0)
        self.saved_config = (
            main.MISSION_RETENTION_S,
            main.MISSION_TERMINAL_MEMORY_BUDGET_BYTES,
            main._mission_cleanup_last_monotonic,
        )
        main._mission_cleanup_last_monotonic = 0.0

    def tearDown(self):
        for name, values in self.saved_maps.items():
            target = getattr(main, name)
            target.clear()
            target.update(values)
        main.mission_eviction_stats.clear()
        main.mission_eviction_stats.update(self.saved_stats)
        (
            main.MISSION_RETENTION_S,
            main.MISSION_TERMINAL_MEMORY_BUDGET_BYTES,
            main._mission_cleanup_last_monotonic,
        ) = self.saved_config

    def _terminal(self, mission_id: str, finished_at: float) -> None:
        main.active_missions[mission_id] = object()
        main.mission_route_packets[mission_id] = b"route"
        main.mission_statuses[mission_id] = "READY"
        main._mark_mission_terminal(mission_id, "finished", "FINISHED")
        main.mission_terminal_states[mission_id]["finished_at_monotonic"] = finished_at

    def test_retention_evicts_all_mission_scoped_state(self):
        main.MISSION_RETENTION_S = 5.0
        main.MISSION_TERMINAL_MEMORY_BUDGET_BYTES = 0
        self._terminal("old", 10.0)
        main.mission_followed_route_packets["old"] = b"followed"
        main.mission_requests["old"] = {"payload": {}}

        evicted = main._cleanup_retained_missions(now=20.0, force=True)

        self.assertEqual(evicted, 1)
        self.assertNotIn("old", main.active_missions)
        self.assertNotIn("old", main.mission_route_packets)
        self.assertNotIn("old", main.mission_followed_route_packets)
        self.assertNotIn("old", main.mission_statuses)
        self.assertEqual(main.mission_expired_tombstones["old"]["terminal_status"], "FINISHED")

    def test_open_websocket_prevents_eviction_until_released(self):
        main.MISSION_RETENTION_S = 1.0
        main.MISSION_TERMINAL_MEMORY_BUDGET_BYTES = 0
        self._terminal("streamed", 1.0)
        main.mission_ws_connections["streamed"] = 1

        self.assertEqual(main._cleanup_retained_missions(now=10.0, force=True), 0)
        self.assertIn("streamed", main.active_missions)

        main.mission_ws_connections.clear()
        self.assertEqual(main._cleanup_retained_missions(now=10.0, force=True), 1)
        self.assertNotIn("streamed", main.active_missions)

    def test_cancelled_active_mission_is_evicted_without_waiting_for_retention(self):
        main.active_missions["cancelled"] = object()
        main.mission_route_packets["cancelled"] = b"route"
        main.mission_statuses["cancelled"] = "READY"

        evicted = main._cancel_mission("cancelled")

        self.assertTrue(evicted)
        self.assertNotIn("cancelled", main.active_missions)
        self.assertNotIn("cancelled", main.mission_route_packets)
        self.assertEqual(main.mission_expired_tombstones["cancelled"]["terminal_status"], "CANCELLED")
        self.assertEqual(main.mission_eviction_stats["cancelled"], 1)

    def test_memory_budget_evicts_oldest_terminal_mission_first(self):
        main.MISSION_RETENTION_S = 10_000.0
        main.MISSION_TERMINAL_MEMORY_BUDGET_BYTES = 150
        self._terminal("older", 1.0)
        self._terminal("newer", 2.0)
        main.mission_route_packets["older"] = b"a" * 100
        main.mission_route_packets["newer"] = b"b" * 100

        evicted = main._cleanup_retained_missions(now=3.0, force=True)

        self.assertEqual(evicted, 1)
        self.assertNotIn("older", main.active_missions)
        self.assertIn("newer", main.active_missions)
        self.assertEqual(main.mission_eviction_stats["memory_budget"], 1)


if __name__ == "__main__":
    unittest.main()
