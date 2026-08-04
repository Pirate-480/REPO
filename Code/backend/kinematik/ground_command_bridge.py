"""Bridges CommandService's /commands queue to GroundOperationsService's
ground state machine for TAXI/TAKEOFF/CLIMB — see
docs/STAGING_ZONE_IMPORT_PLAN.md "Faz 0". Before this module existed,
CommandType.TAXI/TAKEOFF/CLIMB validated and queued fine but nothing ever
called GroundOperationsService.start_taxi/start_takeoff/start_climb, and
nothing ever called GroundOperationsService.tick() outside of tests — both
gaps are confirmed by that doc's research. This module closes both.

Runs as a periodic background task (ground_command_bridge_loop, started
from main.py alongside simulation_loop/operational_runtime_loop).
"""
from __future__ import annotations

import logging
import time

from command_service import CommandRecord, CommandService, CommandType
from ground_operations import GroundOperationError, GroundOperationsService

logger = logging.getLogger("skypath.ground_command_bridge")

# Ground operations run on a multi-second-to-tens-of-seconds timescale
# (taxi legs, takeoff roll, climb) — half a second of dispatch/tick latency
# is imperceptible here, unlike simulation.py's 50Hz physics loop.
GROUND_COMMAND_TICK_SECONDS = 0.5

_BRIDGED_TYPES = frozenset({CommandType.TAXI, CommandType.TAKEOFF, CommandType.CLIMB})


class GroundCommandBridge:
    """Stateless w.r.t. which CommandService/GroundOperationsService instance
    it targets — both are passed into pump() each call rather than captured
    in __init__. routes.py replaces both module-level singletons wholesale on
    /simulation/reset and /simulation/purge; capturing them once here would
    silently keep dispatching against discarded instances after a reset.
    Only _in_flight (command_id -> still-moving aircraft_ids) is retained
    across calls, and it self-heals across a reset: aircraft_state() on a
    freshly-reset GroundOperationsService returns None for any old aircraft
    id, _is_done() treats that as "done", and CommandService.complete() on
    an unknown/reset command_id is already a documented no-op.
    """

    def __init__(self) -> None:
        self._in_flight: dict[str, set[str]] = {}

    def pump(
        self,
        command_service: CommandService,
        ground_operations: GroundOperationsService,
        now: float | None = None,
    ) -> None:
        resolved_now = time.time() if now is None else now
        self._dispatch_due(command_service, ground_operations, resolved_now)
        ground_operations.tick(resolved_now)
        self._reap_completed(command_service, ground_operations)

    def _dispatch_due(
        self, command_service: CommandService, ground_operations: GroundOperationsService, now: float,
    ) -> None:
        started = command_service.process_due(
            can_start=lambda record: self._can_start(command_service, record)
        )
        for record in started:
            if record.type in _BRIDGED_TYPES:
                self._dispatch_one(command_service, ground_operations, record, now)

    @staticmethod
    def _can_start(command_service: CommandService, record: CommandRecord) -> bool:
        """A TAKEOFF must wait behind a same-aircraft TAXI still in flight,
        and a CLIMB behind a same-aircraft TAKEOFF — has_pending_predecessor's
        own docstring describes exactly this "operator schedules a taxi and
        its takeoff together" case. Non-ground command types are left alone
        (returning True is a no-op for them: this bridge is not their
        dispatcher, so it must never be the thing that blocks them)."""
        if record.type == CommandType.TAKEOFF:
            return not command_service.has_pending_predecessor(record, CommandType.TAXI)
        if record.type == CommandType.CLIMB:
            return not command_service.has_pending_predecessor(record, CommandType.TAKEOFF)
        return True

    def _dispatch_one(
        self,
        command_service: CommandService,
        ground_operations: GroundOperationsService,
        record: CommandRecord,
        now: float,
    ) -> None:
        params = record.parameters
        try:
            if record.type == CommandType.TAXI:
                ground_operations.start_taxi(
                    record.command_id, record.aircraft_ids,
                    airport_id=params["airport_id"],
                    start_node_id=params.get("start_node_id"),
                    waypoint_node_ids=params.get("waypoint_node_ids") or [],
                    destination_node_id=params["destination_node_id"],
                    max_speed_mps=params.get("max_ground_speed_mps", 7),
                    now=now, hold_short=params.get("hold_short", True),
                )
            elif record.type == CommandType.TAKEOFF:
                ground_operations.start_takeoff(
                    record.command_id, record.aircraft_ids,
                    airport_id=params["airport_id"], runway_id=params["runway_id"],
                    target_altitude_msl=params["target_altitude_msl"],
                    separation_seconds=params.get("separation_seconds", 8),
                    now=now,
                )
            else:  # CommandType.CLIMB
                ground_operations.start_climb(
                    record.command_id, record.aircraft_ids,
                    target_altitude_msl=params["target_altitude_msl"],
                    rate_limit_mps=params["rate_limit_mps"],
                    now=now,
                )
        except GroundOperationError as exc:
            # A structural rejection (unknown node, bad runway, aircraft not
            # staged at all) raises before any per-aircraft outcome exists —
            # the whole command failed, not just some aircraft in it.
            #
            # Known gap, not introduced here: start_taxi's per-aircraft loop
            # (unlike start_takeoff/begin_airborne_command) has no internal
            # try/except, so a mid-batch GroundOperationError leaves EARLIER
            # aircraft in that same call already mutated (phase=TAXI_OUT,
            # operation scheduled) while this command is reported FAILED.
            # Fixing that is a start_taxi change, out of scope for wiring
            # this bridge — see docs/STAGING_ZONE_IMPORT_PLAN.md Faz 0 notes.
            logger.warning(
                "ground_command_bridge.dispatch_failed command_id=%s type=%s error=%s",
                record.command_id, record.type.value, exc,
            )
            command_service.fail(record.command_id, str(exc))
            return

        outcomes = ground_operations.command_outcomes(record.command_id)
        applied = {aircraft_id for aircraft_id, outcome in outcomes.items() if outcome.startswith("APPLIED")}
        if outcomes:
            command_service.outcomes(record.command_id, outcomes)
        if not applied:
            command_service.fail(record.command_id, "; ".join(outcomes.values()) or "No aircraft accepted this command.")
            return
        self._in_flight[record.command_id] = applied

    def _reap_completed(self, command_service: CommandService, ground_operations: GroundOperationsService) -> None:
        finished = [
            command_id for command_id, aircraft_ids in self._in_flight.items()
            if all(self._is_done(ground_operations, command_id, aircraft_id) for aircraft_id in aircraft_ids)
        ]
        for command_id in finished:
            del self._in_flight[command_id]
            command_service.complete(command_id)

    @staticmethod
    def _is_done(ground_operations: GroundOperationsService, command_id: str, aircraft_id: str) -> bool:
        state = ground_operations.aircraft_state(aircraft_id)
        return state is None or state.active_command_id != command_id


async def ground_command_bridge_loop() -> None:
    import asyncio

    import routes as routes_module

    bridge = GroundCommandBridge()
    while True:
        await asyncio.sleep(GROUND_COMMAND_TICK_SECONDS)
        try:
            bridge.pump(routes_module.command_service, routes_module.ground_operations, time.time())
        except Exception as exc:  # pragma: no cover - defensive, mirrors other runtime loops
            logger.error("ground_command_bridge.pump_failed error=%s", exc)
