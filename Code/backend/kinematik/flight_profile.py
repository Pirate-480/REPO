"""Görevdeki liderin hız ve yatış (roll) açısı geçmişini grafiğe döker (PNG).

main.py, bir görev SONA erdiğinde (lider hedefe ulaşınca ya da WS bağlantısı
kapanınca — hangisi önce olursa, bkz. simulation_loop/websocket_telemetry'nin
export tetikleri) render_flight_profile_async'i AYRI bir daemon thread'de
çağırır — çizim simulation_loop'u/WS akışını BLOKLAMAZ. Ham örnekleme
(SwarmEngine._record_flight_sample) UÇUŞ SIRASINDA olur ama kasıtlı olarak
ÇOK HAFİF (0.5 sim-saniyede bir liste ekleme) — asıl ağır iş (matplotlib)
uçuş bitene kadar hiç çalışmaz.

Çıktı: <repo kökü>/artifacts/flight_profiles/profile_<mission_id>.png
"""
from __future__ import annotations

import threading
from pathlib import Path

import matplotlib
matplotlib.use("Agg")  # sunucu/thread — GUI backend'i yok
import matplotlib.pyplot as plt

OUT_DIR = Path(__file__).resolve().parents[2] / "artifacts" / "flight_profiles"


def render_flight_profile(mission_id: str, samples: list[tuple[float, float, float]]) -> Path:
    """samples: [(gorev_saniyesi, hiz_mps, roll_deg), ...] zaman sirali.
    Senkron cizim — testler ve elle kullanim icin. PNG yolunu dondurur."""
    if not samples:
        raise ValueError("Ucus profili grafigi icin hic ornek yok.")
    ts = [s[0] for s in samples]
    speeds = [s[1] for s in samples]
    rolls = [s[2] for s in samples]

    fig, (ax_speed, ax_roll) = plt.subplots(2, 1, figsize=(11, 7), dpi=110, sharex=True)

    ax_speed.plot(ts, speeds, color="#1e88e5", linewidth=1.5)
    ax_speed.set_ylabel("Hız (m/s)")
    ax_speed.set_title(f"Görev {mission_id} — lider uçuş profili ({len(samples)} örnek)")
    ax_speed.grid(alpha=0.3)

    ax_roll.plot(ts, rolls, color="#e53935", linewidth=1.5)
    ax_roll.axhline(0.0, color="#888888", linewidth=0.8)
    ax_roll.set_ylabel("Yatış açısı — roll (°)")
    ax_roll.set_xlabel("Görev süresi (sn)")
    ax_roll.grid(alpha=0.3)

    fig.tight_layout()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out = OUT_DIR / f"profile_{mission_id}.png"
    fig.savefig(out, bbox_inches="tight")
    plt.close(fig)
    return out


def render_flight_profile_async(mission_id: str, samples: list[tuple[float, float, float]]) -> None:
    """Uçuş SONA erdiğinde ateş-et-unut çizim; hata mission akışını asla etkilemez."""

    def _worker():
        try:
            out = render_flight_profile(mission_id, samples)
            print(f"[UCUS-PROFILI] Gorev {mission_id} hiz/roll grafigi yazildi: {out}")
        except Exception as e:  # best-effort: gorsellestirme hatasi kritik degil
            print(f"[UCUS-PROFILI] Gorev {mission_id} grafigi cizilemedi: {e}")

    threading.Thread(target=_worker, name=f"flight-profile-{mission_id}", daemon=True).start()
