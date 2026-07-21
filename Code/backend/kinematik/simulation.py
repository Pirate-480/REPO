# kinematik/simulation.py
# Ana döngü (Tüm sürülere hayat verir) — main.py'den taşındı.
import asyncio
import shutil
import time

import state


def cleanup_orphaned_missions(now: float | None = None) -> list[str]:
    """Grace süresi dolmuş öksüz mission'ların BÜYÜK kaynaklarını kaldırır
    (bkz. state.py'nin mission yaşam döngüsü notu). simulation_loop her tick
    çağırır — ayrı bir fonksiyon olması test edilebilmesi için (bkz.
    kinematik/tests/test_orphan_cleanup.py). Kaldırılan mission_id listesini
    döndürür.

    mission_statuses/mission_requests/mission_completed_at/mission_arrived_at
    BİLEREK korunur (küçük, üst sınırlı — /debug/missions geçmişi — hepsi artık
    gerçekten state.bounded_set ile sınırlanıyor, sadece mission_requests'in
    kendi MISSION_REQUEST_LOG_MAX kontrolü YOKTU eskiden); active_missions
    (SwarmEngine), mission_route_packets (GPLN baytları) ve
    mission_packet_log (Paket İzleyici tamponu) serbest bırakılır.
    """
    now = time.time() if now is None else now
    removed = []
    for mission_id, orphaned_at in list(state.mission_orphaned_at.items()):
        if now - orphaned_at < state.MISSION_ORPHAN_GRACE_S:
            continue
        if state.mission_ws_clients.get(mission_id, 0) > 0:
            # Yarış durumu güvenliği: damga silinmeden yeni istemci geldiyse
            # (attach damgayı zaten siler ama yine de çifte kontrol) dokunma.
            state.mission_orphaned_at.pop(mission_id, None)
            continue
        state.mission_orphaned_at.pop(mission_id, None)
        state.active_missions.pop(mission_id, None)
        state.mission_route_packets.pop(mission_id, None)
        state.mission_packet_log.pop(mission_id, None)
        # mission_tasks.py'nin missions/{id}/ altinda yazdigi path.csv vb. -
        # eskiden hic silinmiyordu (in-memory temizlik disinda), disk uzerinde
        # kalici olarak birikiyordu. ignore_errors=True: dizin zaten yoksa
        # (ör. planlama basarisiz olup hic olusturulmadiysa) sessizce gecilir.
        shutil.rmtree(state.PROJECT_ROOT / "kinematik" / "missions" / mission_id, ignore_errors=True)
        removed.append(mission_id)
        print(f"[TEMIZLIK] Oksuz mission {mission_id} kaldirildi (istemcisiz {state.MISSION_ORPHAN_GRACE_S:.0f}s).")
    return removed


def _mark_arrived_missions() -> None:
    """ROADMAP.md B-Faz 1: SwarmEngine.is_finished True olan (lider rotanın
    SONUNA ulaşmış, orbit DEĞİL) mission'ları "ARRIVED" durumuna geçirir —
    backend'in mission yaşam döngüsünde TEK otorite olması İÇİN (bkz.
    state.py#mission_arrived_at notu). İdempotent: zaten "ARRIVED" olan bir
    mission'a HER tick tekrar yazmaz (mission_arrived_at'in zaman damgasını
    korur). routes.py#websocket_telemetry, `swarm.is_finished`'i AYRICA
    kendi döngüsünde kontrol edip WS'i TEMİZ kapatır — burası SADECE
    durum/zaman damgası kaydı, soket yönetimiyle İLGİLENMEZ."""
    for mission_id, swarm in list(state.active_missions.items()):
        if mission_id in state.mission_arrived_at:
            continue  # zaten işaretlenmiş
        if swarm.is_finished:
            state.bounded_set(state.mission_statuses, mission_id, "ARRIVED")
            state.bounded_set(state.mission_arrived_at, mission_id, time.time())


async def simulation_loop():
    dt = 0.02  # 50Hz
    while True:
        # Aktif olan tüm sürüler için zamanı akıt. SwarmEngine.update() artık
        # kendi içinde uçak-uçak izole (bkz. o metodun try/except'leri) — bu
        # dıştaki try/except, teorik olarak bambaşka bir mission'ın TAMAMEN
        # beklenmedik bir şekilde patlaması ihtimaline karşı SON bir güvenlik
        # ağı: tek bir mission'ın çökmesi asla bu paylaşılan döngüyü (ve
        # dolayısıyla TÜM diğer mission'ların telemetrisini) durdurmasın.
        for mission_id, swarm in list(state.active_missions.items()):
            try:
                swarm.update(dt)
            except Exception as e:
                print(f"[HATA] Mission {mission_id} güncellemesi başarısız — SADECE bu mission durduruldu: {e}")
        try:
            _mark_arrived_missions()
        except Exception as e:
            print(f"[HATA] Varis tespiti basarisiz (atlandi): {e}")
        try:
            cleanup_orphaned_missions()
        except Exception as e:
            # Temizlik asla ana simülasyonu düşürmesin — bir sonraki tick'te
            # yeniden denenir.
            print(f"[HATA] Oksuz mission temizligi basarisiz (atlandi): {e}")
        await asyncio.sleep(dt)
