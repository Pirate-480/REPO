"""Bridges CommandService's /commands queue to GroundOperationsService's
ground state machine for TAXI/TAKEOFF/CLIMB, and to SimulationTwin for every
other airborne command type — see docs/STAGING_ZONE_IMPORT_PLAN.md "Faz 0".
Before this module existed, CommandType.TAXI/TAKEOFF/CLIMB validated and
queued fine but nothing ever called
GroundOperationsService.start_taxi/start_takeoff/start_climb, and nothing
ever called GroundOperationsService.tick() outside of tests — both gaps are
confirmed by that doc's research. This module closes both.

FOLLOW_ROUTE/JOIN_SWARM/LEAVE_SWARM/GO_TO_POINT/GO_TO_TARGET/GO_TO_MARKER/
DIVE_NOW/RETURN_TO_RUNWAY had an even deeper gap: SimulationTwin.apply() (the
only code that implements their kinematics) had zero production callers —
only its own unit test invoked it — so these commands validated, queued, and
then sat at EXECUTING forever. Dispatching them here hands a LOITERING/
AIRBORNE/EXECUTING_COMMAND aircraft to GroundOperationsService.
begin_airborne_command() (marks it EXECUTING_COMMAND, backend-authoritative),
mirrors that position into SimulationTwin.register() so the twin has
somewhere to route from, then SimulationTwin.apply() computes the route.
pump() ticks the twin every cycle and GroundOperationsService.sync_twin_
aircraft() mirrors the twin's progress back — this is what makes position
updates (and eventual completion, via the same LOITERING-with-no-active-
command detection begin_airborne_command's docstring describes) visible on
/ground/aircraft, the endpoint the frontend already polls.

Runs as a periodic background task (ground_command_bridge_loop, started
from main.py alongside simulation_loop/operational_runtime_loop).
"""
from __future__ import annotations

import logging
import time
from typing import TYPE_CHECKING

from command_service import CommandRecord, CommandService, CommandType
from ground_operations import GroundOperationError, GroundOperationsService

if TYPE_CHECKING:
    from simulation_twin import SimulationTwin
    from swarm_registry import SwarmRegistry

logger = logging.getLogger("skypath.ground_command_bridge")

# Ground operations run on a multi-second-to-tens-of-seconds timescale
# (taxi legs, takeoff roll, climb) — half a second of dispatch/tick latency
# is imperceptible here, unlike simulation.py's 50Hz physics loop.
GROUND_COMMAND_TICK_SECONDS = 0.5

_GROUND_TYPES = frozenset({CommandType.TAXI, CommandType.TAKEOFF, CommandType.CLIMB})
_TWIN_TYPES = frozenset({
    CommandType.FOLLOW_ROUTE, CommandType.JOIN_SWARM, CommandType.LEAVE_SWARM,
    CommandType.GO_TO_POINT, CommandType.GO_TO_TARGET, CommandType.GO_TO_MARKER,
    CommandType.DIVE_NOW, CommandType.RETURN_TO_RUNWAY,
})
_APPLIED_OUTCOMES = frozenset({"APPLIED", "APPLIED_OFFSET_FOLLOWER"})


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
        self._last_twin_tick: float | None = None

    def pump(
        self,
        command_service: CommandService,
        ground_operations: GroundOperationsService,
        simulation_twin: "SimulationTwin",
        swarm_registry: "SwarmRegistry",
        now: float | None = None,
    ) -> None:
        resolved_now = time.time() if now is None else now
        self._dispatch_due(command_service, ground_operations, simulation_twin, swarm_registry, resolved_now)
        ground_operations.tick(resolved_now)
        dt = GROUND_COMMAND_TICK_SECONDS if self._last_twin_tick is None else max(0.0, resolved_now - self._last_twin_tick)
        self._last_twin_tick = resolved_now
        simulation_twin.tick(dt)
        ground_operations.sync_twin_aircraft(simulation_twin.snapshot()["aircraft"], resolved_now)
        self._sync_wait_reasons(command_service, ground_operations)
        self._reap_completed(command_service, ground_operations)

    @staticmethod
    def _sync_wait_reasons(command_service: CommandService, ground_operations: GroundOperationsService) -> None:
        """Mirror each aircraft's GroundAircraftState.wait_reason (e.g.
        AWAITING_TAKEOFF_COMMAND, RUNWAY_SEPARATION) onto its active command
        so the Timeline can show WHY an EXECUTING/WAITING_FOR_CONDITION
        command hasn't progressed — see command_service.sync_wait_reason."""
        for state in ground_operations.aircraft_states():
            if state.active_command_id:
                command_service.sync_wait_reason(state.active_command_id, state.wait_reason)

    def _dispatch_due(
        self,
        command_service: CommandService,
        ground_operations: GroundOperationsService,
        simulation_twin: "SimulationTwin",
        swarm_registry: "SwarmRegistry",
        now: float,
    ) -> None:
        started = command_service.process_due(
            can_start=lambda record: self._can_start(command_service, record)
        )
        for record in started:
            if record.type in _GROUND_TYPES:
                self._dispatch_one(command_service, ground_operations, record, now)
            elif record.type in _TWIN_TYPES:
                self._dispatch_twin_one(command_service, ground_operations, simulation_twin, swarm_registry, record, now)

    @staticmethod
    def _can_start(command_service: CommandService, record: CommandRecord) -> str | None:
        """A TAKEOFF must wait behind a same-aircraft TAXI still in flight,
        and a CLIMB behind a same-aircraft TAKEOFF — has_pending_predecessor's
        own docstring describes exactly this "operator schedules a taxi and
        its takeoff together" case. Non-ground command types are left alone
        (returning None is a no-op for them: this bridge is not their
        dispatcher, so it must never be the thing that blocks them).

        Returns None when the command may start, or a short wait_reason when
        it must stay queued — command_service.process_due() surfaces the
        latter as WAITING_FOR_CONDITION."""
        if record.type == CommandType.TAKEOFF and command_service.has_pending_predecessor(record, CommandType.TAXI):
            return "AWAITING_TAXI_COMPLETION"
        if record.type == CommandType.CLIMB and command_service.has_pending_predecessor(record, CommandType.TAKEOFF):
            return "AWAITING_TAKEOFF_COMPLETION"
        return None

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
                    now=now, initial_heading_deg=params.get("initial_heading_deg"),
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
            command_service.reject(record.command_id, str(exc))
            return

        outcomes = ground_operations.command_outcomes(record.command_id)
        applied = {aircraft_id for aircraft_id, outcome in outcomes.items() if outcome.startswith("APPLIED")}
        if outcomes:
            command_service.outcomes(record.command_id, outcomes)
        if not applied:
            command_service.reject(record.command_id, "; ".join(outcomes.values()) or "No aircraft accepted this command.")
            return
        self._in_flight[record.command_id] = applied

    def _dispatch_twin_one(
        self,
        command_service: CommandService,
        ground_operations: GroundOperationsService,
        simulation_twin: "SimulationTwin",
        swarm_registry: "SwarmRegistry",
        record: CommandRecord,
        now: float,
    ) -> None:
        """FOLLOW_ROUTE/JOIN_SWARM/LEAVE_SWARM/GO_TO_POINT/GO_TO_TARGET/
        GO_TO_MARKER/DIVE_NOW/RETURN_TO_RUNWAY have no ground-ops kinematics
        of their own — GroundOperationsService only owns the phase transition
        (LOITERING/AIRBORNE -> EXECUTING_COMMAND) and hand-off bookkeeping.
        SimulationTwin.apply() supplies the actual route; this method is the
        only thing that connects the two, and reverts (abort_airborne_command)
        any aircraft the twin rejects so they never sit in EXECUTING_COMMAND
        with no route and no way out.
        """
        handed_off = ground_operations.begin_airborne_command(record.command_id, record.aircraft_ids, record.type.value)
        ground_outcomes = ground_operations.command_outcomes(record.command_id)
        if not handed_off:
            command_service.outcomes(record.command_id, ground_outcomes)
            command_service.reject(record.command_id, "; ".join(ground_outcomes.values()) or "No aircraft accepted this command.")
            return

        simulation_twin.register([
            {"aircraft_id": state.aircraft_id, "position": state.position.model_dump()}
            for state in handed_off
        ])
        handed_off_ids = [state.aircraft_id for state in handed_off]
        try:
            twin_outcomes = simulation_twin.apply(
                record.command_id, record.type.value, handed_off_ids, record.parameters,
                runway_lookup=ground_operations.runway_threshold,
                join=swarm_registry.simulation_join_member,
                leave=swarm_registry.simulation_leave_member,
            )
        except Exception as exc:  # noqa: BLE001 - SimulationTwin.apply lets
            # swarm_registry errors (e.g. SwarmNotFoundError) escape its own
            # try/except, which only catches KeyError/TypeError/ValueError.
            # A structural failure here must not leave every handed-off
            # aircraft stuck in EXECUTING_COMMAND with no route.
            logger.warning(
                "ground_command_bridge.twin_dispatch_failed command_id=%s type=%s error=%s",
                record.command_id, record.type.value, exc,
            )
            ground_operations.abort_airborne_command(record.command_id, handed_off_ids, now, str(exc))
            command_service.outcomes(record.command_id, {**ground_outcomes, **{aid: str(exc) for aid in handed_off_ids}})
            command_service.fail(record.command_id, str(exc))
            return

        applied = {aircraft_id for aircraft_id, outcome in twin_outcomes.items() if outcome in _APPLIED_OUTCOMES}
        rejected = [aircraft_id for aircraft_id in handed_off_ids if aircraft_id not in applied]
        if rejected:
            ground_operations.abort_airborne_command(record.command_id, rejected, now, "TWIN_REJECTED")

        command_service.outcomes(record.command_id, {**ground_outcomes, **twin_outcomes})
        if not applied:
            # Every handed-off aircraft was already reverted above (abort_
            # airborne_command), so nothing is left mid-flight — this command
            # never actually started, which is REJECTED, not FAILED.
            command_service.reject(record.command_id, "; ".join(twin_outcomes.values()) or "No aircraft accepted this command.")
            return

        if record.type == CommandType.JOIN_SWARM:
            # SimulationTwin.apply() applies JOIN_SWARM's membership change
            # synchronously and leaves active_command_id set with no route —
            # unlike every other twin command, tick() has nothing to advance
            # here, so it would never self-clear via sync_twin_aircraft's
            # LOITERING-with-no-active-command check. Close it out now.
            ground_operations.complete_airborne_command(record.command_id, list(applied), now)
            command_service.complete(record.command_id)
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
            bridge.pump(
                routes_module.command_service, routes_module.ground_operations,
                routes_module.simulation_twin, routes_module.swarm_registry, time.time(),
            )
        except Exception as exc:  # pragma: no cover - defensive, mirrors other runtime loops
            logger.error("ground_command_bridge.pump_failed error=%s", exc)
