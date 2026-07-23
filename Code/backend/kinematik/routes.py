# kinematik/routes.py
# FastAPI endpoint'leri (Faz E ve F) — main.py'den taşındı. APIRouter
# kullanılıyor (main.py↔routes.py döngüsel import'unu önlemek için) — app
# nesnesine burada değil, main.py'de app.include_router(router) ile bağlanır.
import asyncio
import json
import threading
import time
import uuid

from fastapi import (
    APIRouter, BackgroundTasks, HTTPException, Request, Response,
    WebSocket, WebSocketDisconnect,
)

import state
from debug_dashboard import DEBUG_DASHBOARD_HTML
from mavlink_codec import capture_swarm_packet_snapshot, encode_swarm_mavlink_batch
from mission_tasks import plan_mission_task
from models import MissionPayload, ReformPayload
import uav_adapter
from validation import validate_mission_payload

router = APIRouter()

# ── Telemetri kare hızı (ROADMAP.md A1 / PERFORMANCE_EVIDENCE.md §1) ────────
# Fizik simülasyonu (simulation.py) 50Hz'de KALIYOR — burada değişen SADECE
# WS YAYIN kadansı. Ölçüldü: 50Hz'de 300 uçak ~37.350 MAVLink mesajı/sn
# üretiyordu, görsel ihtiyacın (~15-20Hz) 2-2.5 katı. Konum (GLOBAL_POSITION_
# INT) hâlâ HER telemetri tick'inde gönderilir (20Hz'de bile akıcı); pil/
# yakıt/rüzgar (SYS_STATUS/BATTERY_STATUS/WIND_COV) saniyeler mertebesinde
# değişen YAVAŞ alanlar olduğundan TELEMETRY_TICK_S'in kendisinden AYRI bir
# sayaçla ~1Hz'e seyreltilir (bkz. encode_swarm_mavlink_batch#include_slow_fields).
TELEMETRY_TICK_S = 0.05  # 20Hz (önceki: 0.02 / 50Hz)
SLOW_FIELD_EVERY_N_TICKS = round(1.0 / TELEMETRY_TICK_S)  # ~1Hz


def _record_mission_request(mission_id: str, payload: MissionPayload, raw_body_bytes: int) -> None:
    """/debug/missions görünümü için — frontend'den GERÇEKTEN gelen ham
    payload'ı (doğrulamadan/planlamadan ÖNCE, geçerli ya da geçersiz fark
    etmez) saklar. Sadece teşhis amaçlı, hiçbir planlama akışını etkilemez.
    raw_body_bytes: FastAPI'nin Pydantic ile ayrıştırmadan ÖNCEKİ ham HTTP
    gövdesinin TAM bayt sayısı (request.body() ile alınır) — paket boyutu
    sorusuna dogru cevap icin."""
    state.mission_requests[mission_id] = {
        "received_at": time.time(),
        "payload": payload.model_dump(),
        "request_bytes": raw_body_bytes,
    }
    if len(state.mission_requests) > state.MISSION_REQUEST_LOG_MAX:
        oldest_id = next(iter(state.mission_requests))
        state.mission_requests.pop(oldest_id, None)


@router.post("/plan")
async def api_plan(payload: MissionPayload, request: Request, bg_tasks: BackgroundTasks):
    raw_body = await request.body()
    mission_id = str(uuid.uuid4())[:8]  # Örn: 'a1b2c3d4'
    _record_mission_request(mission_id, payload, len(raw_body))
    try:
        validate_mission_payload(payload)
    except ValueError as e:
        state.mission_statuses[mission_id] = f"REJECTED: {e}"
        raise HTTPException(status_code=400, detail=str(e))
    state.mission_statuses[mission_id] = "ACCEPTED"
    bg_tasks.add_task(plan_mission_task, mission_id, payload)
    return {"mission_id": mission_id, "status": "ACCEPTED"}


@router.get("/health")
async def api_health():
    return {
        "status": "ok",
        "active_missions": len(state.active_missions),
        "route_packets": len(state.mission_route_packets),
        "debug_packet_capture_enabled": state.DEBUG_PACKET_CAPTURE_ENABLED,
        "route_core": {
            "engine": "uav",
            "dem_dir": str(uav_adapter.DEM_DIR),
            "dem_dir_exists": uav_adapter.DEM_DIR.exists(),
            "store": str(uav_adapter.STORE_PATH),
            "store_exists": uav_adapter.STORE_PATH.exists(),
        },
    }


@router.post("/plan/reform/{mission_id}")
async def api_reform_remaining(mission_id: str, payload: ReformPayload):
    """Bir split sonrasi kaynak mission'in kalanlarini yeniden diz.

    ``aircraft_ids`` mission-ici 1-tabanli sysid'lerdir. Telemetri sysid
    eslemesi degismez; sadece bu id'lerin formasyon slot hedefleri degisir.
    Boylece frontend'in mevcut originalAircraft eslemesi bozulmadan kalan
    grup kendi rotasinda yeni, daha kucuk formasyona yumusakca toplanir.
    """
    swarm = state.active_missions.get(mission_id)
    if swarm is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadi veya henuz hazir degil.")
    try:
        swarm.reform_remaining(payload.aircraft_ids, payload.formation)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {
        "mission_id": mission_id,
        "formation": swarm.formation_name,
        "aircraft_ids": [i + 1 for i in swarm.active_uav_indices],
    }


@router.post("/plan/prefetch")
async def api_plan_prefetch(payload: dict):
    """P5: UI niyet on-yuklemesi — frontend ucak secilince start cevresini
    isitmak icin cagirir. Ates-et-unut; sozlesmeye EK, mevcut akislari degistirmez."""
    try:
        lat, lon = float(payload["lat"]), float(payload["lon"])
    except (KeyError, TypeError, ValueError):
        raise HTTPException(status_code=400, detail="lat/lon gerekli")
    threading.Thread(
        target=uav_adapter.prefetch_point, args=(lat, lon, state.planning_lock),
        name="uav-prefetch", daemon=True,
    ).start()
    return {"status": "ok"}


@router.post("/plan/prefetch-zones")
async def api_plan_prefetch_zones(payload: dict):
    """Haritaya NFZ eklendiginde ilgili bolgeyi planlama oncesi isit."""
    features = payload.get("restricted_areas") or []
    if not isinstance(features, list):
        raise HTTPException(status_code=400, detail="restricted_areas liste olmali")
    threading.Thread(
        target=uav_adapter.prefetch_restricted_areas, args=(features, state.planning_lock),
        name="uav-zone-prefetch", daemon=True,
    ).start()
    return {"status": "ok", "zones": len(features)}


@router.post("/plan/prefetch-route")
async def api_plan_prefetch_route(payload: dict):
    """Kullanici bir rota cizip bitirdiginde (Send Route'tan ONCE) o rotanin
    kapsadigi bolgeyi planlama oncesi isitir. Ates-et-unut; sunulan rota
    her zaman gercek /plan istegi icin yeniden hesaplanir, bu yalniz I/O'yu
    one ceker."""
    points = payload.get("points") or []
    if not isinstance(points, list):
        raise HTTPException(status_code=400, detail="points liste olmali")
    try:
        pts = [(float(p["lat"]), float(p["lon"])) for p in points]
    except (KeyError, TypeError, ValueError):
        raise HTTPException(status_code=400, detail="her nokta {lat, lon} icermeli")
    threading.Thread(
        target=uav_adapter.prefetch_route, args=(pts, state.planning_lock),
        name="uav-route-prefetch", daemon=True,
    ).start()
    return {"status": "ok", "points": len(pts)}


@router.get("/plan/status/{mission_id}")
async def api_status(mission_id: str):
    status = state.mission_statuses.get(mission_id, "NOT_FOUND")
    return {"mission_id": mission_id, "status": status}


# Alarm üretimi TAMAMEN backend'de yapılır (bkz. alarms/ paketi,
# SwarmEngine._evaluate_alarms) — frontend SADECE bu uç noktadan gelen aktif
# alarmları gösterir, kendi tarafında hiçbir alarm/eşik hesabı yapmaz.
@router.get("/alarms/{mission_id}")
async def api_alarms(mission_id: str):
    swarm = state.active_missions.get(mission_id)
    if swarm is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadı veya henüz hazır değil.")
    return {"mission_id": mission_id, "alarms": swarm.get_active_alarms()}


# Risk skoru, battery/fuel ETA'sı ve mission ilerleme/ETA'sı TAMAMEN backend'de
# hesaplanır (bkz. SwarmEngine.get_derived_metrics) — frontend bu değerleri
# olduğu gibi gösterir, kendi tarafında hiçbir tahmin/oran hesabı yapmaz.
@router.get("/plan/telemetry-extra/{mission_id}")
async def api_telemetry_extra(mission_id: str):
    swarm = state.active_missions.get(mission_id)
    if swarm is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadı veya henüz hazır değil.")
    return {"mission_id": mission_id, **swarm.get_derived_metrics()}


# mission_packet_log'a websocket_telemetry tarafından yakalanan ham paketleri
# /debug/missions sayfasının "Paket İzleyici" bölümüne döndürür — SADECE
# teşhis amaçlı, hiçbir uçuş/telemetri mantığını etkilemez.
@router.get("/debug/missions/{mission_id}/packets")
async def api_debug_mission_packets(mission_id: str):
    log = state.mission_packet_log.get(mission_id)
    if not log:
        return {"mission_id": mission_id, "packets": []}
    return {"mission_id": mission_id, "packets": list(log)}


# ==============================================================================
# DEBUG GÖRÜNÜMÜ — frontend'den /plan'e gelen ham paketleri (seçili uçak
# sayısı/formasyon, yasak bölge koordinatları, hedef, ara noktalar, çember
# bilgisi) canlı izlemek için. SADECE teşhis amaçlı — hiçbir planlama/uçuş
# mantığını etkilemez, mission_requests'i (state.py) okur.
# ==============================================================================
# /debug/missions listesindeki her satıra alarm özetini eklemek için — TEK
# bir severity sıralaması burada (debug görünümünde) tanımlı, alarms/ paketi
# kendi içinde bir sıralama TUTMAZ (aktif/pasif dışında sıra kavramı yok).
_ALARM_SEVERITY_RANK = {"INFO": 0, "WARNING": 1, "ERROR": 2, "CRITICAL": 3}


def _mission_alarm_summary(mission_id: str) -> tuple[int, str | None]:
    """(aktif alarm sayısı, en yüksek severity) — swarm henüz yoksa (READY
    olmadan önce) (0, None). Sadece bellek-içi alarm_managers'ı sayar, I/O
    yapmaz; /debug/missions/data zaten her 1.5sn'de tüm mission'ları
    döndürdüğünden bu ek maliyet aynı büyüklük mertebesinde kalır."""
    swarm = state.active_missions.get(mission_id)
    if swarm is None:
        return 0, None
    alarms = swarm.get_active_alarms()
    if not alarms:
        return 0, None
    worst = max(alarms, key=lambda a: _ALARM_SEVERITY_RANK.get(a["severity"], -1))
    return len(alarms), worst["severity"]


def _restricted_areas_summary(restricted_areas):
    if not restricted_areas:
        return None
    features = []
    for feature in restricted_areas:
        geometry = (feature or {}).get("geometry") or {}
        coords = geometry.get("coordinates") or []
        # Polygon: coordinates[0] = dış halka [[lon,lat], ...] — bkz.
        # zoneToRestrictedFeature (frontend/useHybridEngine.js).
        ring = coords[0] if coords else []
        features.append({
            "name": (feature or {}).get("properties", {}).get("name", ""),
            "point_count": len(ring),
            "points_lonlat": ring,
        })
    return features


@router.get("/debug/missions/data")
async def api_debug_missions_data():
    rows = []
    for mission_id, entry in state.mission_requests.items():
        payload = entry["payload"]
        alarm_count, alarm_max_severity = _mission_alarm_summary(mission_id)
        rows.append({
            "mission_id": mission_id,
            "status": state.mission_statuses.get(mission_id, "?"),
            "received_at": entry["received_at"],
            "alarm_count": alarm_count,
            "alarm_max_severity": alarm_max_severity,
            "formation": payload.get("formation"),
            "N": payload.get("N"),
            "start": payload.get("start"),
            "goal": payload.get("goal"),
            "waypoints": payload.get("waypoints") or [],
            "restricted_areas": _restricted_areas_summary(payload.get("restricted_areas")),
            "orbit_center": payload.get("orbit_center"),
            "orbit_radius_m": payload.get("orbit_radius_m"),
            "failure_geometry": state.mission_failure_geometry.get(mission_id),
            "request_bytes": entry.get("request_bytes"),
            "route_packet_bytes": (
                len(state.mission_route_packets[mission_id]) if mission_id in state.mission_route_packets else None
            ),
            # Planlama süresi: POST /plan'ın ALINDIĞI an (received_at) ile
            # mission'ın READY/FAILED'e ULAŞTIĞI an (mission_completed_at)
            # arasındaki fark — "yolu kaç saniyede bulup gönderdi" sorusuna
            # cevap. Mission hâlâ planlanıyorsa (henüz terminal duruma
            # ulaşmadıysa) None.
            "planning_duration_seconds": (
                round(state.mission_completed_at[mission_id] - entry["received_at"], 2)
                if mission_id in state.mission_completed_at else None
            ),
        })
    rows.reverse()  # en yeni mission en üstte
    return {"missions": rows}


@router.get("/debug/missions")
async def api_debug_missions_page():
    return Response(content=DEBUG_DASHBOARD_HTML, media_type="text/html")


@router.get("/plan/path-bytes/{mission_id}")
async def api_path_bytes(mission_id: str):
    packet = state.mission_route_packets.get(mission_id)
    if packet is None:
        raise HTTPException(status_code=404, detail="Rota paketi bulunamadi veya gorev henuz hazir degil.")
    return Response(content=packet, media_type="application/octet-stream")


# Follower-model prediction; not an observed telemetry trail (bkz.
# mission_tasks.py#_build_followed_route_packet_async, physics.py#
# CoordinatedUAVEngine.predicted_followed_route_rows). Ates-et-unut bir arka
# plan thread'i tarafindan doldurulur — mission READY olduktan hemen sonra
# hazir olabilir ama garanti degildir (bkz. 404 durumu).
@router.get("/plan/followed-path-bytes/{mission_id}")
async def api_followed_path_bytes(mission_id: str):
    packet = state.mission_followed_route_packets.get(mission_id)
    if packet is None:
        raise HTTPException(status_code=404, detail="Takip izi henuz hazir degil.")
    return Response(content=packet, media_type="application/octet-stream")


def _ws_client_attached(mission_id: str) -> None:
    """Öksüz-temizlik takibi (bkz. state.py'nin mission yaşam döngüsü notu):
    istemci bağlandı — sayacı artır, varsa öksüz zaman damgasını sil."""
    state.mission_ws_clients[mission_id] = state.mission_ws_clients.get(mission_id, 0) + 1
    state.mission_orphaned_at.pop(mission_id, None)


def _ws_client_detached(mission_id: str) -> None:
    """İstemci ayrıldı — sayaç 0'a düşerse öksüz saati başlat;
    simulation.py#cleanup_orphaned_missions süresi dolanları kaldırır."""
    remaining = state.mission_ws_clients.get(mission_id, 1) - 1
    if remaining > 0:
        state.mission_ws_clients[mission_id] = remaining
    else:
        state.mission_ws_clients.pop(mission_id, None)
        state.mission_orphaned_at[mission_id] = time.time()


@router.websocket("/ws/telemetry/{mission_id}")
async def websocket_telemetry(websocket: WebSocket, mission_id: str):
    await websocket.accept()
    if mission_id not in state.active_missions:
        await websocket.close(code=1008)
        return

    print(f"[SOKET] Sürü istemcisi {mission_id} icin baglandi. Ucus basliyor!")
    swarm = state.active_missions[mission_id]
    swarm.start_flight()
    _ws_client_attached(mission_id)

    try:
        tick = 0
        while True:
            # bkz. dosya başı TELEMETRY_TICK_S/SLOW_FIELD_EVERY_N_TICKS notu
            # (ROADMAP.md A1) — pil/yakıt/rüzgar sadece her N'inci tick'te.
            include_slow_fields = tick % SLOW_FIELD_EVERY_N_TICKS == 0
            batch, per_aircraft_bytes = encode_swarm_mavlink_batch(swarm, include_slow_fields)
            await websocket.send_bytes(batch)
            # bkz. state.py#DEBUG_PACKET_CAPTURE_ENABLED — sadece Paket
            # İzleyici için, DEBUG_PACKET_CAPTURE=0 ile tick maliyeti
            # tamamen atlanır (PERFORMANCE_EVIDENCE.md §2, ölçülü %34 pay).
            if state.DEBUG_PACKET_CAPTURE_ENABLED:
                capture_swarm_packet_snapshot(mission_id, swarm, len(batch), per_aircraft_bytes)
            tick += 1

            # ROADMAP.md B-Faz 1: mission GERÇEKTEN bitince (lider rotanın
            # SONUNA ulaştı, orbit DEĞİL — bkz. physics.py#SwarmEngine.
            # is_finished) SON frame (yukarıda GÖNDERİLDİ, uçağın gerçek son
            # konumunu taşıyor) sonrası WS'i backend'in KENDİ kararıyla
            # TEMİZ kapat — istemci bunu bir hata/kopma olarak DEĞİL, backend
            # otoritesinin kasıtlı sinyali olarak alır (bkz.
            # useHybridEngine.js#handleMissionSocketClosed, ANY kapanışta
            # aynı temizliği yapıyor zaten — bu sadece o temizliği GECİKMESİZ
            # tetikleyen temiz bir yol).
            if swarm.is_finished:
                print(f"[SOKET] {mission_id} hedefe vardi — WS temiz kapatiliyor.")
                await websocket.close(code=1000, reason="mission_completed")
                break

            await asyncio.sleep(TELEMETRY_TICK_S)

    except WebSocketDisconnect:
        print(f"[SOKET] {mission_id} istemcisi ayrildi.")
    finally:
        # Öksüz temizliği ayrılma NEDENİNDEN bağımsız işlemeli — normal
        # disconnect da beklenmedik bir send hatası da sayacı düşürmeli,
        # aksi hâlde mission bir daha asla öksüz sayılmaz (sonsuz sızıntı).
        _ws_client_detached(mission_id)


@router.websocket("/ws/telemetry-json/{mission_id}")
async def websocket_telemetry_json(websocket: WebSocket, mission_id: str):
    await websocket.accept()
    if mission_id not in state.active_missions:
        await websocket.close(code=1008)
        return

    print(f"[SOKET] JSON istemcisi {mission_id} icin baglandi. Ucus basliyor!")
    swarm = state.active_missions[mission_id]
    swarm.start_flight()
    _ws_client_attached(mission_id)

    try:
        while True:
            await websocket.send_text(json.dumps(swarm.telemetry_rows()))
            await asyncio.sleep(0.05)
    except WebSocketDisconnect:
        print(f"[SOKET] JSON {mission_id} istemcisi ayrildi.")
    finally:
        _ws_client_detached(mission_id)
