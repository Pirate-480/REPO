# alarms/telemetry.py
# Alarm kurallarinin girdi sozlesmesi — hangi telemetri KAYNAGINDAN geldigi
# (gercek İHA donanimi, bu projenin CoordinatedUAVEngine simulasyonu, ileride
# baska bir simulator) onemli degil; rules.py/manager.py SADECE bu sekle
# bakar. Yeni bir kaynagi entegre etmek, bu sekli dolduran kucuk bir adapter
# fonksiyonu yazmaktan ibarettir (bkz. main.py#build_uav_telemetry_snapshot).

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class TelemetrySnapshot:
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
    # En yakın DİĞER uçağa 3B mesafe (metre) — SwarmEngine._update_separation
    # doldurur. Tek uçak/veri yoksa None (SeparationBreachRule bu durumda
    # atlar — "veri yok" ile "mesafe çok yakın" birbirine karıştırılmaz).
    separation_min_m: float | None = None
