# kinematik/simulation.py
# Ana döngü (Tüm sürülere hayat verir) — main.py'den taşındı.
import asyncio
import math
import time

from console_logging import log_event
import flight_state
import state


def cleanup_orphaned_missions(now: float | None = None) -> list[str]:
    """Grace süresi dolmuş öksüz mission'ların BÜYÜK kaynaklarını kaldırır
    (bkz. state.py'nin mission yaşam döngüsü notu). simulation_loop her tick
    çağırır — ayrı bir fonksiyon olması test edilebilmesi için (bkz.
    kinematik/tests/test_orphan_cleanup.py). Kaldırılan mission_id listesini
    döndürür.

    mission_statuses/mission_requests/mission_completed_at/mission_arrived_at/
    mission_failure_geometry BİLEREK korunur (/debug/missions geçmişi) — üst
    sınırları BURADA değil, routes.py#_record_mission_request'in
    mission_requests'i MISSION_REQUEST_LOG_MAX'a kırptığı yerde, AYNI
    evicted mission_id'yle uygulanır (bkz. o fonksiyonun yorumu); active_missions
    (SwarmEngine), mission_route_packets/mission_followed_route_packets
    (GPLN baytları) ve mission_packet_log (Paket İzleyici tamponu) serbest
    bırakılır.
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
        state.mission_client_aircraft_ids.pop(mission_id, None)
        state.mission_route_packets.pop(mission_id, None)
        state.mission_followed_route_packets.pop(mission_id, None)
        state.mission_packet_log.pop(mission_id, None)
        state.mission_command_log.pop(mission_id, None)
        removed.append(mission_id)
        log_event(
            "INFO",
            "simulation",
            "orphaned_mission.removed",
            "An orphaned mission and its large runtime buffers were removed.",
            mission_id=mission_id,
            disconnected_seconds=round(now - orphaned_at, 3),
            grace_period_seconds=state.MISSION_ORPHAN_GRACE_S,
        )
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
            state.mission_statuses[mission_id] = "ARRIVED"
            state.mission_arrived_at[mission_id] = time.time()


def _advance_command_log() -> None:
    """Timeline swim-lane'in PLANNED->EXECUTING->COMPLETED/FAILED gecislerini
    otomatik yakalar — YENI bir fizik/durum hook'u gerekmez, zaten var olan
    state'i (mission_statuses, mission_arrived_at, SwarmEngine.center_uav.
    status) yeniden okur. reform komutlari zaten senkron/terminal kaydedildigi
    icin (bkz. routes.py#api_reform_remaining) burada SADECE /plan kaynakli
    PLANNED girdiler ilerletilir; zaten COMPLETED/FAILED olanlara dokunulmaz
    (idempotent, _mark_arrived_missions ile AYNI ruhta)."""
    now = time.time()
    for mission_id, log in list(state.mission_command_log.items()):
        status = state.mission_statuses.get(mission_id, "")
        failed = isinstance(status, str) and status.startswith(("FAILED", "REJECTED"))
        arrived_at = state.mission_arrived_at.get(mission_id)
        swarm = state.active_missions.get(mission_id)
        flying = swarm is not None and swarm.center_uav.status == "FLYING"
        for entry in log:
            if entry["status"] in ("COMPLETED", "FAILED"):
                continue
            if failed:
                entry["status"] = "FAILED"
                entry["completed_at"] = now
            elif arrived_at is not None:
                entry["status"] = "COMPLETED"
                entry["completed_at"] = arrived_at
            elif flying and entry["status"] == "PLANNED":
                entry["status"] = "EXECUTING"
                entry["started_at"] = now


def _settle_flight_states() -> None:
    """routes.py'nin optimistik yazdigi "meşgul" fazları (TAKING_OFF,
    Takeoff-sonrasi otomatik CLIMBING, DIVING, TAXIING) fiziğin KENDİ
    tamamlanma sinyaliyle nihai faza taşır — _mark_arrived_missions ile AYNI
    idempotent/tekrar-okuma deseni (YENİ bir fizik hook'u YOK, sadece var
    olan current_idx/total_points/hold_active/dive_active okunur;
    flight_state.settle zaten aynı fazdaysa no-op'tur, bu yüzden burada
    "zaten ayarlı mı" diye ayrıca kontrol etmeye gerek yok).

    leader_settled: lider (center_uav) rotanın bitişinden SONRA hangi nihai
    faza geçti — hold_active (Leave Swarm/Takeoff-loiter) > _post_takeoff_
    climbing (Takeoff'un Climb-then-loiter seçeneği, bkz. physics.py) >
    rota bitti (takeoff_ends_grounded ise GROUNDED, aksi halde AIRBORNE)
    sırasıyla kontrol edilir; hiçbiri değilse hâlâ yolda demektir (None,
    HENÜZ settle edilecek bir şey yok)."""
    for mission_id, swarm in list(state.active_missions.items()):
        roster = state.mission_client_aircraft_ids.get(mission_id, [])
        leader = swarm.center_uav
        leader_route_done = leader.current_idx >= leader.total_points and leader.orbit_loop_start_idx is None
        if leader.hold_active:
            leader_settled = flight_state.LOITERING
        elif getattr(leader, "_post_takeoff_climbing", False):
            leader_settled = flight_state.CLIMBING
        elif leader_route_done:
            # Acil inis (bkz. models.py#takeoff_emergency_landing) — rota
            # bir SEYIR irtifasinda degil YERDE bitmisse ucak GROUNDED'a
            # gecer, normal Takeoff/Climb gibi AIRBORNE'a degil.
            leader_settled = flight_state.GROUNDED if getattr(leader, "takeoff_ends_grounded", False) else flight_state.AIRBORNE
        else:
            leader_settled = None
        for idx, client_id in enumerate(roster):
            tracked = flight_state.current_state(client_id)
            if tracked == flight_state.DIVING:
                uav = swarm.uavs[idx] if idx < len(swarm.uavs) else None
                if uav is not None and not uav.dive_active:
                    flight_state.settle(client_id, flight_state.AIRBORNE)
            elif tracked == flight_state.TAXIING:
                # Taxi'nin kendi runtime hold/climb makinesi YOK — rota
                # bittiğinde tek anlamlı sonuç TAXIED (taksiyi TAMAMLADI, son
                # waypoint'te duruyor, kalkışa hazır — bkz. flight_state.py'
                # nin TAXIED yorumu), GROUNDED DEĞİL: GROUNDED "hiç taksi
                # yapmadı" anlamına gelir ve TAKEOFF bunu artık KABUL ETMEZ
                # (kullanıcı talebi — "takeoff must only be accepted if taxi
                # completed"). leader_settled'ın AIRBORNE varsayılanı BURADA
                # da yanlış olur, o yüzden bu dal ayrı kalır.
                if leader_route_done:
                    flight_state.settle(client_id, flight_state.TAXIED)
            # LANDING added here too: a Landing mission ALWAYS carries
            # takeoff_ends_grounded=True (see mission_tasks.py — same field,
            # reused rather than renamed; it means "this mission's route
            # ends in a GROUNDED settle" regardless of which command_type
            # set it), so leader_settled resolves to GROUNDED once the route
            # completes — this branch is what actually applies that to
            # every LANDING-tracked aircraft in the roster.
            elif tracked in (flight_state.TAKING_OFF, flight_state.CLIMBING, flight_state.LANDING) and leader_settled is not None:
                flight_state.settle(client_id, leader_settled)


SIM_TICK_S = state.CONFIG.simulation.tick_seconds          # döngü uyanma periyodu (50 Hz)
SIM_MAX_SUBSTEP_S = state.CONFIG.simulation.max_substep_seconds   # kontrolcü kararlılığı için tek entegrasyon adımı üst sınırı


async def simulation_loop():
    # Sabit asyncio.sleep(dt) gerçek zamanla DRIFT eder (uyku + iş süresi >
    # dt). Artık her uyanışta GERÇEKTEN geçen duvar-saati süresi ölçülür ve
    # sim saat çarpanıyla (state.sim_clock["scale"]) sim-zamanına çevrilir;
    # 1x'te sim duvar saatini birebir izler (dt=0.02 ile ÖNCEKİ davranışla
    # AYNI). Büyük dt'ler (yük/hızlandırma) kontrolcü kararlılığı için
    # SIM_MAX_SUBSTEP_S'lik alt adımlara bölünerek entegre edilir — 20x hızda
    # bile fizik 50 ms'lik adımlarla çözülür (bkz. routes.py#/sim/time).
    last = time.perf_counter()
    failed_missions: set[str] = set()
    while True:
        await asyncio.sleep(SIM_TICK_S)
        now = time.perf_counter()
        # GC/duraksama/uyandırma gecikmesi tek adımda dev bir zaman sıçraması
        # yaratmasın — 0.25 sn üstü gerçek boşluklar kırpılır.
        elapsed = min(now - last, 0.25)
        last = now
        if state.sim_clock["paused"]:
            try:
                cleanup_orphaned_missions()
            except Exception as error:
                log_event(
                    "ERROR",
                    "simulation",
                    "orphan_cleanup.failed",
                    "Orphaned mission cleanup failed while the simulation was paused; this cycle was skipped.",
                    simulation_paused=True,
                    error=error,
                )
        failed_missions.intersection_update(state.active_missions)
        if state.sim_clock["paused"] or elapsed <= 0.0:
            # Duraklatma "telemetri kesintisi" DEĞİLDİR — last_ok_update_ts
            # tazelenmezse ConnectionLostRule 3 sn'lik pause'u bağlantı kaybı
            # sanıp devam edişte sahte CONNECTION_LOST alarmı üretir.
            if state.sim_clock["paused"]:
                now_mono = time.monotonic()
                for swarm in list(state.active_missions.values()):
                    swarm.center_uav.last_ok_update_ts = now_mono
                    for uav in swarm.uavs:
                        uav.last_ok_update_ts = now_mono
            continue
        dt_sim = elapsed * state.sim_clock["scale"]
        # Authoritative sim clock (see state.py's own sim_clock comment) —
        # advances by the EXACT same dt_sim physics uses this tick, so it can
        # never drift from what the simulation itself actually integrated.
        # Only reached when not paused (see the early `continue` above),
        # which is exactly "frozen while paused".
        state.sim_clock["time"] += dt_sim
        steps = max(1, math.ceil(dt_sim / SIM_MAX_SUBSTEP_S))
        h = dt_sim / steps
        # Aktif olan tüm sürüler için zamanı akıt. SwarmEngine.update() artık
        # kendi içinde uçak-uçak izole (bkz. o metodun try/except'leri) — bu
        # dıştaki try/except, teorik olarak bambaşka bir mission'ın TAMAMEN
        # beklenmedik bir şekilde patlaması ihtimaline karşı SON bir güvenlik
        # ağı: tek bir mission'ın çökmesi asla bu paylaşılan döngüyü (ve
        # dolayısıyla TÜM diğer mission'ların telemetrisini) durdurmasın.
        for mission_id, swarm in list(state.active_missions.items()):
            if mission_id in failed_missions:
                continue
            try:
                for _ in range(steps):
                    swarm.update(h)
            except Exception as error:
                failed_missions.add(mission_id)
                state.mission_statuses[mission_id] = f"FAILED: simulation update: {error}"
                state.mission_orphaned_at.setdefault(mission_id, time.time())
                log_event(
                    "ERROR",
                    "simulation",
                    "mission_update.failed",
                    "Mission simulation update failed; only this mission was stopped.",
                    mission_id=mission_id,
                    simulation_dt_seconds=h,
                    error=error,
                )
        try:
            _mark_arrived_missions()
        except Exception as error:
            log_event(
                "ERROR",
                "simulation",
                "arrival_detection.failed",
                "Mission arrival detection failed; this cycle was skipped.",
                error=error,
            )
        try:
            _advance_command_log()
        except Exception as error:
            log_event(
                "ERROR",
                "simulation",
                "command_history_update.failed",
                "Command-history progression failed; this cycle was skipped.",
                error=error,
            )
        try:
            _settle_flight_states()
        except Exception as error:
            log_event(
                "ERROR",
                "simulation",
                "flight_state_settlement.failed",
                "Flight-state settlement failed; this cycle was skipped.",
                error=error,
            )
        try:
            cleanup_orphaned_missions()
        except Exception as error:
            # Temizlik asla ana simülasyonu düşürmesin — bir sonraki tick'te
            # yeniden denenir.
            log_event(
                "ERROR",
                "simulation",
                "orphan_cleanup.failed",
                "Orphaned mission cleanup failed; this cycle was skipped.",
                simulation_paused=False,
                error=error,
            )
