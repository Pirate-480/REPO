"""HTTP/WebSocket API for authoritative operational state."""

from __future__ import annotations

import asyncio
import hmac
import re

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect

from operational_contract import OperationalMutation
from operational_store import OperationalConflictError, OperationalMutationError
from config import get_backend_config

router = APIRouter()
WORKSPACE_PATTERN = re.compile(r"^[A-Za-z0-9_.-]{1,128}$")
# RISK, PRESERVED AS-IS (see config.py's SecurityConfig.operational_api_token
# docstring): None (auth-open) if OPERATIONAL_API_TOKEN is unset — kept
# exactly as it was before this file existed, not fixed here.
OPERATIONAL_API_TOKEN = get_backend_config().security.operational_api_token


@router.get("/operational/snapshot")
async def operational_snapshot(request: Request, workspace_id: str = "default"):
    _authorize_http(request)
    try:
        _validate_workspace(workspace_id)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    return request.app.state.operational_store.snapshot(workspace_id)


@router.get("/operational/health")
async def operational_health(request: Request):
    _authorize_http(request)
    return {
        "store": request.app.state.operational_store.health(),
        "hub": request.app.state.operational_hub.health(),
    }


@router.post("/operational/mutations")
async def operational_mutation(request: Request, mutation: OperationalMutation):
    _authorize_http(request)
    try:
        event = request.app.state.operational_store.mutate(
            mutation.model_dump(mode="json"),
        )
    except OperationalConflictError as error:
        raise HTTPException(
            status_code=409,
            detail={"message": str(error), "currentRevision": error.current_revision},
        ) from error
    except OperationalMutationError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    request.app.state.operational_hub.broadcast(mutation.workspace_id, event)
    return event


@router.websocket("/ws/operational")
async def operational_websocket(websocket: WebSocket):
    workspace_id = websocket.query_params.get("workspace", "default")
    try:
        _authorize_websocket(websocket)
        _validate_workspace(workspace_id)
        since = _optional_revision(websocket.query_params.get("since"))
    except ValueError as error:
        await websocket.close(code=1008, reason=str(error))
        return
    await websocket.accept()
    hub = websocket.app.state.operational_hub
    queue = hub.subscribe(workspace_id)
    disconnect_task = asyncio.create_task(_wait_for_websocket_disconnect(websocket))
    try:
        recovery = websocket.app.state.operational_store.recovery(workspace_id, since)
        await websocket.send_json(recovery)
        while True:
            event_task = asyncio.create_task(queue.get())
            completed, _ = await asyncio.wait(
                (event_task, disconnect_task),
                return_when=asyncio.FIRST_COMPLETED,
            )
            if disconnect_task in completed:
                event_task.cancel()
                await asyncio.gather(event_task, return_exceptions=True)
                raise WebSocketDisconnect
            event = event_task.result()
            await websocket.send_json(event)
            if event["kind"] == "resync_required":
                await websocket.close(code=1013, reason="resync_required")
                return
    except WebSocketDisconnect:
        pass
    finally:
        if not disconnect_task.done():
            disconnect_task.cancel()
            await asyncio.gather(disconnect_task, return_exceptions=True)
        hub.unsubscribe(workspace_id, queue)


def _validate_workspace(workspace_id: str) -> None:
    if not WORKSPACE_PATTERN.fullmatch(workspace_id):
        raise ValueError("workspace must contain only letters, numbers, dot, underscore, or dash.")


def _valid_token(candidate: str | None) -> bool:
    if OPERATIONAL_API_TOKEN is None:
        return True
    return candidate is not None and hmac.compare_digest(candidate, OPERATIONAL_API_TOKEN)


def _authorize_http(request: Request) -> None:
    authorization = request.headers.get("authorization", "")
    candidate = authorization[7:] if authorization.lower().startswith("bearer ") else None
    if not _valid_token(candidate):
        raise HTTPException(status_code=401, detail="Invalid operational API token.")


def _authorize_websocket(websocket: WebSocket) -> None:
    if not _valid_token(websocket.query_params.get("token")):
        raise ValueError("Invalid operational API token.")


def _optional_revision(raw_revision: str | None) -> int | None:
    if raw_revision is None:
        return None
    try:
        revision = int(raw_revision)
    except ValueError as error:
        raise ValueError("since must be a non-negative integer.") from error
    if revision < 0:
        raise ValueError("since must be a non-negative integer.")
    return revision


async def _wait_for_websocket_disconnect(websocket: WebSocket) -> None:
    while True:
        message = await websocket.receive()
        if message["type"] == "websocket.disconnect":
            return
