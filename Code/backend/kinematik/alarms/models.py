# alarms/models.py
# Alarm sisteminin veri modelleri — telemetri kaynagindan (gercek veya
# simulasyon) tamamen bagimsiz. Sadece bir alarmin ne oldugunu tanimlar,
# NASIL uretildigini bilmez (bkz. rules.py/manager.py).

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum


class AlarmSeverity(str, Enum):
    INFO = "INFO"
    WARNING = "WARNING"
    ERROR = "ERROR"
    CRITICAL = "CRITICAL"


class AlarmCode(str, Enum):
    LOW_BATTERY = "LOW_BATTERY"
    CRITICAL_BATTERY = "CRITICAL_BATTERY"
    GPS_LOST = "GPS_LOST"
    CONNECTION_LOST = "CONNECTION_LOST"
    ALTITUDE_LIMIT = "ALTITUDE_LIMIT"
    OVER_SPEED = "OVER_SPEED"
    MOTOR_FAILURE = "MOTOR_FAILURE"
    GEOFENCE_BREACH = "GEOFENCE_BREACH"
    SEPARATION_BREACH = "SEPARATION_BREACH"


@dataclass
class Alarm:
    id: str
    code: AlarmCode
    message: str
    severity: AlarmSeverity
    timestamp: str  # ISO 8601 (UTC)
    active: bool

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "code": self.code.value,
            "message": self.message,
            "severity": self.severity.value,
            "timestamp": self.timestamp,
            "active": self.active,
        }
