# alarms/__init__.py
# Paket disina acilan yuzey — telemetri kaynagindan tamamen bagimsiz
# (gercek İHA veya bu projenin CoordinatedUAVEngine simulasyonu farketmez).

from .config import (
    LOW_BATTERY_THRESHOLD_PCT,
    CRITICAL_BATTERY_THRESHOLD_PCT,
    CONNECTION_LOST_TIMEOUT_S,
    DEFAULT_MAX_ALTITUDE_M,
    DEFAULT_MAX_SPEED_MPS,
)
from .manager import AlarmManager
from .models import Alarm, AlarmCode, AlarmSeverity
from .rules import AlarmRule, DEFAULT_RULES
from .telemetry import TelemetrySnapshot

__all__ = [
    "Alarm",
    "AlarmCode",
    "AlarmSeverity",
    "AlarmManager",
    "AlarmRule",
    "DEFAULT_RULES",
    "TelemetrySnapshot",
    "LOW_BATTERY_THRESHOLD_PCT",
    "CRITICAL_BATTERY_THRESHOLD_PCT",
    "CONNECTION_LOST_TIMEOUT_S",
    "DEFAULT_MAX_ALTITUDE_M",
    "DEFAULT_MAX_SPEED_MPS",
]
