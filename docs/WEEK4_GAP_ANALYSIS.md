# Week 4 Gap Analysis — Full Mission Command Set and Timeline Completion

**Audit date:** 2026-08-01
**Scope:** `Code/backend/kinematik/` (+ `Code/backend/uav/`) and `Code/frontend/src/` against the Week 4 spec (10 mission command types, timeline task assignment/drag-drop/history, destination markers, Immediate Dive confirmation + trajectory, command cancellation).
**Method:** Static read of both codebases, file:line citations throughout. No runtime verification performed in this pass.

This is a companion to [`IMPLEMENTATION_PROGRESS_AUDIT.md`](./IMPLEMENTATION_PROGRESS_AUDIT.md) (2026-07-15, general system audit) scoped specifically to the Week 4 deliverables.

---

## Executive summary

*Updated 2026-08-03 — all ten commands are now implemented. This doc is kept as the historical record of what the gap was and how it was closed; see the status matrix below (kept current throughout implementation) and `MISSION_COMMAND_CONTRACT.md` for the resulting schemas.*

**10 of 10 required commands are real end-to-end today.** Two — Go to Target and RTB — remain intentional aliases of Go to Point at the physics level (see their status-matrix rows; de-aliasing them is still open, tracked in `MISSION_COMMAND_CONTRACT.md` §5). The other eight each have genuine, tested backend execution and frontend dispatch:

- **Follow Route, Go to Point, Go to Target, RTB** — pre-existing, via `/plan`.
- **Immediate Dive** — `SwarmEngine.begin_immediate_dive`, `POST /plan/dive/{mission_id}` (shipped first, used as the template for the rest).
- **Leave Swarm** — `SwarmEngine.leave_swarm` + `CoordinatedUAVEngine.begin_hold`/`_apply_hold` (a real holding-pattern departure, not the frozen-in-place behavior `reform_remaining` alone would give), `POST /plan/leave/{mission_id}`.
- **Taxi, Takeoff, Climb** — reuse the existing `/plan` → `SwarmEngine` pipeline with per-command validation (`validation.py`) and, for Taxi, a ground-speed/turn-radius physics override (`physics.py#TAXI_MAX_SPEED_MPS`) — turned out to need far less net-new physics than originally estimated, since route-following, altitude change over a path, and runway-length/climb-angle feasibility checks already existed or were straightforward additions.
- **Join Swarm** — the one command that needed a real architecture decision (see below), resolved via `SwarmEngine.absorb_aircraft`, `POST /plan/join/{mission_id}`.

**The Join Swarm architecture decision**: rather than building persistent swarm identity that survives across missions (a much larger change), Join Swarm is implemented as a genuine **cross-mission aircraft transfer**: the joining aircraft's real position/heading/speed is converted from its source mission's UTM projection to the target mission's (they can be in different zones), appended to the target `SwarmEngine.uavs` (growing `N` — the one deliberate exception to this backend's fixed-`N`-per-mission architecture), and the source's copy is marked `status="MERGED"` and dropped from its formation. The joining aircraft flies a real continuity-preserving path into its new formation slot, not a teleport. This is documented in full in `physics.py#SwarmEngine.absorb_aircraft`'s docstring and `MISSION_COMMAND_CONTRACT.md`.

**The timeline ledger (`timeline_store.py`) still accepts all 10 command types for scheduling, but no dispatcher exists connecting a `READY` task to execution — this remains true after this pass.** Every command above (including the six new ones) is issued via a dedicated frontend flow (drawing tool + immediate dispatch, or a confirmation modal) that calls `/plan`, `/plan/dive`, `/plan/leave`, or `/plan/join` directly — the same out-of-band pattern the four pre-existing commands already used, not a new gap. Building the dispatcher (§"Recommended sequencing" below, item 1) is still open and would be needed before "schedule any command for a future time via the timeline panel" is real for *any* command type.

---

## Status matrix

| # | Command | Backend execution | Frontend planning tool | Frontend dispatch | Timeline creatable | Verdict |
|---|---|---|---|---|---|---|
| 1 | Taxi | Implemented — `/plan` + `command_type="TAXI"`, ground-speed/turn cap (`physics.py#TAXI_MAX_SPEED_MPS`), flat-altitude validation | Implemented — `useGroundPhaseTool.js` + `GroundPhaseDrawLayer.jsx` | Implemented — `sendTaxi` | No (phase-2 in the generic scheduling menu — see note below) | **Working** |
| 2 | Takeoff | Implemented — `/plan` + `command_type="TAKEOFF"`, runway-length validation (`MIN_TAKEOFF_DISTANCE_M`), reuses normal flight physics for the accelerate/climb-out leg | Implemented — same shared tool, `maxPoints=2` | Implemented — `sendTakeoff` | No | **Working** |
| 3 | Climb | Implemented — `/plan` + `command_type="CLIMB"`, climb-angle feasibility validation (`CLIMB_MAX_GAMMA_DEG`) | Implemented — shared tool + `ClimbAltitudeModal.jsx` (target-altitude prompt) | Implemented — `sendClimb` | No | **Working** |
| 4 | Follow Route | Full | Real (`useRouteTool.js` + `RouteDrawLayer.jsx`) | Real | Yes | **Working** |
| 5 | Join Swarm | Implemented — `SwarmEngine.absorb_aircraft`, `POST /plan/join/{mission_id}`, cross-mission CRS-aware aircraft transfer | Implemented — `JoinSwarmModal.jsx` (pick a member of the target swarm) | Implemented — `sendJoinSwarm` | No | **Working** |
| 6 | Leave Swarm | Implemented — `SwarmEngine.leave_swarm` + real holding-pattern physics, `POST /plan/leave/{mission_id}` | Implemented — `FormationBar.jsx` trigger | Implemented — `sendLeaveSwarm` | No | **Working** |
| 7 | Go to Point | Full | Real (`ContextActionMenu` → `MapCommandPanel` → `handleSendSelectedToTarget`) | Real | Yes | **Working** |
| 8 | Go to Target | Full, but identical to Go to Point (no target-tracking) | Real (`TargetGoToButton.jsx`, `TargetDetailsPanel.jsx`) | Real | Yes | **Working but not distinct** |
| 9 | Immediate Dive | Implemented (`SwarmEngine.begin_immediate_dive`, `POST /plan/dive/{mission_id}`) | Implemented (`ImmediateDiveConfirmModal.jsx` + `FormationBar.jsx` trigger) | Implemented (`sendImmediateDive`) | No | **Working — template for the other five new commands** |
| 10 | Return to Runway | Full routing, but identical to Go to Point (no home-point, no auto-trigger) | Real (`FormationBar.jsx` RTB button) | Real | Yes | **Working but not distinct** |

**Note on "Timeline creatable" = No for the six new/newly-real commands**: consistent with Immediate Dive's original precedent, each is issued via its own dedicated flow (drawing tool, confirmation modal, or FormationBar button) rather than `TimelineContextMenu`'s generic "queue for later" scheduler — that menu has no form fields for a path/altitude/target-swarm input, and flipping `phase` to 1 without matching fields would produce a broken UI, not a working one. All six still appear in the timeline's command history automatically via `mission_command_log`, satisfying the spirit of 4.2/4.4 (visibility) without the not-yet-built dispatcher (needed for genuine "schedule ahead of time").

---

## Deliverable-by-deliverable assessment

### 4.1 — All Ten Mission Command Types
**Status: 10/10.** See matrix above. All ten commands have real backend execution and frontend dispatch. Go to Target and RTB remain intentional physics-level aliases of Go to Point (de-aliasing tracked separately, `MISSION_COMMAND_CONTRACT.md` §5) — that is a scope decision, not a missing-implementation gap.

### 4.2 — Task Assignment via Timeline
**Status: Partial — the 4 pre-existing commands (plus Loiter) are schedulable via the generic menu; the 6 newer commands are created/dispatched via their own dedicated flows instead.** `TimelineContextMenu.jsx` can create/schedule/assign Follow Route, Go to Point, Go to Target, RTB, and Loiter tasks through the generic "queue for later" scheduler. Immediate Dive, Leave Swarm, Join Swarm, Taxi, Takeoff, and Climb are each issued through a dedicated frontend flow (drawing tool, confirmation modal, or FormationBar button) instead — this was a deliberate choice (see the Executive Summary's note), not an oversight, since the generic menu has no matching form fields for a drawn path, target altitude, or target-swarm picker. All six still surface in the timeline's history automatically via `mission_command_log`. Editing is supported only for `QUEUED`/`READY` tasks (`MissionTimelineView.jsx:163` `editable` flag) — once a task starts executing it becomes immutable, which is reasonable but should be confirmed as intended for the "editable" requirement.

### 4.3 — Drag-and-Drop Task Reordering
**Status: Time-repositioning exists; "reordering with dependency validation" does not.** `MissionTimelineView.jsx`'s `TimelineCommandBlock` supports dragging a task to a new time/lane (`beginDrag`/`moveDrag`/`endDrag`, lines 165-190) and resizing its duration (`beginResize`/`moveResize`/`endResize`, lines 192-218). There is **no dependency model** (e.g., Takeoff before Climb, Taxi before Takeoff) and **no conflict warning** beyond the backend's blunt aircraft-overlap rejection (`timeline_store.py:243-271`, `_assert_no_conflict` — same aircraft + overlapping time window → HTTP 409, no advance warning in the UI before drop). A confirmed zero-hit grep for `overlap|conflict|depend|precede|prerequisite` in scheduling-related frontend code backs this.

### 4.4 — Command History in Timeline
**Status: Substantially real.** `index.css:3534-3553` gives each status a distinct treatment: dashed amber (queued/ready, editable), blue-gray (planned), green (executing/dispatching, live), dimmed blue-gray at 84% opacity (completed — historical), red (failed), dimmed gray at 70% opacity (cancelled — historical). Applied via `mission-timeline__block is-${status}` (`MissionTimelineView.jsx:223`) and mirrored in `CommandDetailPanel.jsx:96`. This satisfies the requirement reasonably well already; polish items would be a dedicated "history lane" separator rather than color-only distinction (P2, not blocking).

### 4.5 — Map Destination Indicators
**Status: Present but architecturally thin.** `TargetPingLayer.jsx` renders a marker at `MapWindow.jsx`'s single `targetCoord` state (`MapWindow.jsx:318`). Three concrete gaps: (a) it's one global marker overwritten by every new dispatch — not per-mission/per-command, so concurrent commands can't each show their own destination; (b) visibility is gated on fleet-wide `movingCount > 0`, not the specific mission that received the command, so it can appear/disappear for unrelated reasons; (c) commands dispatched from the Timeline (`handleTimelineDispatch`, `MapWindow.jsx:900-937`) never call `setTargetCoord` at all — **timeline-queued Go to Point/Go to Target commands get no marker whatsoever today.** `MissionRouteLayer.jsx`'s persistent Loiter-entrance-point marker (lines 162-186) is a working pattern to generalize from.

### 4.6 — Immediate Dive Confirmation
**Status: Implemented.** `ImmediateDiveConfirmModal.jsx` lists every affected aircraft by name/id, shows dive angle and terminal altitude with client-side bounds mirroring the backend's (`MIN_DIVE_ANGLE_DEG`/`MAX_DIVE_ANGLE_DEG`/`DIVE_MIN_DESCENT_M`), and requires an explicit confirmation checkbox before the "Dive Now" button enables — built on the `SwarmCreateModal.jsx`/`SwarmSwapModal.jsx` confirmation pattern this section originally recommended. `DivePredictionLayer.jsx` (the pre-existing continuous live overlay) is unchanged and still serves as a separate, pre-commit planning aid, not the confirmation surface itself.

### 4.7 — Dive Trajectory Visualization
**Status: Implemented.** `DiveTrajectoryLayer.jsx` renders the backend's authoritative, post-issue trajectory (`SwarmEngine.begin_immediate_dive`'s `trajectories` field, computed by literally running the real `begin_dive`/`_apply_dive` kinematics via `CoordinatedUAVEngine.predicted_dive_trajectory`, not a client-side guess) as a frozen polyline per aircraft, distinct from `DivePredictionLayer.jsx`'s live preview. One known gap carried into the code-quality audit: it isn't yet wired into the `hudConfig.layerVisibility` toggle system other map layers use, so an operator can't hide a committed dive trace once shown.

### 4.8 — Command Cancellation
**Status: Individual-only, narrow scope.** `CommandDetailPanel.jsx` "Cancel" works only for `origin === "task"` commands in `QUEUED`/`READY` status (`timeline_store.py`'s `EDITABLE_STATUSES`) — once `DISPATCHING`/`PLANNED`/`EXECUTING`, the backend rejects cancellation with HTTP 400 (`timeline_store.py:384-398`), and there is no mission-level abort endpoint at all (no `DELETE /plan/{mission_id}` or equivalent) — an in-flight `SwarmEngine` cannot be interrupted mid-execution from the API today. **Bulk cancellation does not exist**: `FleetBulkControls.jsx` only covers fleet-configuration entities (aircraft/swarm/GCS assignment, deletion), not timeline commands, and `MissionTimelineView.jsx` has no multi-select of timeline blocks (`selectedCommandId` is a single value, not a Set).

### 4.9 — End-of-Week Demonstration
A complete lifecycle demo (plan → execute → modify → cancel → Immediate Dive) is achievable today across all ten commands (4.6/4.7 are built, and the other five new commands are dispatchable and testable end-to-end). Bulk cancellation (4.8) is still not built, so a demo can show individual cancellation but not a bulk-cancel step.

---

## Shared infrastructure gaps (block every command, not just the missing 6)

1. **No dispatcher.** `timeline_store.py` is a pure ledger — nothing transitions a `READY` task to actual execution for *any* command type. Today the frontend calls `POST /plan` directly and separately reports status into the timeline via `_reconcile_timeline_tasks` (`routes.py:50-73`), which is one-directional (mission status → timeline row) and only works if the task already carries a `mission_id`, meaning some other actor already dispatched it out-of-band. There is no "operator schedules a task for 14:32, backend wakes up at 14:32 and flies it" path.
2. **Three separate, only loosely-synced status vocabularies**: mission lifecycle (`state.mission_statuses`, free-form strings), command-log entries (`state.mission_command_log`, `PLANNED→EXECUTING→COMPLETED|FAILED`, advanced by `_advance_command_log` in `simulation.py:74-100`), and timeline task status (`timeline_store`, `QUEUED→READY→DISPATCHING→PLANNED→EXECUTING→COMPLETED|FAILED|CANCELLED`). The reconciliation between the second and third only maps 4 of the 6 possible statuses — `CANCELLED` is never produced by this path, meaning a task cancelled at the command-log layer would not reflect as cancelled in the timeline.
3. **`models.COMMAND_TYPES` (`models.py:16`) is the actual gate**, separate from `timeline_store.VALID_COMMAND_TYPES` — extending the timeline whitelist (already done) achieves nothing without also extending this one and building matching execution.
4. **No home/runway coordinate concept anywhere** in backend state — needed for both RTB (to stop being a Go to Point alias) and Return to Runway's own landing-pattern requirements, and useful context for Taxi/Takeoff too. Still open.
5. ~~**No persistent swarm identity**~~ — **Resolved, but not the way this item originally assumed.** `state.py:189-194`'s "no persistent swarm identity" comment is still accurate (every `/plan` call still mints a new `mission_id` + `SwarmEngine`), but Join Swarm didn't end up needing that fixed. Instead, `SwarmEngine.absorb_aircraft` (`physics.py`) makes `N` growable — a real cross-mission aircraft transfer (with CRS conversion between missions in different UTM zones) rather than a rendezvous into a durable swarm entity. Leave Swarm similarly didn't need persistent identity — `SwarmEngine.leave_swarm` gives the departing aircraft a real holding-pattern (`begin_hold`/`_apply_hold`) instead of `reform_remaining`'s frozen-in-place behavior. Both are documented in full in their own docstrings and in `MISSION_COMMAND_CONTRACT.md`.

---

## Reusable primitives inventory (historical — what each new command implementation actually built on)

| Primitive | Location | Used by |
|---|---|---|
| Route-following w/ lookahead, coordinated-turn speed limiting | `physics.py:262-442` | Reused as-is for Taxi (with a speed/turn-radius override) and Climb (a normal route with a different start/goal altitude) |
| AGL/MSL altitude resolution + ground+clearance clamp | `uav_adapter.py:885-919` (`_clamp_alt`) | Not used directly by the shipped commands — Immediate Dive's terminal altitude ended up relative-to-current-altitude instead (see `MISSION_COMMAND_CONTRACT.md` §7's documented limitation: the main process holds no live terrain service) |
| Climb/descent energy cost model | `uav/energy.py:6-14, 49-68` | Not used — Climb's feasibility check ended up being a pure angle calculation (`validation.py#CLIMB_MAX_GAMMA_DEG`), not an energy budget |
| Fault-triggered shallow glide | `physics.py:237-260` (`glide_without_thrust`) | The template Immediate Dive's `begin_dive`/`_apply_dive` generalized from (steeper, commandable, not fault-only) |
| Formation split/rejoin within one `SwarmEngine` | `physics.py:648-663` (`reform_remaining`) | The basis for both `leave_swarm`'s formation-reflow and `absorb_aircraft`'s `set_formation(..., reposition=False)` growth call |
| Alarm evaluation (altitude/battery/GPS/separation/motor) | `alarms/` package, wired via `physics.py:914-928` | Applies automatically to all six new commands, command-agnostic as expected |

---

## Recommended sequencing (historical — kept for reference)

*This was the plan going in; items 3-5 are now done. Items 1-2 are still open.*

1. **Foundation first**: build the dispatcher (timeline → execution) — **still not built**. Every command, old and new, remains dependent on the frontend dispatching directly rather than the timeline ledger triggering execution on its own.
2. **De-alias the two "working" commands** (Go to Target, RTB) — **still open**, tracked in `MISSION_COMMAND_CONTRACT.md` §5.
3. ~~Immediate Dive as the template~~ — **done**, and the pattern (backend command type → execution → API → frontend confirm dialog → trajectory viz → timeline) held up well across all five subsequent commands.
4. ~~Ground-phase commands (Taxi, Takeoff, Climb)~~ — **done**, and turned out smaller than estimated: no new ground-vehicle dynamics model was needed, just validation plus a speed/turn-radius override for Taxi.
5. ~~Join/Leave Swarm~~ — **done**. The originally-assumed blocker (needing persistent swarm identity) turned out to be avoidable — see the Shared Infrastructure Gaps section, item 5.
6. **Timeline infrastructure polish**: dependency validation, bulk cancellation UI, per-command destination markers, undo/redo for command actions — still open, does not block any single command's completion.
