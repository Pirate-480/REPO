# alarms/rules.py
# Her alarm turu KENDI kucuk, tek-sorumluluklu sinifinda yasar (SRP) — yeni bir
# alarm eklemek AlarmRule'dan tureyen yeni bir sinif yazip DEFAULT_RULES'a
# eklemekten ibarettir; ne AlarmManager ne de diger kurallar degismesi
# gerekir (Open/Closed prensibi).

from __future__ import annotations

from abc import ABC, abstractmethod

from . import config as cfg
from .models import AlarmCode, AlarmSeverity
from .telemetry import TelemetrySnapshot


class AlarmRule(ABC):
    code: AlarmCode
    severity: AlarmSeverity

    @abstractmethod
    def check(self, telemetry: TelemetrySnapshot) -> bool:
        """Kosul su an gecerliyse True doner."""

    @abstractmethod
    def message(self, telemetry: TelemetrySnapshot) -> str:
        """Alarm aktiflestiginde/guncellendiginde gosterilecek mesaj."""


class LowBatteryRule(AlarmRule):
    code = AlarmCode.LOW_BATTERY
    severity = AlarmSeverity.WARNING

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return telemetry.battery_pct < cfg.LOW_BATTERY_THRESHOLD_PCT

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"Battery level below {cfg.LOW_BATTERY_THRESHOLD_PCT:.0f}%"


class CriticalBatteryRule(AlarmRule):
    code = AlarmCode.CRITICAL_BATTERY
    severity = AlarmSeverity.CRITICAL

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return telemetry.battery_pct < cfg.CRITICAL_BATTERY_THRESHOLD_PCT

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"Battery level critically low, below {cfg.CRITICAL_BATTERY_THRESHOLD_PCT:.0f}%"


class GpsLostRule(AlarmRule):
    code = AlarmCode.GPS_LOST
    severity = AlarmSeverity.ERROR

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return not telemetry.gps_fix

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return "GPS signal lost"


class ConnectionLostRule(AlarmRule):
    code = AlarmCode.CONNECTION_LOST
    severity = AlarmSeverity.CRITICAL

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return telemetry.seconds_since_last_update > cfg.CONNECTION_LOST_TIMEOUT_S

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"No telemetry received for over {cfg.CONNECTION_LOST_TIMEOUT_S:.0f} seconds"


class AltitudeLimitRule(AlarmRule):
    code = AlarmCode.ALTITUDE_LIMIT
    severity = AlarmSeverity.WARNING

    def __init__(self, max_altitude_m: float = cfg.DEFAULT_MAX_ALTITUDE_M):
        self.max_altitude_m = max_altitude_m

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return telemetry.altitude_m > self.max_altitude_m

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"Altitude exceeds the {self.max_altitude_m:.0f}m limit"


class OverSpeedRule(AlarmRule):
    code = AlarmCode.OVER_SPEED
    severity = AlarmSeverity.WARNING

    def __init__(self, max_speed_mps: float = cfg.DEFAULT_MAX_SPEED_MPS):
        self.max_speed_mps = max_speed_mps

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return telemetry.speed_mps > self.max_speed_mps

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"Speed exceeds the {self.max_speed_mps:.0f} m/s limit"


class MotorFailureRule(AlarmRule):
    code = AlarmCode.MOTOR_FAILURE
    severity = AlarmSeverity.CRITICAL

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        if telemetry.motor_status == "FAILED":
            return True
        # motor_rpm bilinmiyorsa (None) bu ikinci kosul ATLANIR — "veri yok"
        # ile "veri 0" birbirine karistirilmaz (sahte alarm uretmemek icin).
        if telemetry.is_flying and telemetry.motor_rpm is not None and telemetry.motor_rpm == 0:
            return True
        return False

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return "Motor failure detected"


class GeofenceBreachRule(AlarmRule):
    code = AlarmCode.GEOFENCE_BREACH
    severity = AlarmSeverity.ERROR

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return not telemetry.inside_geofence

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return "Aircraft has left the permitted operating area"


class SeparationBreachRule(AlarmRule):
    code = AlarmCode.SEPARATION_BREACH
    severity = AlarmSeverity.CRITICAL

    def __init__(self, min_separation_m: float = cfg.SEPARATION_MIN_M):
        self.min_separation_m = min_separation_m

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        # separation_min_m None ise ("veri yok" — tek ucak, ya da henuz
        # ucmuyor) kural atlar; sadece is_flying'de anlamli bir sinyaldir.
        return (
            telemetry.is_flying
            and telemetry.separation_min_m is not None
            and telemetry.separation_min_m < self.min_separation_m
        )

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"Aircraft within {self.min_separation_m:.0f}m of another aircraft"


# Yeni bir alarm eklerken: yeni AlarmRule alt sinifini yaz, asagidaki listeye
# ekle — AlarmManager'in veya diger kurallarin degismesi GEREKMEZ.
DEFAULT_RULES: list[AlarmRule] = [
    LowBatteryRule(),
    CriticalBatteryRule(),
    GpsLostRule(),
    ConnectionLostRule(),
    AltitudeLimitRule(),
    OverSpeedRule(),
    MotorFailureRule(),
    GeofenceBreachRule(),
    SeparationBreachRule(),
]
