# Selective Feature Port — Migration Report

**Source:** `UI/UX-timeline+sidebar-merged-session`
**Target (authoritative):** `proto-1.0.0`
**Scope:** 15 numbered features (Frontend #1–9, Backend #10–15), ported one at a time with tests and a diff review after each.

---

## Ported

### Frontend

1. **Distance-based aircraft clustering** — `clustering.js` rewritten from a screen-anchored `floor()` grid with sticky-cell hysteresis to a real algorithm: grid used only to narrow the neighbor search, cluster membership decided by actual pixel distance via union-find (path compression), with a `maxDiameterPx` cap (default `2×cellPx`). Clustering decisions are now invariant to camera pan/zoom.
2. **Operator-adjustable clustering density** — `cellPx`/`minCount` moved from a hardcoded module constant in `AircraftLayer.jsx` into `hudConfig.js` as a persisted, clamped, operator-facing setting (`MIN/MAX_CLUSTER_CELL_PX` 16–120, `MIN/MAX_CLUSTER_MIN_COUNT` 2–10), with sliders in the HUD CFG panel (`SidePanel.jsx`).
3. **Timeline idempotent task creation + optimistic concurrency** — `client_command_id` generated per queue attempt (`crypto.randomUUID`, with a fallback) and deduplicated server-side; every mutating call (update/cancel/claim/complete) now carries `expected_state_version`, refused with a 409 (`TimelineTaskVersionConflict`) if the task moved underneath the operator.
4. **Timeline WAITING status + `wait_reason`** — a task whose schedule conflicts with another active task now parks as `WAITING` (with a human-readable reason) instead of being rejected outright, and re-resolves automatically once the conflict clears. `_SCHEDULE_CONFLICT_STATUSES` was narrowed to exclude `PLANNED`/`EXECUTING`, fixing a real bug where a dispatched task blocked new scheduling on its own duration *estimate* long after it had actually started.
5. **REJECTED distinct from FAILED** — a new terminal status for missions the backend actively rejected (vs. accepted-then-broke), reconciled correctly by `routes.py`'s mission-status sync.
6. **Timeline swarm-scope leak fix (high priority)** — a command queued from an individual aircraft's lane (nested under an expanded swarm) was at risk of inheriting that swarm's `swarmId`, since the lane object carries it for color-swatch purposes. Fixed at all three call sites that actually construct a command's scope: `TimelineContextMenu.jsx`'s `submit()`, `MapWindow.jsx`'s `queueScheduledCommand` (path-draw hand-off), and `MissionTimelineView.jsx`'s drag-and-drop reassignment (a dropped command now re-scopes to whatever lane it lands on, via a `data-swarm-scope-id` dataset attribute on each lane).
7. **Timeline existing-entity pickers** — `TimelineContextMenu.jsx` can now pick an already-drawn route (Follow Route), an already-placed target (Go to Target), an already-drawn Taxi/Takeoff/Climb path (skips the live map-drawing step entirely via a new `existingWaypoints` hand-off), or an existing swarm (Join Swarm, replacing a raw numeric aircraft-ID field) — all sourced from data `MapWindow.jsx` already holds (`drawingStore`, `targetTool`/`routeTool`/`taxiTool`/etc.), no new source of truth.
8. **LEAVE_SWARM confirmation checkbox** — required before the Queue button will submit a Leave Swarm command.
9. **Resizable Timeline panel** — a pointer-drag vertical resize handle at the panel's top edge, session-only (plain React state, no persistence — a reload always returns to the CSS default height).

### Backend

10. **Independent `climb_rate_limit_mps`** — a new, optional per-mission vertical-rate cap (max 30 m/s), applied inside `CoordinatedUAVEngine.update()` as a *second*, purely-tightening gamma clamp (`asin(rate/speed)`) layered on top of — never replacing — the existing static `gamma_max` and the unrelated `climb_speed_mps` (horizontal V_max override). Unlike `climb_speed_mps`, it isn't gated to `command_type=="CLIMB"`, since the physics integration point runs for every route-following command.
11. **Structured 409 for flight-state rejections** — all 5 gated endpoints (`/plan`, `/plan/reform`, `/plan/dive`, `/plan/leave`, `/plan/join`) now return `{message, aircraft_id, command_type, current_state}` instead of a plain string, via a new `_flight_state_http_error` helper.
12. **`POST /plan/reset-flight-state`** — an ops/recovery endpoint that clears one or more aircraft's tracked flight-state entirely (`flight_state.reset`), for the case where an aircraft is abnormally stuck in a committed phase (`TAKING_OFF`/`DIVING`/`LANDING`) that no command can legally leave.
13. **Telemetry-extra `flightState`/`activeCommandType`** — two new, purely additive fields on each aircraft in the existing `operational_runtime.py` snapshot pipeline (`GET /operational/snapshot`), sourced from `flight_state.py`'s own tracked-state store. Required extending `state.record_flight_state`/`flight_state.transition`/`flight_state.settle` to also track *which* command produced the current phase (a new `current_command_type` accessor).
14. **`GOTO_MARKER` command type** — added end-to-end (`COMMAND_TYPES`, `_TRANSITIONS`, `VALID_COMMAND_TYPES`, `timelineCommands.js`, `TimelineContextMenu.jsx`'s picker, `MapWindow.jsx`'s dispatch branch) reusing `GOTO_POINT`'s execution semantics exactly — confirmed neither `GOTO_POINT` nor `GOTO_TARGET` is ever branched on in `uav_adapter.py`, so no physics/planning changes were needed.
15. **Authoritative simulation clock** — `state.sim_clock` gained a `time` field that starts at the real wall-clock epoch and advances inside `simulation_loop()` by the exact same `dt_sim = real_elapsed × scale` already computed for physics each tick, so it can never drift from what the simulation itself integrated, and freezes automatically while paused (the loop's existing early-`continue` already skips past the advance).

---

## Intentionally Adapted

- **`timeline_store.py`** was *not* copied from the source branch. Its `ACTIVE_STATUSES`/`TERMINAL_STATUSES`/`EDITABLE_STATUSES`, conflict-detection, and version-bumping logic were re-integrated onto proto-1.0.0's own existing store, preserving everything proto-1.0.0 already had.
- **`climb_rate_limit_mps`** was deliberately made command-type-agnostic rather than mirroring `climb_speed_mps`'s `CLIMB`-only gate, since the shared physics integration point makes that the more useful (and equally simple) design — a considered broadening, not a literal port (this feature doesn't exist in the source branch at all).
- **`reset-flight-state`, `telemetry-extra`, and the authoritative sim clock** were designed fresh — none exist in the source branch (`git grep` confirmed zero matches for all three) — using only proto-1.0.0's own existing primitives (`flight_state.py`'s state store, `operational_runtime.py`'s already-running snapshot pipeline, `simulation_loop`'s already-computed per-tick `dt_sim`) rather than introducing new mechanisms.
- **GOTO_MARKER's "+ Add marker on map"** quick-create shortcut was *not* wired up. proto-1.0.0 has no "arm a mode, click to place" flow for markers the way it does for targets (`targetTool.toggleDraw`) — markers are only created via `MapCommandPanel.jsx`'s own right-click-at-a-specific-point context menu. Picking an *existing* marker works fully; inventing a new interaction pattern to support quick-create was judged out of scope for a "reuse GOTO_POINT execution semantics" port and was left out rather than shipped half-broken (the picker correctly omits the option whenever nothing is wired to act on it).

---

## Not Ported

Confirmed untouched, exactly as instructed: Landing routes, GCS Dashboard, Zone/GCS locking, the Fleet Conflicts layer, the richer sidebar/dashboard, `TAXIED` flight state, current Landing validation/execution, reference-aware TAXI altitude validation, the follower-yaw-freeze fix, alarm-transition logging, HTTP traffic timing middleware, the resource-monitor background loop, measured-RAM planning-pool sizing, existing Timeline lifecycle logging, and the current command/physics architecture generally.

---

## Tests

| Suite | Before | After | New/changed |
|---|---|---|---|
| Backend (pytest) | 299 | 318 | 19 |
| Frontend (vitest) | 666 | 683 | 17 |
| Proxy (vitest) | 89 | 91 | 2 |
| **Total** | **1054** | **1092** | **38** |

All 1,092 tests pass; 0 failures. Every feature above has direct coverage — including two purpose-built fast unit-test files (`test_climb_rate_limit.py`, exercising `CoordinatedUAVEngine` directly against a synthetic route so it doesn't need deployed DEM/routing data) and real end-to-end `/plan` round-trip tests where routing data was needed.

**Deliberate test-scope decision:** no HTTP-level `TestClient` tests were added for `routes.py`'s Timeline-endpoint wiring (create/update/cancel/claim/complete) — the underlying `timeline_store.py` logic is already thoroughly unit-tested, the wiring itself is thin, and there's no existing test-injectable path for that store's file location through the HTTP layer without risking touching real persisted state.

---

## Regressions Found and Fixed During the Work

The incremental, diff-per-feature workflow surfaced four real issues before they shipped:

1. **`AircraftLayer.jsx` crashed the entire map on load** — a stray `clusterStickyKeyRef.current = new Map()` reference survived the clustering rewrite (feature #1) even though the ref itself had been removed. Invisible to unit tests (jsdom doesn't render Cesium); caught only via live browser verification while testing feature #7, then traced back and fixed at the root.
2. **`backendMissionClient.js`'s 5 mission-command error handlers would have shown `"[object Object]"`** instead of a readable error once the backend started returning a structured 409 body (feature #11) — `if (body?.detail) detail = body.detail` silently swallowed the shift from string to object. Caught by tracing the *consumer* side of the backend change before considering it done; fixed with a type check, verified with new tests.
3. **The resizable panel's CSS `clamp()` was self-limiting** — its max bound was accidentally set to the same expression as its own default fallback, so dragging the handle could shrink the panel but never grow it past the original size. Not visible in jsdom (doesn't compute `clamp()`); caught via a real drag simulated in the live browser, fixed by decoupling the max bound from the default.
4. **Two pre-existing tests silently degraded** when the 409 shape changed — `"TAKEOFF" in response.json()["detail"]` works as a substring check against a string but silently becomes a *dict-key* check against an object (always false for a `message`/`aircraft_id`/… body). Found and fixed while updating assertions for feature #11, not left to fail.

No other regressions were found in the final full-suite runs (backend, frontend, proxy) after each feature.

---

## Remaining Architectural Gaps

- **Timeline dispatcher — unresolved, independent work.** Confirmed missing on *both* branches: there is no backend loop that claims a `READY` Timeline task and starts it. `MissionTimelineView.jsx` polls `/timeline/tasks` and self-dispatches `READY` tasks from the browser, which only works while an operator has the Timeline panel open in a live session. This port task was explicitly scoped to leave this unsolved rather than invent one, and no fake dispatcher was introduced.
- **Abort-capability for executing commands — unresolved, independent work.** Confirmed missing on both branches: `timeline_store.py`'s `EDITABLE_STATUSES` (`QUEUED`/`READY`/`WAITING`) never included `DISPATCHING`/`PLANNED`/`EXECUTING` — there is no way to cancel a Timeline task once it has actually been claimed/dispatched. Left unsolved per this task's explicit scope.
- **A `SimulationTwin`-style architecture** does not exist on either branch and was not introduced here.
- **`LEAVE_SWARM` from `GROUNDED`/`TAXIING`** remains restricted — a deliberate proto-1.0.0 design choice, left unchanged.
- **GOTO_MARKER quick-create** (see *Intentionally Adapted* above) — picking an existing marker works; placing a brand-new one from the Timeline picker does not, because no "arm-then-click" marker-creation flow exists anywhere in proto-1.0.0 yet.
