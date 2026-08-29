# kinematik/state.py
# Tüm modüller arasında PAYLAŞILAN mutable durum — main.py'den taşındı.
#
# ÖNEMLİ (rebind kuralı): bu modüldeki YENİDEN ATANAN isimler başka hiçbir
# modülde `from state import X` ile aktarılmamalı. Her modül `import state`
# yapıp `state.active_missions` gibi attribute-access kullanmalı — aksi
# halde bir modülün kendi namespace'inde sessiz bir "gölge kopya" oluşur ve
# gerçek paylaşılan değer hiç güncellenmez.
import os
import time
import uuid
from collections import deque
from pathlib import Path

from config import get_backend_config

PROJECT_ROOT = Path(__file__).resolve().parents[1]
# Process-wide cached BackendConfig (see Code/backend/config.py) — state.py
# is already the shared app-wide singleton hub other modules import as
# `import state`, so this is the natural DI point for the rest of the
# backend to reach a config value without each recomputing/re-validating
# it. get_backend_config() itself caches too, so any other module that
# instead does `from config import get_backend_config` directly gets this
# exact same instance.
CONFIG = get_backend_config()

active_missions: dict = {}
mission_client_aircraft_ids: dict = {}
mission_statuses: dict = {}
mission_route_packets: dict = {}
# Takip-izi onizleme paketi (bkz. physics.py#CoordinatedUAVEngine.
# predicted_followed_route_rows, routes.py#api_followed_path_bytes) — bir
# arka plan thread'i tarafından best-effort doldurulur, mission_route_
# packets ile AYNI orphan-temizlik dongusunde serbest birakilir (bkz.
# simulation.py#cleanup_orphaned_missions) — capsiz birakilirsa unbounded
# growth olurdu.
mission_followed_route_packets: dict = {}
# plan_mission_task'in mission_id'yi terminal bir duruma (READY/FAILED/
# REJECTED) getirdiği ANI (time.time()) saklar — SADECE /debug/missions
# görünümünde "planlama şu kadar sürdü" (mission_requests'teki received_at'a
# göre) göstermek için, hiçbir planlama mantığı buna bağlı değil
# (mission_requests'in dosya başı yorumuyla AYNI ruhta).
mission_completed_at: dict = {}
# simulation_loop'un mission_id'yi GERÇEKTEN hedefe vardığında (SwarmEngine.
# is_finished, bkz. physics.py) "ARRIVED" durumuna geçirdiği ANI saklar —
# mission_completed_at'ten (SADECE planlama süresi anlamına gelir) BİLEREK
# AYRI: ikisi farklı olayları temsil ediyor, karışmasınlar. ROADMAP.md
# B-Faz 1 — backend'in mission yaşam döngüsünde TEK otorite olması için
# (bkz. dosya başı "Mission yaşam döngüsü" notu, öksüz-temizlikle
# TAMAMLAYICI, onun YERİNE değil).
mission_arrived_at: dict = {}
# uav_bridge.plan()'in worker SÜRECİNDE (state.planning_process_pool, bkz.
# main.py) o worker'ın KENDİ uav_adapter._service tile-blob/assembled-graph
# LRU cache istatistiklerini (uav_adapter.route_cache_stats()) mission'ın
# dönen meta'sına iliştirip buraya taşır. /health'ten canlı sorgulanamaz —
# ana süreç hiç planlama yapmaz (her /plan işi izole bir worker'a gider,
# bkz. mission_tasks.py#plan_mission_task) ve ProcessPoolExecutor'a ayrı bir
# "istatistik" görevi göndermek gerçek mission işiyle AYNI kuyruğu paylaşıp
# /health'i bir worker boşalana kadar bloklardı — bu yüzden veri, zaten
# dönmekte olan mission sonucuna ücretsiz (ek IPC'siz) bindirilir. Her
# mission KENDİ worker'ının anlık görüntüsünü taşır; süreçler izole olduğu
# için bu, sistem genelinde TEK bir sayı değil, mission_id'ye göre bir
# örnektir. mission_requests ile AYNI mission_id kümesi üzerinde yaşar,
# o yüzden _record_mission_request'in MISSION_REQUEST_LOG_MAX kırpmasında
# aynı id burada da silinir.
mission_route_cache_stats: dict = {}
# uav_adapter.py#plan_uav_mission'in her bacak icin PlannerService.plan()'in
# dondurdugu stats.corridor_widening_count'u topladigi ozet (bkz. uav/
# service.py — A* NoPathError verirse koridor W,2W,4W,8W genisletilerek
# yeniden dener). SADECE basarili (READY) mission'lar icin doldurulur —
# TUKENEN genisletmeyle basarisiz olan bacaklar zaten kendi NoPathError
# mesajina bu bilgiyi gomer (bkz. plan_uav_mission'in "corridor widened Nx"
# notu), cunku istisna r["stats"]'i tasimaz. mission_route_cache_stats ile
# AYNI mission_id kumesi uzerinde yasar, ayni MISSION_REQUEST_LOG_MAX
# kirpmasinda silinir.
mission_corridor_widening: dict = {}
# Frontend'den /plan'e gelen payload'in debug icin gereken kucuk alanlarini
# mission_id'ye gore saklar. Buyuk restricted-area koordinatlari tam kopya
# yerine ozetlenir (bkz. routes.py#_record_mission_request). Hicbir planlama
# mantigi buna bagli degildir. dict insertion-order (Python 3.7+)
# sayesinde en son eklenen mission son sırada durur, view bunu ters çevirip
# gösterir.
MISSION_REQUEST_LOG_MAX = CONFIG.simulation.mission_request_log_max_entries
mission_requests: dict = {}
# RoutePlannerError'ın (bkz. mission_tasks.py'nin except bloğu) örnek nokta/
# segmentlerini lat/lon'a çevrilmiş hâliyle saklar — SADECE /debug/missions'ın
# haritada gösterebilmesi için, hiçbir planlama mantığı buna bağlı değil.
# NOT: route_core'un hata tipleri (RoutePlannerError/NoPathError) düz string
# mesaj taşır, yapılı örnek-nokta bilgisi vermez — bu yüzden route_core
# hatalarında bu dict DOLMAZ (bilinen/kabul edilen kayıp, bkz. CHANGELOG.md).
mission_failure_geometry: dict = {}

# Mission planlama havuzu (bkz. mission_tasks.py#plan_mission_task) — main.py
# startup event'inde bir ProcessPoolExecutor ile doldurulur, shutdown
# event'inde kapatılır. None ise (henüz kurulmadıysa) plan_mission_task
# çağrısı bunu bekler değil, hata verir — startup her zaman routes'tan ÖNCE
# çalıştığı için normal akışta bu hiç olmaz.
#
# Varsayilan artik sabit "2" DEGIL — config.py#_default_planning_pool_workers
# hem cpu_count'u hem GERCEK sistem RAM'ini (psutil) hesaba katarak turetiyor.
# Per-worker maliyet ve OS/diger-uygulamalar rezervi 2026-08-07'de GERCEKTEN
# OLCULDU (bkz. config.py#PER_WORKER_MEMORY_BUDGET_GB/RESERVED_FOR_OTHER_
# APPS_GB'nin uzun yorumu) — eski "~1.7GB/worker" rakami ESKI/YANLIS cikti:
# gercek olculen deger tek-bolgeli isinmis bir worker icin ~0.5GB, iki bolge
# onbellege alindiginde ~0.7GB. Config artik 1GB/worker butceler (olculen
# degerin uzerinde guvenli pay) ve toplam RAM'den SABIT bir miktar (varsayilan
# 8GB) dustukten sonra kalanı kullanir — duz "%50" kurali kucuk makinelerde
# fazla cimri, buyuk makinelerde fazla muhafazakar kaliyordu. cpu_count ile
# sinirlanir, 12 tavanla sinirlanir (mission planlamanin gercek fan-out'u —
# ör. secili bir gruba Taxi/Takeoff dispatch — bunun otesinde nadiren fayda
# gorur). Sabit "2" — makinenin cekirdek/RAM'i ne olursa olsun N=10 gibi eş
# zamanlı bir dispatch'in cogunun 2 worker arkasinda kuyruklanip "backend
# hepsine cevap vermiyor" hissi vermesine yol aciyordu. PLANNING_POOL_WORKERS
# ortam degiskeniyle turetilen degeri dogrudan ezebilirsiniz.
PLANNING_POOL_WORKERS = CONFIG.planning_pool.max_workers
PLANNING_MAX_TASKS_PER_CHILD = CONFIG.planning_pool.max_tasks_per_child
PLANNING_PREFETCH_MAX_PENDING = CONFIG.planning_pool.prefetch_max_pending
FOLLOWED_ROUTE_WORKERS = CONFIG.planning_pool.followed_route_max_workers
FOLLOWED_ROUTE_MAX_PENDING = CONFIG.planning_pool.followed_route_max_pending
planning_process_pool = None
followed_route_pool = None

# ── Mission yaşam döngüsü / öksüz (orphan) temizliği ────────────────────────
# SORUN (canlı testte yaşandı): mission'lar hiç sonlanmıyordu — sekme
# çöktüğünde/yenilendiğinde frontend eski mission'larını hatırlamaz (otomatik
# yeniden bağlanma da YOK, bkz. backendMissionClient.js), ama backend onları
# sonsuza dek simüle edip ölü sokete yayın yapmaya devam ediyordu; 20 birikmiş
# mission'a ulaşıldı (CPU + GB mertebesinde kalıcı bellek).
#
# ÇÖZÜM: her mission'ın bağlı telemetri istemci SAYISI izlenir
# (mission_ws_clients — hem MAVLink hem JSON-debug soketi sayılır). Sayı 0'a
# düşünce (ya da mission READY olup HİÇ istemci bağlanmayınca)
# mission_orphaned_at'e zaman damgası yazılır; simulation_loop
# MISSION_ORPHAN_GRACE_S geçen öksüzleri tamamen kaldırır (bkz.
# simulation.py#cleanup_orphaned_missions). Bir istemci bağlanırsa damga
# silinir — normal akışta (READY→bağlantı ~1-2sn) temizlik hiç tetiklenmez.
# mission_statuses/mission_requests BİLEREK korunur (küçük, üst sınırlı —
# /debug/missions geçmişi kaybolmasın); sadece BÜYÜK kaynaklar serbest kalır.
MISSION_ORPHAN_GRACE_S = CONFIG.simulation.mission_orphan_grace_seconds
mission_ws_clients: dict = {}
mission_orphaned_at: dict = {}

# Bir mission'ın SON N tick'inde GERÇEKTEN gönderilen paketlerin (ham
# alanlar + bunlardan türetilen wire-row) yakalandığı, sınırlı boyutlu
# (bounded) bir tampon — SADECE /debug/missions sayfasının "Paket İzleyici"
# sekmesi için (bkz. mavlink_codec.py#capture_swarm_packet_snapshot), hiçbir
# uçuş/telemetri mantığını etkilemez. deque(maxlen=...) en eski kaydı
# OTOMATİK atar — sınırsız büyümez.
#
# 2000 → 200 (bellek): her giriş uçak başına 2 dict taşıyor (ham + wireRow);
# 50 uçaklı 20 eşzamanlı mission'da 2000'lik tampon ~4M dict = GB mertebesi
# kalıcı bellek demekti (canlı testte backend bu yüzden şişti, tarayıcı
# tarafı da benzer nedenle OOM oldu — bkz. CHANGELOG). 200 giriş (50Hz'de
# ~4 sn) Paket İzleyici'nin adım adım gezme amacı için fazlasıyla yeterli.
MISSION_PACKET_LOG_MAX = CONFIG.simulation.mission_packet_log_max_entries  # 50Hz'de ~4 saniyelik geçmiş
mission_packet_log: dict = {}

# capture_swarm_packet_snapshot (mavlink_codec.py), /debug/missions'ın
# "Paket İzleyici" sekmesi İÇİN, HER telemetri tick'inde (50Hz × mission
# sayısı) koşulsuz çağrılıyordu — üretim telemetri akışının HİÇBİR
# parçası değil, salt gözlem/debug amaçlı, ama ölçülü maliyeti tam encode
# süresinin ~%34'ü kadardı (bkz. PERFORMANCE_EVIDENCE.md §2 — 300 uçakta
# 1.324ms/tick, izole ölçüldü). Varsayılan AÇIK (geliştirme ortamı davranışı
# değişmesin) — dağıtımda `DEBUG_PACKET_CAPTURE=0` ile kapatılır, bu tick
# başına ölçülen maliyeti tamamen ortadan kaldırır. Kapalıyken
# mission_packet_log boş kalır; /debug/missions/{id}/packets bunu zaten
# "packets: []" olarak ele alıyor (routes.py#api_debug_mission_packets),
# yeni bir hata durumu YARATMAZ.
# /health ile çalışan sürecin hangi kodu yüklediğini ayırt etmek için sabit
# sürüm işareti — planlayıcı kodu değiştiğinde eski uvicorn sürecinin bellekte
# kalması, UI'da eski hata davranışının görünmesine yol açabiliyordu.
BACKEND_BUILD = "kinematik-stabil-integrated-2026-07-28-r1"

DEBUG_PACKET_CAPTURE_ENABLED = CONFIG.simulation.debug_packet_capture_enabled

# ── Simülasyon saati (bkz. routes.py#/sim/time, simulation.py#simulation_loop) ──
# scale: sim-zamanı/gerçek-zaman çarpanı (1.0 = gerçek zamanlı). Sunumda uzun
# görevleri hızlı izlemek (20x) veya bir anı yavaşlatıp incelemek (0.5x) için.
# paused: True iken sim zamanı akmaz ama WS telemetri akışı sürer (uçaklar
# havada asılı görünür) — bağlantı kopmuş gibi olmaz.
# time: yetkili (authoritative) simülasyon saati — process başlarken gerçek
# duvar-saati epoch'unda başlar, simulation_loop'un HER tick'inde (fizikle
# AYNI dt_sim = gerçek-gecen-sure * scale ile) ilerler; paused iken (fizik
# gibi) TAMAMEN durur. Client'lar KENDİ Date.now()'larına güvenmek yerine bu
# alanı okuyarak scale/pause'dan bağımsız TEK bir tutarlı zaman kaynağına
# sahip olur.
SIM_TIME_SCALE_MIN = CONFIG.simulation.time_scale_min
SIM_TIME_SCALE_MAX = CONFIG.simulation.time_scale_max
sim_clock: dict = {"scale": 1.0, "paused": False, "time": time.time()}

# ── Mission komut geçmişi (Timeline swim-lane görünümü için) ────────────────
# /plan (yeni mission) ve /plan/reform/{id} (mevcut mission'ı yeniden
# şekillendirme) çağrılarının HER BİRİ bir komut kaydı bırakır — frontend'in
# gerçek zamanlı swim-lane Timeline görünümü (bkz. MissionTimelineView.jsx)
# bunu /plan/telemetry-extra/{id} (gömülü, son ~10 kayıt) ve
# /plan/commands/{id} (tam 50 kayıtlık gecmis) uzerinden okur. mission_id'ye
# gore anahtarlanir — mission_packet_log ile AYNI deque(maxlen=...) deseni:
# en eski kayıt otomatik atılır, sınırsız büyümez. cleanup_orphaned_missions
# (simulation.py) mission tamamen temizlendiğinde bunu da siler.
#
# NOT: her /plan cagrisi YENİ bir mission_id/SwarmEngine yaratır (bu backend'de
# kalıcı bir "swarm" kimliği YOK) — yani bu log neredeyse hep TEK kayıt tutar;
# birden fazla kayıt sadece AYNI mission_id'ye ardışık /plan/reform çağrıları
# geldiğinde birikir. Bir swarm'ın TÜM ömrü boyunca (birden fazla mission_id'yi
# kapsayan) komut geçmişini birleştirmek frontend'in işi (useMissionTimeline.js
# zaten aircraft trip'lerini mission_id sınırları arasında bu şekilde dikiyor).
COMMAND_LOG_MAX_PER_MISSION = CONFIG.simulation.command_log_max_per_mission
mission_command_log: dict = {}


# ── Uçak uçuş fazı (flight state) — mission_id SINIRLARINI AŞAN tek dict ───
# (bkz. flight_state.py). Diğer her şey mission_id'ye göre anahtarlanır ve
# mission bittiğinde anlamını yitirir; bu dict TAM TERSİNE bir ucağın
# GROUNDED/TAXIING/TAKING_OFF/AIRBORNE/CLIMBING/DIVING/LOITERING fazını
# birden fazla /plan çağrısı (= birden fazla mission_id) boyunca taşımak
# için var — flight_state.check_command_legal'in "bu ucak şu an havada mı"
# sorusuna cevap verebilmesi bunu gerektirir. Anahtar: client_aircraft_id
# (str) — mission-içi 1-tabanlı sysid DEĞİL (bkz. mission_client_aircraft_ids
# ile flight_state.py'nin bu ikisini nasıl eşlediğini açıklayan yorumu).
#
# Ucaklar mission'lar gibi doğal olarak "bitmez" (READY/FAILED gibi terminal
# bir durumları yok) — bu yüzden mission_requests/MISSION_REQUEST_LOG_MAX ile
# AYNI en-eski-önce (insertion order) kırpma deseni burada da uygulanır (bkz.
# record_flight_state); bu depoya özel, genel bir "bounded dict" yardımcı
# fonksiyonu bu kod tabanında yok.
FLIGHT_STATE_MAX_AIRCRAFT = 5000
flight_state_by_aircraft_id: dict = {}


def record_flight_state(
    aircraft_id, new_state: str, previous_state: str, mission_id: str | None,
    command_type: str | None = None,
) -> dict:
    """flight_state.py#transition/settle/revert_on_failure'in TEK yazma
    noktası — doğrudan flight_state_by_aircraft_id'ye yazılmaz, bu fonksiyon
    üzerinden geçilir (record_command'ın record_flight_state ile aynı ruhu:
    tek yerden yazma + kırpma). command_type: bu fazi ureten komut (bkz.
    flight_state.py#current_command_type) — operational_runtime.py'nin
    telemetry-extra activeCommandType alani buradan okunur."""
    entry = {
        "state": new_state,
        "previous_state": previous_state,
        "mission_id": mission_id,
        "command_type": command_type,
        "updated_at": time.time(),
    }
    flight_state_by_aircraft_id[str(aircraft_id)] = entry
    if len(flight_state_by_aircraft_id) > FLIGHT_STATE_MAX_AIRCRAFT:
        oldest_id = next(iter(flight_state_by_aircraft_id))
        flight_state_by_aircraft_id.pop(oldest_id, None)
    return entry


def record_command(mission_id: str, aircraft_ids: list, command_type: str,
                    params: dict, status: str = "PLANNED") -> dict:
    """mission_command_log'a yeni bir komut kaydı ekler ve kaydı döndürür —
    çağıran (routes.py) dönen dict'i saklayıp SONRA mutasyona uğratabilir
    (bkz. simulation.py#_advance_command_log, aynı dict referansını deque
    içinde bulup status/started_at/completed_at alanlarını yerinde günceller).
    """
    now = time.time()
    entry = {
        "id": uuid.uuid4().hex,
        "mission_id": mission_id,
        "aircraft_ids": list(aircraft_ids),
        "command_type": command_type,
        "params": params,
        "status": status,
        "issued_at": now,
        "started_at": now if status == "EXECUTING" else None,
        "completed_at": now if status in ("COMPLETED", "FAILED") else None,
    }
    log = mission_command_log.setdefault(mission_id, deque(maxlen=COMMAND_LOG_MAX_PER_MISSION))
    log.append(entry)
    return entry
