# Mission Command Contract — Frontend/Backend Agreement for the Ten Command Types

**Status:** v2, 2026-08-03 — all ten commands implemented (§3's status column). Kept in place as the living reference for the schemas/lifecycle that shipped, not just the pre-implementation plan; amend further as the still-open items (dispatcher, §4; Go to Target/RTB de-aliasing, §5; abort/bulk-cancel, §6) land.
**Companion doc:** [`WEEK4_GAP_ANALYSIS.md`](./WEEK4_GAP_ANALYSIS.md) for what's missing today and why.
**Audience:** whoever implements a new command on either side needs no other spec than this file plus the two source files it points at (`Code/backend/kinematik/timeline_store.py`, `Code/frontend/src/engine/timelineCommands.js`).

---

## 1. Two API surfaces — do not conflate them

There are, and will remain, **two separate backend surfaces** a command touches:

| Surface | File | Purpose | Persists across restart? |
|---|---|---|---|
| **Timeline ledger** | `timeline_store.py`, `POST/PATCH/DELETE /timeline/tasks*` | Durable *scheduling* record: who, what, when, for how long. Never itself flies anything. | Yes (JSON file) |
| **Execution engine** | `physics.py` (`SwarmEngine`/`CoordinatedUAVEngine`), `POST /plan`, `POST /plan/reform/{mission_id}` | Actual flight physics for a `mission_id`. | No (in-memory, one process lifetime) |

Today these two surfaces are connected in exactly one direction and only for commands the frontend already knows how to fly out-of-band: the frontend creates a timeline task, *separately* calls `POST /plan` itself, and then calls `POST /timeline/tasks/{id}/complete` (or relies on `_reconcile_timeline_tasks`, `routes.py:50-73`, polling `state.mission_command_log`) to tell the ledger what happened. **There is no backend-owned dispatcher that watches for a `READY` timeline task and starts flying it.** Building one is a prerequisite for every command in this doc, including the ones that already work — see §4.

---

## 2. Command lifecycle (canonical — this supersedes ad hoc status strings)

A command has exactly one lifecycle, expressed identically regardless of which of the 10 types it is. This is the `timeline_store.py` state machine (`timeline_store.py:26-28`), promoted here to the canonical contract because it is the only one of the three existing status vocabularies (see `WEEK4_GAP_ANALYSIS.md` §"Shared infrastructure gaps", item 2) that already has durable persistence, a store-level state machine, and both frontend and backend readers.

```
        create_task()
             |
             v
   +------ QUEUED ------+   (scheduled_at is in the future)
   |                     |
   |   scheduled_at <= now
   |                     v
   |                  READY  <-------------------------+
   |                     |                              |
   |                claim_task()                   lease expires
   |                     v                     (CLAIM_LEASE_SECONDS, default 300s)
   |               DISPATCHING ---------------------->--+
   |                     |
   |            dispatcher confirms flight has begun
   |                     v
   |                 EXECUTING  (or PLANNED, if execution hasn't visibly started yet)
   |                     |
   |         +-----------+-----------+
   |         v                       v
   |     COMPLETED                FAILED
   |
   +--> cancel_task()  [only while QUEUED or READY]
             |
             v
        CANCELLED
```

- `QUEUED`, `READY`, `DISPATCHING`, `PLANNED`, `EXECUTING` = `ACTIVE_STATUSES` (`timeline_store.py:26`).
- `COMPLETED`, `FAILED`, `CANCELLED` = `TERMINAL_STATUSES` (`timeline_store.py:27`) — immutable once reached (`complete_task` refuses to change a terminal task to a different terminal status, `timeline_store.py:441-442`).
- `QUEUED`, `READY` = `EDITABLE_STATUSES` (`timeline_store.py:28`) — the only states in which `update_task`/`cancel_task` are permitted. This is intentional: once a command is claimed for dispatch, editing it out from under the in-flight physics would desync the ledger from reality. A "cancel an executing command" feature (spec §4.8) requires a *new*, separate capability — see §6.
- **`CANCELLED` is a dead end today for anything already `EXECUTING`.** No code path can move an `EXECUTING` task to `CANCELLED`. This is the concrete gap behind spec item 4.8's "cancellation of individual commands... while maintaining timeline consistency" for in-flight commands.

**Every command implementation, new or existing, must drive its `mission_id`'s command-log status (`state.record_command`/`state.mission_command_log`) using exactly the strings `PLANNED`, `EXECUTING`, `COMPLETED`, `FAILED`** — these are the only ones `_reconcile_timeline_tasks` (`routes.py:66-67`) forwards into the timeline ledger. A command implementation that invents a new status string will silently fail to update the timeline.

---

## 3. Per-command schema

`task_type_id` values are the existing Turkish internal ids from `TASK_TYPES` (`Code/frontend/src/services/TelemetryData.js:55-68`) — kept as-is, not translated, since they're already load-bearing keys used by the frontend today (renaming them is out of scope for Week 4). `command_type` is the wire value used by both `timeline_store` and (where applicable) `MissionPayload.command_type`.

All ten commands are implemented as of 2026-08-03. `params`/payload shapes below reflect what actually shipped, not the original pre-implementation sketch.

| # | `task_type_id` | `command_type` | Dispatch payload shape | Execution surface | Status |
|---|---|---|---|---|---|
| 1 | `TAKSI` | `TAXI` | `MissionPayload` with `start`=the aircraft's REAL current position (auto — `sendTaxi` no longer overrides it with the drawn path's first point, see below), `waypoints`=the WHOLE drawn ground path (≥2 vertices, point 0 included as an ordinary via-point), `command_type: "TAXI"` | `POST /plan` — reuses the normal route-following pipeline; `validate_mission_payload` rejects a path with >`TAXI_MAX_ALTITUDE_SPREAD_M` (10m) altitude change, `SwarmEngine.__init__`'s `ground_speed_cap_mps` caps `V_max`/`roll_max` to `TAXI_MAX_SPEED_MPS`/`TAXI_ROLL_MAX_DEG` for the whole mission | `IMPLEMENTED` |
| 2 | `KALKIS` | `TAKEOFF` | `MissionPayload` with `start`=the aircraft's REAL current position (auto — the frontend no longer overrides it with a drawn point, see `useBackendTelemetryEngine.js#sendTakeoff`), a DYNAMIC number (≥1) of `waypoints` = the operator-drawn path, each tagged `"GROUND"` (still on the ground) or `"CLIMB"` (already airborne, climbing to the next point) via a parallel `takeoff_waypoint_stages` array (omitted ⇒ every waypoint defaults to `"GROUND"`, reproducing the original single-liftoff-point behavior), `goal`=the point where cruise altitude is reached (always the implicit final climb stage), `command_type: "TAKEOFF"`, optional `post_takeoff_behavior: "LOITER" \| "CONTINUE" \| "CLIMB_THEN_LOITER"` (+ `post_takeoff_cruise_altitude_m`, required for `CLIMB_THEN_LOITER`) — stages and behavior both chosen in `TakeoffBehaviorModal.jsx`'s per-point picker, behavior defaults to `null` (freeze in place, same as every other command) | `POST /plan` — every leg still bypasses the terrain-corridor search entirely (same mechanism as Taxi, now mission-wide regardless of stage — see `uav_adapter.py#plan_uav_mission`'s `bypass_leg_start_points`); a `"GROUND"`→`"GROUND"` leg hugs the ground, any leg landing on a `"CLIMB"` waypoint or `goal` is a REAL climb, gamma-clamped to `PlannerConfig.max_gamma_rad` per leg (not just the last one) if the operator draws two consecutive points too close together (`ground_hugging_points` now follows the operator's per-point stage instead of a fixed "all but goal" split); `validate_mission_payload` requires ≥1 waypoint, at least one `"GROUND"` stage, a monotonic stage sequence (no `"GROUND"` after a `"CLIMB"`), and enforces `MIN_TAKEOFF_DISTANCE_M` (150m) against the TOTAL ground-roll distance (summed across every consecutive `"GROUND"` leg, not just the first); `SwarmEngine.is_finished` (`physics.py`) returns `False` for as long as `center_uav.post_takeoff_behavior` is set, even once the drawn route completes — otherwise `routes.py`'s `websocket_telemetry` closes the mission's WS the SAME tick `update()` would have started the hold/continue/climb behavior, before a single frame of it is ever sent. Optional `takeoff_emergency_landing: bool` (`TakeoffBehaviorModal.jsx`'s Emergency Landing checkbox, enabled once ≥1 point is staged `"CLIMB"`) flips `goal`'s meaning from "cruise altitude reached" to "landed back on the ground, cancelling this takeoff" — `goal`'s own `ground_hugging` becomes `True`, the final leg is a symmetric gamma-clamped DESCENT instead of a climb, `validate_mission_payload` requires ≥1 `"CLIMB"` stage and rejects it alongside `post_takeoff_behavior` (landed already implies the default freeze), and `simulation.py#_settle_flight_states` resolves the aircraft to `GROUNDED` instead of `AIRBORNE` once the descent completes (`SwarmEngine`/`CoordinatedUAVEngine`'s new `takeoff_ends_grounded` flag). Optional `formation_transition_altitude_m: float` adds an altitude gate on top of `SwarmEngine`'s existing distance-only `takeoff_line_active`/`takeoff_line_switch_m` switch for an `N>1` mission (`_update_formation_phase` requires `center_uav.z >= formation_transition_altitude_m` before leaving ground-safe `LINE`) — a real backend capability, but **no longer reachable from `TakeoffBehaviorModal.jsx`**: every Takeoff dispatch from the UI is now one independent `N=1` mission per aircraft (see §3 "Every Takeoff aircraft is its own independent N=1 mission" below), so there is never a group left to reform, and the modal's old "Formation reform altitude" field was removed rather than left silently inert. Separately, every `TAXI` mission is unconditionally locked to `LINE` formation for its ENTIRE duration (`SwarmEngine.taxi_locked_to_line_formation`, not a payload field — Taxi never climbs, so there's no altitude-based "safe to reform" point at all) | `IMPLEMENTED` |
| 3 | `TIRMAN` | `CLIMB` | `MissionPayload` with `start`/`goal`(+`waypoints`) where `goal.alt`/`start.alt` differ, `alt_reference: "MSL"` on the goal, `command_type: "CLIMB"` | `POST /plan` — reuses route-following (altitude change is a normal side-effect of `dz`/`gamma`, see `physics.py:262-442`); `validate_mission_payload` rejects a request whose implied climb angle exceeds `CLIMB_MAX_GAMMA_DEG` (15°, matching `gamma_max`) | `IMPLEMENTED` |
| 4 | `ROTA_TAKIP` | `FOLLOW_ROUTE` | `{ waypoints: [[lat,lon], ...] }` | `/plan` — **implemented** | `IMPLEMENTED` |
| — | `LOITER` | `LOITER` | `{ center: [lat,lon] \| null, radiusMeters: number }` | `/plan` — **implemented** (bonus command, not one of the required 10, listed here because it shares the endpoint) | `IMPLEMENTED` |
| 5 | `SURUYE_KATIL` | `JOIN_SWARM` | `JoinSwarmPayload { source_mission_id: string, aircraft_ids: number[], formation?: string }` — `aircraft_ids` are 1-based sysids **within `source_mission_id`**, not the target | `POST /plan/join/{mission_id}` (target mission id in the URL) — `SwarmEngine.absorb_aircraft` grows the target's `N`/`uavs` (the one deliberate exception to fixed-`N`-per-mission), converting the joining aircraft's real position between the two missions' UTM projections; the source's copy is marked `status="MERGED"` and dropped from its formation | `IMPLEMENTED` |
| 6 | `SURUDEN_AYRIL` | `LEAVE_SWARM` | `LeaveSwarmPayload { aircraft_ids: number[] }` | `POST /plan/leave/{mission_id}` — `SwarmEngine.leave_swarm` removes the departing aircraft from `active_uav_indices` (reflowing the remaining formation, same mechanism as `reform_remaining`) and gives each departed aircraft a real circular holding pattern (`CoordinatedUAVEngine.begin_hold`/`_apply_hold`, `LEAVE_SWARM_HOLD_RADIUS_M`/`LEAVE_SWARM_HOLD_SPEED_MPS`) rather than freezing in place | `IMPLEMENTED` |
| 7 | `NOKTAYA_GIT` | `GOTO_POINT` | `{ coordinate: [lat,lon] }` | `/plan` — **implemented** | `IMPLEMENTED` |
| 8 | `HEDEFE_GIT` | `GOTO_TARGET` | `{ targetId: string, coordinate: [lat,lon] }` (`coordinate` is the target's position *at command time*; today's implementation ignores `targetId` entirely — see §5) | `/plan` — **implemented but not distinct from GOTO_POINT** | `IMPLEMENTED (alias)` |
| 9 | `HEMEN_DAL` | `IMMEDIATE_DIVE` | `{ dive_angle_deg: number, terminal_altitude_m?: number }` (omit `terminal_altitude_m` for a default descent relative to each aircraft's own current altitude — see §7) | `POST /plan/dive/{mission_id}` (synchronous, REFORM-style — **not** the timeline ledger/dispatcher) — **implemented** | `IMPLEMENTED` |
| 10 | `PISTE_DON` | `RTB` | `{ runwayId?: string }` (omit to use each UAV's assigned GCS position, today's behavior) | `/plan` — **implemented but not distinct from GOTO_POINT** (no home-point concept, no auto-trigger) | `IMPLEMENTED (alias)` |

**Every Takeoff aircraft is its own independent N=1 mission (frontend-only, no new payload field)**: `sendTakeoff` (`useBackendTelemetryEngine.js`) dispatches one `/plan` Takeoff mission PER selected aircraft, never one shared `N>1` mission for the whole selection — even for a plain (non-batched) multi-aircraft dispatch. This is load-bearing, not incidental: `SwarmEngine.__init__` (`physics.py`) ends with `self.set_formation(initial_formation)`, whose default `reposition=True` INSTANTLY snaps every follower's `(x, y, z)` to `center_uav.position + formation_offset` — correct for an airborne swarm genuinely converging into a formation, but wrong for Takeoff, where each aircraft has just finished its OWN independent Taxi leg and sits at its OWN scattered real position, not a shared launch point. A single `N>1` Takeoff mission was silently teleporting every follower onto/near the leader's (`selected[0]`'s) position on dispatch — including dragging the WHOLE group back to the staging zone whenever the leader itself resolved as a stale/idle aircraft (`dispatchToBackend`'s `idleSelected` sorted before `liveSelected`) — matching the reported "aircraft disappear and reappear at the staging zone instead of taking off from their current position" bug. `FORMATIONS[name](1, d)` always degenerates to a single `(0.0, 0.0, 0.0)` offset, so an `N=1` mission never repositions its one aircraft; `formationMode` is therefore a no-op for Takeoff, and `TakeoffBehaviorModal.jsx` no longer exposes a "Formation reform altitude" control (`formation_transition_altitude_m`/`taxi_locked_to_line_formation` remain real backend capabilities, just no longer reachable from this UI — there is never a group left to reform once every aircraft dispatches independently).

**Runway batching (Takeoff only, frontend-only, no new payload field)**: `TakeoffBehaviorModal.jsx`'s "Runway batch size" field, shown for a multi-aircraft dispatch, splits the selection into `ceil(N/batchSize)` groups scheduled `batchIntervalS` seconds apart — `handleConfirmTakeoff` in `MapWindow.jsx` awaits the first group (so failure is reported immediately), then schedules the rest via `setTimeout`, each surfacing its own success/failure when it actually fires. Within every group, `sendTakeoff` still dispatches each aircraft as its own independent `N=1` mission (see above) — batching only staggers WHEN a group's aircraft dispatch, it never groups them into one shared mission. There is no backend concept of a "batched mission": every dispatched Takeoff is a completely ordinary `N=1` mission, same path/stages/behavior, just its own single `client_aircraft_ids` entry. Not supported for a Timeline-scheduled Takeoff (one scheduled task claim is one dispatch outcome in the task ledger; a scheduled Takeoff always launches its whole selection together, one independent mission per aircraft, all at once).

**Every Taxi aircraft is ALSO its own independent N=1 mission (frontend-only, no new payload field)**: `sendTaxi` (`useBackendTelemetryEngine.js`) applies the exact same fix as Takeoff above, for a second, Taxi-specific reason on top of the shared one: `SwarmEngine.is_finished` (`physics.py`) checks ONLY `center_uav.current_idx >= total_points` — the LEADER's own progress — so a shared `N>1` Taxi mission's WebSocket closes the instant the leader finishes, even if a follower (typically further back in the ground-safe `LINE` formation) hasn't yet caught up to its own formation-offset target. That follower's last-reported "arrived" position is then short of where it was actually headed, so even a correctly per-aircraft-dispatched Takeoff right after would (correctly!) start from that wrong position — fixing Takeoff alone could not fully fix "aircraft doesn't start Takeoff from its real post-Taxi position" while Taxi still shared one mission across the whole selection. `startPositionOverride` (previously: the drawn path's own first point, forcing the WHOLE selection to start the leg at that one shared point) is dropped for the same reason it never applied to Takeoff/Climb — every aircraft now starts from its own real position, with the drawn path's first point folded in as an ordinary (still ground-hugging — `uav_adapter.py`'s `command_type == "TAXI"` branch marks EVERY leg ground-hugging unconditionally, including this new leading one) via-point.

**GCS Dashboard is a standalone popup, not embedded in the "GCS" (Stations) popup**: `ASSET_CATEGORIES`' `GCS_DASHBOARD` entry (`SidePanel.jsx`) opens its own popup titled "GCS Dashboard", independent of the "GCS"/"Ground Control Stations" popup (which now shows ONLY the Stations list, its original pre-dashboard form) — the two answer different questions ("where are my ground stations" vs. "what's happening on the ground right now") and were previously coupled into one popup, meaning you could never see one without the other. GCS Dashboard shows (1) airborne count — `acs` aircraft whose `fleetStatus` (`engine/fleetReconciliation.js#mergeFleetAircraft`) is `"CONNECTED"`/`"UNCONFIGURED"`, i.e. currently receiving live telemetry from an active mission; (2) per-staging-zone parked count — idle aircraft (`fleetStatus` NOT connected) grouped by `assignedStartZoneId`, the same field the Zones popup's own capacity check already uses; (3) a session-local (not persisted, resets on page reload) recent takeoff/landing log, `useBackendTelemetryEngine.js#groundOpsLogRef`, capped at `MAX_GROUND_OPS_LOG_ENTRIES` (200) — `dispatchToBackend` records `TAKEOFF_ISSUED` once a Takeoff mission is accepted, `handleMissionSocketClosed` records `LANDED` when a mission naturally completes AND it was either a Taxi (always ends grounded) or an emergency-landing Takeoff (`meta.takeoffEmergencyLanding`) — a normal Takeoff's natural completion (ending airborne/loitering/continuing) is never logged as "landed".

**Route waypoints are reachable from the Routes popup, not just the map (`SidePanel.jsx`)**: each route row in the Routes popup has a new expand/collapse chevron (`expandedRouteIds`/`toggleRouteExpanded`) that reveals every one of that route's waypoints as its own clickable sub-row — clicking one opens the route AND centers the camera on that single point (`focusCameraOnGeometry` degenerates to a single-point focus for a 1-element array, matching `RouteDetailsPanel.jsx`'s own per-point "go to" behavior), so a specific waypoint no longer has to be found and clicked on the map to be inspected.

**Frontend<->backend mission-dispatch logging**: every `/plan` call passes through `backendAdapter/backendMissionClient.js#planMission`, the single choke point regardless of caller or command type — it `console.log`s the exact outgoing payload (`"[MISSION-DISPATCH] frontend -> backend /plan request"`, full body: `N`, `client_aircraft_ids`, `start`/`goal`/`waypoints`, `command_type`, ...) and the response (`"...backend -> frontend /plan response"` on success, `console.error` with status/detail on an HTTP rejection); `waitForMissionReady` additionally logs when a mission becomes `READY` or `FAILED`. Backend-side, `routes.py#api_plan` mirrors this with `log_event` calls tagged `mission.plan.received` (logged before validation/legality can reject, so a rejected request still leaves a trace of exactly what was asked for), `mission.plan.rejected_by_validation` (400), `mission.plan.rejected_by_flight_state` (409), and `mission.plan.response` (the `ACCEPTED` ack); `mission_tasks.py#plan_mission_task`'s existing `plan.ready` event was extended with `requested_n`/`active_uav_count`/`client_aircraft_ids`, plus a new `plan.aircraft_count_mismatch` ERROR event that fires if `len(SwarmEngine.active_uav_indices) != payload.N` — the authoritative, single-point check for "the backend silently activated fewer aircraft than were requested." Grep the browser console for `[MISSION-DISPATCH]` and the backend console for `mission | plan.` to line up a specific dispatch end-to-end.

**Why Taxi/Takeoff/Climb ended up reusing `/plan` instead of getting new execution surfaces**: the original sketch above (still visible in git history) assumed these needed ground-motion/runway-specific engines. In practice, `CoordinatedUAVEngine`'s existing route-following (lookahead target, coordinated-turn speed limiting, `gamma`-based altitude change) already covers "follow a drawn path, possibly gaining/losing altitude" — the only genuinely new work was validation (flat-path check, runway-length check, climb-angle feasibility check) and, for Taxi specifically, a physics parameter override (`ground_speed_cap_mps`). This is a good example of why "recommended sequencing" estimates should be revisited once the closest existing primitive is actually inspected, not trusted from a first-pass read.

**Why Join Swarm didn't need the assumed persistent-swarm-identity redesign**: it turned out to need only the smaller fix — `SwarmEngine.absorb_aircraft` (§1 above) — of allowing one mission's `SwarmEngine` to grow at runtime by taking a real, position-continuous transfer from another live mission, rather than the larger prerequisite (a swarm entity that survives independently of any one mission) hypothesized here originally.

All `params` values are subject to `timeline_store.py`'s existing `MAX_TASK_VALUE_BYTES` (256KB) budget (`timeline_store.py:35, 91-99`) — no per-command schema here needs its own size limit.

### 3.1 Flight-state legality (HTTP 409)

`kinematik/flight_state.py` tracks a per-aircraft phase (`GROUNDED`/`TAXIING`/`TAXIED`/`TAKING_OFF`/`AIRBORNE`/`CLIMBING`/`DIVING`/`LOITERING`) that survives across `mission_id` boundaries, keyed by the same stable `client_aircraft_ids` used elsewhere (`state.mission_client_aircraft_ids`). Every command-accepting endpoint (`/plan`, `/plan/dive`, `/plan/leave`, `/plan/join`, `/plan/reform`) checks the requested `command_type` against each targeted aircraft's current phase **before** accepting the command, and rejects an illegal one with `409 Conflict` (not `400` — the payload is shape-valid, just not applicable to this aircraft's current state right now). CLIMB and every other flight command require an airborne one; TAKING_OFF/DIVING are exclusive "busy" phases no command can interrupt. TAXI accepts `GROUNDED`/`TAXIING`/`TAXIED` (can (re)taxi from fresh, mid-taxi, or a completed-but-not-yet-launched position). An aircraft with no prior tracked phase is always permitted — **except for TAKEOFF** (see below) — a backward-compatible default (see `flight_state.py`'s file-header comment).

**TAKEOFF requires a COMPLETED Taxi, not just "grounded" (user requirement)**: `TAKEOFF`'s legal source is `TAXIED` ONLY — neither `GROUNDED` (never taxied) nor `TAXIING` (taxi still in progress) is accepted, and TAKEOFF is the one `command_type` (`flight_state._REQUIRES_TRACKED_STATE`) where even a never-tracked aircraft is rejected, since "never tracked" and "never completed a Taxi" are the same fact here — a Takeoff must never launch from an unverified position. `TAXIED` is written by `simulation.py#_settle_flight_states` once a `TAXIING` aircraft's mission physically finishes (`leader_route_done`) — kept deliberately distinct from `GROUNDED` (which would make "never taxied" and "just finished taxiing" indistinguishable, defeating the whole point of this check). A fresh aircraft (or one that landed via an emergency-landing Takeoff, which settles to `GROUNDED`) must go through a real Taxi mission and let it reach `TAXIED` before Takeoff will be accepted.

This is also what makes scheduling TAXI/TAKEOFF/CLIMB/JOIN_SWARM/LEAVE_SWARM/IMMEDIATE_DIVE through the timeline (§8) safe: a task's legality is checked at *claim/dispatch* time against the aircraft's actual state then, not at schedule time when the future state is unknowable.

---

## 4. The dispatcher (net-new component, blocks every command)

**Contract**: a new backend loop (proposed location: a new `kinematik/dispatcher.py`, driven from the same tick loop as `simulation.py` or its own lightweight poll) that:

1. Calls `timeline_store.list_tasks()` (or a new `list_tasks(status="READY")` filter) periodically.
2. For each `READY` task, calls `timeline_store.claim_task(task_id)` — this atomically moves it to `DISPATCHING` with a lease (`CLAIM_LEASE_SECONDS`, default 300s), so a slow dispatcher tick and a slow-starting mission can't double-claim.
3. Dispatches to a per-`command_type` handler function based on the table in §3. For the four `/plan`-backed commands (Follow Route, Go to Point, Go to Target, RTB, plus bonus Loiter), the handler translates the task's `params`/`aircraft_ids` into a `MissionPayload` and calls `plan_mission_task` directly (in-process), rather than the current pattern of the *frontend* calling `POST /plan` itself.
4. On successful mission creation, calls `timeline_store.complete_task(task_id, status="PLANNED", mission_id=...)`, then lets the existing `_reconcile_timeline_tasks` polling (or a push from the same handler) carry it through `EXECUTING` → `COMPLETED`/`FAILED` as today.
5. On any exception before a `mission_id` exists, calls `timeline_store.complete_task(task_id, status="FAILED", error=str(exc))`.

**Why this matters even for the 4 "working" commands**: today, a timeline task scheduled for a future time does nothing on its own — the operator (or frontend code) must be present and separately trigger `/plan` at the right moment. A real dispatcher is what makes "schedule this for 14:32 and walk away" actually work, which is implicit in spec 4.2's "scheduled... through the timeline panel."

**Error codes this introduces** (extending the existing `_timeline_http_error` mapping, `routes.py:42-47`):

| Code | Meaning | Existing precedent |
|---|---|---|
| `400` | Malformed params for the command type, or `command_type` not in `VALID_COMMAND_TYPES` | `TimelineTaskError` → `HTTPException(400)` |
| `404` | Task id not found | `KeyError` → `HTTPException(404)` |
| `409` | Scheduling conflict (aircraft double-booked) or ledger at capacity | `TimelineTaskConflict` → `HTTPException(409)` |
| `422` | **New** — dispatcher successfully claimed the task but the execution surface rejected it (e.g. `/plan`'s `validate_mission_payload` raised `ValueError`) — surfaced via `complete_task(status="FAILED", error=...)`, not an HTTP response, since dispatch is async from the operator's original request | New for this contract |

---

## 5. De-aliasing Go to Target and RTB

Both already reach `/plan` and fly correctly for the *common case* (static destination coordinate). Two follow-up changes are in scope before spec compliance is real, not integration-only:

- **Go to Target**: accept and store `targetId` on the timeline task and in `state.record_command`'s params. Minimum viable distinctness for Week 4: if the target's coordinate changes after the command is issued (the operator drags the target, or a future live-target-tracking feature updates it), the frontend should be able to detect the mismatch between "coordinate the aircraft is currently flying to" and "target's current coordinate" and prompt a re-plan — this does not require backend-side tracking yet, just frontend-side staleness detection using data that already exists (`TargetLayer.jsx`'s live target position vs. the dispatched command's frozen `coordinate`).
- **RTB**: today's `handleRTB` (`MapWindow.jsx:939-947`) already resolves "each UAV's assigned GCS" client-side before calling `/plan` — so the frontend *has* a home-point concept, it just isn't visible to the backend. Minimum viable distinctness: pass the resolved GCS coordinate through as `runwayId`/explicit `goal`, and have the backend echo `"RTB"` distinctly enough in `mission_command_log` that a future auto-battery-trigger (currently absent, see `physics.py:26-28`) has something to call. Full landing-pattern/approach generation (spec's Return to Runway sub-spec) is out of scope for a "de-alias" pass — it is its own net-new command (see §3 row 10 caveat).

---

## 6. Cancellation contract (spec 4.8)

Two distinct capabilities, both required, currently only the first exists:

1. **Cancel a not-yet-dispatched task** (`QUEUED`/`READY`) — **exists**: `DELETE /timeline/tasks/{id}` → `timeline_store.cancel_task`. No changes needed.
2. **Abort an in-flight command** (`DISPATCHING`/`PLANNED`/`EXECUTING`) — **does not exist**. Proposed addition: `POST /timeline/tasks/{id}/abort`, valid only for `ACTIVE_STATUSES`, which (a) if the task has a `mission_id`, signals the running `SwarmEngine` to stop (new `SwarmEngine.abort()` — nearest existing precedent is `inject_fault(..., "CLEAR")`'s pattern of mutating engine state mid-tick, `physics.py:821-847`, though abort should freeze/RTB rather than clear a fault) and (b) transitions the timeline task straight to `CANCELLED` via a new `timeline_store` function (`abort_task`, since `complete_task` only accepts `PLANNED/EXECUTING/COMPLETED/FAILED` today, `timeline_store.py:432`, and `cancel_task` only accepts `EDITABLE_STATUSES`, `timeline_store.py:391`).
3. **Bulk cancellation**: a frontend-only concern once (1) and (2) exist — needs multi-select in `MissionTimelineView.jsx` (today `selectedCommandId` is a single value) and a loop calling whichever of (1)/(2) applies per selected task, surfacing partial-failure (some cancelled, some already terminal) rather than an all-or-nothing UX.

---

## 7. Immediate Dive — full spec (Week 4 template command)

Chosen as the first net-new command to implement end-to-end (see `WEEK4_GAP_ANALYSIS.md` §"Recommended sequencing") because it has the smallest net-new physics surface of the six missing commands — no runway/ground modeling, closest existing primitive already in the codebase.

### Request (timeline task creation)
```
POST /timeline/tasks
{
  "command_type": "IMMEDIATE_DIVE",
  "task_type_id": "HEMEN_DAL",
  "aircraft_ids": [1, 2, 3],
  "scheduled_at": <epoch seconds, typically "now">,
  "duration_seconds": <estimate, e.g. 30>,
  "params": {
    "dive_angle_deg": 45,
    "terminal_altitude_m": null
  }
}
```

### Backend validation (before `claim_task` ever succeeds)
- All `aircraft_ids` must belong to the same, currently-`EXECUTING`, `mission_id` (a dive command targets aircraft already in the air — reject with `422` if any target aircraft isn't found flying).
- `dive_angle_deg` must be steep enough to be meaningfully different from the existing route's `gamma_max` (15°, `physics.py:184`) — implemented as `MIN_DIVE_ANGLE_DEG`/`MAX_DIVE_ANGLE_DEG` (20°-80°, `physics.py`), rejected with a clear error rather than silently no-op'ing a shallow "dive."
- `terminal_altitude_m`, if given, is validated **relative to each targeted aircraft's own current altitude** (`SwarmEngine.begin_immediate_dive`), not against ground/DEM data: the main process holds no live terrain service (`uav_adapter._service` is only ever constructed inside a planning worker process, never the main process — see `uav_adapter.py`'s own file-header comment), so `/plan/dive` cannot perform a synchronous terrain lookup without either adding worker-pool round-trip latency to a command whose entire premise is immediacy, or duplicating a terrain cache in the main process. A first implementation therefore requires `terminal_altitude_m` to be at least `DIVE_MIN_DESCENT_M` (30m) below the aircraft's current altitude — enough to guarantee the command is a real descent — and defaults to `DIVE_DEFAULT_DESCENT_M` (300m) below current altitude when omitted. **This means true ground-clearance safety (terrain-aware floor validation, matching `uav_adapter._clamp_alt`'s quality) is not yet enforced** — an operator can still command a descent into terrain if they supply an unsafe `terminal_altitude_m`. This is the same class of trust boundary the codebase already accepts elsewhere (see the AGL/MSL `GeoPoint` comment, `models.py:23-29`, which places equivalent trust in the caller) but is worth flagging as a explicit follow-up: routing dive terminal-altitude validation through the planning worker pool (accepting the latency) or maintaining a lightweight main-process terrain cache are the two realistic paths to closing this gap.

### Execution
- New `SwarmEngine` method, e.g. `begin_immediate_dive(aircraft_indices, angle_deg, terminal_altitude_m)`, generalizing `glide_without_thrust` (`physics.py:237-260`) — same shape (override `gamma`/relax speed toward a descent-appropriate target) but commandable rather than fault-only, and steeper than the existing fixed 5°.
- Command-log status: `PLANNED` (accepted, not yet visibly diving) → `EXECUTING` (dive angle actively applied) → `COMPLETED` (terminal altitude reached, engine returns to normal flight or holds) or `FAILED` (e.g. ground proximity abort, alarm-triggered).
- The response to the *original* dive command (however issued — see §4, this flows through the same `/plan`-less dispatcher path as everything else, there is no separate REST verb for "issue a dive") should include a `trajectory` field: a short polyline (`[[lat,lon,alt], ...]`) the frontend can render immediately without waiting for live telemetry to trace it out — computed the same way `divePrediction.js`'s client-side preview already estimates one, but authoritative (server-computed from the actual command parameters, not the client's guess).

### Frontend (spec 4.6/4.7)
1. Operator selects aircraft, invokes "Immediate Dive" (a `FormationBar` button for immediate dispatch, or via the timeline's right-click menu to schedule it — both paths now available, see §8).
2. **Confirmation dialog** (new `ImmediateDiveConfirmModal.jsx`, modeled on `SwarmCreateModal.jsx`'s affected-unit list + `SwarmSwapModal.jsx`'s required-checkbox pattern): lists every affected aircraft by name/id, states the dive angle and terminal altitude, requires explicit confirmation before the command is sent. Reuse `useConfirmAction.js` only if a lighter two-click pattern is preferred over a full modal — product call, not a technical constraint.
3. On confirm, dispatch the command (creates the timeline task per the request shape above, or — once the dispatcher exists — calls it more directly; either way the operator-visible behavior is "dive begins immediately," matching the command's name).
4. **Trajectory visualization**: on receiving the backend's authoritative `trajectory` (from the command's `result` once `COMPLETED`, or from a new immediate response field if dispatch is made synchronous enough — implementation detail, not contract-breaking either way), render a *frozen* polyline distinct from `DivePredictionLayer.jsx`'s live preview (which should keep working independently as a pre-commit planning aid). Suggested: new `DiveTrajectoryLayer.jsx`, or extend `DivePredictionLayer.jsx` with a "committed" mode keyed by `command.id` so multiple simultaneous dives each keep their own frozen trace.
5. Timeline: the dive task appears and transitions through the lifecycle in §2 like any other command, with the existing status CSS (`index.css:3534-3553`) automatically giving it correct visual treatment.

---

## 8. Rollout mechanics (how a command goes from `PLANNED` to shipped)

*All ten commands have now gone through this sequence — kept below as the reference process for any future command, with the actual outcome noted per step.*

1. Backend: add to `models.COMMAND_TYPES` (`models.py:16`) if it needs `/plan` — this ended up covering Taxi/Takeoff/Climb too (they reuse `MissionPayload`'s `start`/`goal`/`waypoints`, differentiated by `command_type`-gated validation, not a separate shape). Commands with a genuinely different request shape (Immediate Dive, Join/Leave Swarm) instead got their own Pydantic payload (`DivePayload`/`JoinSwarmPayload`/`LeaveSwarmPayload`) and dedicated endpoint (`/plan/dive`, `/plan/join`, `/plan/leave`) rather than a dispatcher handler — the generic dispatcher from §4 was never built; each of these commands is issued directly by the frontend, same pattern as the four pre-existing commands.
2. Backend: implement the execution handler + command-log status transitions per §2.
3. Backend: unit tests (`kinematik/tests/`) covering validation rejection, successful execution, and failure/abort paths.
4. Frontend: **initially left `phase: 2` in `timelineCommands.js`** for all six new/newly-real commands — the generic `TimelineContextMenu.jsx` scheduling menu had no form fields for a drawn path/target altitude/target-swarm picker, and flipping the gate without matching fields would have produced a broken UI, not a working one. Each command got its own dedicated *immediate*-dispatch creation flow first (drawing tool, confirmation modal, or FormationBar button), still appearing in timeline history automatically via `mission_command_log`. **All six were later flipped to `phase: 1`** once two prerequisites landed: (a) `kinematik/flight_state.py`'s backend-authoritative legality checking (§3.1), which makes it safe to claim/dispatch a scheduled command at an unknown future time; and (b) for Taxi/Takeoff/Climb specifically, a "Draw path on map…" handoff in `TimelineContextMenu.jsx` (`PATH_DRAW_COMMAND_TYPES`) that hands the draw off to the same map tool used for immediate dispatch, deferring the actual `createTimelineTask` call until the drawn path (and, for Takeoff/Climb, the confirmation modal) is ready — see `MapWindow.jsx`'s `scheduledDrawRequest`/`queueScheduledCommand`. Join Swarm/Leave Swarm/Immediate Dive needed no new UI at all, since their existing point/id-based form fields already fit the generic menu.
5. Frontend: drawing tool / dispatch UI per the command's own spec section — `useGroundPhaseTool.js` + `GroundPhaseDrawLayer.jsx` ended up shared across Taxi/Takeoff/Climb (parameterized by `phase`/`maxPoints`) rather than three separate tool+layer pairs, deliberately avoiding a fourth/fifth repeat of the interaction-shell duplication already flagged between Route/Zone/Measurement draw layers.
6. Frontend: unit tests + one integration test exercising create → dispatch → status transition → cancel.
7. Update this doc's status column and `WEEK4_GAP_ANALYSIS.md`'s status matrix in the same PR — done for this pass.

---

## 9. Versioning

No version negotiation exists in the API today (no `Accept`/`X-API-Version` header, no `/plan` schema version field). For Week 4's scope, additive-only changes (new optional `MissionPayload` fields, new `command_type` values, new optional `params` keys) are safe without a version bump, consistent with existing fields like `client_aircraft_ids` (`models.py:90-97`, explicitly documented as backward-compatible-optional). A breaking change (renaming/removing a field, changing `params` shape for an already-shipped command) would need a real versioning story — out of scope to design speculatively here; flag it if/when it's actually needed rather than building it now.
