# main.py — MAVLink gateway FastAPI app.
#
# create_app(config=None) is a factory, not a module-level side effect —
# unlike reading env vars at import time (which kinematik/main.py's own
# comments flag as an ordering hazard), this lets tests inject a
# GatewayConfig directly with zero real .env file or environment mutation
# needed (see tests/conftest.py).
from __future__ import annotations

import asyncio
import logging
import time

from fastapi import APIRouter, FastAPI, Request, WebSocket, WebSocketDisconnect

from config import GatewayConfig, load_gateway_config
from gateway_logging import log_event, log_trace_event
from gateway_resource_monitor import resource_monitor_loop
from hub import BrowserHub
from registry import VehicleRegistry
from transports import create_transport
from vehicle import VehicleConnection

logger = logging.getLogger("gateway.main")

router = APIRouter()


@router.websocket("/")
async def gateway_ws(websocket: WebSocket) -> None:
    """Bare WS endpoint — no sub-path/mission-id, matching
    Code/frontend/src/services/TelemetrySocket.js's `new WebSocket(url)`
    (the unrelated kinematik simulation service instead uses a per-mission
    `/ws/telemetry/{mission_id}` path; this gateway has no such concept —
    one shared bidirectional stream for whichever vehicles are configured)."""
    await websocket.accept()
    hub: BrowserHub = websocket.app.state.hub
    registry: VehicleRegistry = websocket.app.state.registry
    inbound_queue = hub.subscribe()
    log_event("INFO", "websocket", "browser.connected", "Browser WS client connected.",
              client=str(websocket.client), browser_clients=hub.subscriber_count)

    async def pump_to_browser() -> None:
        while True:
            data = await inbound_queue.get()
            await websocket.send_bytes(data)
            # TRACE-tier only — this loop runs at full vehicle telemetry rate;
            # every other verbosity leaves it a no-op (see gateway_logging.py).
            log_trace_event("websocket", "frame.vehicle_to_browser", "Relayed a vehicle->browser frame.", bytes=len(data))

    async def pump_from_browser() -> None:
        while True:
            data = await websocket.receive_bytes()
            registry.route_outbound(data)
            log_trace_event("websocket", "frame.browser_to_vehicle", "Relayed a browser->vehicle frame.", bytes=len(data))

    to_task = asyncio.create_task(pump_to_browser())
    from_task = asyncio.create_task(pump_from_browser())
    try:
        done, pending = await asyncio.wait({to_task, from_task}, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        for task in done:
            exc = task.exception()
            if exc is not None and not isinstance(exc, (WebSocketDisconnect, asyncio.CancelledError)):
                raise exc
    except WebSocketDisconnect:
        pass
    finally:
        hub.unsubscribe(inbound_queue)
        log_event("INFO", "websocket", "browser.disconnected", "Browser WS client disconnected.",
                  client=str(websocket.client), browser_clients=hub.subscriber_count)


@router.get("/health")
async def health(request: Request) -> dict:
    hub: BrowserHub = request.app.state.hub
    vehicles: list[VehicleConnection] = request.app.state.vehicles
    return {
        "status": "ok",
        "browser_clients": hub.subscriber_count,
        "vehicles": [vehicle.health() for vehicle in vehicles],
    }


def create_app(config: GatewayConfig | None = None) -> FastAPI:
    app = FastAPI(title="MAVLink Gateway")
    app.include_router(router)
    app.state.pending_config = config

    @app.middleware("http")
    async def log_http_traffic(request: Request, call_next):
        """Same "request timing, response timing, payload sizes, status
        codes" traffic-logging requirement as kinematik/main.py's own
        log_http_traffic — this gateway's only HTTP surface is /health, but
        that's exactly the endpoint an operator polls to check vehicle link
        status, so its own timing/size history is worth having on disk too."""
        start = time.perf_counter()
        response = await call_next(request)
        duration_ms = (time.perf_counter() - start) * 1000
        response_bytes = response.headers.get("content-length")
        log_event(
            "WARNING" if response.status_code >= 400 else "INFO",
            "http", "request.traffic", "HTTP request/response traffic.",
            method=request.method, path=request.url.path,
            status_code=response.status_code, duration_ms=round(duration_ms, 1),
            response_bytes=int(response_bytes) if response_bytes is not None else None,
        )
        return response

    @app.on_event("startup")
    async def startup() -> None:
        cfg = app.state.pending_config or load_gateway_config()
        hub = BrowserHub(max_queue_size=cfg.hub_queue_max_size)
        vehicles = [
            VehicleConnection(
                spec,
                create_transport(spec, cfg),
                hub,
                outbound_queue_max_size=cfg.vehicle_outbound_queue_max_size,
                initial_backoff_s=cfg.reconnect_initial_backoff_s,
                max_backoff_s=cfg.reconnect_max_backoff_s,
                frame_max_buffer_bytes=cfg.frame_max_buffer_bytes,
            )
            for spec in cfg.vehicles
        ]
        app.state.config = cfg
        app.state.hub = hub
        app.state.vehicles = vehicles
        app.state.registry = VehicleRegistry(vehicles)
        for vehicle in vehicles:
            vehicle.start()
        app.state.resource_monitor_task = None
        if cfg.resource_log_enabled:
            app.state.resource_monitor_task = asyncio.create_task(
                resource_monitor_loop(cfg.resource_log_interval_s, hub, vehicles),
                name="resource-monitor",
            )
        log_event("INFO", "startup", "gateway.started", "Gateway started.",
                  ws_host=cfg.ws_host, ws_port=cfg.ws_port,
                  vehicles=[f"{v.spec.kind}:{v.spec.label}" for v in vehicles])

    @app.on_event("shutdown")
    async def shutdown() -> None:
        vehicles: list[VehicleConnection] = getattr(app.state, "vehicles", [])
        await asyncio.gather(*(vehicle.stop() for vehicle in vehicles), return_exceptions=True)
        resource_monitor_task = getattr(app.state, "resource_monitor_task", None)
        if resource_monitor_task is not None:
            resource_monitor_task.cancel()
            await asyncio.gather(resource_monitor_task, return_exceptions=True)
        log_event("INFO", "startup", "gateway.stopped", "Gateway stopped.")

    return app


app = create_app()


if __name__ == "__main__":
    # `python main.py` reads GATEWAY_WS_HOST/PORT and actually binds to them.
    # `uvicorn main:app` (bare CLI) does NOT read these — uvicorn's own
    # --host/--port flags (defaulting to 127.0.0.1:8000) control the bind
    # address in that case, so pass them explicitly if using the CLI form:
    #   uvicorn main:app --host $GATEWAY_WS_HOST --port $GATEWAY_WS_PORT
    import uvicorn

    startup_config = load_gateway_config()
    uvicorn.run(app, host=startup_config.ws_host, port=startup_config.ws_port)
