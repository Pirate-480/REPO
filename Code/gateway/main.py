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

from fastapi import APIRouter, FastAPI, Request, WebSocket, WebSocketDisconnect

from config import GatewayConfig, load_gateway_config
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

    async def pump_to_browser() -> None:
        while True:
            await websocket.send_bytes(await inbound_queue.get())

    async def pump_from_browser() -> None:
        while True:
            registry.route_outbound(await websocket.receive_bytes())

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

    @app.on_event("shutdown")
    async def shutdown() -> None:
        vehicles: list[VehicleConnection] = getattr(app.state, "vehicles", [])
        await asyncio.gather(*(vehicle.stop() for vehicle in vehicles), return_exceptions=True)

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
