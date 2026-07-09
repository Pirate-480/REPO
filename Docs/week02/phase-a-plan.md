# Week 2 — Phase A: Baseline Review & Implementation Plan

Covers parent issue **#27** and sub-issues **#28** (Formation Commands and Mouse Position), **#29** (UAV Summary and Telemetry Panel), **#30** (Inter-Swarm UAV Switching and Alarm/Fault Display). Produced before any Week 2 code was written, per the project's two-phase gated process (Phase A analysis-only → explicit approval → Phase B implementation). Approved by the repo owner on 2026-07-07 ("write these phase plans to md file under docs then proceed with implementation").

## 1. Baseline Status

- **Current branch:** `week02`, clean working tree, content-identical to `origin/dev` (`git diff --stat origin/dev...HEAD` empty — differs only by the merge commit).
- **Simulation tick (30Hz):** `hooks/useSimulation.js` + `engine/mockTelemetry.js`. `fleetRef` is a plain array in a ref, mutated in place by `stepFleet(uavs, dt)`; `subscribe()` notifies listeners directly — no React state in the hot path.
- **UAV data model (confirmed exact shape):** `{ id, tail, swarmId, angle, angularSpeedDegPerSec, center, radiusM, lat, lon, alt, heading, speed, fuelPct, currentTask }`. `fuelPct` is static, never decremented. No `wind`, `homeReference`, `centerOfGravity`, `alarms`, `faults`, or `assignedTargetId` fields exist anywhere. Motion is a **fixed circular orbit** per swarm around `center`/`radiusM`/`angularSpeedDegPerSec` — there is no generic "move toward a point" primitive; `directSelectionTo` in `App.jsx` re-targets a UAV's orbit `center`.
- **Throttled UI snapshot (5Hz):** `hooks/useThrottledSnapshot.js`, 200ms interval, shallow-clones the fleet into React state.
- **Selection:** `hooks/useSelection.js` — plain `Set<uavId>`, zero swarm-awareness.
- **Rendering:** `components/AircraftLayer.jsx` — two cadences: 30Hz position/color/selection-highlight per entity, throttled ~150ms clustering pass reusing cached Cartesian3 positions.
- **Interaction model:** `hooks/useGlobalCancelAndPan.js` (right-click cancel-in-progress→object-hit-test→fallback-to-Select+clear-selection; middle-click single/double/drag-pan; Escape) always active, plus `hooks/useCircularSelect.js` (left-click/drag-select) only while Select is active. Middle-click single-click already calls `onDirectSelectionTo(ll)` only when `selection.selectedRef.current.size > 0` — this already satisfies issue #28's "movement intent only on valid selection" rule for individual UAVs.
- **Terrain:** flat `Cesium.EllipsoidTerrainProvider` only — confirmed no other terrain provider exists anywhere. **Real elevation data is categorically unavailable**; the mouse-position readout must always show DTED as unavailable, never fabricated.
- **Geometry utilities already available for reuse:** `engine/geometry.js` — `haversineMeters`, `destinationPoint`, `polylineLengthMeters`, `polygonAreaM2`, `circleAreaM2`, `circlePolygon`.
- **Camera/viewer access:** single `Cesium.Viewer` via `useCesiumViewer()` context, readable only inside the `MapView`/`MapLayers` tree. `App.jsx` has no direct viewer reference today.
- **Dead code noted, out of scope:** `components/SubModeBar.jsx` (superseded by `ToolPanel.jsx`'s inline sub-modes).

## 2. Week 2 Requirement Traceability Matrix

| Issue | Requirement | Existing Support | Planned Implementation | Affected Files |
|---|---|---|---|---|
| #28 | Formation controls + real simulated swarm-state change | None | Formation registry + per-swarm state applied in `stepFleet` | `engine/formations.js`, `engine/mockTelemetry.js`, `App.jsx`, `FormationPanel.jsx` |
| #28 | Single-swarm eligibility from selection | None | Pure derived resolver | `engine/formations.js` |
| #28 | Formation catalogue (LINE/COLUMN/WEDGE/ECHELON_LEFT/ECHELON_RIGHT) | None | Centralized registry, not hardcoded in buttons | `engine/formations.js` |
| #28 | Deterministic leader rule | None | Keep current leader if still in swarm; else first member by ascending `id` | `engine/formations.js` |
| #28 | Smooth formation response, no teleport, preserves everything else | Motion architecture exists but only for fixed orbit | Followers interpolate toward leader-relative offset each tick; leader motion untouched | `engine/mockTelemetry.js` |
| #28 | Mouse lat/lon/DTED readout, honest unavailable state | None | New hook + readout component | `hooks/useMapMousePosition.js`, `components/MousePositionReadout.jsx` |
| #28 | Toggleable 25° dive projection, single UAV, isolated | None | New Cesium layer, dive-point math reusing `destinationPoint` | `engine/telemetryMath.js`, `components/DiveProjectionLayer.jsx` |
| #29 | Telemetry panel, same model regardless of selection source | Selection unified already | New panel reading throttled snapshot | `components/TelemetryPanel.jsx` |
| #29 | Fuel/range/wind/distance/ETA/home/CG/alarms/faults/freshness fields | Only tail/swarm/speed/alt/lat/lon/heading exist | Extend UAV model + derived-value utilities | `engine/mockTelemetry.js`, `engine/telemetryMath.js` |
| #29 | Center UAV camera action | Viewer context exists, not reachable from `App.jsx` | New handler inside the `MapLayers` tree, `camera.flyTo` only | `components/MapLayers.jsx` or a new small component there |
| #29 | Center-of-gravity indicator, simulated, simple | None | Static-per-UAV value generated once at fleet creation | `engine/mockTelemetry.js`, `TelemetryPanel.jsx` |
| #30 | Inter-swarm swap UI + validation matrix | None | New panel + validation function | `components/SwapPanel.jsx` |
| #30 | Swap preserves identity/telemetry, updates color/summary/formation/clustering atomically | Color/summary/clustering already key off `swarmId` generically | Single `swarmId` mutation + explicit formation-membership rekey | `engine/mockTelemetry.js` / `engine/formations.js` |
| #30 | Structured alarm/fault model, deterministic, centralized severities | None | New evaluator run inside the simulation tick | `engine/alarms.js`, `engine/constants.js` |

## 3. Architecture and Data-Flow Plan

- **Telemetry ownership** stays in `engine/mockTelemetry.js` + `useSimulation.js`. Week 2 **extends** the UAV object shape additively rather than introducing a parallel store, preserving the existing 30Hz/5Hz split intact.
- **Formation-command ownership:** a new pure-data registry (`engine/formations.js`, data-only, no Cesium/React) defines shapes and offset math. Formation *state* (active formation per swarm, deterministic leader) lives in `App.jsx` alongside other tool/UI state and is passed into `stepFleet` each tick, so simulation — not a React effect — owns per-frame position math (consistent with PERF-006).
- **Alarm/fault ownership:** deterministic evaluator (`engine/alarms.js`) runs inside the simulation tick, writing `alarms`/`faults` arrays directly onto each UAV object — kept off the React render path and driven by actual simulated values (fuel level, telemetry staleness), never randomness.
- **UI-state ownership:** every new panel is a normal component reading `App.jsx` state and the throttled snapshot, matching the existing `SwarmSummary`/`CameraPanel`/`ExpanderPanel` pattern.
- **Map runtime ownership:** `MapView`/`AircraftLayer` keep owning the viewer/entities. `DiveProjectionLayer.jsx` is structured like the existing draw layers (own effect, own entities, own cleanup) but is **not** a "tool" in the `activeTool` state machine — always available, tied to selection, closer in spirit to `AircraftLayer`'s always-on rendering.
- **Derived-value utilities:** new `engine/telemetryMath.js` centralizes range/ETA/fuel-time/dive-point formulas, reusing `geometry.js`'s `haversineMeters`/`destinationPoint` directly.
- **Simulation boundaries unchanged:** 30Hz stays in `useSimulation`; 5Hz stays in `useThrottledSnapshot`. New UI reads the throttled snapshot exclusively, except `DiveProjectionLayer` and formation-position rendering, which read `fleetRef`/`subscribe` directly at tick rate (like `AircraftLayer` already does).
- **Formation-vs-orbit composition (key design decision):** when a swarm has an active formation, the leader keeps orbiting exactly as today; each follower's `(lat, lon)` is computed each tick as the leader's current position plus a rotated formation offset, interpolated smoothly rather than snapped. This is the smallest change satisfying "no teleportation," "isolated to the selected swarm," and "preserve existing movement architecture" simultaneously.
- **Center-UAV camera access:** `App.jsx` has no direct viewer reference; only the `MapLayers` tree does. The Center-UAV handler is placed there (new small component/effect), following the same callback-prop-up pattern `onOpenContextMenu` already uses, and touches only `viewer.camera.flyTo`/`setView` — nothing else.

## 4. Assumptions and Ambiguities

| Topic | Proposed Assumption | Why Needed | Approval Needed? |
|---|---|---|---|
| Formation types | `LINE, COLUMN, WEDGE, ECHELON_LEFT, ECHELON_RIGHT` | No names exist in PRD/notes/issues | No — spec's own fallback list |
| Formation spacing | 40m default, per-formation-configurable | Needs a concrete number | No — spec's own example value |
| Leader selection | Keep current leader if still in swarm; else first member by ascending `id` | Deterministic, testable | No — spec's own rule |
| Fuel unit/burn rate | Percent-based (matches existing `fuelPct`), per-UAV `burnRatePerHour` in a small arbitrary spread (6–10%/hr), documented as an invented simulated rate | Formula needs *a* rate; none exists today | Recommend confirming — the numeric range is a placeholder |
| Wind model | One global simulated wind vector (direction+speed), slow bounded random-walk, not per-UAV/per-render-random | Original notes phrase wind as one ambient condition | Flagging global-vs-per-UAV reading for confirmation |
| Center of gravity | Static-per-UAV value generated once at creation, simple visual indicator only, explicitly simulated | No real mass-distribution model exists to derive it from | No — matches spec's own "keep it simple" instruction |
| Home/takeoff reference | Each swarm's existing spawn/orbit `center` doubles as `homeReference` | Avoids inventing new geography | Low-risk, worth a sanity check |
| Dive-angle convention | 25° below horizontal along current heading, literal | Spec defines this exactly | No |
| Terrain/DTED | Always "unavailable" | Direct consequence of the confirmed flat-ellipsoid architecture | No — finding, not proposal |
| Alarm/fault thresholds | Fuel < 15% → WARNING, < 5% → CRITICAL; telemetry stale > ~2s → FAULT | Needs concrete numbers to be deterministic | Recommend confirming — thresholds are proposed, not sourced |
| Swap "formation constraint" | No hard capacity constraint blocks a swap in Week 2; destination swarm's formation (if any) recalculates to include the new member | No constraint definition exists to implement against | Open question, not guessed |

## 5. Regression-Risk Assessment

| Week 1 Feature | Risk | Mitigation |
|---|---|---|
| Right-click cancel priority | New logic added near `useGlobalCancelAndPan.js` could disturb cancel→hit-test→fallback order | Do not restructure that file; extend only if genuinely needed (likely not) |
| Formation motion vs. orbit | Composing orbit + offset incorrectly could jitter/teleport/drift | Interpolate toward target, leader untouched, cap per-tick movement; validate over ≥30s |
| Clustering/density labels | Formation-driven position changes must still feed `AircraftLayer`'s clustering pipeline | No changes to clustering logic itself — only lat/lon inputs change, already handled generically |
| Selection state | New eligibility/telemetry/swap logic must not introduce a second selection source | Reuse `useSelection` exclusively, read-only |
| Camera/viewer lifecycle | Center-UAV is the one new feature with direct `viewer.camera` access | Use only `flyTo`/`setView`; never touch scene flags or `destroy()` |
| Draw/Ruler draft entities | New dive layer must not collide with `ENTITY_PREFIX` conventions | Own entity references, no shared id scheme, no click handler |
| Escape-to-cancel | New dialogs' keydown handling must not conflict with the global Escape handler | Scoped Escape handling per dialog (matches `ContextActionMenu`'s existing pattern) |
| HudBar/Toast/DrawHintOverlay layout | New panels need screen space that doesn't overlap | Check existing CSS regions before placing new panels |

## 6. Proposed File Changes

| File | Action | Purpose |
|---|---|---|
| `engine/constants.js` | Modify | Add `ALARM_SEVERITY`/formation id constants (additive) |
| `engine/formations.js` | Add | Formation registry, offset math, leader rule, eligibility resolver |
| `engine/alarms.js` | Add | Deterministic alarm/fault evaluator |
| `engine/telemetryMath.js` | Add | Range/ETA/fuel-time/dive-point formulas |
| `engine/mockTelemetry.js` | Modify | Extend UAV shape + `stepFleet` (fuel burn, formation offsets, wind tick, alarm hook) |
| `App.jsx` | Modify | New state: active formation per swarm, dive toggle, telemetry-panel target, swap dialog |
| `components/MapLayers.jsx` | Modify | Mount `DiveProjectionLayer`, Center-UAV bridge |
| `components/FormationPanel.jsx` | Add | Formation buttons + eligibility messaging |
| `components/TelemetryPanel.jsx` | Add | Selected-UAV summary panel |
| `components/MousePositionReadout.jsx` | Add | Bottom-right lat/lon/DTED |
| `hooks/useMapMousePosition.js` | Add | Shared live mouse-ground-position hook |
| `components/DiveProjectionLayer.jsx` | Add | Toggleable dive-path entity |
| `components/SwapPanel.jsx` | Add | Inter-swarm exchange UI |
| `components/SwarmSummary.jsx` | Modify (small) | Alarm-count badge per swarm |
| `components/AircraftLayer.jsx` | Reuse without modification | Already generic over lat/lon |
| `hooks/useGlobalCancelAndPan.js` | Reuse without modification | Existing movement-intent logic already satisfies #28 |
| `styles/app.css` | Modify | New component styles (additive) |
| `Docs/week02/*` | Add | This plan + final sign-off report |

## 7. Implementation Sequence

1. Docs skeleton (this file).
2. Centralized constants (`constants.js`, `formations.js` registry, alarm severities).
3. Extend simulation data (`mockTelemetry.js` shape + fuel burn + wind tick).
4. Derived telemetry utilities (`telemetryMath.js`).
5. Selected-UAV telemetry data flow wiring (`App.jsx`).
6. Telemetry panel UI.
7. Center-UAV action.
8. Target/reference dropdown + distance/ETA.
9. Wind simulation + display.
10. Formation registry + command state.
11. Visible formation response (`stepFleet` extension) — highest-risk step, validated in isolation.
12. Mouse-position readout.
13. Terrain/DTED honest-unavailable handling (bundled with 12).
14. Dive-projection utility + overlay.
15. Dive toggle + cleanup.
16. Inter-swarm swap UI + state transition.
17. Alarm/fault model + display.
18. Regression validation of right-click/middle-click/tool matrix.
19. Non-modifying checks (lint/build if already configured).
20. Documentation completion (final sign-off report).

## 8. Status

Phase A is complete. Approved by the repo owner on 2026-07-07. Proceeding to Phase B implementation.
