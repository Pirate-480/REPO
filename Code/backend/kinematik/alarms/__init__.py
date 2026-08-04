"""Alarm sistemi paketi — dokuz alarm kuralını (batarya, GPS, bağlantı,
irtifa, hız, motor, geofence, ayrım mesafesi) değerlendiren, telemetri
kaynağından tamamen bağımsız bir modül (gerçek İHA ya da bu projenin
`CoordinatedUAVEngine` simülasyonu — fark etmez, bkz. `telemetry.py`).

`main.py#SwarmEngine`, her uçak için ayrı bir `AlarmManager` tutar ve her
tick'te `_build_telemetry_snapshot` ile kendi simülasyon durumunu bu paketin
anladığı `TelemetrySnapshot` şekline çevirip `evaluate()`'i çağırır. Bu dosya
paket dışına açılan tek yüzeydir — dışarıdan sadece burada listelenenler
import edilmelidir.
"""

from .config import (
    LOW_BATTERY_THRESHOLD_PCT,
    CRITICAL_BATTERY_THRESHOLD_PCT,
    CONNECTION_LOST_TIMEOUT_S,
    DEFAULT_MAX_ALTITUDE_M,
    DEFAULT_MAX_SPEED_MPS,
    SEPARATION_MIN_M,
)
from .manager import AlarmManager
from .models import Alarm, AlarmCode, AlarmSeverity
from .rules import AlarmRule, AltitudeLimitRule, DEFAULT_RULES
from .telemetry import TelemetrySnapshot

__all__ = [
    "Alarm",
    "AlarmCode",
    "AlarmSeverity",
    "AlarmManager",
    "AlarmRule",
    "AltitudeLimitRule",
    "DEFAULT_RULES",
    "TelemetrySnapshot",
    "LOW_BATTERY_THRESHOLD_PCT",
    "CRITICAL_BATTERY_THRESHOLD_PCT",
    "CONNECTION_LOST_TIMEOUT_S",
    "DEFAULT_MAX_ALTITUDE_M",
    "DEFAULT_MAX_SPEED_MPS",
    "SEPARATION_MIN_M",
]
