"""Somut alarm kuralları — dokuz kural (batarya, GPS, bağlantı, irtifa, hız,
motor, geofence, ayrım mesafesi), her biri `AlarmRule`'dan türeyen KENDİ
küçük, tek-sorumluluklu sınıfında yaşar (SRP). Yeni bir alarm eklemek
`AlarmRule`'dan türeyen yeni bir sınıf yazıp `DEFAULT_RULES`'a eklemekten
ibarettir; ne `AlarmManager` ne de diğer kurallar değişmesi gerekir
(Open/Closed prensibi). Eşik değerleri `config.py`'de merkezidir."""

from __future__ import annotations

from abc import ABC, abstractmethod

from . import config as cfg
from .models import AlarmCode, AlarmSeverity
from .telemetry import TelemetrySnapshot


class AlarmRule(ABC):
    """Tek bir alarm türünün soyut sözleşmesi: `code`/`severity` sabitleri,
    `check()` (koşul şu an geçerli mi) ve `message()` (aktif/güncellenen
    alarmda gösterilecek metin). `AlarmManager` bunları sırayla değerlendirir."""
    code: AlarmCode
    severity: AlarmSeverity

    @abstractmethod
    def check(self, telemetry: TelemetrySnapshot) -> bool:
        """Kosul su an gecerliyse True doner."""

    @abstractmethod
    def message(self, telemetry: TelemetrySnapshot) -> str:
        """Alarm aktiflestiginde/guncellendiginde gosterilecek mesaj."""


class LowBatteryRule(AlarmRule):
    """Batarya `LOW_BATTERY_THRESHOLD_PCT`'in (%20) altına düşünce uyarır."""
    code = AlarmCode.LOW_BATTERY
    severity = AlarmSeverity.WARNING

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return telemetry.battery_pct < cfg.LOW_BATTERY_THRESHOLD_PCT

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"Battery level below {cfg.LOW_BATTERY_THRESHOLD_PCT:.0f}%"


class CriticalBatteryRule(AlarmRule):
    """Batarya `CRITICAL_BATTERY_THRESHOLD_PCT`'in (%10) altına düşünce
    kritik seviyede uyarır (LowBatteryRule ile birlikte, bağımsız olarak
    tetiklenir)."""
    code = AlarmCode.CRITICAL_BATTERY
    severity = AlarmSeverity.CRITICAL

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return telemetry.battery_pct < cfg.CRITICAL_BATTERY_THRESHOLD_PCT

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"Battery level critically low, below {cfg.CRITICAL_BATTERY_THRESHOLD_PCT:.0f}%"


class GpsLostRule(AlarmRule):
    """`telemetry.gps_fix` False iken (GPS arızası enjekte edilmiş) uyarır."""
    code = AlarmCode.GPS_LOST
    severity = AlarmSeverity.ERROR

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return not telemetry.gps_fix

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return "GPS signal lost"


class ConnectionLostRule(AlarmRule):
    """Son başarılı telemetri güncellemesinden bu yana geçen süre
    `CONNECTION_LOST_TIMEOUT_S`'i (3 sn) aşınca uyarır."""
    code = AlarmCode.CONNECTION_LOST
    severity = AlarmSeverity.CRITICAL

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return telemetry.seconds_since_last_update > cfg.CONNECTION_LOST_TIMEOUT_S

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"No telemetry received for over {cfg.CONNECTION_LOST_TIMEOUT_S:.0f} seconds"


class AltitudeLimitRule(AlarmRule):
    """İrtifa `max_altitude_m`'i aşınca uyarır. Eşik mission'a özel
    override edilebilir (bkz. `main.py#SwarmEngine.__init__`'in
    `mission_ceiling_msl` ile bu kuralı DEFAULT_RULES'ta değiştirmesi)."""
    code = AlarmCode.ALTITUDE_LIMIT
    severity = AlarmSeverity.WARNING

    def __init__(self, max_altitude_m: float = cfg.DEFAULT_MAX_ALTITUDE_M):
        self.max_altitude_m = max_altitude_m

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return telemetry.altitude_m > self.max_altitude_m

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"Altitude exceeds the {self.max_altitude_m:.0f}m limit"


class OverSpeedRule(AlarmRule):
    """Hız `max_speed_mps`'i aşınca uyarır (varsayılan eşik, takipçilerin
    formasyon yakalarken kullandığı normal hız payının belirgin üzerinde
    tutulur — bkz. `config.py#DEFAULT_MAX_SPEED_MPS`)."""
    code = AlarmCode.OVER_SPEED
    severity = AlarmSeverity.WARNING

    def __init__(self, max_speed_mps: float = cfg.DEFAULT_MAX_SPEED_MPS):
        self.max_speed_mps = max_speed_mps

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return telemetry.speed_mps > self.max_speed_mps

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"Speed exceeds the {self.max_speed_mps:.0f} m/s limit"


class MotorFailureRule(AlarmRule):
    """Motor arızası (durum `FAILED` VEYA uçuş sırasında rpm==0) tespit
    edilince uyarır."""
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


class SeparationBreachRule(AlarmRule):
    """İki İHA arası en yakın 3B mesafe `min_separation_m`'in altına
    düşünce uyarır (çarpışma riski)."""
    code = AlarmCode.SEPARATION_BREACH
    severity = AlarmSeverity.CRITICAL

    def __init__(self, min_separation_m: float = cfg.SEPARATION_MIN_M):
        self.min_separation_m = min_separation_m

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        # separation_min_m bilinmiyorsa (None — tek ucak / veri yok) kosul
        # ATLANIR; ucus halinde degilken (yerde park) alarm uretilmez.
        if not telemetry.is_flying or telemetry.separation_min_m is None:
            return False
        return telemetry.separation_min_m < self.min_separation_m

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return f"Aircraft separation below {self.min_separation_m:.0f} m"


class GeofenceBreachRule(AlarmRule):
    """Uçak izin verilen alanın (yasak bölge geometrisinin tümleyeni)
    dışına çıkınca uyarır."""
    code = AlarmCode.GEOFENCE_BREACH
    severity = AlarmSeverity.ERROR

    def check(self, telemetry: TelemetrySnapshot) -> bool:
        return not telemetry.inside_geofence

    def message(self, telemetry: TelemetrySnapshot) -> str:
        return "Aircraft has left the permitted operating area"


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
