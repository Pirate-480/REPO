# kinematik/mission_tasks.py
# Orkestrasyon: asenkron görev planlayıcı (Faz C ve D) — main.py'den taşındı.
#
# Aktif/tek yol planlayıcı artık uav paketi (bkz. uav_bridge.py) — eski
# route_core tabanlı planlayıcı (route_adapter.py/route_core_bridge.py)
# eski_yol/ altında arşivlendi, artık BURADAN import EDİLMİYOR (bkz.
# CHANGELOG.md "uav motoru entegrasyonu" girdisi).
import gzip  # noqa: F401 — bkz. main.py'nin PYTHONPATH yorumu: bu satirin,
# CPU-yogun plan_mission_task calisirken ProcessPoolExecutor'in taze spawn
# ettigi worker surecte, `import uav_bridge`'DEN ONCE gelmesi sarttir —
# aksi halde gzip'in ilk (ve tek) import'u pandas uzerinden daha SONRA,
# uav_adapter.py PROJECT_ROOT'u sys.path'e ekledikten SONRA tetiklenir ve
# Code/backend/compression/ klasoru Python 3.14'un stdlib `compression`
# paketinin onune gecip worker'i cokertir.
import asyncio
import atexit
import functools
import threading
import time

from pyproj import Transformer

from console_logging import log_event
import flight_state
import uav_bridge
import uav_adapter
import state
from formation import formation_envelope
from mavlink_codec import encode_route_packet, make_display_route_rows
from models import MissionPayload
from physics import TAXI_MAX_SPEED_MPS, CoordinatedUAVEngine, SwarmEngine
from uav_adapter import UAVError
from validation import validate_mission_payload

atexit.register(uav_adapter.close_service)

_prefetch_futures = set()
_prefetch_futures_lock = threading.Lock()
_followed_route_futures = set()
_followed_route_futures_lock = threading.Lock()
_worker_prefetch_lock = threading.Lock()


# NOT (denendi, geri alindi): worker'lar icin bir initializer olarak
# uav_adapter.warm_region()'i cagirmayi denedik (Numba JIT + varsayilan
# bolge koridor onbellegini worker BASLARKEN isit, gercek bir /plan
# istegine degil). Olculdu: worker basina ~4GB RAM'e mal oluyordu (2
# worker ~7.8GB — bu makinenin 15.7GB'inin yarisi) ISITILAN TAM O
# VARSAYILAN BOLGE ICINDEKI bir gorev icin bile HICBIR olculebilir hiz
# kazanci OLMADAN — sicak/soguk koridor onbellegi ayni rotada 2.26s'e
# karsi 2.33s cikti (gurultu payi icinde). Demek ki bu sistemde asil
# maliyet CPU-bound arama/dogrulama, sogutulmus disk/DEM I/O degil — bu
# yuzden koridor on-yukleme bu kod tabaninda pahali bir yatirim ama
# faydasiz. Worker'lar artik CIPLAK baslar (initializer yok), tipki
# bugunku (havuz-oncesi) tek-surecli tasarimin ilk gorevi ele alis
# sekli gibi — ISITMA MALIYETI YOK, GERCEK HIZ KAYBI DA YOK.


def _worker_noop() -> None:
    """Havuzu startup'ta 'prime' etmek için — main.py, PLANNING_POOL_WORKERS
    kadar bunu es zamanlı submit edip hepsinin bitmesini bekleyerek TÜM
    worker süreçlerinin (ve _worker_init ısıtmalarının) ilk gerçek /plan
    isteğinden ÖNCE ayakta olmasını garanti eder."""
    return None


def _prefetch_point_worker(lat: float, lon: float) -> None:
    uav_adapter.prefetch_point(lat, lon, _worker_prefetch_lock)


def _prefetch_zones_worker(features: list[dict]) -> None:
    uav_adapter.prefetch_restricted_areas(features, _worker_prefetch_lock)


def _prefetch_route_worker(points: list[tuple[float, float]]) -> None:
    uav_adapter.prefetch_route(points, _worker_prefetch_lock)


def _discard_future(future, futures: set, lock: threading.Lock) -> None:
    with lock:
        futures.discard(future)


def _submit_prefetch(worker, arguments: tuple) -> bool:
    pool = state.planning_process_pool
    if pool is None:
        return False
    with _prefetch_futures_lock:
        if len(_prefetch_futures) >= state.PLANNING_PREFETCH_MAX_PENDING:
            return False
        future = pool.submit(worker, *arguments)
        _prefetch_futures.add(future)
    future.add_done_callback(
        lambda completed: _discard_future(completed, _prefetch_futures, _prefetch_futures_lock)
    )
    return True


def submit_point_prefetch(lat: float, lon: float) -> bool:
    return _submit_prefetch(_prefetch_point_worker, (lat, lon))


def submit_zone_prefetch(features: list[dict]) -> bool:
    return _submit_prefetch(_prefetch_zones_worker, (features,))


def submit_route_prefetch(points: list[tuple[float, float]]) -> bool:
    return _submit_prefetch(_prefetch_route_worker, (points,))


def submit_followed_route_preview(preview_request: tuple) -> bool:
    pool = state.followed_route_pool
    if pool is None:
        return False
    with _followed_route_futures_lock:
        if len(_followed_route_futures) >= state.FOLLOWED_ROUTE_MAX_PENDING:
            return False
        future = pool.submit(_build_followed_route_packet_async, *preview_request)
        _followed_route_futures.add(future)
    future.add_done_callback(
        lambda completed: _discard_future(completed, _followed_route_futures, _followed_route_futures_lock)
    )
    return True


def cancel_background_futures() -> None:
    with _prefetch_futures_lock:
        for future in _prefetch_futures:
            future.cancel()
        _prefetch_futures.clear()
    with _followed_route_futures_lock:
        for future in _followed_route_futures:
            future.cancel()
        _followed_route_futures.clear()


def background_queue_stats() -> dict:
    with _prefetch_futures_lock:
        prefetch_pending = len(_prefetch_futures)
    with _followed_route_futures_lock:
        followed_route_pending = len(_followed_route_futures)
    return {
        "prefetch_pending": prefetch_pending,
        "prefetch_limit": state.PLANNING_PREFETCH_MAX_PENDING,
        "followed_route_pending": followed_route_pending,
        "followed_route_limit": state.FOLLOWED_ROUTE_MAX_PENDING,
    }


def _build_followed_route_packet_async(mission_id: str, csv_path: str, crs,
                                        orbit_loop_start_idx: int | None,
                                        initial_yaw: float, initial_speed_mps: float) -> None:
    """Ates-et-unut: A*'nin duz-cizgi/yay smoothed rotasindan FARKLI olarak,
    gercek takipci fizigiyle (ivme/donus-yaricapi kisitlari) ucagin GERCEKTE
    nasil ucacagini onceden gosteren bir "takip izi" uretir — kendi ATILABILIR
    CoordinatedUAVEngine kopyasi uzerinde calisir, canli mission'a DOKUNMAZ
    (bkz. physics.py#predicted_followed_route_rows). Hata mission akisini
    ASLA etkilemez, sadece /plan/followed-path-bytes bos kalir."""
    try:
        preview_uav = CoordinatedUAVEngine(csv_path, orbit_loop_start_idx=orbit_loop_start_idx)
        preview_uav.yaw = initial_yaw
        preview_uav.speed = initial_speed_mps
        transformer = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
        followed_rows = preview_uav.predicted_followed_route_rows(transformer)
        if followed_rows:
            display_rows, _ = make_display_route_rows(followed_rows)
            state.mission_followed_route_packets[mission_id] = encode_route_packet(display_rows)
    except Exception as error:  # best-effort onizleme: hata mission akisini etkilemez
        log_event(
            "WARNING",
            "mission",
            "followed_route_preview.failed",
            "The followed-route preview could not be generated; mission execution continues.",
            mission_id=mission_id,
            error=error,
        )


async def plan_mission_task(mission_id: str, payload: MissionPayload):
    """NOT (eski davranış): bu fonksiyon eskiden state.planning_lock ALTINDA,
    tamamen senkron çalışırdı — CPU-yoğun uav_bridge.plan() çağrısı ANA
    sürecin tek threading.Lock'unda kilitliydi, yani sistemdeki HER mission
    dispatch'i, ne kadar bağımsız/uzak bölgede olurlarsa olsunlar, TEK TEK
    sıraya giriyordu (5 eşzamanlı mission ≈ 5×tek-mission-süresi, çekirdek
    sayısından bağımsız). Şimdi sadece ucuz/hızlı defter tutma (mkdir,
    formation_envelope, state.* yazmaları) ana süreçte asyncio event loop'ta
    kalıyor; asıl ağır graf/A* araması state.planning_process_pool'daki bir
    worker SÜRECİNDE çalışıyor — worker'lar birbirinden İZOLE bellek
    uzayına sahip olduğundan (spawn) eski kilidin önlediği yarış durumu artık
    süreçler arası hiç oluşmuyor, sadece gerçekten paralel çalışabilir."""
    try:
        validate_mission_payload(payload)
        state.mission_statuses[mission_id] = "BUILDING_ENVIRONMENT"

        # Göreve özel dosya yolları — hepsi missions/{id}/ altında toplanır.
        mission_dir = state.PROJECT_ROOT / "kinematik" / "missions" / mission_id
        mission_dir.mkdir(parents=True, exist_ok=True)
        csv_path = str(mission_dir / "path.csv")

        # envelope, formation.py'deki TÜM slot ofsetlerini (sadece
        # bounding radius değil) taşır — uav_adapter artık her slotu
        # (yalnız merkez rotayı değil) arazi/zone'a karşı ayrıca
        # doğruluyor (bkz. uav_adapter.py#_validate_formation_sweep),
        # bu da geniş formasyonların dar dönüşte dış kanadın araziye/
        # zone'a girmesini merkez-rota-güvenli göründüğü halde
        # yakalıyor. z bileşeni hep 0.0 — yatay güvenlik tamponu
        # (zone inflate) DİKEY clearance_margin'e değil buraya eklenir.
        envelope = formation_envelope(
            payload.formation, payload.N, state.CONFIG.validation_limits.formation_default_slot_spacing_m,
        )

        state.mission_statuses[mission_id] = "PLANNING_GLOBAL_PATH"
        # initial_heading_deg/initial_speed_mps/hold_altitude_msl SADECE
        # canli yeniden yonlendirmede (frontend zaten ucan bir aracin
        # rotasini degistiriyorsa) doldurulur — bkz. models.py'nin bu
        # alanlardaki yorumu. uav_bridge.plan **extra ile None olanlari
        # otomatik eler, bu yuzden burada kosulsuz gecirilebilir.
        # run_in_executor: uav_bridge.plan (dolayısıyla en pahalı iş —
        # koridor/graf inşası + A* araması) burada ayrı bir SÜREÇTE çalışır;
        # ana event loop bu süre boyunca diğer mission'ların planlamasını,
        # WS telemetrisini ve HTTP isteklerini işlemeye devam eder (eskiden
        # planning_lock tüm bunları TEK mission bitene kadar durdururdu).
        loop = asyncio.get_running_loop()
        meta, route_packet = await loop.run_in_executor(
            state.planning_process_pool,
            functools.partial(
                uav_bridge.plan, mission_id, payload, csv_path, envelope,
                initial_heading_deg=payload.initial_heading_deg,
                initial_speed_mps=payload.initial_speed_mps,
                hold_altitude_msl=payload.hold_altitude_msl,
                checkpoint_mode=payload.checkpoint_mode,
                checkpoint_capture_radius_m=payload.checkpoint_capture_radius_m,
                center_formation_on_route=payload.center_formation_on_route,
            ),
        )
        state.mission_route_packets[mission_id] = route_packet
        state.mission_route_cache_stats[mission_id] = meta.get("route_cache_stats")
        state.mission_corridor_widening[mission_id] = meta.get("corridor_widening")
        state.active_missions[mission_id] = SwarmEngine(
            csv_path,
            N=payload.N,
            formation_name=payload.formation,
            d=state.CONFIG.validation_limits.formation_default_slot_spacing_m,
            crs=meta["dst_crs"],
            orbit_loop_start_idx=meta.get("orbit_loop_start_idx"),
            restricted_geometry=meta.get("restricted_geometry"),
            initial_heading_deg=payload.initial_heading_deg,
            initial_speed_mps=payload.initial_speed_mps,
            center_formation_on_route=payload.center_formation_on_route,
            takeoff_line_switch_m=meta.get("takeoff_line_switch_m"),
            terminal_line_switch_m=meta.get("terminal_line_switch_m"),
            max_altitude_m=payload.mission_ceiling_msl,
            # Taxi (bkz. physics.py#TAXI_MAX_SPEED_MPS/SwarmEngine.__init__'in
            # ground_speed_cap_mps yorumu) — SADECE command_type=="TAXI"
            # icin filonun ucus hizi/donus siniri yer-tasima degerlerine
            # cekilir; diger her komut icin None (davranis degismez).
            ground_speed_cap_mps=TAXI_MAX_SPEED_MPS if payload.command_type == "TAXI" else None,
            # Takeoff-sonrasi davranis (bkz. physics.py#TAKEOFF_LOITER_HOLD_
            # RADIUS_M'in dosya basi yorumu) — SADECE command_type=="TAKEOFF"
            # icin doldurulur; diger her komut icin None (davranis degismez,
            # rota tamamlaninca eskisi gibi durur).
            post_takeoff_behavior=payload.post_takeoff_behavior if payload.command_type == "TAKEOFF" else None,
            post_takeoff_cruise_altitude_m=(
                payload.post_takeoff_cruise_altitude_m if payload.command_type == "TAKEOFF" else None
            ),
            # Acil inis (bkz. models.py#takeoff_emergency_landing) VEYA
            # command_type=="LANDING" (bkz. models.py#landing_waypoint_stages)
            # — ikisi de "bu mission'in rotasi YERDE biter" demektir, ayni
            # physics.py alani (SwarmEngine.takeoff_ends_grounded) ikisi
            # tarafindan da paylasilir (yeniden adlandirilmadi — TAKEOFF'un
            # zaten var olan davranisini bozma riski, saf isim kozmetigi
            # icin degmez). Diger her komut icin False (davranis degismez).
            takeoff_ends_grounded=(
                bool(payload.takeoff_emergency_landing) if payload.command_type == "TAKEOFF"
                else True if payload.command_type == "LANDING"
                else False
            ),
            # Formasyon-asama irtifa kapisi (bkz. models.py#
            # formation_transition_altitude_m) — SADECE command_type==
            # "TAKEOFF" icin doldurulur. Taksi ise HICBIR ZAMAN tirmanmadigi
            # icin (bkz. physics.py#SwarmEngine.taxi_locked_to_line_formation
            # yorumu) TUM gorev boyunca LINE formasyonunda kilitlenir — bu bir
            # payload alani DEGIL, command_type=="TAXI" oldugunda dogrudan
            # dogru davranistir.
            formation_transition_altitude_m=(
                payload.formation_transition_altitude_m if payload.command_type == "TAKEOFF" else None
            ),
            taxi_locked_to_line_formation=payload.command_type == "TAXI",
            # Climb (bkz. physics.py#SwarmEngine.__init__'in climb_speed_mps
            # yorumu, ground_speed_cap_mps ile AYNI desen) — SADECE
            # command_type=="CLIMB" icin doldurulur; diger her komut icin
            # None (davranis degismez, normal seyir V_max'i kullanilir).
            climb_speed_mps=payload.climb_speed_mps if payload.command_type == "CLIMB" else None,
            # Independent of climb_speed_mps above (see models.py#
            # MissionPayload.climb_rate_limit_mps) — not command_type-gated,
            # so passed through unconditionally for every command.
            climb_rate_limit_mps=payload.climb_rate_limit_mps,
            # Logging context only — see physics.py#SwarmEngine.__init__'s
            # mission_id comment.
            mission_id=mission_id,
        )
        state.mission_statuses[mission_id] = "READY"
        state.mission_completed_at[mission_id] = time.time()
        # Öksüz saati READY anında başlar — istemci hiç bağlanmazsa
        # (örn. sekme planlama sırasında kapandıysa) mission grace süresi
        # sonunda temizlenir; normal akışta ilk WS bağlantısı bu damgayı
        # hemen siler (bkz. routes.py#_ws_client_attached).
        state.mission_orphaned_at[mission_id] = time.time()
        leader = state.active_missions[mission_id].center_uav
        preview_request = (
            mission_id, csv_path, meta["dst_crs"], meta.get("orbit_loop_start_idx"),
            leader.yaw, leader.speed,
        )
        if not submit_followed_route_preview(preview_request):
            log_event(
                "WARNING",
                "mission",
                "followed_route_preview.queue_full",
                "The followed-route preview was skipped because its worker queue is full.",
                mission_id=mission_id,
            )
        # "Processing result" — active_uav_count is the ACTUAL number of
        # aircraft SwarmEngine.update() will move each tick
        # (len(active_uav_indices), set by set_formation in __init__); it
        # must equal requested_n. A mismatch here (not a mismatch anywhere
        # on the frontend) is the authoritative signal that the backend
        # itself silently dropped part of a request — see this file's
        # header note on why plan_mission_task's own bookkeeping is the
        # single place that can observe this.
        active_uav_count = len(state.active_missions[mission_id].active_uav_indices)
        log_event(
            "INFO",
            "mission",
            "plan.ready",
            "Mission planning completed and the route packet is ready.",
            mission_id=mission_id,
            waypoint_count=meta.get("waypoints"),
            route_packet_bytes=len(route_packet),
            planner_profile=meta.get("planner_profile"),
            requested_n=payload.N,
            active_uav_count=active_uav_count,
            client_aircraft_ids=state.mission_client_aircraft_ids.get(mission_id),
            formation=payload.formation,
        )
        if active_uav_count != payload.N:
            log_event(
                "ERROR",
                "mission",
                "plan.aircraft_count_mismatch",
                "SwarmEngine activated fewer (or more) aircraft than were requested.",
                mission_id=mission_id, requested_n=payload.N, active_uav_count=active_uav_count,
                client_aircraft_ids=state.mission_client_aircraft_ids.get(mission_id),
            )

    except UAVError as error:
        # uav paketinin hata mesaji duz string (e.details gibi yapili
        # ornek-nokta bilgisi YOK) — bu yuzden mission_failure_geometry
        # BURADA doldurulmaz (eski fast_create_path.NoSafeRawPathError
        # dalinin yaptigi gibi); /debug/missions'in hata-noktasi
        # gorsellestirmesi bu akista bos kalir, bilinen/kabul edilen kayip.
        state.mission_statuses[mission_id] = f"FAILED: {error}"
        state.mission_completed_at[mission_id] = time.time()
        # api_plan flight_state.transition'i OPTIMISTIK olarak (bg_tasks'a
        # gecmeden ONCE) uygulamisti — planlama burada patladigi icin o
        # yazi geri alinmazsa ucak sonsuza dek "TAKING_OFF" gibi mesgul bir
        # fazda takili kalir (bkz. flight_state.py#revert_on_failure'in
        # mission_id-eslesme koruma yorumu).
        flight_state.revert_on_failure(state.mission_client_aircraft_ids.get(mission_id, []), mission_id)
        log_event(
            "ERROR",
            "mission",
            "plan.rejected_by_planner",
            "Mission planning failed in the UAV routing engine.",
            mission_id=mission_id,
            error=error,
        )
    except Exception as error:
        state.mission_statuses[mission_id] = f"FAILED: {str(error)}"
        state.mission_completed_at[mission_id] = time.time()
        flight_state.revert_on_failure(state.mission_client_aircraft_ids.get(mission_id, []), mission_id)
        log_event(
            "ERROR",
            "mission",
            "plan.failed",
            "Mission planning terminated unexpectedly.",
            mission_id=mission_id,
            error=error,
        )
