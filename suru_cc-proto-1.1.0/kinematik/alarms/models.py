"""Alarm sisteminin veri modelleri — telemetri kaynağından (gerçek veya
simülasyon) tamamen bağımsız. Sadece bir alarmın NE olduğunu tanımlar,
NASIL üretildiğini bilmez (bkz. `rules.py`/`manager.py`)."""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum


class AlarmSeverity(str, Enum):
    """Alarmın önem derecesi — frontend'in gösterim rengini/önceliğini
    belirlemek için kullanılır."""
    INFO = "INFO"
    WARNING = "WARNING"
    ERROR = "ERROR"
    CRITICAL = "CRITICAL"


class AlarmCode(str, Enum):
    """Dokuz alarm kuralının (bkz. `rules.py#DEFAULT_RULES`) sabit kimlik
    kodları — `Alarm.code` ve `AlarmManager`'ın iç sözlük anahtarı olarak
    kullanılır."""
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
    """Tek bir alarm oluşumu — `AlarmManager` tarafından üretilir/güncellenir,
    `to_dict()` ile `/alarms/{mission_id}` yanıtına serileştirilir."""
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
