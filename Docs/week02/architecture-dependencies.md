# Architecture Dependencies — Week 2

Week 1's [`architecture-dependencies.md`](../week01/architecture-dependencies.md) mapped the PRD's four-layer architecture (§11.1) against what Week 1 actually needed. This document re-checks that same mapping for Week 2 and adds the new dependency chain formation/telemetry/alarm features introduced this week.

## The Four Layers (PRD §11.1) — Status Update

| Layer | Technology | Needed in Week 2? |
|---|---|---|
| 1. Foundation (UI) | React + Vite + CesiumJS | **Unchanged from Week 1.** No new Cesium viewer, no new render target — all Week 2 additions mount inside the existing `MapView`/`MapLayers` tree. |
| 2. Communication | WebSocket + array-serialized protocol | **Still not required.** Simulator integration remains a Week 3 deliverable (PRD §13, item 3.1–3.2). Week 2's fuel/wind/alarm data is still `stepFleet`-generated mock data, not live telemetry. |
| 3. State Management | React-external store (`fleetRef`/`useRef`) | **Extended, not replaced.** The Week 1 pattern (telemetry lives outside React, mutated in place) was preserved — Week 2 added fields to the *same* UAV objects rather than introducing a second store. One new piece of external state was added: `formationsRef` (also a plain `useRef` Map, owned by `useSimulation.js`), following the identical pattern. |
| 4. Rendering | Direct CesiumJS entity update (30 Hz) + throttled panel refresh (5 Hz) | **Reused as-is for panels; extended for one new render path.** `TelemetryPanel`/`FormationPanel`/`SwarmSummary` all read the existing 5 Hz `useThrottledSnapshot` — no new throttle mechanism was built. `DiveProjectionLayer.jsx` is the one new 30 Hz direct-Cesium-update path, following `AircraftLayer.jsx`'s existing `subscribe`-based pattern exactly. |

## What This Means for Week 2

- **No new architectural layer was introduced.** Every Week 2 feature is additive within the four-layer shape Week 1 already established — this was a deliberate design goal (see `phase-a-plan.md` §3) specifically to avoid the kind of rendering-architecture rewrite Week 1's own `architecture-dependencies.md` warned Week 3 could otherwise force.
- **New pure-data dependency chain**, isolated from the Cesium/React layers entirely:

```
engine/constants.js  (ALERT_TYPE, ALERT_SEVERITY, FORMATION_TYPE)
   │
   ├─→ engine/formations.js   (registry, offset math, leader rule, eligibility)
   │        │
   │        └─→ engine/mockTelemetry.js  (stepFleet applies formation offsets)
   │
   ├─→ engine/alarms.js       (evaluateAlerts, reads ALERT_TYPE/SEVERITY)
   │        │
   │        └─→ engine/mockTelemetry.js  (stepFleet calls evaluateAlerts per tick)
   │
   └─→ engine/telemetryMath.js (range/ETA/dive-point, reuses engine/geometry.js)
            │
            └─→ components/TelemetryPanel.jsx, components/DiveProjectionLayer.jsx
```

None of these four new `engine/*` files import Cesium or React — consistent with `engine/geometry.js`/`engine/swarmColors.js`'s existing Week 1 convention of keeping pure logic separate from rendering.

- **One new camera-access path.** `App.jsx` has no direct Cesium viewer reference (only components inside the `MapView` tree do, via `useCesiumViewer()`). Centre UAV needed viewer access from a component (`TelemetryPanel.jsx`) rendered *outside* that tree, so a small ref bridge (`centerUavRef`) was added: `MapLayers.jsx` assigns a `flyTo` function into the ref, `App.jsx` hands the ref down to `TelemetryPanel`. This is the only place Week 2 needed a new cross-tree communication mechanism; everything else reused existing prop/callback wiring.

## Regression Boundary Confirmed by Inspection

Files with zero edits this week, confirmed by diff before any Week 2 work began and re-confirmed at sign-off: `hooks/useGlobalCancelAndPan.js`, `hooks/useCircularSelect.js`, `components/TargetLayer.jsx`, `components/RouteDrawLayer.jsx`, `components/AreaDrawLayer.jsx`, `components/MeasureLayer.jsx`, `components/MarkerLayer.jsx`, `components/ContextActionMenu.jsx`, `store/drawingStore.js`. The entire Week 1 interaction model (right-click cancel priority, middle-click direct/menu, drag-select) is architecturally untouched — see [`risk-and-performance-plan.md`](risk-and-performance-plan.md) for how this was verified.
