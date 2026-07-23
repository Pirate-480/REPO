# alarms/test_alarms.py
# stdlib unittest (harici bagimlilik gerektirmez) — `python -m unittest
# alarms.test_alarms` ile (kinematik/ dizininden) calistirilir.

import unittest
from datetime import datetime, timezone

from alarms import AlarmCode, AlarmManager, AlarmSeverity, TelemetrySnapshot
from alarms.config import (
    CRITICAL_BATTERY_THRESHOLD_PCT,
    LOW_BATTERY_THRESHOLD_PCT,
)


def make_snapshot(**overrides) -> TelemetrySnapshot:
    defaults = dict(
        battery_pct=100.0,
        gps_fix=True,
        speed_mps=10.0,
        altitude_m=100.0,
        motor_rpm=5000.0,
        motor_status="OK",
        is_flying=True,
        seconds_since_last_update=0.0,
        inside_geofence=True,
    )
    defaults.update(overrides)
    return TelemetrySnapshot(**defaults)


class FakeClock:
    def __init__(self, start: datetime):
        self.now = start

    def __call__(self) -> datetime:
        return self.now

    def advance(self, seconds: float):
        self.now = self.now.fromtimestamp(self.now.timestamp() + seconds, tz=timezone.utc)


class AlarmManagerTests(unittest.TestCase):
    def setUp(self):
        self.clock = FakeClock(datetime(2026, 1, 1, tzinfo=timezone.utc))
        self.manager = AlarmManager(now_fn=self.clock)

    def test_nominal_telemetry_produces_no_alarms(self):
        active = self.manager.evaluate(make_snapshot())
        self.assertEqual(active, [])

    def test_low_battery_fires_warning(self):
        active = self.manager.evaluate(make_snapshot(battery_pct=LOW_BATTERY_THRESHOLD_PCT - 1))
        codes = {a.code for a in active}
        self.assertIn(AlarmCode.LOW_BATTERY, codes)
        alarm = next(a for a in active if a.code == AlarmCode.LOW_BATTERY)
        self.assertEqual(alarm.severity, AlarmSeverity.WARNING)
        self.assertTrue(alarm.active)

    def test_critical_battery_also_fires_low_battery(self):
        # < %10 hem LOW_BATTERY hem CRITICAL_BATTERY esigini asar — ikisi de
        # BAGIMSIZ alarmlar, ayni anda aktif olabilirler.
        active = self.manager.evaluate(make_snapshot(battery_pct=CRITICAL_BATTERY_THRESHOLD_PCT - 1))
        codes = {a.code for a in active}
        self.assertIn(AlarmCode.LOW_BATTERY, codes)
        self.assertIn(AlarmCode.CRITICAL_BATTERY, codes)

    def test_same_alarm_not_duplicated_while_active(self):
        first = self.manager.evaluate(make_snapshot(gps_fix=False))
        second = self.manager.evaluate(make_snapshot(gps_fix=False))
        self.assertEqual(len(first), 1)
        self.assertEqual(len(second), 1)
        self.assertEqual(first[0].id, second[0].id)
        self.assertEqual(first[0].timestamp, second[0].timestamp)

    def test_alarm_becomes_inactive_when_condition_clears(self):
        self.manager.evaluate(make_snapshot(gps_fix=False))
        active = self.manager.evaluate(make_snapshot(gps_fix=True))
        self.assertEqual(active, [])
        all_alarms = self.manager.get_all_alarms()
        gps_alarm = next(a for a in all_alarms if a.code == AlarmCode.GPS_LOST)
        self.assertFalse(gps_alarm.active)

    def test_alarm_gets_new_timestamp_and_id_on_reoccurrence(self):
        first_active = self.manager.evaluate(make_snapshot(gps_fix=False))
        first_id = first_active[0].id
        first_ts = first_active[0].timestamp

        self.manager.evaluate(make_snapshot(gps_fix=True))  # clears

        self.clock.advance(5.0)
        second_active = self.manager.evaluate(make_snapshot(gps_fix=False))
        self.assertNotEqual(second_active[0].id, first_id)
        self.assertNotEqual(second_active[0].timestamp, first_ts)

    def test_connection_lost_uses_configured_timeout(self):
        active = self.manager.evaluate(make_snapshot(seconds_since_last_update=10.0))
        codes = {a.code for a in active}
        self.assertIn(AlarmCode.CONNECTION_LOST, codes)

    def test_motor_failure_from_status(self):
        active = self.manager.evaluate(make_snapshot(motor_status="FAILED"))
        codes = {a.code for a in active}
        self.assertIn(AlarmCode.MOTOR_FAILURE, codes)

    def test_motor_failure_from_zero_rpm_while_flying(self):
        active = self.manager.evaluate(make_snapshot(motor_rpm=0.0, is_flying=True))
        codes = {a.code for a in active}
        self.assertIn(AlarmCode.MOTOR_FAILURE, codes)

    def test_motor_failure_not_raised_when_rpm_unknown(self):
        # motor_rpm=None ("veri yok") sahte bir MOTOR_FAILURE uretmemeli.
        active = self.manager.evaluate(make_snapshot(motor_rpm=None, motor_status="OK"))
        codes = {a.code for a in active}
        self.assertNotIn(AlarmCode.MOTOR_FAILURE, codes)

    def test_zero_rpm_ignored_when_not_flying(self):
        active = self.manager.evaluate(make_snapshot(motor_rpm=0.0, is_flying=False, motor_status="OK"))
        codes = {a.code for a in active}
        self.assertNotIn(AlarmCode.MOTOR_FAILURE, codes)

    def test_altitude_limit(self):
        active = self.manager.evaluate(make_snapshot(altitude_m=5000.0))
        codes = {a.code for a in active}
        self.assertIn(AlarmCode.ALTITUDE_LIMIT, codes)

    def test_over_speed(self):
        active = self.manager.evaluate(make_snapshot(speed_mps=100.0))
        codes = {a.code for a in active}
        self.assertIn(AlarmCode.OVER_SPEED, codes)

    def test_geofence_breach(self):
        active = self.manager.evaluate(make_snapshot(inside_geofence=False))
        codes = {a.code for a in active}
        self.assertIn(AlarmCode.GEOFENCE_BREACH, codes)

    def test_separation_breach(self):
        active = self.manager.evaluate(make_snapshot(separation_min_m=3.0))
        codes = {a.code for a in active}
        self.assertIn(AlarmCode.SEPARATION_BREACH, codes)

    def test_separation_breach_not_raised_when_unknown(self):
        # separation_min_m=None (default in make_snapshot) means "no data" —
        # must never be treated as "zero distance = breach".
        active = self.manager.evaluate(make_snapshot())
        codes = {a.code for a in active}
        self.assertNotIn(AlarmCode.SEPARATION_BREACH, codes)

    def test_separation_breach_not_raised_when_not_flying(self):
        # Parked aircraft sitting close together (e.g. on the ground before
        # takeoff) must not trip this — it's a mid-air proximity alarm.
        active = self.manager.evaluate(make_snapshot(is_flying=False, separation_min_m=1.0))
        codes = {a.code for a in active}
        self.assertNotIn(AlarmCode.SEPARATION_BREACH, codes)

    def test_separation_ok_above_threshold(self):
        active = self.manager.evaluate(make_snapshot(separation_min_m=50.0))
        codes = {a.code for a in active}
        self.assertNotIn(AlarmCode.SEPARATION_BREACH, codes)

    def test_alarm_serializes_to_expected_dict_shape(self):
        active = self.manager.evaluate(make_snapshot(gps_fix=False))
        payload = active[0].to_dict()
        self.assertEqual(
            set(payload.keys()),
            {"id", "code", "message", "severity", "timestamp", "active"},
        )
        self.assertEqual(payload["code"], "GPS_LOST")
        self.assertEqual(payload["severity"], "ERROR")
        self.assertIs(payload["active"], True)


if __name__ == "__main__":
    unittest.main()
