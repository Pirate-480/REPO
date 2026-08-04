# kinematik/routes.py
# FastAPI endpoint'leri (Faz E ve F) — main.py'den taşındı. APIRouter
# kullanılıyor (main.py↔routes.py döngüsel import'unu önlemek için) — app
# nesnesine burada değil, main.py'de app.include_router(router) ile bağlanır.
import asyncio
import json
import math
import time
import uuid
from pathlib import Path

try:
    import psutil
except ImportError:  # Existing local venvs may not have installed the updated requirements yet.
    psutil = None

from fastapi import (
    APIRouter, BackgroundTasks, HTTPException, Request, Response,
    WebSocket, WebSocketDisconnect,
)
from pydantic import BaseModel

import state
import timeline_store
from command_service import (
    CommandConflictError,
    CommandCreateRequest,
    CommandNotFoundError,
    CommandRescheduleRequest,
    CommandService,
    CommandStateVersionConflict,
)
from console_logging import log_event
from debug_dashboard import DEBUG_ARCHITECTURE_HTML, DEBUG_DASHBOARD_HTML, DEBUG_MISSION_DETAIL_HTML
from ground_operations import (
    GroundEngageCommandRequest,
    GroundOperationError,
    GroundOperationsService,
    StageAircraftRequest,
    StagingZoneUpdateRequest,
)
from mavlink_codec import capture_swarm_packet_snapshot, encode_swarm_mavlink_batch
from mission_tasks import (
    background_queue_stats,
    plan_mission_task,
    submit_point_prefetch,
    submit_route_prefetch,
    submit_zone_prefetch,
)
from models import DivePayload, JoinSwarmPayload, LeaveSwarmPayload, MissionPayload, ReformPayload
from physics import propulsion_power_w
from simulation_twin import SimulationTwin
from swarm_registry import (
    CreateSwarmRequest,
    ReplaceSwarmMembersRequest,
    SwarmConflictError,
    SwarmNotFoundError,
    SwarmRecord,
    SwarmRegistry,
    SwarmStateVersionConflict,
    TransferSwarmMemberRequest,
    UpdateSwarmRequest,
)
import skypath_adapter as uav_adapter
from validation import validate_mission_payload

router = APIRouter()

# ── Ground/simulation/command/swarm services (bkz. dosya sonundaki
# ground/simulation/commands/swarms endpoint'leri) — UI/UX-timeline+sidebar'da
# main.py modül seviyesinde tek örnek (singleton) olarak yaratılıyordu; bu
# davranış burada korunuyor. Sıra ÖNEMLİ: command_service, swarm_registry'ye
# (üye çözümleme için) referans veriyor, o yüzden swarm_registry önce
# yaratılmalı. `sim_time` BİLEREK verilmiyor (varsayılan: time.time) — bu
# proto dalında UI/UX'in canlı ilerleyen, ölçeklenebilir sim saati (bkz.
# state.py'deki DECIDED (merge) notu) bilinçli olarak eklenmedi; komutlar
# duvar saatine göre zamanlanır, /sim/time'daki scale/pause bunu etkilemez
# (bilinen sınırlama, gerçek ihtiyaç çıkarsa ayrı bir iş olarak yapılacak).
swarm_registry = SwarmRegistry()
ground_operations = GroundOperationsService(
    pending_command_lookup=timeline_store.has_ready_task_for_aircraft,
)
simulation_twin = SimulationTwin()
command_service = CommandService(
    swarm_member_resolver=lambda swarm_id: swarm_registry.get(swarm_id).member_ids,
)
# /simulation/state ve /simulation/purge icin — UI/UX'teki AYNI "purge nesli"
# sayaci: istemciler bunu, kendi yerel state'lerinin hangi purge'den SONRA
# gecerli oldugunu anlamak icin karsilastirir.
simulation_purge_generation = 0


def _timeline_http_error(error: Exception) -> HTTPException:
    if isinstance(error, KeyError):
        return HTTPException(status_code=404, detail="Timeline task not found.")
    if isinstance(error, timeline_store.TimelineTaskConflict):
        return HTTPException(status_code=409, detail=str(error))
    return HTTPException(status_code=400, detail=str(error))


def _reconcile_timeline_tasks() -> None:
    """Copy authoritative simulator lifecycle state into durable timeline rows."""
    for task in timeline_store.list_tasks():
        mission_id = task.get("mission_id")
        if not mission_id or task["status"] in timeline_store.TERMINAL_STATUSES:
            continue
        entries = list(state.mission_command_log.get(mission_id, ()))
        entry = entries[-1] if entries else None
        if entry is None:
            mission_status = state.mission_statuses.get(mission_id, "")
            if isinstance(mission_status, str) and mission_status.startswith(("FAILED", "REJECTED")):
                timeline_store.complete_task(
                    task["id"], status="FAILED", mission_id=mission_id,
                    error=mission_status.split(":", 1)[-1].strip(),
                )
            continue
        status = entry.get("status")
        if status in {"PLANNED", "EXECUTING", "COMPLETED", "FAILED"} and status != task["status"]:
            timeline_store.complete_task(
                task["id"], status=status, mission_id=mission_id,
                error="" if status != "FAILED" else str(entry.get("error") or "Mission failed."),
                result={"backend_command_id": entry.get("id")},
            )


@router.get("/timeline/tasks")
async def api_timeline_tasks():
    _reconcile_timeline_tasks()
    return {"tasks": timeline_store.list_tasks()}


@router.post("/timeline/tasks")
async def api_timeline_task_create(payload: dict):
    try:
        return timeline_store.create_task(payload)
    except (timeline_store.TimelineTaskError, KeyError) as error:
        raise _timeline_http_error(error)


@router.patch("/timeline/tasks/{task_id}")
async def api_timeline_task_update(task_id: str, payload: dict):
    try:
        return timeline_store.update_task(task_id, payload)
    except (timeline_store.TimelineTaskError, KeyError) as error:
        raise _timeline_http_error(error)


@router.delete("/timeline/tasks/{task_id}")
async def api_timeline_task_cancel(task_id: str):
    try:
        return timeline_store.cancel_task(task_id)
    except (timeline_store.TimelineTaskError, KeyError) as error:
        raise _timeline_http_error(error)


@router.post("/timeline/tasks/{task_id}/claim")
async def api_timeline_task_claim(task_id: str):
    try:
        return timeline_store.claim_task(task_id)
    except (timeline_store.TimelineTaskError, KeyError) as error:
        raise _timeline_http_error(error)


@router.post("/timeline/tasks/{task_id}/complete")
async def api_timeline_task_complete(task_id: str, payload: dict):
    try:
        return timeline_store.complete_task(
            task_id,
            status=payload.get("status", ""),
            mission_id=payload.get("mission_id"),
            error=payload.get("error", ""),
            result=payload.get("result"),
        )
    except (timeline_store.TimelineTaskError, KeyError) as error:
        raise _timeline_http_error(error)

# ── Telemetri kare hızı (ROADMAP.md A1 / PERFORMANCE_EVIDENCE.md §1) ────────
# Fizik simülasyonu (simulation.py) 50Hz'de KALIYOR — burada değişen SADECE
# WS YAYIN kadansı. Ölçüldü: 50Hz'de 300 uçak ~37.350 MAVLink mesajı/sn
# üretiyordu, görsel ihtiyacın (~15-20Hz) 2-2.5 katı. Konum (GLOBAL_POSITION_
# INT) hâlâ HER telemetri tick'inde gönderilir (20Hz'de bile akıcı); pil/
# yakıt/rüzgar (SYS_STATUS/BATTERY_STATUS/WIND_COV) saniyeler mertebesinde
# değişen YAVAŞ alanlar olduğundan TELEMETRY_TICK_S'in kendisinden AYRI bir
# sayaçla ~1Hz'e seyreltilir (bkz. encode_swarm_mavlink_batch#include_slow_fields).
TELEMETRY_TICK_S = state.CONFIG.telemetry.tick_seconds  # 20Hz (önceki: 0.02 / 50Hz)
SLOW_FIELD_EVERY_N_TICKS = state.CONFIG.telemetry.slow_field_every_n_ticks  # ~1Hz


def _record_mission_request(mission_id: str, payload: MissionPayload, raw_body_bytes: int) -> None:
    """/debug/missions görünümü için payload'in küçük alanlarını ve büyük
    restricted-area geometrisinin özetini saklar. Sadece teşhis amaçlıdır.
    raw_body_bytes: FastAPI'nin Pydantic ile ayrıştırmadan ÖNCEKİ ham HTTP
    gövdesinin TAM bayt sayısı (request.body() ile alınır) — paket boyutu
    sorusuna dogru cevap icin."""
    debug_payload = payload.model_dump(exclude={"restricted_areas"})
    state.mission_requests[mission_id] = {
        "received_at": time.time(),
        "payload": debug_payload,
        "restricted_areas_summary": _restricted_areas_summary(payload.restricted_areas),
        "request_bytes": raw_body_bytes,
    }
    if len(state.mission_requests) > state.MISSION_REQUEST_LOG_MAX:
        oldest_id = next(iter(state.mission_requests))
        state.mission_requests.pop(oldest_id, None)
        # mission_statuses/mission_completed_at/mission_arrived_at/
        # mission_failure_geometry are ALSO keyed by mission_id and a fresh
        # one is created on every single /plan call (state.py's own header
        # comment on mission_requests notes every call mints a NEW mission_id)
        # — but unlike mission_requests, none of them was ever capped or
        # popped by cleanup_orphaned_missions (simulation.py deliberately
        # leaves them alone for /debug/missions history). Left uncapped they
        # grow for the entire life of the process, one entry per mission ever
        # planned. mission_requests is already the bounded master index for
        # this same debug history, so an id falling out of it is exactly the
        # signal that its /debug/missions entry is gone too — evict the same
        # id from the other four here instead of adding a second cap to track.
        state.mission_statuses.pop(oldest_id, None)
        state.mission_completed_at.pop(oldest_id, None)
        state.mission_arrived_at.pop(oldest_id, None)
        state.mission_failure_geometry.pop(oldest_id, None)
        state.mission_route_cache_stats.pop(oldest_id, None)
        state.mission_corridor_widening.pop(oldest_id, None)
        state.mission_client_aircraft_ids.pop(oldest_id, None)


def _infer_command_type(payload: MissionPayload) -> str:
    """payload.command_type verilmemisse (eski/bilmeyen cagiranlar icin
    geriye-donuk uyumluluk) geometriden kaba bir tahmin uretir — bkz.
    models.py#MissionPayload.command_type'in neden bunun GUVENILIR bir
    yerine gecmedigini aciklayan yorumu (Go to Point/Go to Target/RTB ucu
    ayni: bir goal koordinati, backend'den ayirt edilemez)."""
    if payload.command_type is not None:
        return payload.command_type
    if payload.orbit_center is not None:
        return "LOITER"
    if payload.waypoints:
        return "FOLLOW_ROUTE"
    return "GOTO_POINT"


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
    state.mission_client_aircraft_ids[mission_id] = list(
        payload.client_aircraft_ids or range(1, payload.N + 1)
    )
    # Timeline swim-lane komut kaydi — bkz. state.py#record_command notu.
    # aircraft_ids: bu YENI mission'in kendi 1-tabanli sysid'leri (1..N); bu
    # /plan cagrisinin GERCEK frontend UAV id'leriyle bir eslemesi yok, tipki
    # SwarmEngine'in kendisinin de bilmedigi gibi (bkz. ReformPayload'in AYNI
    # 1-tabanli konvansiyonu).
    state.record_command(
        mission_id, list(range(1, payload.N + 1)), _infer_command_type(payload),
        {
            "goal": payload.goal.model_dump(), "formation": payload.formation,
            "orbit_radius_m": payload.orbit_radius_m,
            # Store effective defaults, not raw None, so replaying a command
            # received from an older client cannot silently adopt newer UI
            # settings.
            "checkpoint_mode": payload.checkpoint_mode or "PASS_THROUGH",
            "checkpoint_capture_radius_m": (
                payload.checkpoint_capture_radius_m
                if payload.checkpoint_capture_radius_m is not None
                else state.CONFIG.validation_limits.default_checkpoint_capture_radius_m
            ),
            # Keep explicit None so timeline duplication can preserve the
            # original "no mission ceiling" choice.
            "mission_ceiling_msl": payload.mission_ceiling_msl,
        },
        status="PLANNED",
    )
    bg_tasks.add_task(plan_mission_task, mission_id, payload)
    return {"mission_id": mission_id, "status": "ACCEPTED"}


def _last_known_route_cache_stats() -> dict | None:
    """En son READY/FAILED olan mission'in worker-surecinden tasidigi cache
    anlik goruntusu (bkz. state.py#mission_route_cache_stats). /health BURADA
    canli sorgu YAPAMAZ: planlama HER ZAMAN ayri bir worker surecinde
    calisir (bkz. mission_tasks.py#plan_mission_task), ana surecin kendi
    uav_adapter._service'i hicbir zaman kurulmaz — dogrudan cagrilirsa
    (uav_adapter.route_cache_stats()) sessizce hep None doner. En yeni
    tamamlanmis mission'inkini gostermek, worker'lari GERCEK mission isiyle
    AYNI havuz kuyruguna ekstra bir "istatistik" gorevi sokup /health'i bir
    worker bosalana kadar bloklamaktan (uzun bir /plan sirasinda dakikalarca
    surebilir) cok daha guvenlidir."""
    for stats in reversed(state.mission_route_cache_stats.values()):
        if stats is not None:
            return stats
    return None


def _process_memory_stats() -> dict | None:
    if psutil is None:
        return None
    try:
        process = psutil.Process()
        memory = process.memory_info()
        child_rows = []
        for child in process.children(recursive=True):
            try:
                child_rows.append({
                    "pid": child.pid,
                    "rss_bytes": child.memory_info().rss,
                    "threads": child.num_threads(),
                })
            except (psutil.AccessDenied, psutil.NoSuchProcess):
                continue
        return {
            "pid": process.pid,
            "rss_bytes": memory.rss,
            "threads": process.num_threads(),
            "children": child_rows,
            "tree_rss_bytes": memory.rss + sum(row["rss_bytes"] for row in child_rows),
        }
    except (psutil.AccessDenied, psutil.NoSuchProcess):
        return None


@router.get("/health")
async def api_health():
    global_routing = uav_adapter.global_routing_status()
    return {
        "status": "ok",
        "build": state.BACKEND_BUILD,
        "active_missions": len(state.active_missions),
        "route_packets": len(state.mission_route_packets),
        "debug_packet_capture_enabled": state.DEBUG_PACKET_CAPTURE_ENABLED,
        "process_memory": _process_memory_stats(),
        "background_queues": background_queue_stats(),
        "planner_workers": state.PLANNING_POOL_WORKERS,
        "planner_max_tasks_per_child": state.PLANNING_MAX_TASKS_PER_CHILD,
        "route_core": {
            "engine": "uav",
            "planner_profile": uav_adapter.PLANNER_PROFILE,
            "dem_dir": str(uav_adapter.DEM_DIR),
            "dem_dir_exists": uav_adapter.DEM_DIR.exists(),
            "store": str(uav_adapter.STORE_PATH),
            "store_exists": uav_adapter.STORE_PATH.exists(),
            "store_role": (
                "legacy_fallback"
                if uav_adapter.PLANNER_PROFILE == "global"
                else "active"
            ),
            "artifact_dir": str(uav_adapter.UAV_PATHS.artifact_dir),
            "artifact_dir_exists": Path(uav_adapter.UAV_PATHS.artifact_dir).is_dir(),
            "regional_catalog": global_routing,
            "cache_note": (
                "Each planning worker process (see PLANNING_POOL_WORKERS) holds its "
                "own independent tile-blob/assembled-graph LRU cache, so there is no "
                "single live global number here. 'cache' below is the snapshot the "
                "most recently completed mission's worker reported — see this same "
                "mission's own entry on /debug/missions for the authoritative per-"
                "mission figure."
            ),
            "cache": _last_known_route_cache_stats(),
        },
    }


@router.get("/sim/time")
async def api_sim_time_get():
    return dict(state.sim_clock)


@router.post("/sim/time")
async def api_sim_time_set(payload: dict):
    """Sim hız çarpanı (0.1x-50x) ve pause kontrolü — bkz. simulation.py#
    simulation_loop. Örn: {"scale": 20} veya {"paused": true}. Tüm
    mission'ları etkiler."""
    scale = payload.get("scale")
    paused = payload.get("paused")
    if scale is not None:
        try:
            scale = float(scale)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="scale sonlu bir sayi olmali.")
        if not math.isfinite(scale) or scale <= 0:
            raise HTTPException(status_code=400, detail="scale pozitif sonlu bir sayi olmali.")
        state.sim_clock["scale"] = min(max(scale, state.SIM_TIME_SCALE_MIN), state.SIM_TIME_SCALE_MAX)
    if paused is not None:
        state.sim_clock["paused"] = bool(paused)
    return dict(state.sim_clock)


@router.post("/debug/inject/{mission_id}")
async def api_debug_inject(mission_id: str, payload: dict):
    """Demo arıza enjeksiyonu — bkz. SwarmEngine.inject_fault. Body:
    {"aircraft_id": 2, "failure": "MOTOR_FAILURE" | "GPS_LOSS" |
     "BATTERY_DROP" | "CLEAR", "value": 12.0 (ops., BATTERY_DROP yüzdesi)}.
    Alarm sistemi (alarms/) enjekte edilen arızayı GERÇEK telemetri
    sinyalleri üzerinden kendisi tespit eder — alarm burada elle üretilmez."""
    swarm = state.active_missions.get(mission_id)
    if swarm is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadi veya henuz hazir degil.")
    try:
        swarm.inject_fault(
            int(payload.get("aircraft_id", 0)),
            str(payload.get("failure", "")),
            payload.get("value"),
        )
    except (TypeError, ValueError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {
        "mission_id": mission_id,
        "aircraft_id": int(payload.get("aircraft_id", 0)),
        "failure": payload.get("failure"),
        "status": "injected",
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
        # Senkron cagri — sonuc hemen belli, tick-loop'ta bir ilerletme
        # hook'una gerek yok (bkz. simulation.py#_advance_command_log'un
        # sadece /plan'in ASENKRON PLANNED durumunu ilerlettigi notu).
        state.record_command(
            mission_id, payload.aircraft_ids, "REFORM",
            {"formation": payload.formation}, status="FAILED",
        )
        raise HTTPException(status_code=400, detail=str(e))
    state.record_command(
        mission_id, payload.aircraft_ids, "REFORM",
        {"formation": payload.formation}, status="COMPLETED",
    )
    return {
        "mission_id": mission_id,
        "formation": swarm.formation_name,
        "aircraft_ids": [i + 1 for i in swarm.active_uav_indices],
    }


@router.post("/plan/dive/{mission_id}")
async def api_immediate_dive(mission_id: str, payload: DivePayload):
    """Immediate Dive — api_reform_remaining ile AYNI senkron desen (yeni
    mission_id YARATMAZ, mevcut SwarmEngine'in ucus profilini degistirir).
    Yanit, GERCEK begin_dive() fizigiyle onceden hesaplanmis "trajectories"
    (aircraft_id -> lat/lon/alt dizisi) tasir — frontend telemetri
    gelmeden ONCE dalis izini cizebilir (bkz.
    docs/MISSION_COMMAND_CONTRACT.md #7)."""
    swarm = state.active_missions.get(mission_id)
    if swarm is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadi veya henuz hazir degil.")
    try:
        result = swarm.begin_immediate_dive(
            payload.aircraft_ids, payload.dive_angle_deg, payload.terminal_altitude_m,
        )
    except ValueError as e:
        state.record_command(
            mission_id, payload.aircraft_ids, "IMMEDIATE_DIVE",
            {"dive_angle_deg": payload.dive_angle_deg, "terminal_altitude_m": payload.terminal_altitude_m},
            status="FAILED",
        )
        raise HTTPException(status_code=400, detail=str(e))
    state.record_command(
        mission_id, payload.aircraft_ids, "IMMEDIATE_DIVE",
        {"dive_angle_deg": payload.dive_angle_deg, "terminal_altitude_m_by_aircraft": result["terminal_altitude_m"]},
        status="COMPLETED",
    )
    return {
        "mission_id": mission_id,
        "aircraft_ids": payload.aircraft_ids,
        "dive_angle_deg": payload.dive_angle_deg,
        # Keyed by aircraft id — each aircraft's terminal altitude is
        # relative to its OWN current altitude (see begin_immediate_dive's
        # docstring), so a formation diving together need not share one.
        "terminal_altitude_m": result["terminal_altitude_m"],
        "trajectories": result["trajectories"],
    }


@router.post("/plan/leave/{mission_id}")
async def api_leave_swarm(mission_id: str, payload: LeaveSwarmPayload):
    """Leave Swarm — api_reform_remaining/api_immediate_dive ile AYNI
    senkron desen (yeni mission_id YARATMAZ, mevcut SwarmEngine'in
    formasyonunu/ucus profilini degistirir). Yanit, ayrilan her ucagin
    GERCEK bekleme (holding pattern) merkezini (lat/lon) tasir — frontend
    bunu haritada gosterebilir (bkz. docs/MISSION_COMMAND_CONTRACT.md)."""
    swarm = state.active_missions.get(mission_id)
    if swarm is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadi veya henuz hazir degil.")
    try:
        result = swarm.leave_swarm(payload.aircraft_ids)
    except ValueError as e:
        state.record_command(
            mission_id, payload.aircraft_ids, "LEAVE_SWARM", {}, status="FAILED",
        )
        raise HTTPException(status_code=400, detail=str(e))
    state.record_command(
        mission_id, payload.aircraft_ids, "LEAVE_SWARM",
        {"hold_centers": result["hold_centers"]}, status="COMPLETED",
    )
    return {
        "mission_id": mission_id,
        "aircraft_ids": payload.aircraft_ids,
        "remaining_aircraft_ids": result["remaining_aircraft_ids"],
        "hold_centers": result["hold_centers"],
    }


@router.post("/plan/join/{mission_id}")
async def api_join_swarm(mission_id: str, payload: JoinSwarmPayload):
    """Join Swarm — REFORM/DIVE/LEAVE gibi senkron (yeni mission_id
    YARATMAZ), ama TEK degil IKI canli mission'i birden adresler:
    payload.source_mission_id'deki ucak(lar)i GERCEKTEN cikarip
    (aktif formasyondan cikarma + status="MERGED") mission_id'nin
    SwarmEngine'ine katar (bkz. physics.py#SwarmEngine.absorb_aircraft).
    CRS donusumu BURADA yapilir (iki mission FARKLI UTM bolgelerinde
    planlanmis olabilir) — absorb_aircraft'in KENDISI tek-CRS'li bir
    "leaf" metod olarak kalir, digerleri gibi."""
    target_swarm = state.active_missions.get(mission_id)
    if target_swarm is None:
        raise HTTPException(status_code=404, detail="Hedef mission bulunamadi veya henuz hazir degil.")
    source_swarm = state.active_missions.get(payload.source_mission_id)
    if source_swarm is None:
        raise HTTPException(status_code=404, detail="Kaynak mission bulunamadi veya henuz hazir degil.")
    if payload.source_mission_id == mission_id:
        raise HTTPException(status_code=400, detail="Kaynak ve hedef mission ayni olamaz.")

    indices = [int(aircraft_id) - 1 for aircraft_id in payload.aircraft_ids]
    for aircraft_id, idx in zip(payload.aircraft_ids, indices):
        if idx < 0 or idx >= source_swarm.N:
            raise HTTPException(
                status_code=400, detail=f"aircraft id {aircraft_id} kaynak mission'in bir parcasi degil."
            )
    not_flying = [
        aircraft_id for aircraft_id, idx in zip(payload.aircraft_ids, indices)
        if source_swarm.uavs[idx].status != "FLYING"
    ]
    if not_flying:
        state.record_command(
            payload.source_mission_id, payload.aircraft_ids, "JOIN_SWARM",
            {"target_mission_id": mission_id}, status="FAILED",
        )
        raise HTTPException(status_code=400, detail=f"aircraft {not_flying} katilmak icin ucuyor olmali.")

    incoming = []
    for idx in indices:
        uav = source_swarm.uavs[idx]
        lon, lat = source_swarm.geo_transformer.transform(uav.x, uav.y)
        x, y = target_swarm.geo_transformer.transform(lon, lat, direction="INVERSE")
        incoming.append({
            "x": x, "y": y, "z": uav.z, "yaw": uav.yaw, "speed": uav.speed,
            "battery": uav.battery, "fuel": uav.fuel,
        })

    try:
        new_sysids = target_swarm.absorb_aircraft(incoming, payload.formation)
    except ValueError as e:
        state.record_command(
            payload.source_mission_id, payload.aircraft_ids, "JOIN_SWARM",
            {"target_mission_id": mission_id}, status="FAILED",
        )
        raise HTTPException(status_code=400, detail=str(e))

    # Kaynak taraftaki kopyalar artik bu mission'in parcasi degil.
    # status="MERGED" (FLYING/READY/ERROR disinda yeni, terminal bir
    # durum) telemetry_rows/_update_separation/alarm degerlendirmesinin
    # onlari sessizce "ucmuyor" saymasini saglar — ozel bir kod dali
    # gerekmez, ayni "sadece status=='FLYING' sayilir" kurali her yerde
    # zaten gecerli. Kalan kaynak formasyonu (varsa) delik birakmadan
    # yeniden toplanir — reform_remaining'in AYNI reposition=False deseni.
    departing = set(indices)
    remaining_source_indices = [i for i in source_swarm.active_uav_indices if i not in departing]
    if remaining_source_indices:
        source_swarm.takeoff_line_active = False
        source_swarm.set_formation(source_swarm.cruise_formation_name, remaining_source_indices, reposition=False)
    else:
        source_swarm.active_uav_indices = []
    for idx in indices:
        source_swarm.uavs[idx].status = "MERGED"

    state.record_command(
        payload.source_mission_id, payload.aircraft_ids, "JOIN_SWARM",
        {"target_mission_id": mission_id, "target_aircraft_ids": new_sysids}, status="COMPLETED",
    )
    state.record_command(
        mission_id, new_sysids, "JOIN_SWARM",
        {"source_mission_id": payload.source_mission_id}, status="COMPLETED",
    )
    return {
        "mission_id": mission_id,
        "source_mission_id": payload.source_mission_id,
        "aircraft_ids": new_sysids,
        "formation": target_swarm.formation_name,
    }


@router.post("/plan/prefetch")
async def api_plan_prefetch(payload: dict):
    """P5: UI niyet on-yuklemesi — frontend ucak secilince start cevresini
    isitmak icin cagirir. Ates-et-unut; sozlesmeye EK, mevcut akislari degistirmez."""
    try:
        lat, lon = float(payload["lat"]), float(payload["lon"])
    except (KeyError, TypeError, ValueError):
        raise HTTPException(status_code=400, detail="lat/lon gerekli")
    return {"status": "ok", "accepted": submit_point_prefetch(lat, lon)}


@router.post("/plan/prefetch-zones")
async def api_plan_prefetch_zones(payload: dict):
    """Haritaya NFZ eklendiginde ilgili bolgeyi planlama oncesi isit."""
    features = payload.get("restricted_areas") or []
    if not isinstance(features, list):
        raise HTTPException(status_code=400, detail="restricted_areas liste olmali")
    return {"status": "ok", "accepted": submit_zone_prefetch(features), "zones": len(features)}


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
    return {"status": "ok", "accepted": submit_route_prefetch(pts), "points": len(pts)}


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
    # Son ~10 komut — Timeline swim-lane'in her telemetri tick'inde (2sn,
    # bkz. useBackendTelemetryEngine.js#poll) ZATEN cagirdigi bu uc noktaya
    # gomulur, yeni bir polling dongusu GEREKMEZ. Tam gecmis (50) icin
    # /plan/commands/{id}.
    commands = list(state.mission_command_log.get(mission_id, ()))[-10:]
    return {"mission_id": mission_id, "commands": commands, **swarm.get_derived_metrics()}


@router.get("/plan/commands/{mission_id}")
async def api_plan_commands(mission_id: str):
    """Timeline'in CommandDetailPanel/gecmis-kaydirma ihtiyaci icin tam
    (50 kayitlik) komut gecmisi — telemetry-extra'nin gomdugu son 10'dan
    fazlasi gerektiginde. mission_command_log'da hic kayit yoksa (henuz
    /plan/ /plan/reform hic cagrilmadiysa) bos liste doner, 404 ATILMAZ —
    "henuz komut yok" gecerli/beklenen bir durum, hata degil."""
    return {"mission_id": mission_id, "commands": list(state.mission_command_log.get(mission_id, ()))}


# mission_packet_log'a websocket_telemetry tarafından yakalanan ham paketleri
# /debug/missions sayfasının "Paket İzleyici" bölümüne döndürür — SADECE
# teşhis amaçlı, hiçbir uçuş/telemetri mantığını etkilemez.
@router.get("/debug/missions/{mission_id}/packets")
async def api_debug_mission_packets(mission_id: str):
    log = state.mission_packet_log.get(mission_id)
    if not log:
        return {"mission_id": mission_id, "packets": []}
    return {"mission_id": mission_id, "packets": list(log)}


def _physics_snapshot(uav) -> dict:
    """MAVLink telemetrisinin (ve /debug/missions/{id}/packets'in) hiç
    göstermediği ARA fizik durumu — roll/pitch/gamma/alpha ayrı ayrı
    görülebildiği için pitch'in gamma ile AYNI ŞEY olmadığı (bkz.
    angle_of_attack_rad) burada doğrudan doğrulanabilir."""
    return {
        "speed_mps": round(float(uav.speed), 3),
        "altitude_m": round(float(uav.z), 2),
        "vz_mps": round(float(uav.vz_mps), 3),
        "roll_deg": round(math.degrees(uav.roll), 3),
        "pitch_deg": round(math.degrees(uav.pitch), 3),
        "flight_path_angle_deg": round(math.degrees(uav.flight_path_angle), 3),
        "angle_of_attack_deg": round(math.degrees(uav.angle_of_attack), 3),
        "yaw_deg": round(math.degrees(uav.yaw), 3),
        "yaw_rate_deg_s": round(math.degrees(uav.yaw_rate), 3),
        "path_curvature_ahead_rad_m": round(float(uav.path_curvature_ahead), 6),
        "propulsion_power_w": round(propulsion_power_w(uav.speed, uav.vz_mps, uav.roll), 1),
        "fuel_rate_pct_s": round(float(uav.fuel_rate_pct_s), 5),
        "motor_rpm": round(float(uav.motor_rpm), 0),
        "battery_pct": round(float(uav.battery), 2),
        "fuel_pct": round(float(uav.fuel), 2),
        "separation_min_m": round(float(uav.separation_min_m), 1) if uav.separation_min_m is not None else None,
        "status": uav.status,
    }


@router.get("/debug/missions/{mission_id}/physics")
async def api_debug_mission_physics(mission_id: str):
    """O anki lider + tüm İHA'ların ara kinematik/enerji durumu — SADECE
    teşhis amaçlı, hiçbir uçuş/planlama mantığını etkilemez (bkz.
    _physics_snapshot). Aktif olmayan mission_id için 404 döner."""
    swarm = state.active_missions.get(mission_id)
    if swarm is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadi veya henuz hazir degil.")
    return {
        "mission_id": mission_id,
        "t": time.time(),
        "leader": _physics_snapshot(swarm.center_uav),
        "aircraft": [
            {"aircraftId": i + 1, **_physics_snapshot(uav)}
            for i, uav in enumerate(swarm.uavs)
        ],
    }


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
    preview_points_remaining = 512
    features = []
    for feature in restricted_areas:
        geometry = (feature or {}).get("geometry") or {}
        coords = geometry.get("coordinates") or []
        # Polygon: coordinates[0] = dış halka [[lon,lat], ...] — bkz.
        # zoneToRestrictedFeature (frontend/useHybridEngine.js).
        ring = coords[0] if coords else []
        preview_count = min(len(ring), 64, preview_points_remaining)
        if preview_count == len(ring):
            preview = ring
        elif preview_count > 1:
            last_index = len(ring) - 1
            preview = [
                ring[round(index * last_index / (preview_count - 1))]
                for index in range(preview_count)
            ]
        else:
            preview = ring[:preview_count]
        preview_points_remaining -= preview_count
        features.append({
            "name": (feature or {}).get("properties", {}).get("name", ""),
            "point_count": len(ring),
            "points_lonlat": preview,
            "points_truncated": preview_count < len(ring),
        })
    return features


def _build_mission_debug_row(mission_id: str, entry: dict) -> dict:
    """Tek bir mission_id icin /debug/missions/data satiri — hem toplu listede
    (api_debug_missions_data) hem de tek-mission JSON'unda (api_debug_mission_data,
    /debug/missions/{id} detay sayfasinin veri kaynagi) AYNI sekli uretmek icin
    ortak fonksiyona cikarildi; iki yerde kopyalanan mantik ayrisirsa (bkz.
    fleetValidation.js#DUPLICATE_SYSTEM_ID'nin save-gate/render-gate ayrisma
    hatasi) sessizce farkli veriler dönebilirdi."""
    payload = entry["payload"]
    alarm_count, alarm_max_severity = _mission_alarm_summary(mission_id)
    planning_duration_seconds = (
        round(state.mission_completed_at[mission_id] - entry["received_at"], 2)
        if mission_id in state.mission_completed_at else None
    )
    return {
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
        "restricted_areas": entry.get("restricted_areas_summary"),
        "orbit_center": payload.get("orbit_center"),
        "orbit_radius_m": payload.get("orbit_radius_m"),
        # Echo the effective mission-constraint request values in the existing
        # diagnostic row so operators can verify what a frontend dispatch
        # actually sent without exposing or duplicating the complete payload.
        "checkpoint_mode": payload.get("checkpoint_mode"),
        "checkpoint_capture_radius_m": payload.get("checkpoint_capture_radius_m"),
        "mission_ceiling_msl": payload.get("mission_ceiling_msl"),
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
        "planning_duration_seconds": planning_duration_seconds,
        # Backward-compatible name used by the older stable dashboard.
        # Keep the richer current field above as the canonical spelling.
        "planning_seconds": planning_duration_seconds,
        # O worker surecinin (bkz. state.py#mission_route_cache_stats yorumu)
        # tile-blob + assembled-graph LRU cache anlik goruntusu — bu mission
        # icin cache-hit'lerin gercekten planlama suresini kisaltip
        # kisaltmadigini gosterir. None: mission henuz READY/FAILED'e
        # ulasmadi VEYA aktif profil ResidentTileProvider mmap koprusunu
        # kullaniyor (bu yolun SQLiteTileProvider tabanli bir LRU'su yok).
        "route_cache_stats": state.mission_route_cache_stats.get(mission_id),
        # bkz. state.py#mission_corridor_widening yorumu — kac bacagin A*
        # icin koridoru genisletmek zorunda kaldigi (ve kac adim). None:
        # mission henuz READY'e ulasmadi (basarisiz bacaklar bu bilgiyi
        # bunun yerine kendi hata metinlerinde tasir, bkz. uav_adapter.py).
        "corridor_widening": state.mission_corridor_widening.get(mission_id),
    }


@router.get("/debug/missions/data")
async def api_debug_missions_data():
    rows = [_build_mission_debug_row(mission_id, entry) for mission_id, entry in state.mission_requests.items()]
    rows.reverse()  # en yeni mission en üstte
    return {"missions": rows}


# Tek mission'un /debug/missions/data satirini dogrudan dondurur — /debug/missions/{id}
# detay sayfasinin (DEBUG_MISSION_DETAIL_HTML) tum mission listesini cekip
# istemci tarafinda filtrelemesine gerek birakmaz. 404: mission_id hic /plan
# edilmemis (mission_requests'te yok) — "henuz yok" ile "var ama silindi" ayrimi
# mission_requests'in kendi MISSION_REQUEST_LOG_MAX kirpma davranisiyla ayni
# (bkz. _record_mission_request): eski bir mission id kirpilmissa burada da 404.
@router.get("/debug/missions/{mission_id}/data")
async def api_debug_mission_data(mission_id: str):
    entry = state.mission_requests.get(mission_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Mission bulunamadi (hic /plan edilmemis veya log'dan kirpilmis).")
    return _build_mission_debug_row(mission_id, entry)


@router.get("/debug/missions")
async def api_debug_missions_page():
    return Response(content=DEBUG_DASHBOARD_HTML, media_type="text/html")


@router.get("/debug/missions/{mission_id}")
async def api_debug_mission_detail_page(mission_id: str):
    return Response(content=DEBUG_MISSION_DETAIL_HTML, media_type="text/html")


@router.get("/debug/architecture")
async def api_debug_architecture_page():
    return Response(content=DEBUG_ARCHITECTURE_HTML, media_type="text/html")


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

    swarm = state.active_missions[mission_id]
    swarm.start_flight()
    _ws_client_attached(mission_id)
    log_event(
        "INFO",
        "telemetry",
        "websocket.connected",
        "A MAVLink telemetry client connected and mission flight started.",
        mission_id=mission_id,
        protocol="mavlink_v2",
        aircraft_count=len(swarm.uavs),
        telemetry_interval_seconds=TELEMETRY_TICK_S,
        connected_clients=state.mission_ws_clients.get(mission_id, 0),
    )

    try:
        tick = 0
        # Fixed-rate scheduler: target the NEXT tick's absolute timestamp
        # rather than sleeping TELEMETRY_TICK_S after each send. A plain
        # "do work, then sleep(TICK)" loop drifts by however long the work
        # itself took (measured: ~58ms real cadence against a 50ms/20Hz
        # target — encode+send+capture eating ~8ms that was never
        # subtracted). If we fall behind by more than one tick (a slow
        # frame, GC pause, etc.) we resync to now rather than firing a burst
        # of catch-up frames back-to-back.
        next_tick_at = time.perf_counter()
        while True:
            # bkz. dosya başı TELEMETRY_TICK_S/SLOW_FIELD_EVERY_N_TICKS notu
            # (ROADMAP.md A1) — pil/yakıt/rüzgar sadece her N'inci tick'te.
            mission_status = state.mission_statuses.get(mission_id, "")
            if isinstance(mission_status, str) and mission_status.startswith("FAILED"):
                await websocket.close(code=1011, reason="mission_failed")
                break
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
                log_event(
                    "INFO",
                    "telemetry",
                    "websocket.mission_completed",
                    "The mission reached its destination; the telemetry socket is closing cleanly.",
                    mission_id=mission_id,
                    protocol="mavlink_v2",
                    close_code=1000,
                )
                await websocket.close(code=1000, reason="mission_completed")
                break

            next_tick_at += TELEMETRY_TICK_S
            sleep_for = next_tick_at - time.perf_counter()
            if sleep_for > 0:
                await asyncio.sleep(sleep_for)
            else:
                next_tick_at = time.perf_counter()

    except WebSocketDisconnect as disconnect:
        log_event(
            "INFO",
            "telemetry",
            "websocket.disconnected",
            "A MAVLink telemetry client disconnected.",
            mission_id=mission_id,
            protocol="mavlink_v2",
            close_code=disconnect.code,
        )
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

    swarm = state.active_missions[mission_id]
    swarm.start_flight()
    _ws_client_attached(mission_id)
    log_event(
        "INFO",
        "telemetry",
        "websocket.connected",
        "A JSON telemetry client connected and mission flight started.",
        mission_id=mission_id,
        protocol="json",
        aircraft_count=len(swarm.uavs),
        telemetry_interval_seconds=TELEMETRY_TICK_S,
        connected_clients=state.mission_ws_clients.get(mission_id, 0),
    )

    try:
        next_tick_at = time.perf_counter()
        while True:
            mission_status = state.mission_statuses.get(mission_id, "")
            if isinstance(mission_status, str) and mission_status.startswith("FAILED"):
                await websocket.close(code=1011, reason="mission_failed")
                break
            await websocket.send_text(json.dumps(swarm.telemetry_rows()))
            if swarm.is_finished:
                await websocket.close(code=1000, reason="mission_completed")
                break
            next_tick_at += 0.05
            sleep_for = next_tick_at - time.perf_counter()
            if sleep_for > 0:
                await asyncio.sleep(sleep_for)
            else:
                next_tick_at = time.perf_counter()
    except WebSocketDisconnect as disconnect:
        log_event(
            "INFO",
            "telemetry",
            "websocket.disconnected",
            "A JSON telemetry client disconnected.",
            mission_id=mission_id,
            protocol="json",
            close_code=disconnect.code,
        )
    finally:
        _ws_client_detached(mission_id)


# ── Ground operations (bkz. ground_operations.py) ───────────────────────────
@router.get("/ground/infrastructure")
async def api_ground_infrastructure():
    """Static staging aprons, taxi graph and runway definitions."""
    return {"sites": ground_operations.infrastructure()}


@router.get("/ground/aircraft")
async def api_ground_aircraft():
    return {
        "aircraft": ground_operations.aircraft_states(),
        "runways": ground_operations.runway_statuses(),
        "staging_zones": ground_operations.staging_zone_statuses(),
        "history": ground_operations.audit_history(),
    }


@router.get("/ground/taxi-options")
async def api_ground_taxi_options(aircraft_id: list[str] | None = None):
    """Backend-defined taxi graph choices and each aircraft's valid hold-shorts."""
    return ground_operations.taxi_options(aircraft_id)


@router.get("/ground/status")
async def api_ground_status():
    return {
        "aircraft": ground_operations.aircraft_states(),
        "runways": ground_operations.runway_statuses(),
        "staging_zones": ground_operations.staging_zone_statuses(),
        "history": ground_operations.audit_history(),
    }


@router.patch("/ground/staging-zones/{staging_zone_id}")
async def api_update_ground_staging_zone(staging_zone_id: str, payload: StagingZoneUpdateRequest):
    """Update the simulated staging-zone design only; no aircraft is moved."""
    try:
        return ground_operations.update_staging_zone(staging_zone_id, payload)
    except GroundOperationError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/ground/aircraft/stage")
async def api_stage_ground_aircraft(payload: StageAircraftRequest):
    try:
        return ground_operations.stage_aircraft(payload)
    except GroundOperationError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/ground/aircraft/engage-command")
async def api_engage_ground_command(payload: GroundEngageCommandRequest):
    """UI/simulation lifecycle bridge. It does not send anything to a vehicle."""
    try:
        return {"aircraft": ground_operations.engage_command(payload)}
    except GroundOperationError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


# ── Simulation twin (bkz. simulation_twin.py) ───────────────────────────────
class SimulationFleetPayload(BaseModel):
    aircraft: list[dict] = []


@router.put("/simulation/fleet")
async def api_simulation_fleet(payload: SimulationFleetPayload):
    """Register map/fleet entities with the digital twin; no physical transport."""
    try:
        return {"aircraft": simulation_twin.register(payload.aircraft)}
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid simulation fleet: {exc}") from exc


@router.get("/simulation/state")
async def api_simulation_state():
    """Authoritative command-route/state projection consumed by map and fleet UI."""
    return {**simulation_twin.snapshot(), "purge_generation": simulation_purge_generation}


@router.post("/simulation/fault/{aircraft_id}")
async def api_simulation_fault(aircraft_id: str, payload: dict):
    try:
        simulation_twin.set_fault(aircraft_id, payload.get("fault"))
        return {**simulation_twin.snapshot(), "purge_generation": simulation_purge_generation}
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/simulation/reset")
async def api_simulation_reset(payload: dict):
    """Clear only volatile simulation state. Airport/runway/staging geometry survives.

    NOT: bu proto dalinda mission_terminal_states/mission_ws_connections gibi
    UI/UX'in daha genis retention sistemi (bkz. state.py'deki DECIDED (merge)
    notu — bilincli olarak eklenmedi) yok, o
    yuzden burada UI/UX'in reset'inin temizledigi o alanlar zaten mevcut
    degil — sadece bu dalda GERCEKTEN var olan mission/aircraft/swarm/command
    durumu temizlenir.
    """
    if payload.get("confirm") is not True:
        raise HTTPException(status_code=400, detail="RESET_CONFIRMATION_REQUIRED")
    global swarm_registry, ground_operations, command_service
    state.active_missions.clear()
    state.mission_statuses.clear()
    state.mission_route_packets.clear()
    state.mission_followed_route_packets.clear()
    state.mission_requests.clear()
    state.mission_failure_geometry.clear()
    simulation_twin.reset()
    swarm_registry = SwarmRegistry()
    ground_operations = GroundOperationsService(
        pending_command_lookup=timeline_store.has_ready_task_for_aircraft,
    )
    command_service = CommandService(swarm_member_resolver=lambda swarm_id: swarm_registry.get(swarm_id).member_ids)
    return {"reset": True, "aircraft": 0, "swarms": 0, "commands": 0}


@router.post("/simulation/purge")
async def api_simulation_purge(payload: dict):
    """Irreversibly remove every loaded digital-twin and ground-system record."""
    if payload.get("confirm") is not True:
        raise HTTPException(status_code=400, detail="PURGE_CONFIRMATION_REQUIRED")
    global swarm_registry, ground_operations, command_service, simulation_purge_generation
    state.active_missions.clear()
    state.mission_statuses.clear()
    state.mission_route_packets.clear()
    state.mission_followed_route_packets.clear()
    state.mission_requests.clear()
    state.mission_failure_geometry.clear()
    simulation_twin.reset()
    simulation_purge_generation += 1
    swarm_registry = SwarmRegistry()
    ground_operations = GroundOperationsService(
        sites=[],
        pending_command_lookup=timeline_store.has_ready_task_for_aircraft,
    )
    command_service = CommandService(swarm_member_resolver=lambda swarm_id: swarm_registry.get(swarm_id).member_ids)
    return {"purged": True, "aircraft": 0, "swarms": 0, "commands": 0, "ground_sites": 0}


# ── Backend-authoritative command queue (bkz. command_service.py) ──────────
@router.post("/commands", status_code=202)
async def api_submit_command(payload: CommandCreateRequest):
    """Create a backend-authoritative command envelope."""
    try:
        return command_service.submit(payload)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except CommandStateVersionConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except CommandConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get("/commands/timeline")
async def api_command_timeline(after_event_id: int = 0):
    """Global replay, including commands that do not yet own a mission."""
    return {
        "events": command_service.events(after_event_id=after_event_id),
        "state_version": command_service.state_version(),
        "sim_time": time.time(),
    }


@router.patch("/commands/{command_id}")
async def api_reschedule_command(command_id: str, payload: CommandRescheduleRequest):
    try:
        return command_service.reschedule(command_id, payload)
    except CommandNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"Command {exc} was not found.") from exc
    except CommandConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get("/commands/{command_id}")
async def api_get_command(command_id: str):
    try:
        return command_service.get(command_id)
    except CommandNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"Command {exc} was not found.") from exc


@router.post("/commands/{command_id}/cancel")
async def api_cancel_command(command_id: str):
    try:
        # Timeline route cancellation must stop both backend layers. The
        # operation service returns the aircraft to a fixed loiter; the twin
        # clears its geometry so polling cannot redraw a cancelled route.
        twin_aircraft_ids = simulation_twin.cancel_command(command_id)
        if twin_aircraft_ids:
            ground_operations.abort_airborne_command(
                command_id, twin_aircraft_ids, time.time(), "COMMAND_CANCELLED",
            )
        ground_events = ground_operations.cancel_command(command_id)
        for ground_event in ground_events:
            command_service.phase(
                ground_event.command_id, ground_event.phase.value,
                aircraft_id=ground_event.aircraft_id,
                runway_id=ground_event.runway_id,
                reason="COMMAND_CANCELLED",
            )
        return command_service.cancel(command_id)
    except CommandNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"Command {exc} was not found.") from exc
    except (CommandConflictError, GroundOperationError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get("/missions/{mission_id}/timeline")
async def api_mission_timeline(mission_id: str, after_event_id: int = 0):
    return {"mission_id": mission_id, "events": command_service.events(mission_id, after_event_id)}


# TODO(merge): UI/UX-timeline+sidebar (kinematik/main.py, `validate_swarm_plan_binding`)
# validated a /plan payload's `swarm_id` against this registry before
# planning began; not ported here because proto's MissionPayload (models.py)
# has no `swarm_id` field at all yet, and adding one is a larger, separate
# design decision than porting these already-existing service endpoints (see
# validation.py's own TODO(merge), which has the exact function body to add
# once MissionPayload grows that field).


@router.post("/plan/{mission_id}/cancel")
async def api_cancel_plan(mission_id: str):
    """Cancel an active or queued mission and reclaim its live simulation state.

    Simplified port of UI/UX's `_cancel_mission` (see state.py's DECIDED (merge) note):
    this proto branch does not have UI/UX's terminal-state retention system
    (mission_terminal_states/mission_ws_connections/_evict_mission), only the
    simpler orphan-grace mechanism (mission_ws_clients/mission_orphaned_at,
    consumed by simulation.py#cleanup_orphaned_missions). A queued/planning
    mission cannot be interrupted mid-flight in a worker process either way
    (plan_mission_task will simply overwrite this CANCELLED status once its
    worker returns) — same limitation UI/UX had. A mission is only evicted
    from active_missions immediately if no telemetry WebSocket is currently
    streaming it, so a live client never has its SwarmEngine pulled out from
    under it; otherwise cleanup_orphaned_missions reclaims it once the last
    client disconnects, same as any other mission end-of-life.
    """
    known = mission_id in state.mission_statuses or mission_id in state.active_missions
    if not known:
        raise HTTPException(status_code=404, detail="Mission bulunamadi.")
    current_status = state.mission_statuses.get(mission_id, "")
    if isinstance(current_status, str) and (
        current_status == "CANCELLED" or current_status.startswith(("FAILED", "REJECTED", "ARRIVED"))
    ):
        raise HTTPException(status_code=409, detail="MISSION_ALREADY_TERMINAL")
    state.mission_statuses[mission_id] = "CANCELLED"
    evicted = False
    if mission_id in state.active_missions and state.mission_ws_clients.get(mission_id, 0) == 0:
        state.active_missions.pop(mission_id, None)
        state.mission_route_packets.pop(mission_id, None)
        state.mission_followed_route_packets.pop(mission_id, None)
        state.mission_orphaned_at.pop(mission_id, None)
        evicted = True
    return {"mission_id": mission_id, "status": "CANCELLED", "evicted": evicted}


# ── Swarm registry (bkz. swarm_registry.py) ─────────────────────────────────
@router.post("/swarms/membership-transfer")
async def api_transfer_swarm_member(payload: TransferSwarmMemberRequest):
    """Move an aircraft between two idle swarms as one backend transaction."""
    try:
        source, target = swarm_registry.transfer_member(payload)
        return {"source": source, "target": target}
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (SwarmConflictError, SwarmStateVersionConflict) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/swarms", response_model=SwarmRecord, status_code=201)
async def api_create_swarm(payload: CreateSwarmRequest):
    """Manuel sürü oluşturma. Üyelik backend registry'sinde atomik tutulur."""
    try:
        return swarm_registry.create_manual(payload)
    except SwarmConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get("/swarms", response_model=list[SwarmRecord])
async def api_list_swarms():
    return swarm_registry.list()


@router.get("/swarms/{swarm_id}", response_model=SwarmRecord)
async def api_get_swarm(swarm_id: str):
    try:
        return swarm_registry.get(swarm_id)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put("/swarms/{swarm_id}/members", response_model=SwarmRecord)
async def api_replace_swarm_members(swarm_id: str, payload: ReplaceSwarmMembersRequest):
    """Atomically replace an idle swarm's complete membership."""
    try:
        return swarm_registry.replace_members(swarm_id, payload)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (SwarmConflictError, SwarmStateVersionConflict) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get("/swarms/{swarm_id}/telemetry")
async def api_swarm_telemetry(swarm_id: str):
    """Authoritative swarm identity plus the latest simulated telemetry snapshot."""
    try:
        record = swarm_registry.get(swarm_id)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    mission_id = record.active_mission_id
    mission = state.active_missions.get(mission_id) if mission_id else None
    rows = mission.telemetry_rows() if mission is not None else []
    telemetry = [
        {"aircraft_id": aircraft_id, "sample": row}
        for aircraft_id, row in zip(record.member_ids, rows)
    ]
    return {
        "swarm_id": record.swarm_id,
        "mission_id": mission_id,
        "lifecycle_state": record.lifecycle_state,
        "leader_id": record.leader_id,
        "telemetry": telemetry,
    }


@router.patch("/swarms/{swarm_id}", response_model=SwarmRecord)
async def api_update_swarm(swarm_id: str, payload: UpdateSwarmRequest):
    try:
        return swarm_registry.update(swarm_id, payload)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (SwarmConflictError, SwarmStateVersionConflict) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.delete("/swarms/{swarm_id}", response_model=SwarmRecord)
async def api_disband_swarm(swarm_id: str, expected_state_version: int | None = None):
    try:
        return swarm_registry.disband(swarm_id, expected_state_version)
    except SwarmNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except SwarmStateVersionConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


# DECIDED (merge): UI/UX-timeline+sidebar (kinematik/main.py) also exposed
# GET /debug/performance, backed by a performance_metrics/performance_counters
# system (performance_snapshot()) that was bundled with the terminal-state
# retention system this proto branch intentionally did NOT adopt (see
# state.py — no reader anywhere in the current codebase for either system).
# Not ported: it has no dependency on
# ground_operations/simulation_twin/command_service/swarm_registry (this
# block's actual subject), and porting it alone would mean reintroducing half
# of the retention system's bookkeeping (performance_counters
# ["telemetry_ws_connections"] is updated by _open_mission_stream/
# _close_mission_stream, which do not exist here) for one unused debug
# endpoint. Revisit only if a real need for it shows up.
