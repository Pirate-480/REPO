# kinematik/state.py
# Tüm modüller arasında PAYLAŞILAN mutable durum — main.py'den taşındı.
#
# ÖNEMLİ (rebind kuralı): bu modüldeki YENİDEN ATANAN isimler başka hiçbir
# modülde `from state import X` ile aktarılmamalı. Her modül `import state`
# yapıp `state.active_missions` gibi attribute-access kullanmalı — aksi
# halde bir modülün kendi namespace'inde sessiz bir "gölge kopya" oluşur ve
# gerçek paylaşılan değer hiç güncellenmez.
import os
import threading
import time
import uuid
from collections import deque
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]

active_missions: dict = {}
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
# Frontend'den /plan'e GERÇEKTEN gelen ham payload'ı (formation, N, start/goal,
# yasak bölgeler, ara noktalar, çember bilgisi) mission_id'ye göre saklar —
# SADECE /debug/missions görünümü için (bkz. routes.py#api_plan), hiçbir
# planlama mantığı buna bağlı değil. dict insertion-order (Python 3.7+)
# sayesinde en son eklenen mission son sırada durur, view bunu ters çevirip
# gösterir.
MISSION_REQUEST_LOG_MAX = 200
mission_requests: dict = {}
# RoutePlannerError'ın (bkz. mission_tasks.py'nin except bloğu) örnek nokta/
# segmentlerini lat/lon'a çevrilmiş hâliyle saklar — SADECE /debug/missions'ın
# haritada gösterebilmesi için, hiçbir planlama mantığı buna bağlı değil.
# NOT: route_core'un hata tipleri (RoutePlannerError/NoPathError) düz string
# mesaj taşır, yapılı örnek-nokta bilgisi vermez — bu yüzden route_core
# hatalarında bu dict DOLMAZ (bilinen/kabul edilen kayıp, bkz. CHANGELOG.md).
mission_failure_geometry: dict = {}

# Global CONFIG ve PRM yapısını ezerken race-condition olmaması için kilit.
# NOT: mission planning'in kendisi artık bu kilidi KULLANMIYOR (bkz.
# mission_tasks.py#plan_mission_task) — CPU-yogun graf/A* araması
# planning_process_pool'daki ayrı bir SÜREÇTE çalışıyor; her worker kendi
# izole uav_adapter modül durumuna (svc/_service_for cache) sahip olduğundan
# (spawn, bellek paylaşılmıyor) farklı worker'lardaki iki görev arasında
# artık bir yarış durumu yok — bu kilit bunu SEÇENEKSİZ hale getiriyordu.
# Kilit hâlâ prefetch_point/prefetch_restricted_areas/prefetch_route
# (routes.py) için kullanılıyor: onlar hâlâ ANA sürecin kendi uav_adapter
# önbelleğini ısıtıyor (thread, süreç değil), o yüzden kendi aralarında hâlâ
# koruma gerekiyor.
planning_lock = threading.Lock()

# Mission planlama havuzu (bkz. mission_tasks.py#plan_mission_task) — main.py
# startup event'inde bir ProcessPoolExecutor ile doldurulur, shutdown
# event'inde kapatılır. None ise (henüz kurulmadıysa) plan_mission_task
# çağrısı bunu bekler değil, hata verir — startup her zaman routes'tan ÖNCE
# çalıştığı için normal akışta bu hiç olmaz.
#
# Varsayılan 2 (cpu_count degil): her worker _worker_init'te warm_region'ı
# calistiriyor, ve bu ISINMIS haldeyken tek basina ~1.7GB RAM tutuyor
# (olculdu — varsayilan bolgenin koridor/DEM onbellegi). 4 worker ~6.8GB
# demekti, bu makinenin (15.7GB RAM) ucte birinden fazlasi SADECE planlama
# havuzu icin — frontend'in kendi buyuk onbellekleri + tarayici + IDE ile
# ustuste rahatsiz edici. 2 worker (~3.4GB) hala TAM SERIALIZASYONA gore
# gercek bir kazanc (eskiden N eszamanli mission = N x tek-mission-suresi,
# simdi en az 2 tanesi GERCEKTEN paralel) ama makul bir bellek tavaniyla.
# Daha fazla RAM'i olan bir dagitim ortami PLANNING_POOL_WORKERS ortam
# degiskeniyle bunu yukselte bilir.
PLANNING_POOL_WORKERS = int(os.environ.get("PLANNING_POOL_WORKERS", str(min(2, os.cpu_count() or 1))))
planning_process_pool = None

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
MISSION_ORPHAN_GRACE_S = 60.0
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
MISSION_PACKET_LOG_MAX = 200  # 50Hz'de ~4 saniyelik geçmiş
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
BACKEND_BUILD = "kinematik-timeline-durable-2026-07-24-r1"

DEBUG_PACKET_CAPTURE_ENABLED = os.environ.get("DEBUG_PACKET_CAPTURE", "1") != "0"

# ── Simülasyon saati (bkz. routes.py#/sim/time, simulation.py#simulation_loop) ──
# scale: sim-zamanı/gerçek-zaman çarpanı (1.0 = gerçek zamanlı). Sunumda uzun
# görevleri hızlı izlemek (20x) veya bir anı yavaşlatıp incelemek (0.5x) için.
# paused: True iken sim zamanı akmaz ama WS telemetri akışı sürer (uçaklar
# havada asılı görünür) — bağlantı kopmuş gibi olmaz.
SIM_TIME_SCALE_MIN = 0.1
SIM_TIME_SCALE_MAX = 50.0
sim_clock: dict = {"scale": 1.0, "paused": False}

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
COMMAND_LOG_MAX_PER_MISSION = 50
mission_command_log: dict = {}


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
