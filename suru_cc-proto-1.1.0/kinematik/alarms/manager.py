"""`AlarmManager`: TEK bir telemetri kaynağının (örneğin tek bir İHA) alarm
durumunu izler. Kural listesi dışarıdan enjekte edilebilir (Dependency
Inversion) — varsayılan olarak `rules.py#DEFAULT_RULES` kullanılır.

Birçok İHA'lı bir sürüde, HER İHA için AYRI bir `AlarmManager` örneği
kullanılır (bkz. `main.py#SwarmEngine.__init__`'teki `alarm_managers`
listesi) — bu sınıf kasıtlı olarak "hangi uçağa ait olduğunu" bilmez, o bağlam
(aircraft id) `SwarmEngine` gibi entegrasyon katmanının sorumluluğundadır.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Callable, Iterable
import uuid

from .models import Alarm, AlarmCode
from .rules import AlarmRule, DEFAULT_RULES
from .telemetry import TelemetrySnapshot


def _default_now() -> datetime:
    return datetime.now(timezone.utc)


class AlarmManager:
    """Bir telemetri kaynağının (tek bir İHA) alarm durumunu izleyen durum
    makinesi — `evaluate()` her çağrıldığında tüm kuralları kontrol eder,
    aktif/pasif geçişleri yönetir ve güncel aktif alarm listesini döner."""

    def __init__(
        self,
        rules: Iterable[AlarmRule] | None = None,
        now_fn: Callable[[], datetime] = _default_now,
    ):
        self._rules = list(rules) if rules is not None else list(DEFAULT_RULES)
        self._now_fn = now_fn
        self._alarms: dict[AlarmCode, Alarm] = {}

    def evaluate(self, telemetry: TelemetrySnapshot) -> list[Alarm]:
        """Tum kurallari kontrol eder, ic durumu gunceller, aktif alarm
        listesini doner. Kurallar:
          - Ayni alarm (code) aktifken TEKRAR olusturulmaz — sadece mesaji
            tazelenir, id/timestamp SABIT kalir.
          - Kosul ortadan kalkinca alarm otomatik pasif (active=False) olur.
          - Alarm PASİFKEN tekrar tetiklenirse YENİ bir timestamp (ve YENİ
            bir id) alir — onceki olusum ile bu olusum ayri birer kayittir.
        """
        for rule in self._rules:
            triggered = rule.check(telemetry)
            existing = self._alarms.get(rule.code)

            if triggered:
                if existing is None or not existing.active:
                    self._alarms[rule.code] = Alarm(
                        id=uuid.uuid4().hex,
                        code=rule.code,
                        message=rule.message(telemetry),
                        severity=rule.severity,
                        timestamp=self._now_fn().isoformat(),
                        active=True,
                    )
                else:
                    existing.message = rule.message(telemetry)
            elif existing is not None and existing.active:
                existing.active = False

        return self.get_active_alarms()

    def get_active_alarms(self) -> list[Alarm]:
        return [a for a in self._alarms.values() if a.active]

    def get_all_alarms(self) -> list[Alarm]:
        """Aktif VE pasif (gecmis) alarmlarin tamami — debug/rapor amacli."""
        return list(self._alarms.values())
