# Branch Comparison — `UI/UX-timeline+sidebar-merged-session` vs. `proto-1.0.0`

**Compared:** `origin/UI/UX-timeline+sidebar-merged-session` (tip) against `proto-1.0.0` (tip), merge-base `e0c3675f`.
**Scope:** 89 files changed, +7230/-1711 lines (frontend + backend). This is a genuinely divergent line of development, not a stale fork — it diverged early, did substantial independent work (sidebar redesign, an operational timeline foundation, backend-authoritative command simulation), and was partially "migrated... to proto-1.0.0's architecture" per its own commit history, but was never fully re-merged. `proto-1.0.0` has since outpaced it in several areas (Landing routes, zone/GCS locking, the Fleet Conflicts layer, a richer GCS Dashboard) — so this is **not** a "just merge it" situation. Treat every item below as an individual candidate, not a package deal.

**Status:** Complete — both frontend and backend sections below.

---

## Strong candidates — concrete, well-motivated, low-risk to port

### 1. Distance-based aircraft clustering (was: screen-anchored grid bucketing)

**File:** `Code/frontend/src/engine/clustering.js`

`proto-1.0.0`'s `groupByScreenGrid` buckets aircraft into a `floor()`-based grid anchored to the screen's absolute `(0,0)`, with a "sticky cell" hysteresis hack layered on top to reduce jitter. The UI/UX branch's own header comment names the real bug this causes precisely: *two aircraft's pixel distance to each other can stay exactly the same, but panning the camera shifts which grid cell each one falls into — so clustering can turn on/off with no relation to actual proximity* ("kümelenen uçaklar titriyor" / inconsistent clustering — a real reported complaint). The sticky-cell fix only smoothed a single point's own boundary flicker; it never fixed the root cause (grid fixed to screen, not to the points).

The UI/UX branch's replacement is a **real distance-based clustering algorithm**: a grid is still used, but only to narrow the neighbor search (3×3 cells around each point); actual cluster membership is decided by real pixel distance, chained transitively via union-find (A–B and B–C within range ⇒ all three cluster), with a `maxDiameterPx` cap (default `2×cellSizePx`) so a long line of aircraft each just-within-range of its neighbor doesn't collapse into one arbitrarily-large badge. Near-O(n) in practice, and — critically — the clustering decision is now invariant to camera pan/zoom, which is what actually matters to an operator.

**Verdict: port this.** It's a self-contained algorithm change in one file, fixes a real, named, reported bug, and the complexity tradeoff is honestly documented in the branch's own comments.

### 2. Operator-adjustable aircraft-cluster density (HUD CFG)

**Files:** `Code/frontend/src/config/hudConfig.js`, `SidePanel.jsx`

`proto-1.0.0` hardcodes `CLUSTER_CELL_PX`/`CLUSTER_MIN_COUNT` in `AircraftLayer.jsx`. The UI/UX branch's own comment explains why it made these operator-configurable instead: *"there is no single 'right' default"* — the constants had apparently been re-tuned back and forth in response to conflicting operator feedback ("too much zoom needed to see individual aircraft" vs. "clustering doesn't kick in soon enough"). It adds `clustering: { cellPx, minCount }` to `DEFAULT_HUD_CONFIG` (persisted, normalized, clamped — `MIN/MAX_CLUSTER_CELL_PX` 16–120, `MIN/MAX_CLUSTER_MIN_COUNT` 2–10) with two sliders/inputs in the HUD CFG panel.

**Verdict: port this alongside #1** — they're the same feature area, and #1 makes the tuning actually meaningful (today, re-tuning the constants doesn't reliably fix pan-induced flicker; it would after #1).

### 3. Timeline task idempotency + optimistic concurrency

**Files:** `MissionTimelineView.jsx`, (backend `timeline_store.py` — see pending backend section)

Every new Timeline task now carries a client-generated `client_command_id` (`crypto.randomUUID()`, with a fallback) — a dropped response to a submit (network blip, double-click before the button disables) replays as the *same* task server-side instead of silently creating a duplicate. Cancel/update calls now send `expected_state_version`; if the task moved underneath the operator between render and click (claimed/dispatched by a backend process in between), the mutation is refused (409) instead of silently clobbering whatever the task has become in the meantime.

**Verdict: genuinely missing from `proto-1.0.0`** — confirmed via `git grep` for `client_command_id`/`expected_state_version`/`clientCommandId`/`expectedStateVersion` across the current frontend and backend: zero matches. This is real robustness, not cosmetic. Backend-side support is required for this to work (see pending section) — don't port the frontend half alone.

### 4. Timeline WAITING and REJECTED statuses

**File:** `MissionTimelineView.jsx` (`STATUS_FILTERS`, header "waiting" count, `command.waitReason` shown in the block's tooltip)

`proto-1.0.0`'s Timeline lifecycle (per `docs/MISSION_COMMAND_CONTRACT.md`, which this session verified against the live code) is `QUEUED → READY → DISPATCHING → PLANNED/EXECUTING → COMPLETED/FAILED`, plus `CANCELLED`. There's no distinction between "the command was well-formed but the backend actively rejected it" (REJECTED) and "it was accepted, started, and then broke" (FAILED) — nor a "blocked on a precondition, will retry" state (WAITING, with a human-readable `wait_reason`). The UI/UX branch's commit history calls these "restore REJECTED-vs-FAILED distinction" and "restore WAITING_FOR_CONDITION-equivalent status" — i.e., these existed at some earlier point and were dropped. Whether `proto-1.0.0`'s dispatcher-less architecture (see pending backend section — there's currently no backend loop that claims a `READY` task and starts it) makes WAITING immediately useful is an open question; REJECTED-vs-FAILED is useful regardless.

**Verdict: worth porting, backend-dependent** — the frontend plumbing (filter option, count, tooltip) is trivial; the value depends on the backend actually emitting these statuses.

### 5. Timeline command scope bug fix — "a command to one aircraft affects the whole swarm"

**Files:** `TimelineContextMenu.jsx`, `MissionTimelineView.jsx`

Confirmed as a real, currently-live gap in `proto-1.0.0`: `TimelineContextMenu.jsx`'s `submit()`/`requestDraw()` never reference `swarmId` or `lane.type` at all today (`git show proto-1.0.0:...TimelineContextMenu.jsx | grep swarmId` — zero matches), and `MissionTimelineView.jsx`'s drag-and-drop `moveCommand` narrows `aircraftIds` on drop but never touches `swarm_id`. The UI/UX branch's fix (documented in its own comments, describing the exact reported symptom): a command's true scope is "swarm" **only** when queued from the swarm's own parent lane — an individual aircraft's lane (nested under an expanded swarm, which carries `lane.swarmId` too, just for its color swatch) must never leak that swarmId into the command. It threads `swarmId: lane.type === "swarm" ? (lane.swarmId ?? null) : null` through creation, path-draw hand-off, *and* drag-and-drop reassignment (a dropped command's scope must follow the lane it's dropped onto, or it keeps a stale swarm-wide scope even after visually narrowing to one aircraft).

**Verdict: port this** — it's a targeted, well-scoped, three-call-site bug fix with a clear failure mode and a clear fix, not a redesign.

### 6. Timeline: pick an existing drawn route/target/marker instead of always drawing fresh

**File:** `TimelineContextMenu.jsx`

For Taxi/Takeoff/Climb (path-draw commands) and Follow Route, an operator can now pick an already-drawn route from a dropdown ("Use selected route") instead of being forced to draw a brand new path every time they schedule a command. For GOTO_TARGET/GOTO_MARKER, a dropdown lists existing map targets/markers (with an inline "+ Add {target/marker} on map" option that arms a map-click capture) instead of requiring the operator to know/type raw lat/lon. For JOIN_SWARM, a dropdown of currently-known swarms (labeled `SWARM-{id} (name)`) replaces a raw numeric "Target aircraft ID" text input.

**Verdict: strong UX win, no backend dependency** — purely a frontend convenience layer over data (`routes`, `taxiRoutes`, `takeoffRoutes`, `climbRoutes`, `targets`, `markers`, `aircraft`) that `proto-1.0.0` already has available elsewhere; it's plumbed through as extra props into `MissionTimelineView`/`TimelineContextMenu`, not a new data source.

### 7. LEAVE_SWARM confirmation checkbox

**File:** `TimelineContextMenu.jsx`

A required "I confirm: remove this UAV from its swarm..." checkbox before a scheduled Leave-Swarm command can be submitted. Small, cheap, prevents an accidental swarm departure scheduled well in advance of when it actually executes (unlike an immediate-dispatch confirm, there's no "oops" window here — the mistake isn't discovered until the scheduled time).

**Verdict: port this**, it's a five-line addition.

### 8. Timeline panel vertical resize handle

**File:** `MissionTimelineView.jsx`, CSS (`--mission-timeline-height`)

A drag handle (pointer-events based, not mouse-event based — works with touch/pen too) lets the operator resize the Timeline panel's height, persisted only for the session (not saved). `proto-1.0.0`'s Timeline panel has a fixed height today.

**Verdict: nice, low-risk addition** if operators have complained about the panel being too short/tall for their monitor — otherwise low priority.

---

## Real capability, but a genuine design tradeoff — flag for a product decision, don't just port

### 9. Climb speed: automatic geometry-derived heuristic vs. operator-specified target + rate cap

**File:** `ClimbAltitudeModal.jsx`

`proto-1.0.0` **automatically derives** `climb_speed_mps` from the drawn route's own geometry — distance, waypoint count, required climb angle — via `computeClimbSpeedMps()`, a multi-factor formula (distance factor, angle factor, waypoint-count penalty, each independently floored) that only ever reduces speed below normal cruise, never exceeds it. No operator input.

The UI/UX branch instead exposes two **optional, operator-typed** fields: "Target Airspeed (m/s)" and a climb-rate limit, capped client-side at `CLIMB_MAX_RATE_LIMIT_MPS = 30` (mirroring, per its own comment, `backend/models.py#CLIMB_MAX_RATE_LIMIT_MPS`) — this is a genuinely different backend concept from `proto-1.0.0`'s existing `CLIMB_MAX_GAMMA_DEG` (climb *angle* cap): a *rate* cap (m/s vertical speed) is an independent physical constraint. This needs verification against the backend deep-dive (pending) to confirm `proto-1.0.0` has no equivalent.

**Verdict: not a strict "port this."** `proto-1.0.0`'s automatic approach requires zero operator attention and is arguably more consistent; the UI/UX branch's approach gives the operator direct control at the cost of one more thing to configure per Climb. These could also coexist (auto-derived default, operator override optional) — worth a product conversation rather than an engineering-only call. The climb-*rate* cap as a distinct backend safety constraint (independent of the UI choice) looks like it might be worth adding regardless — pending backend confirmation.

---

## Checked and NOT worth porting (superseded by `proto-1.0.0`'s own later work)

- **GCS Dashboard, Zone/GCS "Lock", Fleet Conflicts layer, 5th route type (Landing):** all exist in `proto-1.0.0`'s current `SidePanel.jsx` and are **absent** from the UI/UX branch — this branch's sidebar work predates them. Confirmed by direct diff: the UI/UX branch's "Ground Control Stations" popup is a plainer `report-row`-based list with no search/filter/sort and no dedicated stat tiles, versus `proto-1.0.0`'s dedicated GCS Dashboard popup (3-up stat tiles, staging-zone breakdown, searchable/filterable/sortable activity log, collapsible sections). Going the other way here would be a regression.
- **`SIDEBAR_WIDTH.collapsed` (70px on the UI/UX branch vs. 38px on `proto-1.0.0`):** a real difference, but purely a visual density preference with no functional payload — mention only if narrow collapsed icons are an actual complaint.
- **`engine/routeDrawStyle.js` (new file on the UI/UX branch):** pure code-organization (extracts `COMMAND_TYPE_STYLE`/`colorForRoute` out of `RouteDrawLayer.jsx` for standalone unit-testing) — and it's missing the `LANDING` entry `proto-1.0.0` already has. Not a feature; if anything `proto-1.0.0`'s inline version is more complete today.
- **`engine/swarmFormation.js` (`createSwarmOnStore`, new file):** a shared helper so "Create Swarm" and "multi-aircraft dispatch auto-forms a swarm" produce identical `fleetStore` shape. Possibly a minor DRY improvement if `proto-1.0.0` currently duplicates this logic between the two call sites — not verified in this pass, low priority to check.
- **`engine/aircraftGroups.js` → `swarmGroups.js`:** `proto-1.0.0` already has and uses `engine/swarmGroups.js` (`buildSwarmGroups`) elsewhere; the UI/UX branch's diff here is `MissionTimelineView.jsx` switching from the older `aircraftGroups.js` (which `proto-1.0.0` also still has) to the same `swarmGroups.js` `proto-1.0.0` already uses in other places. Worth a quick check of whether `proto-1.0.0`'s own `MissionTimelineView.jsx` already made this switch independently — if not, it's a trivial one-line consistency fix, not a feature to evaluate.

---

## Backend — strong candidates, confirmed genuinely missing from `proto-1.0.0`

Method: direct `git show`/`git diff` of both branch tips, no checkout. Important correction to the framing this comparison started with: most of the backend diff going from `proto-1.0.0` to the UI/UX branch is **deletions** — `proto-1.0.0` is chronologically ahead of this branch on most backend engineering (see "already ahead" section below). The items below are the real, narrow exceptions: genuine capabilities the UI/UX branch has that `proto-1.0.0` currently lacks.

### 9. `WAITING` status + `wait_reason`
**File/function:** `timeline_store.py` — `ACTIVE_STATUSES` now includes `"WAITING"`, `_resolve_waiting()` (lines 277-299). A scheduling conflict parks the task as `WAITING` (re-resolved on each poll) instead of `proto-1.0.0`'s current behavior of raising `TimelineTaskConflict` synchronously at `create_task`/`update_task` time. Confirmed absent on `proto-1.0.0`: `ACTIVE_STATUSES = {"QUEUED", "READY", "DISPATCHING", "PLANNED", "EXECUTING"}`, no WAITING.
Bonus fix bundled with it: conflict-checking narrows from all `ACTIVE_STATUSES` to a smaller `_SCHEDULE_CONFLICT_STATUSES` that excludes `PLANNED`/`EXECUTING` — a dispatched task shouldn't keep blocking new scheduling on its guessed duration window (documented fix for "a Timeline command right after Takeoff never happens"). Port together.

### 10. `REJECTED` status distinct from `FAILED`
**File/function:** `timeline_store.py` `TERMINAL_STATUSES`, `complete_task()`; `routes.py` `_reconcile_timeline_tasks()`: `terminal_status = "REJECTED" if mission_status.startswith("REJECTED") else "FAILED"`. `proto-1.0.0`'s equivalent collapses both into `FAILED` unconditionally, and its `TERMINAL_STATUSES`/`complete_task` allowed-set has no REJECTED at all.

### 11. Idempotent task creation (`client_command_id` dedup)
**File/function:** `timeline_store.py` `create_task()`: if a `client_command_id` matches an already-created task, returns the existing one instead of creating a duplicate. `proto-1.0.0` has no such check — a dropped-response retry from the frontend creates a real duplicate task today. This is the backend half of the frontend `client_command_id` generation already found in `MissionTimelineView.jsx` on the same branch — port together, the frontend piece alone does nothing without this.

### 12. Optimistic concurrency (`state_version` / `expected_state_version`)
**File/function:** `timeline_store.py` — `TimelineTaskVersionConflict`, `_bump()`/`_check_expected_version()`, wired into `update_task`/`cancel_task`/`claim_task`/`complete_task`; `routes.py`'s `DELETE /timeline/tasks/{task_id}` gains an `expected_state_version` parameter. `proto-1.0.0` has no `state_version` field on tasks at all — two operators (or a stale tab) editing the same task can silently clobber each other today. Backend counterpart to finding #3 in the frontend section — port together.

### 13. Vertical climb-**rate** cap (m/s), independent of the existing angle cap
**File/function:** `models.py` `climb_rate_limit_mps` (new field, capped at 30.0 m/s); `physics.py` `CoordinatedUAVEngine.update()` — converts a requested climb rate into a dynamic max-gamma limit via `asin(climb_rate_cap_mps / speed)`, distinct from the existing fixed `gamma_max` angle clamp. `proto-1.0.0`'s `physics.py` only clamps airspeed (`V_max = min(V_max, climb_speed_mps)`) and the fixed angle — no independent vertical-speed cap. Proven by the UI/UX-only `tests/test_climb_rate_cap.py`. This directly resolves the design-tradeoff flagged in frontend finding #9 — it turns out to be a real, missing, independent safety constraint, not just an alternate UI for the same thing the old `computeClimbSpeedMps()` heuristic already covered. **Recommend porting the rate cap regardless of which climb-speed UI direction is chosen.**

### 14. Structured 409 body for illegal flight-state transitions
**File/function:** `routes.py` `_illegal_transition_detail()`, used at all 5 flight-state-gated endpoints. Returns `{"message", "aircraft_id", "command_type", "current_state"}` instead of `proto-1.0.0`'s plain `HTTPException(409, detail=str(e))` string. This is what would let a frontend safely auto-retry a "committed" 409 (e.g. TAKING_OFF/DIVING, self-resolving) while still treating a real rejection as terminal — currently impossible to do reliably against a plain string on `proto-1.0.0`.

### 15. `POST /plan/reset-flight-state`
**File/function:** `routes.py`, `models.py` `ResetFlightStatePayload`. Resets tracked `flight_state` back to `GROUNDED` for a list of aircraft — needed because an operator dragging an aircraft into a staging/ground-start zone on the map has no way today to clear a stale `AIRBORNE`/`LOITERING` tracked state, which then wrongly 409-rejects the next TAXI/TAKEOFF. Confirmed completely absent from `proto-1.0.0`. (Note: the *frontend* "flight-state busy-retry" half of that same commit is a separate, already-frontend-only concern — this endpoint is the backend piece that makes such a retry actually succeed rather than loop forever.)

### 16. `flightState` / `activeCommandType` on `GET /plan/telemetry-extra/{mission_id}`
**File/function:** `routes.py` `api_telemetry_extra()`. Surfaces the backend's already-authoritative `flight_state` and most-recent non-terminal command type per aircraft in the telemetry-extra response. Without it, the frontend can only infer "airborne" from telemetry connectivity (a grounded-but-still-connected aircraft can be miscounted) and can't distinguish RTB from a plain Follow Route. Confirmed absent from `proto-1.0.0`'s response shape today.

### 17. `GOTO_MARKER` command type
**Minor.** Present in `models.py`/`flight_state.py`/`timeline_store.py`'s type enums on the UI/UX branch, absent from `proto-1.0.0`. Per the UI/UX branch's own test comment, it's handled identically to `GOTO_POINT` once the coordinate is resolved — this is mostly about accepting the enum value through validation/timeline typing, not new flight logic. Low effort, low-but-real value (lets a Timeline command target a marker directly, matching frontend finding #6's marker picker).

### 18. Ever-advancing sim clock (`GET /sim/time` returns a real `time` field)
**File/function:** `state.py` `sim_clock["time"]`, advanced each tick in `simulation.py::simulation_loop()` (accumulates real-elapsed × scale, frozen while paused). `proto-1.0.0`'s `sim_clock` has no `time` key at all — confirmed by its own test asserting `GET /sim/time` returns exactly `{"scale": 1.0, "paused": False}`. Today the frontend derives sim-time itself from `Date.now()`, which drifts across pause/scale changes; this field would make the backend authoritative.

## Backend — confirmed still missing on *both* branches (don't expect these from a port)

- **A backend-owned dispatcher for `READY` Timeline tasks.** This was the #1 gap flagged in `docs/MISSION_COMMAND_CONTRACT.md` for `proto-1.0.0`, and it turns out the UI/UX branch never solved it either — `claim_task()` exists on both branches but is only ever invoked from the `POST /timeline/tasks/{task_id}/claim` HTTP handler on both; no background loop or startup task calls it automatically anywhere in `kinematik` on either branch. The UI/UX branch's commits are about the *durability/status* of the still-manually-driven pipeline (items 9-16 above), not an autonomous dispatcher. This gap needs solving fresh regardless.
- **Aborting an already-`EXECUTING`/`DISPATCHING`/`PLANNED` command.** No `POST /timeline/tasks/{id}/abort`, no `SwarmEngine.abort()`, on either branch (`git grep -in abort` across the backend turns up only unrelated JS `AbortSignal.timeout` calls in a debug dashboard). `DELETE /timeline/tasks/{id}` remains gated to `QUEUED`/`READY`(/`WAITING` on UI/UX) on both. Nothing to port here either — this is still a from-scratch gap.
- **"SimulationTwin"** (named in one of the branch's older commit messages) — doesn't exist under that name at either branch tip; both use the same `CoordinatedUAVEngine`/`SwarmEngine` classes in `physics.py`, structurally near-identical. Whatever that name referred to was evidently renamed back later in the UI/UX branch's own history. No alternate simulation architecture to adopt.

## Backend — `proto-1.0.0` is already ahead (do not regress these while porting the above)

Confirmed the UI/UX branch is the *older* side for all of the following — porting items 9-18 above must not pull these backward:
- **`flight_state.py`:** `proto-1.0.0` has a `TAXIED` phase and requires it before `TAKEOFF` is legal (`_REQUIRES_TRACKED_STATE`) — the UI/UX branch's `flight_state.py` has neither `TAXIED` nor `LANDING` and allows `TAKEOFF` straight from grounded/taxiing.
- **`LANDING` command type** — full validation (`landing_waypoint_stages`) and ground-hugging A*-bypass legs on `proto-1.0.0`; entirely absent on the UI/UX branch.
- **Reference-aware TAXI altitude-spread validation** (the AGL/MSL grouping fix from earlier this session) exists only on `proto-1.0.0`; the UI/UX branch's check is reference-blind.
- **A documented follower-yaw-freeze bug fix** (`FOLLOWER_YAW_FREEZE_LEADER_SPEED_MPS`), **alarm-transition logging**, **HTTP traffic-timing middleware**, a **resource-monitor background loop**, and **measured-RAM-driven planning-pool sizing** all exist only on `proto-1.0.0`.
- **`timeline_store.py` logging**: `proto-1.0.0` logs every task lifecycle transition (`task.created`/`claimed`/`completed`/`failed`); the UI/UX branch's version has no `console_logging` import at all — porting items 9-12 above should keep proto's logging, not replace it.

## Backend — judgment call, not a clean port

- **`LEAVE_SWARM` legal from grounded/taxiing states, not just airborne.** The UI/UX branch allows this (with a matching removal of a physics-level `not_flying` guard); `proto-1.0.0` deliberately restricts `LEAVE_SWARM` to airborne aircraft at both the flight-state and physics layers. A real operator convenience, but coupled to removing a safety check — worth a deliberate decision, not a blind port.
