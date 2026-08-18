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

import flight_state
import state
import timeline_store
from console_logging import console_event_line, log_event, log_trace_event, write_remote_session_line
from debug_dashboard import DEBUG_ARCHITECTURE_HTML, DEBUG_DASHBOARD_HTML, DEBUG_MISSION_DETAIL_HTML
from mavlink_codec import capture_swarm_packet_snapshot, encode_swarm_mavlink_batch
from mission_tasks import (
    background_queue_stats,
    plan_mission_task,
    submit_point_prefetch,
    submit_route_prefetch,
    submit_zone_prefetch,
)
from models import (
    POST_TAKEOFF_BEHAVIOR_OPTIONS,
    DivePayload,
    JoinSwarmPayload,
    LeaveSwarmPayload,
    MissionPayload,
    ReformPayload,
    ResetFlightStatePayload,
)
from physics import propulsion_power_w
import uav_adapter
from validation import validate_mission_payload

router = APIRouter()


def _timeline_http_error(error: Exception) -> HTTPException:
    if isinstance(error, KeyError):
        return HTTPException(status_code=404, detail="Timeline task not found.")
    if isinstance(error, timeline_store.TimelineTaskConflict):
        return HTTPException(status_code=409, detail=str(error))
    return HTTPException(status_code=400, detail=str(error))


def _flight_state_http_error(error: flight_state.IllegalFlightStateTransition) -> HTTPException:
    # Structured body (not just detail=str(error)) — a frontend catch block
    # needs aircraft_id/command_type/current_state as DATA to build its own
    # UI (which aircraft, what was rejected, why), not just a pre-formatted
    # Turkish sentence it would have to parse back apart.
    return HTTPException(status_code=409, detail={
        "message": str(error),
        "aircraft_id": error.aircraft_id,
        "command_type": error.command_type,
        "current_state": error.current_state,
    })


def _reconcile_timeline_tasks() -> None:
    """Copy authoritative simulator lifecycle state into durable timeline rows.

    Synchronous (calls timeline_store's blocking file I/O directly) — every
    caller MUST run this via `await asyncio.to_thread(_reconcile_timeline_tasks)`,
    never call it directly from an `async def` route body. See timeline_store.py's
    `_persist` for why: on this OneDrive-synced deployment, `os.replace` can
    retry up to `_REPLACE_RETRY_ATTEMPTS` times with a synchronous `time.sleep`
    between attempts — up to ~3s where, if run inline on the event loop, EVERY
    WebSocket telemetry tick and HTTP request across ALL connected clients
    would freeze, not just this one request. Offloading to a worker thread
    keeps the event loop free while timeline_store's own `threading.RLock`
    still correctly serializes concurrent calls (it's thread-safe by design,
    unaffected by which thread each call happens to run on).
    """
    for task in timeline_store.list_tasks():
        mission_id = task.get("mission_id")
        if not mission_id or task["status"] in timeline_store.TERMINAL_STATUSES:
            continue
        entries = list(state.mission_command_log.get(mission_id, ()))
        entry = entries[-1] if entries else None
        if entry is None:
            mission_status = state.mission_statuses.get(mission_id, "")
            if isinstance(mission_status, str) and mission_status.startswith(("FAILED", "REJECTED")):
                terminal_status = "REJECTED" if mission_status.startswith("REJECTED") else "FAILED"
                timeline_store.complete_task(
                    task["id"], status=terminal_status, mission_id=mission_id,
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
    # See _reconcile_timeline_tasks's own docstring — this endpoint is polled
    # by the frontend (per docs/SELECTIVE_FEATURE_PORT_MIGRATION_REPORT.md),
    # so an inline blocking persist here would periodically freeze every
    # other client's telemetry too, not just this poller's own response.
    await asyncio.to_thread(_reconcile_timeline_tasks)
    return {"tasks": await asyncio.to_thread(timeline_store.list_tasks)}


@router.post("/timeline/tasks")
async def api_timeline_task_create(payload: dict):
    try:
        return await asyncio.to_thread(timeline_store.create_task, payload)
    except (timeline_store.TimelineTaskError, KeyError) as error:
        raise _timeline_http_error(error)


@router.patch("/timeline/tasks/{task_id}")
async def api_timeline_task_update(task_id: str, payload: dict):
    try:
        patch = {key: value for key, value in payload.items() if key != "expected_state_version"}
        return await asyncio.to_thread(
            timeline_store.update_task,
            task_id, patch, expected_state_version=payload.get("expected_state_version"),
        )
    except (timeline_store.TimelineTaskError, KeyError) as error:
        raise _timeline_http_error(error)


@router.delete("/timeline/tasks/{task_id}")
async def api_timeline_task_cancel(task_id: str, expected_state_version: int | None = None):
    try:
        return await asyncio.to_thread(
            timeline_store.cancel_task, task_id, expected_state_version=expected_state_version,
        )
    except (timeline_store.TimelineTaskError, KeyError) as error:
        raise _timeline_http_error(error)


@router.post("/timeline/tasks/{task_id}/claim")
async def api_timeline_task_claim(task_id: str, expected_state_version: int | None = None):
    try:
        return await asyncio.to_thread(
            timeline_store.claim_task, task_id, expected_state_version=expected_state_version,
        )
    except (timeline_store.TimelineTaskError, KeyError) as error:
        raise _timeline_http_error(error)


@router.post("/timeline/tasks/{task_id}/complete")
async def api_timeline_task_complete(task_id: str, payload: dict):
    try:
        return await asyncio.to_thread(
            timeline_store.complete_task,
            task_id,
            status=payload.get("status", ""),
            mission_id=payload.get("mission_id"),
            error=payload.get("error", ""),
            result=payload.get("result"),
            expected_state_version=payload.get("expected_state_version"),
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


def _resolve_client_ids(mission_id: str, sysids: list[int]) -> list:
    """Mission-ici 1-tabanli sysid'leri (ReformPayload/DivePayload/
    LeaveSwarmPayload'in tasidigi TEK format) flight_state.py'nin bekledigi
    kararli client_aircraft_id'lere cevirir (bkz. state.py#
    mission_client_aircraft_ids). Roster kisa/eksikse (client_aircraft_ids
    hic gonderilmemis eski bir /plan) o sysid'i OLDUGU GIBI kullanir — ayni
    api_plan'in kendi fallback'i (range(1, N+1)) gibi, flight-state izlemesi
    o ucak icin sadece daha az kararli (sysid-bazli) olur, kirilmaz."""
    roster = state.mission_client_aircraft_ids.get(mission_id, [])
    return [roster[sysid - 1] if 0 <= sysid - 1 < len(roster) else sysid for sysid in sysids]


@router.post("/plan")
async def api_plan(payload: MissionPayload, request: Request, bg_tasks: BackgroundTasks):
    raw_body = await request.body()
    mission_id = str(uuid.uuid4())[:8]  # Örn: 'a1b2c3d4'
    _record_mission_request(mission_id, payload, len(raw_body))
    command_type = _infer_command_type(payload)
    client_ids = list(payload.client_aircraft_ids or range(1, payload.N + 1))
    # "Received" — logged BEFORE validation/legality can reject the request,
    # so a request that never makes it to ACCEPTED still leaves a trace of
    # exactly what the frontend sent (see docs/MISSION_COMMAND_CONTRACT.md's
    # "Frontend<->backend dispatch logging" note) — this is the only point
    # that has the RAW client_aircraft_ids/N the frontend actually asked for,
    # to diagnose "N aircraft selected but the backend only moved a subset."
    log_event(
        "INFO", "mission", "plan.received",
        "Received a /plan request.",
        mission_id=mission_id, command_type=command_type, n=payload.N,
        client_aircraft_ids=client_ids, formation=payload.formation,
        start=payload.start.model_dump(), goal=payload.goal.model_dump(),
        waypoint_count=len(payload.waypoints or []),
    )
    try:
        validate_mission_payload(payload)
    except ValueError as e:
        state.mission_statuses[mission_id] = f"REJECTED: {e}"
        log_event(
            "WARNING", "mission", "plan.rejected_by_validation", str(e),
            mission_id=mission_id, client_aircraft_ids=client_ids,
        )
        raise HTTPException(status_code=400, detail=str(e))
    try:
        flight_state.check_command_legal(client_ids, command_type)
    except flight_state.IllegalFlightStateTransition as e:
        state.mission_statuses[mission_id] = f"REJECTED: {e}"
        log_event(
            "WARNING", "mission", "plan.rejected_by_flight_state", str(e),
            mission_id=mission_id, client_aircraft_ids=client_ids, command_type=command_type,
        )
        raise _flight_state_http_error(e)
    state.mission_statuses[mission_id] = "ACCEPTED"
    state.mission_client_aircraft_ids[mission_id] = client_ids
    flight_state.transition(client_ids, command_type, mission_id)
    # Timeline swim-lane komut kaydi — bkz. state.py#record_command notu.
    # aircraft_ids: bu YENI mission'in kendi 1-tabanli sysid'leri (1..N); bu
    # /plan cagrisinin GERCEK frontend UAV id'leriyle bir eslemesi yok, tipki
    # SwarmEngine'in kendisinin de bilmedigi gibi (bkz. ReformPayload'in AYNI
    # 1-tabanli konvansiyonu).
    state.record_command(
        mission_id, list(range(1, payload.N + 1)), command_type,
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
    log_event(
        "INFO", "mission", "plan.response",
        "Sending the /plan response.",
        mission_id=mission_id, status="ACCEPTED", client_aircraft_ids=client_ids,
    )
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


@router.get("/takeoff/behaviors")
async def api_takeoff_behaviors():
    """Post-takeoff behavior catalog — see models.py#POST_TAKEOFF_BEHAVIOR_OPTIONS's
    header comment. The frontend's TakeoffBehaviorModal.jsx fetches this
    instead of hardcoding its own copy of MissionPayload.post_takeoff_behavior's
    values/labels, so a backend that adds/renames/removes an option is
    reflected in the UI without a matching frontend deploy."""
    return {"post_takeoff_behaviors": list(POST_TAKEOFF_BEHAVIOR_OPTIONS)}


# Frontend/browser log shipping (bkz. Code/frontend/src/engine/sessionLogger.js)
# — a browser tab cannot write files directly, so it batches its own
# console-style events client-side and periodically POSTs them here, which
# persists them into the SAME logs/<component>/session-<id>/*.log tree the
# backend writes its own events into (bkz. console_logging.py#
# write_remote_session_line) — grepping across every component's logs for
# one request/session works the same way regardless of which side actually
# wrote the line. One request is one flushed client-side buffer, capped
# well below MAX_REQUEST_BODY_BYTES already — this cap is about not letting
# a single ingest call block the event loop iterating an unbounded list, a
# separate concern from raw byte size.
_MAX_LOG_INGEST_ENTRIES = 500


@router.post("/logs/ingest")
async def api_logs_ingest(payload: dict):
    component = str(payload.get("component") or "frontend")
    session_id = str(payload.get("session_id") or "unknown")
    entries = payload.get("entries")
    if not isinstance(entries, list):
        raise HTTPException(status_code=400, detail="entries must be a list.")
    accepted = 0
    for entry in entries[:_MAX_LOG_INGEST_ENTRIES]:
        if not isinstance(entry, dict):
            continue
        level = str(entry.get("level") or "INFO")
        category = str(entry.get("category") or "debug")
        event = str(entry.get("event") or "client.event")
        message = str(entry.get("message") or "")
        raw_context = entry.get("context")
        context = raw_context if isinstance(raw_context, dict) else {}
        try:
            line = console_event_line(level, category, event, message, component=component, **context)
        except (ValueError, TypeError):
            # Bad level string, or a context field name that collides with
            # console_event_line's own parameters (e.g. a client sending
            # context={"subsystem": ...}) — skip just this one malformed
            # entry rather than failing the whole batch over it.
            continue
        write_remote_session_line(component, session_id, level, category, line)
        accepted += 1
    return {"accepted": accepted, "received": len(entries)}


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
    if scale is not None or paused is not None:
        # Affects EVERY active mission at once (see this endpoint's own
        # docstring) — worth its own log line since a paused/sped-up
        # simulation showing "stale" telemetry can otherwise look like a
        # real bug rather than an intentional debug control.
        log_event(
            "WARNING", "simulation", "sim_time.changed", "Simulation clock was changed — affects every active mission.",
            scale=state.sim_clock["scale"], paused=state.sim_clock["paused"],
        )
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
    aircraft_id = int(payload.get("aircraft_id", 0))
    failure = str(payload.get("failure", ""))
    try:
        swarm.inject_fault(aircraft_id, failure, payload.get("value"))
    except (TypeError, ValueError) as e:
        log_event(
            "WARNING", "simulation", "fault_injection.rejected", str(e),
            mission_id=mission_id, aircraft_id=aircraft_id, failure=failure,
        )
        raise HTTPException(status_code=400, detail=str(e))
    # Deliberately WARNING, not INFO — this corrupts real simulation state
    # (motor failure/GPS loss/battery drop) for a demo/test; the log trail
    # matters most when someone forgets it was injected and something looks
    # wrong later.
    log_event(
        "WARNING", "simulation", "fault_injection.applied", "A fault was injected into a live mission.",
        mission_id=mission_id, aircraft_id=aircraft_id, failure=failure, value=payload.get("value"),
    )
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
    client_ids = _resolve_client_ids(mission_id, payload.aircraft_ids)
    try:
        flight_state.check_command_legal(client_ids, "REFORM")
    except flight_state.IllegalFlightStateTransition as e:
        state.record_command(
            mission_id, payload.aircraft_ids, "REFORM",
            {"formation": payload.formation}, status="FAILED",
        )
        log_event(
            "WARNING", "mission", "reform.rejected_by_flight_state", str(e),
            mission_id=mission_id, client_aircraft_ids=client_ids, formation=payload.formation,
        )
        raise _flight_state_http_error(e)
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
        log_event(
            "WARNING", "mission", "reform.rejected", str(e),
            mission_id=mission_id, client_aircraft_ids=payload.aircraft_ids, formation=payload.formation,
        )
        raise HTTPException(status_code=400, detail=str(e))
    flight_state.transition(client_ids, "REFORM", mission_id)
    state.record_command(
        mission_id, payload.aircraft_ids, "REFORM",
        {"formation": payload.formation}, status="COMPLETED",
    )
    log_event(
        "INFO", "mission", "reform.completed", "Reform command completed.",
        mission_id=mission_id, client_aircraft_ids=payload.aircraft_ids, formation=payload.formation,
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
    client_ids = _resolve_client_ids(mission_id, payload.aircraft_ids)
    try:
        flight_state.check_command_legal(client_ids, "IMMEDIATE_DIVE")
    except flight_state.IllegalFlightStateTransition as e:
        state.record_command(
            mission_id, payload.aircraft_ids, "IMMEDIATE_DIVE",
            {"dive_angle_deg": payload.dive_angle_deg, "terminal_altitude_m": payload.terminal_altitude_m},
            status="FAILED",
        )
        log_event(
            "WARNING", "mission", "immediate_dive.rejected_by_flight_state", str(e),
            mission_id=mission_id, client_aircraft_ids=client_ids,
            dive_angle_deg=payload.dive_angle_deg, terminal_altitude_m=payload.terminal_altitude_m,
        )
        raise _flight_state_http_error(e)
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
        log_event(
            "WARNING", "mission", "immediate_dive.rejected", str(e),
            mission_id=mission_id, client_aircraft_ids=payload.aircraft_ids,
            dive_angle_deg=payload.dive_angle_deg, terminal_altitude_m=payload.terminal_altitude_m,
        )
        raise HTTPException(status_code=400, detail=str(e))
    flight_state.transition(client_ids, "IMMEDIATE_DIVE", mission_id)
    state.record_command(
        mission_id, payload.aircraft_ids, "IMMEDIATE_DIVE",
        {"dive_angle_deg": payload.dive_angle_deg, "terminal_altitude_m_by_aircraft": result["terminal_altitude_m"]},
        status="COMPLETED",
    )
    log_event(
        "INFO", "mission", "immediate_dive.completed", "Immediate Dive command completed.",
        mission_id=mission_id, client_aircraft_ids=payload.aircraft_ids, dive_angle_deg=payload.dive_angle_deg,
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
    client_ids = _resolve_client_ids(mission_id, payload.aircraft_ids)
    try:
        flight_state.check_command_legal(client_ids, "LEAVE_SWARM")
    except flight_state.IllegalFlightStateTransition as e:
        state.record_command(
            mission_id, payload.aircraft_ids, "LEAVE_SWARM", {}, status="FAILED",
        )
        log_event(
            "WARNING", "mission", "leave_swarm.rejected_by_flight_state", str(e),
            mission_id=mission_id, client_aircraft_ids=client_ids,
        )
        raise _flight_state_http_error(e)
    try:
        result = swarm.leave_swarm(payload.aircraft_ids)
    except ValueError as e:
        state.record_command(
            mission_id, payload.aircraft_ids, "LEAVE_SWARM", {}, status="FAILED",
        )
        log_event(
            "WARNING", "mission", "leave_swarm.rejected", str(e),
            mission_id=mission_id, client_aircraft_ids=payload.aircraft_ids,
        )
        raise HTTPException(status_code=400, detail=str(e))
    flight_state.transition(client_ids, "LEAVE_SWARM", mission_id)
    state.record_command(
        mission_id, payload.aircraft_ids, "LEAVE_SWARM",
        {"hold_centers": result["hold_centers"]}, status="COMPLETED",
    )
    log_event(
        "INFO", "mission", "leave_swarm.completed", "Leave Swarm command completed.",
        mission_id=mission_id, client_aircraft_ids=payload.aircraft_ids,
        remaining_aircraft_ids=result["remaining_aircraft_ids"],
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

    # moved_client_ids BURADA (absorb_aircraft'tan ONCE) hesaplanir — hem
    # flight-state kontrolu hem asagidaki roster-genisletme AYNI listeyi
    # kullanir, ve reddedilen bir join target_swarm'a HICBIR sekilde
    # dokunmamis olur (bkz. check_command_legal'in asagidaki cagrisi).
    source_roster = state.mission_client_aircraft_ids.get(payload.source_mission_id, [])
    moved_client_ids = [
        source_roster[idx] if 0 <= idx < len(source_roster) else aircraft_id
        for aircraft_id, idx in zip(payload.aircraft_ids, indices)
    ]
    try:
        flight_state.check_command_legal(moved_client_ids, "JOIN_SWARM")
    except flight_state.IllegalFlightStateTransition as e:
        state.record_command(
            payload.source_mission_id, payload.aircraft_ids, "JOIN_SWARM",
            {"target_mission_id": mission_id}, status="FAILED",
        )
        log_event(
            "WARNING", "mission", "join_swarm.rejected_by_flight_state", str(e),
            source_mission_id=payload.source_mission_id, target_mission_id=mission_id,
            client_aircraft_ids=moved_client_ids,
        )
        raise _flight_state_http_error(e)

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
        log_event(
            "WARNING", "mission", "join_swarm.rejected", str(e),
            source_mission_id=payload.source_mission_id, target_mission_id=mission_id,
            client_aircraft_ids=moved_client_ids,
        )
        raise HTTPException(status_code=400, detail=str(e))

    # BUG FIX: absorb_aircraft target_swarm.N'i buyutur ama target mission'in
    # client_aircraft_ids listesi guncellenmezse N ile uzunlugu uyusmaz hale
    # gelir (operational_runtime.py#_client_ids bunu senkron-degil sayip
    # TUM mission icin sentetik id'lere duser — sadece katilan degil, halihazirda
    # ordaki ucaklarin da kararli id'si bozulur). moved_client_ids (yukarida,
    # absorb_aircraft'tan ONCE hesaplandi) hedefin rosterine, yeni sysid'lerle
    # AYNI sirada eklenir — roster her zaman /plan aninda N uzunlugunda
    # baslatilir, bu yuzden append-only tekrarli join'lerde de dogru kalir.
    state.mission_client_aircraft_ids.setdefault(mission_id, []).extend(moved_client_ids)
    flight_state.transition(moved_client_ids, "JOIN_SWARM", mission_id)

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
    log_event(
        "INFO", "mission", "join_swarm.completed", "Join Swarm command completed.",
        source_mission_id=payload.source_mission_id, target_mission_id=mission_id,
        target_aircraft_ids=new_sysids,
    )
    return {
        "mission_id": mission_id,
        "source_mission_id": payload.source_mission_id,
        "aircraft_ids": new_sysids,
        "formation": target_swarm.formation_name,
    }


@router.post("/plan/reset-flight-state")
async def api_reset_flight_state(payload: ResetFlightStatePayload):
    """Ops/kurtarma escape hatch (bkz. flight_state.py#reset) — bir ucagin
    tracked fazini, TAKING_OFF/DIVING/LANDING gibi hicbir komutun legal
    source'unda olmayan bir fazda ANORMAL bicimde takili kalmasi (crash,
    manuel mudahale) durumunda "hic izlenmedi" durumuna dondurur. Kismi
    basari YOK: her aircraft_id icin ayri ayri, atlanmadan calisir."""
    previous_states = {}
    for aircraft_id in payload.aircraft_ids:
        previous_states[str(aircraft_id)] = flight_state.current_state(aircraft_id)
        flight_state.reset(aircraft_id)
    log_event(
        "WARNING", "mission", "flight_state.manually_reset",
        f"Flight state manually reset for {len(payload.aircraft_ids)} aircraft.",
        client_aircraft_ids=payload.aircraft_ids, previous_states=previous_states,
    )
    return {"reset": previous_states}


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
            # TRACE-tier only (bkz. console_logging.py#log_trace_event'in dosya
            # basi yorumu) — bu dongu 20-50Hz calisir, DIGER her verbosity
            # kademesinde (varsayilan DAHIL) tamamen no-op'tur; sadece
            # LOG_VERBOSITY=TRACE ile acikca istenince her giden telemetri
            # batch'inin kendi satirini yazar.
            log_trace_event(
                "telemetry", "websocket.batch_sent", "Sent a telemetry batch.",
                mission_id=mission_id, tick=tick, batch_bytes=len(batch),
                aircraft_count=len(per_aircraft_bytes),
            )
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
