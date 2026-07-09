# Week 2 — Sign-off Report

Covers parent issue **#27** and sub-issues **#28** (Formation Commands and Mouse Position), **#29** (UAV Summary and Telemetry Panel), **#30** (Inter-Swarm UAV Switching and Alarm/Fault Display). Implementation followed the approved [phase-a-plan.md](phase-a-plan.md). Branch: `week02`. Nothing has been committed — see the recommended commit message at the end.

## 1. What was built

| File | Status |
|---|---|
| `engine/constants.js` | Modified — `ALERT_TYPE`, `ALERT_SEVERITY`, `FORMATION_TYPE` |
| `engine/formations.js` | New — formation registry, offset math, leader rule, eligibility resolver |
| `engine/telemetryMath.js` | New — range/ETA/fuel-time/dive-point formulas |
| `engine/alarms.js` | New — deterministic alarm/fault evaluator |
| `engine/mockTelemetry.js` | Modified — fuel/wind/home/CG/alarms/faults fields, formation-aware `stepFleet` |
| `hooks/useSimulation.js` | Modified — exposes `formationsRef` |
| `App.jsx` | Modified — Week 2 state, handlers, panel wiring, dev-only debug hook |
| `components/MapLayers.jsx` | Modified — mounts `MousePositionReadout`/`DiveProjectionLayer`, Center-UAV camera bridge |
| `components/FormationPanel.jsx`, `TelemetryPanel.jsx`, `MousePositionReadout.jsx`, `DiveProjectionLayer.jsx`, `SwapPanel.jsx` | New |
| `hooks/useMapMousePosition.js` | New |
| `components/SwarmSummary.jsx` | Modified — alert badge, swap button |
| `styles/app.css` | Modified — new panel styles |

`npm run build` succeeds with no errors (confirmed this session).

## 2. Requirement verification (issue-by-issue)

| Issue | Requirement | Verification |
|---|---|---|
| #28 | Formation catalogue, single-swarm eligibility | **Live-verified.** Selecting 2-3 Alpha UAVs showed all 5 formation buttons; selecting across swarms or fewer than 2 UAVs showed the correct rejection message. |
| #28 | Deterministic leader, no teleport, smooth response | **Live-verified after a fix** — see §3. Final behavior: monotonic, bounded-speed convergence to exact target offsets (40m/80m for COLUMN), held stably thereafter; Bravo (uninvolved swarm) unaffected throughout. |
| #28 | Mouse lat/lon/DTED readout | **Live-verified.** Readout shows "OFF MAP" when the cursor leaves the globe and "DTED — unavailable" always (this project has no real terrain provider). |
| #28 | Dive projection, 25°, isolated, toggleable | **Live-verified.** Toggling added/removed a dedicated orange dashed polyline + label entity; did not interfere with the existing route/target/area entities present in the scene. |
| #29 | Telemetry panel, single data model | **Live-verified.** All fields (swarm, speed, altitude, position, fuel, flight time, range, wind, distance-to-home, reference dropdown + distance/ETA, center of gravity, freshness, alarms/faults) rendered correctly for a selected UAV; empty state shown correctly with none/multiple selected. |
| #29 | Center-UAV camera action | **Live-verified.** Camera flew to the selected UAV (height ≈3500m, lat/lon within the UAV's live position) without resetting map style, entities, or other panels. |
| #29 | Fuel/range/CG simulated, labeled | **Live-verified.** All three fields are explicitly labeled "(simulated)" in the UI; forcing low fuel correctly recalculated flight time and range. |
| #30 | Swap UI, validation, atomic transition | **Live-verified.** Swapped UAV 01 (Alpha) and UAV 04 (Bravo) via the real dropdowns/checkbox/button; `swarmId` exchanged correctly on both, `SwarmSummary` counts stayed correct, toast confirmed, panel closed. |
| #30 | Alarm/fault model, deterministic thresholds | **Live-verified.** Forcing a UAV's fuel to 3.2% produced a `CRITICAL`/`LOW_FUEL` alarm in the telemetry panel and a matching count badge on its swarm row in `SwarmSummary` within one tick. |

## 3. A real bug found and fixed during live testing

While verifying formation convergence, distance-to-leader was observed to either **snap instantly** (under a throttled/backgrounded browser tab) or **never decrease at all** (under normal ticking) — both contradicting the explicit "smooth, no teleportation" requirement.

Root causes, found by direct instrumentation of the running simulation (not just code review):

1. **Instant-snap case:** the original follower-tracking formula was a percentage-of-remaining-distance blend (`lat += (target - lat) * min(1, dt * rate)`). A single large `dt` (confirmed live — a backgrounded tab is enough) pushes the blend factor to 1, snapping the follower to the target in one frame. Fixed by switching to a bounded real-world closing speed (`FORMATION_CLOSING_SPEED_MPS = 80`, capped step per tick) instead of a percentage blend, so the maximum distance moved in any single tick is physically bounded regardless of how large `dt` gets.
2. **Never-converges case:** the natural-orbit position loop unconditionally overwrote every UAV's `lat`/`lon` every tick, including formation followers — silently discarding the small step the formation pass had just applied, every single tick, before it could accumulate. Fixed by computing formation-follower membership before the orbit loop and skipping the natural-orbit position assignment for followers, so the formation pass's incremental progress is preserved tick-to-tick.

After both fixes, live-monitoring showed genuinely monotonic convergence (~3114m → 1342m over 12 seconds → exact 40m/80m and stable thereafter), confirmed via direct `fleetRef` inspection through a dev-only debug hook (see §5), not just visual inspection.

## 4. Assumptions carried over from the approved plan (still not formally ratified)

Per `phase-a-plan.md` §4 — unchanged, still recommend confirming before treating these as final:
- Fuel burn rate (6–10%/hr spread) is an invented placeholder, not sourced.
- Wind is one global simulated value shared by all UAVs (not per-UAV) — flagged as a reading choice, not dictated by the PRD.
- Alarm thresholds (15%/5% fuel, 2s stale) are proposed, not sourced.
- Inter-swarm swap has no capacity/formation-slot constraint in Week 2 (none is defined anywhere) — a swap always succeeds once validation passes.

## 5. Testing methodology disclosure

- Most verification was done via real DOM interaction (`preview_click`/`preview_fill` on actual buttons, dropdowns, and checkboxes) — reliable and used wherever the target was a static UI element.
- Selecting specific UAVs on the moving Cesium canvas by pixel-perfect click proved unreliable for this session's purposes (UAVs move continuously; clustering and click-timing interact in ways that made blind canvas clicks fail repeatedly — documented in-session, not a product bug). To make formation/selection/swap logic actually testable rather than left unverified, a small **dev-only debug hook** was added to `App.jsx` (`window.__debug`, active only when `import.meta.env.DEV`), mirroring the pattern `MapView.jsx` already uses for `window.__viewer`. It exposes `fleetRef`, `selection`, `formationsRef`, and the formation/swap handlers for direct manipulation from the browser console. This is not present in a production build and was used specifically to drive multi-UAV selection and to inspect live simulation state during formation-convergence testing (§3) — without it, the reset bug in §3 would very likely have gone undetected this session.
- Right-click cancel-priority and middle-click direct/menu behavior were **not** re-exercised live this session: synthetic right-click dispatch proved unreliable in this Electron-based preview browser (consistent with the same limitation already documented in `Docs/week01/week01-final-signoff.md`). These files (`useGlobalCancelAndPan.js`, `useCircularSelect.js`, `ContextActionMenu.jsx`) received **zero edits** this session — confirmed by diff — so risk is assessed as low by inspection, not by live re-test. Recommend a manual click-through pass before considering this fully closed.

## 6. Nothing committed

All work above is uncommitted on `week02`. Suggested commit message for the repo owner:

```
Add Week 2: formation commands, mouse position/DTED readout, dive
projection, UAV telemetry panel, inter-swarm swap, alarm/fault model

Fixes a formation-convergence bug found during live testing where
followers either teleported (under a large tick dt) or never
converged (natural-orbit loop was overwriting formation progress
every tick) — replaced with a bounded closing-speed approach.
```
