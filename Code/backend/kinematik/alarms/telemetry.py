"""Alarm kurallarının girdi sözleşmesi — hangi telemetri KAYNAĞINDAN geldiği
(gerçek İHA donanımı, bu projenin `CoordinatedUAVEngine` simülasyonu, ileride
başka bir simülatör) önemli değil; `rules.py`/`manager.py` SADECE bu şekle
bakar. Yeni bir kaynağı entegre etmek, bu şekli dolduran küçük bir adapter
fonksiyonu yazmaktan ibarettir (bkz. `main.py#SwarmEngine._build_telemetry_snapshot`).
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class TelemetrySnapshot:
    """Bir tick'te tek bir İHA'nın alarm değerlendirmesi için gereken TÜM
    anlık durumu — `AlarmRule.check()`'in tek girdisi."""
    battery_pct: float
    gps_fix: bool
    speed_mps: float
    altitude_m: float
    # motor_rpm: bilinmiyorsa None birakilir — MotorFailureRule bu durumda
    # sadece motor_status alanina bakar (bkz. o kuralin yorumu), None'i
    # asla "0 RPM = ariza" olarak yorumlamaz (sahte alarm uretmemek icin).
    motor_rpm: float | None
    motor_status: str  # "OK" | "FAILED"
    is_flying: bool
    seconds_since_last_update: float
    inside_geofence: bool
    # En yakin diger İHA'ya 3B mesafe (m) — bilinmiyorsa/tek ucaksa None
    # birakilir, SeparationBreachRule bu durumda kosulu ATLAR (motor_rpm'in
    # None sozlesmesiyle ayni "veri yok != veri 0" disiplini).
    separation_min_m: float | None = None
