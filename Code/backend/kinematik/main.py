# kinematik/main.py — GCS backend giriş noktası (Uygulama montajı).
#
# Asıl mantık artık burada değil: models.py (Pydantic sözleşmeleri),
# state.py (paylaşılan mutable durum), validation.py, mavlink_codec.py,
# physics.py (CoordinatedUAVEngine/SwarmEngine), planner.py (aktif global
# planlayıcı), mission_tasks.py (asenkron görev orkestrasyonu), simulation.py
# (50Hz ana döngü), routes.py (tüm HTTP/WS endpoint'leri) — bkz. CHANGELOG.md
# "main.py modülerleştirme" girdisi. Bu dosya sadece: sys.path bootstrap
# (aşağıdaki tüm local import'lardan ÖNCE çalışmalı), FastAPI app'i kurmak,
# CORS'u eklemek, router'ı bağlamak ve sim döngüsünü başlatmaktan ibaret.
import asyncio
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

# Add project root and kinematik directories to Python's system path to resolve imports
# (uav paketi kinematik/uav_adapter.py tarafından kendi sys.path.insert'iyle
# AYRICA eklenir, bkz. o dosya — PROJECT_ROOT zaten burada eklendiğinden bu
# ikinci ekleme sadece uav_adapter.py'nin bağımsız çalıştırılabilmesi için
# bir güvenlik ağı, normal akışta gereksiz tekrar değil).
PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.append(str(PROJECT_ROOT))
sys.path.append(str(PROJECT_ROOT / "kinematik"))

# state.planning_process_pool (bkz. asagida) taze SPAWN edilmis alt
# sureclerdir (Windows'ta fork yok) — yukaridaki sys.path.append() cagrilari
# SADECE bu ANA surecin sys.path'ini degistirir, cocuk surecler bunu miras
# ALMAZ. PYTHONPATH ise bir ortam degiskeni oldugu icin normal isletim
# sistemi surec-olusturma davranisiyla miras alinir — worker'larin
# `import mission_tasks` / `import uav_bridge` yapabilmesi bu satira bagli.
#
# BILEREK SADECE "kinematik" — PROJECT_ROOT (Code/backend) DEGIL: o dizinin
# altinda `compression/` adinda gercek bir klasor var, ve Python 3.14'un
# YENI stdlib `compression` paketiyle ayni isimde. PROJECT_ROOT interpreter
# BASLARKEN (PYTHONPATH okunurken) sys.path'e girerse, worker'in ilk kez
# `import gzip` yaptigi an (pandas uzerinden, mission_tasks->physics
# zincirinde) Python bu YEREL klasoru stdlib'in onune gecirip
# `ModuleNotFoundError: No module named 'compression._common'` ile patliyor
# (ayni hata, main.py'yi yanlislikla Code/backend'den calistirinca da
# cikiyordu). uav_adapter.py zaten KENDI PROJECT_ROOT'unu (UAV_ROOT) kendi
# sys.path.insert(0, ...) satiriyla ekliyor — o satir mission_tasks.py'nin
# ASAGIDAKI erken `import gzip` satirindan SONRA calistigi icin (uav_bridge
# importu physics importundan once), gzip o noktada zaten stdlib'den
# ONBELLEKLENMIS oluyor ve uav_adapter'in eklemesi onu bir daha etkilemiyor.
os.environ["PYTHONPATH"] = os.pathsep.join(filter(None, [
    str(PROJECT_ROOT / "kinematik"), os.environ.get("PYTHONPATH", ""),
]))
# NOT: eski (route_core tabanlı) planlayıcı artık kullanılmıyor — kodu +
# 29GB store'u + 889MB DEM'i eski_yol/ altında ARŞİV olarak duruyor, bu
# sys.path'e BİLEREK eklenmiyor (bkz. CHANGELOG.md "uav motoru entegrasyonu"
# girdisi — aktif planlayıcı artık uav_adapter.py/uav_bridge.py).

# Must run BEFORE `from routes import router` below: that import chain
# (routes -> mission_tasks -> uav_bridge -> uav_adapter) reads UAV_STORE/
# UAV_DEM_DIR/UAV_PROFILE from os.environ at MODULE IMPORT TIME (uav_adapter.py's
# own top-level code, not inside a function), so .env values must already be
# in os.environ before that chain is imported at all. Without this, UAV_STORE
# silently falls back to uav_adapter.py's own default (<UAV_ROOT>/uav_turkey_lazy.db,
# a path that doesn't exist) instead of the real, precomputed, validated store
# at database/graph_db.db — which is exactly what happened once already.
from dotenv import load_dotenv
load_dotenv(PROJECT_ROOT / "kinematik" / ".env")

# Resolve routing defaults before importing the route/worker chain. Explicit
# environment values still win; these defaults are copied into os.environ so
# freshly spawned planning workers inherit the same profile and artifact root.
from config import get_backend_config
from console_logging import configure_backend_console_logging, log_event

configure_backend_console_logging()

_backend_config = get_backend_config()
os.environ.setdefault("UAV_STORE", _backend_config.uav_paths.store_path)
os.environ.setdefault("UAV_PROFILE", _backend_config.uav_paths.profile)
os.environ.setdefault("UAV_ARTIFACT_DIR", _backend_config.uav_paths.artifact_dir)

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

import state
import uav_adapter
from mission_tasks import _worker_noop, cancel_background_futures
from operational_hub import OperationalHub
from operational_routes import router as operational_router
from operational_runtime import operational_runtime_loop
from operational_store import OperationalStore
from operational_watch import operational_database_watch_loop
from resource_monitor import resource_monitor_loop
from routes import router
from simulation import simulation_loop
from worker_lifecycle import install_parent_death_watch

app = FastAPI(title="UAV Swarm Orchestrator")
MAX_REQUEST_BODY_BYTES = _backend_config.server.max_request_body_bytes


@app.middleware("http")
async def reject_oversized_request(request: Request, call_next):
    declared_size = request.headers.get("content-length")
    if declared_size:
        try:
            parsed_size = int(declared_size)
            if parsed_size < 0:
                raise ValueError
            if parsed_size > MAX_REQUEST_BODY_BYTES:
                return JSONResponse(
                    status_code=413,
                    content={"detail": f"Request body exceeds {MAX_REQUEST_BODY_BYTES} bytes."},
                )
        except ValueError:
            return JSONResponse(status_code=400, content={"detail": "Invalid Content-Length header."})
    return await call_next(request)


@app.middleware("http")
async def log_http_traffic(request: Request, call_next):
    """Complements uvicorn's own access-log-derived `http | request.completed`
    event (BackendConsoleFormatter, console_logging.py — method/path/status
    only) with the fields it doesn't carry: request/response TIMING and
    response PAYLOAD SIZE — the "request timing, response timing, payload
    sizes" piece of the frontend<->backend traffic-logging requirement.
    Every request through this app, not just /plan, so the same trace works
    for /health, /alarms, /plan/status polling, etc. Distinct event name
    (request.traffic, not request.completed) — this is additive, not a
    replacement for uvicorn's own access-log event."""
    start = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception as error:
        duration_ms = (time.perf_counter() - start) * 1000
        log_event(
            "ERROR", "http", "request.failed",
            "An HTTP request raised an unhandled exception.",
            method=request.method, path=request.url.path,
            duration_ms=round(duration_ms, 1), error=error,
        )
        raise
    duration_ms = (time.perf_counter() - start) * 1000
    request_bytes = request.headers.get("content-length")
    response_bytes = response.headers.get("content-length")
    log_event(
        "WARNING" if response.status_code >= 400 else "INFO",
        "http", "request.traffic", "HTTP request/response traffic.",
        method=request.method, path=request.url.path,
        status_code=response.status_code,
        duration_ms=round(duration_ms, 1),
        request_bytes=int(request_bytes) if request_bytes is not None else None,
        response_bytes=int(response_bytes) if response_bytes is not None else None,
    )
    return response

# RISK, PRESERVED AS-IS (see config.py's SecurityConfig docstring): wildcard
# origin + allow_credentials=True is a known-bad CORS combo, kept exactly as
# it was before this file existed — centralizing must not silently change
# behavior. Override via CORS_ALLOW_ORIGINS/CORS_ALLOW_CREDENTIALS/
# CORS_ALLOW_METHODS/CORS_ALLOW_HEADERS if you want to lock this down.
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(_backend_config.security.cors_allow_origins),
    allow_credentials=_backend_config.security.cors_allow_credentials,
    allow_methods=list(_backend_config.security.cors_allow_methods),
    allow_headers=list(_backend_config.security.cors_allow_headers),
)

app.include_router(router)
app.include_router(operational_router)

_runtime_tasks: set[asyncio.Task] = set()


def _runtime_task_finished(task: asyncio.Task) -> None:
    _runtime_tasks.discard(task)
    if not task.cancelled() and task.exception() is not None:
        log_event(
            "ERROR",
            "runtime",
            "background_task.failed",
            "A backend background task terminated unexpectedly.",
            task_name=task.get_name(),
            error=task.exception(),
        )


def _start_runtime_task(coroutine, name: str) -> None:
    task = asyncio.create_task(coroutine, name=name)
    _runtime_tasks.add(task)
    task.add_done_callback(_runtime_task_finished)


async def _stop_runtime_tasks() -> None:
    tasks = list(_runtime_tasks)
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
    _runtime_tasks.clear()


async def _prime_planning_pool():
    """Worker'lar initializer'siz bile ilk submit'te taze SPAWN edilir
    (pandas/numpy/shapely/pyproj + mission_tasks'in tum importlarini
    sifirdan yapmalari gerekir) — bu, gercek bir kullanicinin ilk /plan
    isteginde degil, burada, sunucu ayaga kalkar kalkmaz (arka planda,
    fire-and-forget — start_simulation'i BLOKLAMADAN) odenir. Boylece
    startup KENDISI hizli kalir (~1-3s) ama ilk N mission de soguk
    surec-spawn gecikmesi odemez (worker'lar zaten hazir/isinmis olur)."""
    loop = asyncio.get_running_loop()
    await asyncio.gather(*[
        loop.run_in_executor(state.planning_process_pool, _worker_noop)
        for _ in range(state.PLANNING_POOL_WORKERS)
    ])


@app.on_event("startup")
async def start_simulation():
    configure_backend_console_logging()
    uav_adapter.ensure_global_routing_ready()
    uav_adapter.print_routing_database_report()
    # mission_tasks.py#plan_mission_task artik agir graf/A* aramasini burada
    # kurulan havuza devrediyor (bkz. state.py#planning_process_pool notu).
    # Initializer YOK (bkz. mission_tasks.py#_worker_init'in yerindeki NOT —
    # warm_region denendi/geri alindi, RAM/fayda orani kotuydu): worker'lar
    # cizplak baslar, ilk isi ne olursa olsun ONDA hesaplar — tipki havuz-
    # oncesi tek surecin davranisi gibi.
    state.planning_process_pool = ProcessPoolExecutor(
        max_workers=state.PLANNING_POOL_WORKERS,
        max_tasks_per_child=state.PLANNING_MAX_TASKS_PER_CHILD,
        initializer=install_parent_death_watch,
        initargs=(os.getpid(),),
    )
    state.followed_route_pool = ThreadPoolExecutor(
        max_workers=state.FOLLOWED_ROUTE_WORKERS,
        thread_name_prefix="followed-route",
    )
    app.state.operational_store = OperationalStore()
    app.state.operational_hub = OperationalHub()
    _start_runtime_task(_prime_planning_pool(), "planning-pool-prime")
    _start_runtime_task(simulation_loop(), "simulation-loop")
    _start_runtime_task(
        operational_runtime_loop(app.state.operational_store, app.state.operational_hub),
        "operational-runtime",
    )
    _start_runtime_task(
        operational_database_watch_loop(app.state.operational_store, app.state.operational_hub),
        "operational-database-watch",
    )
    if state.CONFIG.observability.resource_log_enabled:
        _start_runtime_task(
            resource_monitor_loop(state.CONFIG.observability.resource_log_interval_seconds),
            "resource-monitor",
        )


@app.on_event("shutdown")
async def stop_planning_pool():
    await _stop_runtime_tasks()
    cancel_background_futures()
    operational_store = getattr(app.state, "operational_store", None)
    if operational_store is not None:
        operational_store.close()
        del app.state.operational_store
    if state.followed_route_pool is not None:
        state.followed_route_pool.shutdown(wait=True, cancel_futures=True)
        state.followed_route_pool = None
    if state.planning_process_pool is not None:
        state.planning_process_pool.terminate_workers()
        state.planning_process_pool = None
