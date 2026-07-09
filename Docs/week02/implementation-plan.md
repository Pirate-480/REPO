# Implementation Plan — Week 2

## Timeline Note

Written after implementation (unlike the Week 1 plan, written before any code existed), so this documents the build order actually followed and reconciles it against what a from-scratch plan would have recommended. Week 2 followed the project's two-phase gated process: a read-only Phase A baseline review and requirement-traceability plan ([`phase-a-plan.md`](phase-a-plan.md)), approved by the repo owner, then Phase B implementation.

## Build Order Followed

### 1. Centralized constants (`engine/constants.js`)
`ALERT_TYPE`, `ALERT_SEVERITY`, `FORMATION_TYPE` added first — every other Week 2 module reads from these instead of hardcoding strings, mirroring the `DRAWING_TYPE`/`ENTITY_PREFIX` pattern already established in Week 1.

### 2. Pure engine modules (`engine/formations.js`, `engine/telemetryMath.js`, `engine/alarms.js`)
Built before touching any React component or the simulation loop, since all three are pure functions with no Cesium/React dependency — cheap to write and verify in isolation, and everything downstream depends on them.

### 3. Simulation data model (`engine/mockTelemetry.js`, `hooks/useSimulation.js`)
Extended the UAV shape (fuel, wind, home reference, centre of gravity, alarms, faults) and `stepFleet` (fuel burn, formation-follower positioning, alarm evaluation) in place, rather than introducing a second data store — this preserves the Week 1 30 Hz/5 Hz split without touching `useThrottledSnapshot.js` at all. `useSimulation.js` gained one new export (`formationsRef`) so `App.jsx` can command a formation without the simulation hook needing any React state.

### 4. UI wiring (`App.jsx`, `components/MapLayers.jsx`)
New state (`activeFormations`, `diveEnabled`, `swapOpen`, `centerUavRef`) and handlers added additively; no existing state, callback, or prop wiring was removed or restructured. `MapLayers.jsx` gained two new always-on mounts (`MousePositionReadout`, `DiveProjectionLayer`) and one new effect (the Centre-UAV camera bridge) — the existing `MapLasso`/`AircraftLayer`/draw-layer wiring was left untouched.

### 5. New panel components
`FormationPanel.jsx`, `TelemetryPanel.jsx`, `SwapPanel.jsx` — each a normal component reading `App.jsx` state and the existing throttled snapshot, following the same pattern `SwarmSummary.jsx`/`CameraPanel.jsx` already used in Week 1.

### 6. CSS
New panel styles added to `styles/app.css`; `SwarmSummary`'s absolute positioning was refactored into a shared `.right-panel-stack` wrapper (`SwarmSummary` + `FormationPanel` + `TelemetryPanel` now stack together) rather than each panel independently claiming screen space.

### 7. Live verification and regression pass
See [`acceptance-test-plan.md`](acceptance-test-plan.md) for the procedure and [`week02-signoff.md`](week02-signoff.md) for what was actually run and found.

## A Deviation From the Original Plan: the Formation-Convergence Fix

The approved Phase A plan's step 11 ("visible formation response — highest regression risk step, validated in isolation") flagged formation motion as the highest-risk single change. That risk assessment proved correct: live testing surfaced a genuine bug (followers either teleported under a large tick `dt`, or never converged at all under normal ticking) that wasn't visible from code review alone. The fix — bounded real-world closing speed instead of a percentage-of-remaining-distance blend, plus excluding formation followers from the natural-orbit position reset — was implemented and re-verified within the same session rather than deferred. Full root-cause writeup in [`risk-and-performance-plan.md`](risk-and-performance-plan.md).

## Explicit Gaps Carried Forward (Not Silently Dropped)

Per [`requirements-traceability.md`](requirements-traceability.md) and [`issue-mapping.md`](issue-mapping.md):
- Swarm centre-of-mass display (SWM-006, PRD §13 item 2.8) — not built; missed during Phase A planning, not deliberately descoped. Recommend a short follow-up task: compute the mean lat/lon of each swarm's members each tick and render a distinct marker (reusing `AircraftLayer.jsx`'s cadence/pattern).
- Reference dropdown in the telemetry panel omits Markers (UAV-003e says "any marker or target") — small fix, `markers` is already available via the same `useDrawingStore` the panel could read from.
- Swap's "distinct colours" requirement is satisfied inside the dialog only, not as an on-map highlight of the two affected UAVs.

## Explicit Non-Goals for Week 2

Consistent with the PRD's own six-week plan:
- WebSocket/simulator integration, real telemetry — Week 3.
- Immediate Dive as a fired mission command (with its confirmation pop-up) — Week 4. Week 2 only delivers the standing dive-trajectory *preview* (DIVE-002–004), not the command itself (DIVE-001).
- Full mission command set (Taxi, Takeoff, Climb, Follow Route, Join/Leave Swarm, Go to Point/Target, Return to Runway) and the timeline's task-assignment functionality — Week 4.
- 250-UAV performance validation and bulk-cancellation resilience — Week 5.
