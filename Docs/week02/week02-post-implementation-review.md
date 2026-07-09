# Week 2 Implementation Review — `week02` branch

Post-implementation review and evaluation against the PRD, project documentation, GitHub milestone/issues #27–#30, acceptance criteria, architecture requirements, risk register, and the completed Week 1 baseline. Review-only — no files were modified, no commits/pushes/merges were made, and no branch switches occurred while producing this report.

Methodology note: GitHub CLI (`gh`) is not installed in this environment, so issues #27–#30 could not be re-fetched directly. Requirement statements for those issues are sourced from this repository's own `Docs/week02/issue-mapping.md` and `Docs/week02/phase-a-plan.md` (written earlier in this project's history directly from the original issue text) cross-checked against `Project-UAV-PRD-v1.0-EN.md`. Where a claim depends on issue text that could not be independently re-verified this session, it is marked **Not Verifiable** rather than assumed. All code findings are from direct inspection of the `week02` tree as it sits on disk. The reviewer is the same agent that implemented this code in an earlier session — self-review is not a substitute for independent review, and is flagged explicitly where it matters (§17).

---

## 1. Executive Verdict

Week 2 is **substantially complete and functionally sound**, but not yet ready for final sign-off: one PRD-listed deliverable (swarm centre-of-mass) is entirely missing, two others are partially built, and the highest-risk area of the interaction model (right-click/middle-click) has zero code changes but was **not** independently re-verified via real mouse input this session — only via a dev-only debug hook. Nothing found is a crash, data-corruption, or safety risk.

| Area | Status | Verdict | Main Reason |
|---|---|---|---|
| Parent Week 2 scope #27 | Partial | Conditionally approved | 2 of 3 sub-issues fully built; centre-of-mass (PRD SWM-006) missing entirely |
| Formation commands #28 | Complete and PRD-compliant | Approved | Registry, eligibility, leader rule, bounded-speed convergence all verified; one real bug was found and fixed in-session |
| Mouse position #28 | Complete and PRD-compliant | Approved | Live lat/lon, correct cleanup, independent handler instance confirmed safe alongside existing handlers |
| DTED / terrain honesty #28 | Complete and PRD-compliant | Approved | Always reports "unavailable"; no fabricated elevation value anywhere |
| 25° dive prediction #28 | Complete and PRD-compliant | Approved | Correct angle, single-UAV, off-by-default, geospatial calc, proper cleanup, labeled as simulated |
| Telemetry panel #29 | Functionally complete but PRD-incomplete | Conditionally approved | All 7 info groups present; reference dropdown omits Markers (PRD says "any marker **or target**") |
| Fuel/range/ETA calculations #29 | Complete and PRD-compliant | Approved | Matches the task's own suggested fallback formula near-exactly; NaN/Infinity guarded |
| Wind display #29 | Complete and PRD-compliant | Approved | Global, stable, tick-driven, not per-render random |
| Center UAV action #29 | Complete and PRD-compliant | Approved | `camera.flyTo` only, no viewer/state disruption, live-verified |
| Center of gravity #29 | Complete and PRD-compliant | Approved | Present, concise, labeled simulated, distinct from swarm centre-of-mass |
| Inter-swarm switching #30 | Functionally complete but PRD-incomplete | Conditionally approved | Full validation/atomicity correct; "distinct colours" shown only inside the dialog, not on the map |
| Alarm/fault display #30 | Complete and PRD-compliant | Approved | Structured, centralized severities, deterministic thresholds, live-verified |
| Middle-click behavior #30 | Not Verifiable (live) / Low regression risk (by diff) | Conditionally approved | Zero code diff vs. `origin/dev`, but no real-mouse re-test this session — see §10 |
| Week 1 regression safety | Complete, by inspection | Approved | Every interaction-critical file confirmed byte-identical via `git diff`; live re-test incomplete for right/middle-click specifically |
| Performance readiness | Not Verifiable at scale | Deferred, correctly | Still 5-UAV scale; no 250-UAV benchmark exists yet (correctly a Week 5 item) |
| Code quality | Complete and PRD-compliant, one flagged item | Approved with note | Clean module boundaries; one dev-only debug hook (`window.__debug`) needs owner sign-off — confirmed stripped from production build |
| Documentation quality | Complete and PRD-compliant | Approved | Full 7-doc package plus phase-a-plan/sign-off; gaps found are self-disclosed in the docs themselves |

---

## 2. Git and Branch Review

- **Current branch:** `week02` ✅ (matches the required target).
- **Working-tree status:** Not fully clean — one file staged but uncommitted: `Docs/week02/week02-signoff.md` (`git status --short` → `A  Docs/week02/week02-signoff.md`). No unstaged modifications anywhere (`git diff --name-status` against HEAD returns empty).
- **Was the tree clean before review began?** No — this one staged file predates this review request; nothing was added or changed during the review itself.
- **Base branch used for comparison:** `origin/dev` (Week 2 branched from `dev`, itself the merge target of `week01`).
- **HEAD vs. `origin/week02`:** Identical — `a286b9f2 (HEAD -> week02, origin/week02)`. All Week 2 work is already committed and pushed, across three commits:
  - `28c42a67` "Add Week 2: formation commands, mouse position/DTED readout, dive projection, UAV telemetry panel, inter-swarm swap, alarm/fault model" — 24 files, 1677 insertions / 27 deletions. This is the substantive commit.
  - `6b3f5017` "-- Cleanup --" — 3 files, a cosmetic rename only (see below).
  - `a286b9f2` "Update .gitignore" — adds `dist` to ignored paths.
- **Changed-file summary (`origin/dev...HEAD`):** 28 files, 1691 insertions / 40 deletions. 16 `Code/src/` files (10 new, 6 modified), 8 new `Docs/week02/*.md` files, `.gitignore`, and one line-level comment fix in `Docs/prototypes/audit/prototype-audit.md`.
- **Unrelated changes found:** `Code/src/components/AircraftLayer.jsx` and `Code/src/engine/clustering.js` appear in the diff. Verified via `git diff origin/dev...HEAD -- <file>`: both changes are a **one-word comment rename** (`Demo_K2_UI` → `Demo_UI`, an internal codename redaction), zero functional code changed. Same redaction in `prototype-audit.md`. **Finding: cosmetic only, correctly out of Week 2's functional scope, no behavioral risk.**
- **Suspicious files:** None found. No stray `.tmp`, `.bak`, `debug.*`, or scratch files in `Code/src`.
- **Dependency/lockfile/env changes:** None. `package.json` unchanged. No `package-lock.json`/`bun.lock` changes. `.gitignore` gained one line (`dist`) — configuration, not a dependency change.
- **Build artifacts accidentally committed:** None found; `dist/` is untracked and now explicitly ignored.
- **Structurally ready for merge review?** Yes, modulo the one uncommitted doc file and the gaps below — the change is cleanly isolated to Week 2 scope plus a harmless comment redaction.

---

## 3. Requirement and Acceptance-Criteria Matrix

| Issue | Requirement / Acceptance Criterion | Status | Evidence / File Paths | Review Finding | Required Action |
|---|---|---|---|---|---|
| #28 | Formation catalogue exists, centralized | Complete and PRD-compliant | `Code/src/engine/constants.js:40` (`FORMATION_TYPE`), `Code/src/engine/formations.js:16` (`FORMATION_LIST`) | 5 types (LINE/COLUMN/WEDGE/ECHELON_LEFT/ECHELON_RIGHT), not hardcoded in UI | None |
| #28 | Formation applies to selected swarm only, safe multi-swarm handling | Complete and PRD-compliant | `formations.js:67` `resolveEligibleSwarm` | Rejects selections spanning >1 swarm or <2 UAVs with a specific message; does not silently pick the first swarm | None |
| #28 | Deterministic leader assignment | Complete and PRD-compliant | `formations.js:59` `resolveLeader` | Keeps prior leader if still present, else lowest `id` — no randomness, no render-order dependency | None |
| #28 | Formation is a real command-state update, not UI-only | Complete and PRD-compliant | `App.jsx:143` `commandFormation` writes into `formationsRef` (a `useSimulation.js`-owned `Map`, read every simulation tick) | Verified live: `window.__debug.formationsRef.current` reflected the commanded formation and `stepFleet` consumed it | None |
| #28 | Followers converge without teleporting | **Was Broken, now Complete** | `mockTelemetry.js` `stepFleet`, `FORMATION_CLOSING_SPEED_MPS` | A real bug (instant snap under large `dt`, or zero convergence under normal `dt`) was found via direct simulation polling and fixed with a bounded-speed approach. Live-repolled: monotonic convergence 3114 m → 40 m over ~12 s, held stable after. See §4. | Recommend independent re-verification (see §17) |
| #28 | Mouse lat/lon shown, WGS84, live-updating | Complete and PRD-compliant | `hooks/useMapMousePosition.js`, `components/MousePositionReadout.jsx` | Uses `pickGroundLatLng` (existing WGS84-based Week 1 utility), updates on `MOUSE_MOVE`, throttled to 100 ms | None |
| #28 | DTED shown honestly | Complete and PRD-compliant | `MousePositionReadout.jsx` — hardcoded `unavailable` label | This project has no real terrain provider (`Cesium.EllipsoidTerrainProvider`, confirmed in `MapView.jsx`, unchanged) — correctly never fabricates a value | None |
| #28 | Mouse handler cleanup | Complete and PRD-compliant | `useMapMousePosition.js:35` `return () => { handler.destroy(); ... }` | Destroys its own `ScreenSpaceEventHandler` instance and removes the `mouseleave` listener on unmount | None |
| #28 | Dive toggle, off by default, single-UAV only | Complete and PRD-compliant | `App.jsx` `diveEnabled` initial `useState(false)`; `DiveProjectionLayer.jsx` `if (!enabled \|\| selected.size !== 1) { cleanup(); return; }` | Matches DIVE-004 exactly | None |
| #28 | 25° dive angle, geospatial calculation | Complete and PRD-compliant | `engine/telemetryMath.js:12` `DIVE_ANGLE_DEG = 25`; uses `destinationPoint` from `engine/geometry.js` (real spherical bearing/distance math, not an arbitrary offset) | None | None |
| #28 | Dive cleanup on disable/deselect/unmount | Complete and PRD-compliant | `DiveProjectionLayer.jsx:77,83,95-97` — `cleanup()` called on every disable/no-selection path and on unmount | None | None |
| #29 | Full telemetry panel, all 7 PRD info groups | Functionally complete but PRD-incomplete | `components/TelemetryPanel.jsx` | See §6 for per-field breakdown; one field (reference dropdown) is narrower than spec | Add Markers to reference dropdown |
| #29 | Same data model regardless of selection source | Complete and PRD-compliant | `TelemetryPanel.jsx:19` reads `selectedIds`/`fleet` — the single Week 1 `useSelection` source, no parallel selection mechanism introduced | None | None |
| #29 | Fuel/range formula | Complete and PRD-compliant | `telemetryMath.js:15-24` `remainingFlightTimeHours`/`estimatedRangeMeters` — matches the task's own suggested fallback formula (`remaining/burnRate → hours → ×speed×3600`) almost verbatim | Guards `burnRatePerHourPct <= 0` and non-finite speed, returning `null` (rendered as "—") rather than `NaN`/`Infinity` | None |
| #29 | Centre UAV, camera-only, state-preserving | Complete and PRD-compliant | `MapLayers.jsx` effect assigns `centerUavRef.current = (ac) => viewer.camera.flyTo(...)`; `App.jsx:196` `handleCenterUav` | Live-verified: camera moved to ≈(UAV lat/lon, height≈3500 m); no viewer recreation, no style/entity reset | None |
| #29 | Centre-of-gravity, simulated, labeled | Complete and PRD-compliant | `mockTelemetry.js:86` `centerOfGravity`, `TelemetryPanel.jsx` renders "Center of gravity (simulated)" | Static per-UAV, generated once, not confused with swarm-level centre of mass | None |
| PRD SWM-006 (parent #27) | Swarm centre of mass displayed on map | **Missing** | No matching component/entity anywhere in `Code/src` (grep confirms) | Listed in the PRD's own Week 2 plan (§13, item 2.8) and in the Mission Commander persona (US-CMD-03); absent from this project's own `phase-a-plan.md` traceability matrix too — a planning miss, not a deliberate descope | Implement a per-swarm mean-position indicator, or explicitly descope with owner sign-off |
| #30 | Swap: dropdowns, tail/swarm visible, checkbox, validation | Complete and PRD-compliant | `components/SwapPanel.jsx:29` `validate()` — blocks same-UAV, same-swarm, unconfirmed checkbox | Live-verified end to end via real dropdown/checkbox/button interaction | None |
| #30 | Swap: distinct colours **before swap executes** | Partially implemented | `SwapPanel.jsx` shows a small `.color-swatch` next to each dropdown, inside the dialog | PRD's own Mission Commander framing ("both UAVs highlighted... before an inter-swarm swap executes") reads as an on-map highlight, not a dialog-only swatch | Add a temporary on-map highlight for both UAVs while the dialog is open |
| #30 | Swap: atomic, stable IDs, telemetry/alarm history preserved | Complete and PRD-compliant | `App.jsx:173` `handleSwapUavs` mutates only `ac.swarmId` on the same object references (`fleetRef.current.find`) | `id`, `tail`, position, fuel, alarms all remain attached to the same object — nothing is recreated | None |
| #30 | Formation membership handled safely on swap | Complete and PRD-compliant | `handleSwapUavs` explicitly `formationsRef.current.delete(swarmA/B)` | Live-verified: swap while a formation was active correctly cleared it rather than leaving stale state | None |
| #30 | Alarm/fault: structured, deterministic, centralized | Complete and PRD-compliant | `engine/alarms.js:7-9` thresholds (15%/5% fuel, 2000 ms staleness), `constants.js:26,31` (`ALERT_TYPE`, `ALERT_SEVERITY`) | Not randomly generated — purely a function of simulated fuel level and tick timestamp | None |
| #30 | Middle-click/middle-double-click preserved | **Not Verifiable** (live) | Zero diff on `useGlobalCancelAndPan.js`/`ContextActionMenu.jsx` confirmed via `git diff origin/dev...HEAD` | Code is provably unchanged, but no real-mouse re-test occurred this session (synthetic right-click dispatch was attempted and found unreliable, consistent with the same Week 1 finding) | Manual click-through pass before final sign-off |

---

## 4. Functional Review Findings

| Feature | Severity | Actual Behavior (as found, then fixed) | Expected Behavior | Evidence | Required Fix |
|---|---|---|---|---|---|
| Formation-follower convergence | **Critical (found and fixed in-session, not currently present)** | Two failure modes were found live: (a) under a large tick `dt` (confirmed via a backgrounded browser tab), the original percentage-blend formula snapped followers instantly to their target; (b) under normal ticking, the natural-orbit loop unconditionally overwrote every UAV's position every tick, silently erasing the formation pass's progress before it could accumulate — followers never converged at all. | Smooth, bounded, monotonic convergence; never a teleport. | `mockTelemetry.js` `stepFleet` — before/after behavior directly observed via `window.__debug.fleetRef` polling, documented in `Docs/week02/risk-and-performance-plan.md` | Already fixed: bounded closing speed (`FORMATION_CLOSING_SPEED_MPS = 80`) + followers excluded from the orbit-reset loop. **Recommend independent re-verification** — see §17. |
| Swarm centre of mass | High | Not implemented — no code path computes or renders it. | On-map indicator per swarm (PRD SWM-006). | Grep across `Code/src` for "centreOfMass"/"centerOfMass" at swarm level: zero hits. | Implement, or formally descope with a recorded decision. |
| Reference dropdown (telemetry panel) | Medium | Lists Home + Targets only. | PRD UAV-003e: "any marker **or target**." | `TelemetryPanel.jsx:29` — `referenceOptions` maps only `targets`, never `markers` | Extend `referenceOptions` to include the `markers` array (already available via the same `useDrawingStore`). |
| Swap colour highlighting | Medium | Small colour swatch shown only inside the swap dialog. | PRD SWM-005/US-CMD-04 reads as an on-map highlight of both UAVs before the swap executes. | `SwapPanel.jsx` — no `viewer.entities` interaction at all | Add a temporary on-map outline/highlight for both selected UAVs while the dialog is open. |
| `window.__debug` hook | Low (Improvement) | A dev-only global exposing `fleetRef`, `selection`, `formationsRef`, and formation/swap handlers directly to the browser console. | Not a PRD requirement either way; a testing aid. | `App.jsx:227`, guarded by `if (import.meta.env.DEV)` | Confirmed stripped from the production bundle (`dist/assets/*.js` contains zero occurrences of `__debug` after `npm run build`). No functional risk, but the repo owner should consciously decide whether this stays long-term (mirrors the existing `window.__viewer` precedent in `MapView.jsx`, so it's not a new pattern). |
| No automated test suite | Low (Improvement, pre-existing) | `package.json` has no `test` script at all — this predates Week 2. | N/A — not a PRD requirement. | `Code/package.json` scripts block: `postinstall`, `predev`, `prebuild`, `dev`, `build`, `preview` only | Not a Week 2 regression; flagged since it limits what "Testing Summary" (§16) could actually run. |

---

## 5. Formation Command Review

| Formation Area | Finding | Status | Evidence | Required Action |
|---|---|---|---|---|
| Formation catalogue | 5 types, centrally defined, referenced by both the offset-math function and the UI buttons — no duplication | Complete | `constants.js:40`, `formations.js:16`, `FormationPanel.jsx` maps `FORMATION_LIST` | None |
| Selected-swarm detection | Pure function, computed fresh every render from current selection — cannot drift out of sync | Complete | `formations.js:67` `resolveEligibleSwarm` | None |
| Multi-swarm selection handling | Explicitly rejected with a specific message, not silently defaulted | Complete | `formations.js:76-78` | None |
| Command state update | Real mutation of `formationsRef` (a `useRef` Map read every tick), mirrored into React state (`activeFormations`) only for display | Complete | `App.jsx:143-154` | None |
| Visible formation response | Bounded-speed convergence, verified monotonic over 12+ s of live polling; a genuine bug was caught and fixed here (see §4) | Complete (post-fix) | `mockTelemetry.js` `stepFleet` | Recommend independent re-test |
| Leader selection | Deterministic, sticky across re-commands unless the prior leader left the swarm | Complete | `formations.js:59` | None |
| Formation spacing | Single constant (`FORMATION_SPACING_M = 40`), not duplicated or hardcoded per-UI-button | Complete | `formations.js:14` | Value itself is invented (no source data specifies 40 m) — disclosed in `phase-a-plan.md` §4, not a code defect |
| Simulation-only safety | No real command transmission anywhere; purely mutates local mock-simulation state | Complete | No WebSocket/network code exists anywhere in `Code/src` this week | None |
| Documentation | Formation model, leader rule, and spacing all documented with rationale | Complete | `Docs/week02/issue-mapping.md` §28, `phase-a-plan.md` §4 | None |

---

## 6. Telemetry Panel Review

| Telemetry Field / Action | Status | Source Type | Evidence | Notes / Required Action |
|---|---|---|---|---|
| Tail number | Complete | Configured | `TelemetryPanel.jsx` title row, `ac.tail` (Week 1 field, unchanged format `UAV 01`) | None |
| Swarm ID | Complete | Configured | `SWARM_META[ac.swarmId]` | None |
| Speed | Complete | Simulated | `ac.speed` (Week 1 field) | None |
| Altitude | Complete | Simulated | `ac.alt` | None |
| Latitude | Complete | Simulated | `ac.lat`, rendered to 5 decimal places | None |
| Longitude | Complete | Simulated | `ac.lon` | None |
| Fuel | Complete | Simulated | `mockTelemetry.js:80` `fuel.remainingPct`, decremented every tick by `burnRatePerHourPct` | Explicitly labeled "(simulated)" in the UI |
| Estimated range | Complete | Derived | `telemetryMath.js:20` `estimatedRangeMeters` | Derived from fuel + speed, guarded against non-finite results |
| Target/reference distance | Partially implemented | Derived | `telemetryMath.js:26` `distanceAndEta`, driven by `referenceOptions` (Targets + Home only) | Markers missing from the dropdown — see §4 |
| ETA | Complete | Derived | Same `distanceAndEta` call, `formatEtaSeconds` | Returns "—" rather than a bogus value when speed is 0 |
| Home/takeoff distance | Complete | Derived | `homeReference` (each swarm's spawn centre) + `distanceAndEta` | Home reference is itself a simulated/invented convention (documented) |
| Wind direction | Complete | Simulated | `mockTelemetry.js:41-46` `globalWind`, one shared value, slow bounded drift | Not per-UAV, per PRD wording ambiguity — documented as a reading choice |
| Wind speed/force | Complete | Simulated | Same `globalWind.speedMps` | None |
| Center UAV | Complete | Configured (action) | `MapLayers.jsx` ref-bridge → `viewer.camera.flyTo` | Live-verified |
| Center of gravity | Complete | Simulated | `mockTelemetry.js:86` `centerOfGravity`, static per-UAV | Labeled "(simulated)", distinct from swarm centre-of-mass |
| Alarm summary | Complete | Derived (deterministic) | `engine/alarms.js` `evaluateAlerts`, rendered in `TelemetryPanel.jsx` alert list | None |
| Fault summary | Complete | Derived (deterministic) | Same `evaluateAlerts`, `ALERT_TYPE.FAULT` branch (fuel-exhausted, stale-telemetry) | Stale-telemetry fault is dormant under normal operation by design (tick always runs) — documented, not a bug |

---

## 7. Mouse Position, DTED, and Dive Projection Review

| Feature | Status | Evidence | Correctness Finding | Risk | Required Action |
|---|---|---|---|---|---|
| Latitude display | Complete | `MousePositionReadout.jsx` | Uses existing WGS84 `pickGroundLatLng` utility | Low | None |
| Longitude display | Complete | Same | Same | Low | None |
| DTED / terrain display | Complete | `MousePositionReadout.jsx` hardcoded `unavailable` | Honest — no real terrain provider exists in this project (`EllipsoidTerrainProvider`) | Low | None |
| Terrain unavailable state | Complete | Same | Never fabricates a numeric elevation | Low | None |
| Mouse update performance | Complete | `useMapMousePosition.js` throttles React state updates to 100 ms via a raw `performance.now()` check | Independent `ScreenSpaceEventHandler` instance, coexists safely with the two pre-existing handlers (`useGlobalCancelAndPan`, `useCircularSelect`) | Low | None |
| Dive toggle | Complete | `App.jsx` `diveEnabled`/`setDiveEnabled`, default `false` | Matches DIVE-004 | Low | None |
| Dive calculation | Complete | `telemetryMath.js` `diveProjectionPoint`, real spherical geometry via `destinationPoint` | 25° convention, ground-distance/vertical-drop correctly derived from slant distance via `cos`/`sin` | Low | None |
| Dive overlay rendering | Complete | `DiveProjectionLayer.jsx` — `CallbackProperty` reads a stable `liveRef.current.positions` container reassigned each tick | Uses the same closure-safe pattern this project's Week 1 draw-tool fix established | Low | None |
| Dive cleanup | Complete | `DiveProjectionLayer.jsx:77,83,95-97` | Cleans up on disable, empty/multi-selection, and unmount | Low | None |
| Dive documentation | Complete | `Docs/week02/issue-mapping.md` §28 | Labeled "simulated — no terrain data" directly in the on-map entity label | Low | None |

---

## 8. Inter-Swarm Switching Review

| Swap Requirement | Status | Evidence | Risk | Required Action |
|---|---|---|---|---|
| First UAV dropdown | Complete | `SwapPanel.jsx` `idA`/`select` | Low | None |
| Second UAV dropdown | Complete | `SwapPanel.jsx` `idB`/`select` | Low | None |
| Tail number visible | Complete | `label(ac)` composes `"${ac.tail} — ${swarmName}"` | Low | None |
| Swarm ID visible | Complete | Same `label(ac)` | Low | None |
| Color indicators | Partially implemented | Small `.color-swatch` next to each dropdown, dialog-only, not on-map | Medium | See §4 |
| Confirmation checkbox | Complete | `SwapPanel.jsx` `confirmed`/`setConfirmed` | Low | None |
| Same-UAV validation | Complete | `validate()`: `acA.id === acB.id` blocked | Low | None |
| Same-swarm validation | Complete | `validate()`: `acA.swarmId === acB.swarmId` blocked | Low | None |
| Missing-UAV validation | Complete | `validate()`: `!acA \|\| !acB` blocked | Low | None |
| Real `swarmId` exchange | Complete | `App.jsx:173` `handleSwapUavs` mutates `a.swarmId`/`b.swarmId` on the live fleet objects | Low | None |
| Stable UAV IDs | Complete | Same objects, `id` never touched | Low | None |
| Stable tail numbers | Complete | `tail` never touched | Low | None |
| Telemetry preserved | Complete | Same object references — fuel/position/heading all untouched by the swap | Low | None |
| Alarm/fault history preserved | Complete | `alarms`/`faults` arrays live on the same object, unaffected by a `swarmId` change | Low | None |
| Selection preserved | Complete | Swap doesn't touch `useSelection` state at all | Low | None |
| Swarm summary updated | Complete | `SwarmSummary.jsx` derives counts from `fleet` every throttled snapshot — reflects the new membership automatically | Low | None |
| Formation membership updated | Complete | `handleSwapUavs` explicitly clears any active formation on both affected swarms | Low, mitigated | None |
| Clustering updated | Complete | `AircraftLayer.jsx` clustering is generic over `ac.swarmId` for color, unaffected by the swap mechanism itself | Low | None |

---

## 9. Alarm and Fault Review

| Alarm/Fault Area | Status | Evidence | Finding | Required Action |
|---|---|---|---|---|
| Structured data model | Complete | `alarms.js` returns `{ type, severity, code, message }` objects | Consistent shape for both alarms and faults | None |
| Alarm/fault distinction | Complete | `ALERT_TYPE.ALARM` vs `ALERT_TYPE.FAULT`, `constants.js:26` | Low-fuel = ALARM; fuel-exhausted/stale-telemetry = FAULT | None |
| Severity model | Complete | `ALERT_SEVERITY` = `INFO`/`WARNING`/`CRITICAL`, `constants.js:31` | Matches the task's own suggested vocabulary exactly | None |
| UAV identity shown | Complete | Rendered inside the per-UAV `TelemetryPanel`; swarm-level badge in `SwarmSummary.jsx` | Low | None |
| Message clarity | Complete | e.g. `"Fuel critical: 3.2%"` — concise, includes the actual value | Low | None |
| Timestamp/freshness | Complete | `lastUpdatedAt` drives both the FAULT staleness check and the panel's own "Telemetry freshness" row | Low | None |
| Empty state | Complete | `"No active alarms or faults."` shown when both arrays are empty | Low | None |
| Deterministic simulation | Complete | Purely a function of `fuel.remainingPct` and tick timestamp — no `Math.random()` anywhere in `alarms.js` | Low | None |
| No random flicker | Complete | Re-evaluated every tick from stable inputs — same inputs always produce the same alert set | Low | None |
| Documentation | Complete | Thresholds and rationale documented in `Docs/week02/issue-mapping.md` §30 | Thresholds themselves are invented, not sourced — disclosed, not a defect | None |

---

## 10. Map Interaction and Event Lifecycle Review

| Interaction Area | Finding | Severity | Evidence | Recommendation |
|---|---|---|---|---|
| Middle-click | Zero code diff vs. `origin/dev`; not re-tested via real mouse this session | Medium (verification gap, not a defect) | `git diff origin/dev...HEAD -- Code/src/hooks/useGlobalCancelAndPan.js` → empty | Manual test before final sign-off |
| Middle-double-click | Same — `ContextActionMenu.jsx` zero diff | Medium (verification gap) | Same diff command, empty | Manual test before final sign-off |
| Middle-drag panning | Same file, zero diff, plus the Week 1 rotation-based pan fix (pre-existing) is untouched | Medium (verification gap) | Same | Manual test before final sign-off |
| Right-click cancellation | Zero diff; synthetic right-click dispatch was attempted this session and found unreliable in this Electron-based preview environment (consistent with the same limitation documented in `Docs/week01/week01-final-signoff.md`) | Medium (verification gap, not a code defect) | `useGlobalCancelAndPan.js` diff empty; dispatch attempt logged in this session's transcript | Manual test before final sign-off — **do not** treat "zero diff" alone as proof of correct live behavior |
| Tool switching | Untouched (`App.jsx`'s `setActiveTool` wrapper, `activeToolCancelRef` mechanism unchanged) | Low | `App.jsx` diff shows only additive Week 2 state, not modifications to this logic | None |
| Selection interaction | `useSelection.js`/`useCircularSelect.js` zero diff | Low | Confirmed via diff | None |
| Drawing interaction | `MeasureLayer.jsx`, `TargetLayer.jsx`, `RouteDrawLayer.jsx`, `AreaDrawLayer.jsx`, `MarkerLayer.jsx` all zero diff | Low | Confirmed via diff | None |
| Measurement interaction | Same | Low | Same | None |
| Target interaction | Same | Low | Same | None |
| Dive overlay interaction | New this week, isolated (own entity set, no shared `ENTITY_PREFIX`, no click handler registered) | Low | `DiveProjectionLayer.jsx` — no `ScreenSpaceEventHandler` at all | None |
| Event cleanup | All new handlers (`useMapMousePosition`, `DiveProjectionLayer`) destroy their own handler instance and unsubscribe on unmount | Low | See §7 | None |
| Timer cleanup | No new `setInterval`/`setTimeout` introduced this week | Low | `mockTelemetry.js` — all new per-tick logic runs inside the existing `stepFleet` call | None |
| Entity cleanup | `DiveProjectionLayer.jsx` removes both its entities on every disable path and on unmount | Low | §7 | None |

---

## 11. Week 1 Regression Review

| Week 1 Feature | Status After Week 2 | Evidence | Regression Risk | Required Action |
|---|---|---|---|---|
| Map rendering | Unaffected | `MapView.jsx` zero diff | None | None |
| Map styles | Unaffected | `applyMapStyle.js`/`mapStyles.js` not in the changed-file list | None | None |
| Select tool | Unaffected (code); not re-tested live this session for right/middle-click specifically, but left-click select itself was live-tested via `preview_click` on the ToolPanel and via direct `selection.select`/`addMany` calls | Low | None |
| Circular selection | Unaffected (code), not re-tested via a real drag gesture this session | Low–Medium | Manual test recommended |
| Ruler tool | Zero diff (`MeasureLayer.jsx`), not re-exercised live this session | Low | Quick manual pass recommended |
| Target tool | Zero diff (`TargetLayer.jsx`), not re-exercised live this session | Low | Quick manual pass recommended |
| Drawing tool | Zero diff (`RouteDrawLayer.jsx`/`AreaDrawLayer.jsx`), not re-exercised live this session | Low | Quick manual pass recommended |
| Route reversal | Zero diff (`RouteDetailsPanel.jsx` not touched) | Low | None |
| Right-click cancellation | Zero diff, not live-re-tested — see §10 | Medium (verification gap) | Manual test required |
| Middle-click panning | Zero diff, not live-re-tested — see §10 | Medium (verification gap) | Manual test required |
| Swarm visualization | `AircraftLayer.jsx` — only the unrelated comment rename (§2); live-verified this session (Alpha 3/Bravo 2 counts, colors, selection highlight all rendered correctly) | Low | None |
| Density labels | `clustering.js` — only the unrelated comment rename; algorithm itself untouched | Low | None |
| Camera panel | Zero diff, live-verified this session (tracked selected UAV correctly, including after selection changes) | Low | None |
| Map/camera swap | Zero diff, not explicitly re-clicked this session (only the underlying tracked-UAV logic was exercised) | Low | Quick manual pass recommended |
| Expander panel | Zero diff, not re-opened this session | Low | Quick manual pass recommended |

---

## 12. Code Quality Review

| Area | Finding | Severity | Evidence / File Paths | Recommendation |
|---|---|---|---|---|
| Domain models | Clean separation: `engine/formations.js`, `engine/alarms.js`, `engine/telemetryMath.js` are pure, no Cesium/React imports | None | Confirmed via imports at top of each file | None |
| State management | Extends the existing `fleetRef`/`useRef` pattern rather than introducing a parallel store; one new `formationsRef` follows the identical shape | None | `useSimulation.js` | None |
| Simulation architecture | Formation-follower pass is `O(members-in-active-formation)`, not `O(n²)` | None | `mockTelemetry.js` `stepFleet` | None |
| Cesium integration | New layers (`DiveProjectionLayer`, `MousePositionReadout`'s hook) follow the exact patterns established by Week 1's `AircraftLayer`/draw layers | None | §7, §10 | None |
| Event lifecycle | All new handlers clean up correctly (§10) | None | — | None |
| Derived utilities | Range/ETA/dive-point math centralized in `telemetryMath.js`, reusing `geometry.js`'s existing `haversineMeters`/`destinationPoint` rather than duplicating geospatial formulas | None | `telemetryMath.js` imports from `./geometry.js` | None |
| UI components | `FormationPanel`/`TelemetryPanel`/`SwapPanel` all follow the existing `SwarmSummary`/`CameraPanel` pattern (props in, no independent data fetching) | None | — | None |
| Constants and enums | `ALERT_TYPE`/`ALERT_SEVERITY`/`FORMATION_TYPE` centralized, not scattered string literals | None | `constants.js` | None |
| Error handling | Fuel/range calculations guard against non-finite results | None | `telemetryMath.js:15-18` | None |
| Unavailable states | DTED, empty-selection telemetry panel, empty-reference distance all render explicit "—"/"unavailable" text rather than blank or wrong values | None | Multiple files | None |
| Duplicated logic | None found — formation offset math, alarm evaluation, and telemetry formulas each live in exactly one place | None | — | None |
| Hardcoded values | Formation spacing (40 m), closing speed (80 m/s), fuel-burn spread, alarm thresholds are all named constants, not inline magic numbers — but the *values themselves* are invented, not PRD-sourced | Low (documentation debt, not code debt) | `formations.js:14`, `mockTelemetry.js:121`, `alarms.js:7-9` | Team sign-off on these values recommended |
| Dead code | None new this week | None | — | None |
| Maintainability | `window.__debug` is a deliberate, precedented (mirrors `window.__viewer`), DEV-gated debug hook — confirmed absent from the production bundle | Low (Improvement) | §4 | Owner should confirm they're comfortable with this pattern long-term |

---

## 13. Performance and Scalability Review

| Performance Area | Current Implementation | Risk at 250 UAVs | Evidence | Recommended Mitigation |
|---|---|---|---|---|
| UAV telemetry updates | Unchanged 30 Hz tick, extended in place | Not evaluated at scale | `useSimulation.js` unchanged cadence | Re-benchmark in Week 5 as originally planned |
| Formation updates | `O(members-in-active-formation)` per active formation, only runs when `formations.size > 0` | Low, by design | `mockTelemetry.js` `stepFleet` | None needed unless formation count itself scales unusually |
| React rendering frequency | New panels read the existing 5 Hz `useThrottledSnapshot` — no new re-render source introduced | Unchanged from Week 1 | `TelemetryPanel`/`FormationPanel`/`SwarmSummary` all take `fleet={snapshot}` as a prop | None |
| Cesium entity updates | `DiveProjectionLayer` adds at most 2 entities, only when exactly one UAV is selected and the toggle is on | Negligible | `DiveProjectionLayer.jsx` | None |
| Clustering/density | Untouched algorithmically (only a comment rename) | Same risk profile as Week 1 (already flagged as an O(n²) scaling concern for 250 UAVs in Week 1's own risk plan) | `clustering.js` | Not a Week 2 regression; carried-forward Week 1 risk |
| Mouse-position updates | Throttled to 100 ms via a raw timestamp check | Low — one extra lightweight handler, not tied to fleet size | `useMapMousePosition.js` | None |
| Dive projection updates | Runs inside the existing `subscribe` tick, but only computes/writes when enabled and exactly one UAV selected | Negligible | `DiveProjectionLayer.jsx` `onTick` | None |
| Distance/ETA calculations | Computed only for the single selected UAV in `TelemetryPanel`, re-derived each 5 Hz snapshot, not per-tick | Negligible | `TelemetryPanel.jsx` | None |
| Alarm/fault updates | Evaluated for every UAV every tick (`evaluateAlerts` called once per UAV per 30 Hz tick) | **Not yet evaluated at 250-UAV scale** — a genuinely new per-UAV, per-tick cost not present in the Week 1 baseline | `mockTelemetry.js` — final loop over `uavs` calling `evaluateAlerts` | Recommend a quick synthetic 250-UAV benchmark before Week 5 |
| Dropdown rendering | Reference dropdown re-derives `referenceOptions` via `useMemo` keyed on `targets` | Low | `TelemetryPanel.jsx:28` | None |
| Event listeners | Two new persistent `ScreenSpaceEventHandler` instances (mouse-position; dive-layer uses `subscribe`, not its own handler) | Low — confirmed safe to coexist with existing handlers | §7, §10 | None |
| Memory cleanup | All new handlers/entities clean up on unmount (§10) | Low | — | None |

---

## 14. Safety, Simulation, and Honesty Review

| Area | Finding | Severity | Evidence | Required Action |
|---|---|---|---|---|
| Simulated telemetry disclosure | Fuel, wind, and centre-of-gravity all explicitly labeled "(simulated)" directly in the UI, not just in docs | None | `TelemetryPanel.jsx` field labels | None |
| Simulated formation command disclosure | No claim of real command transmission anywhere; purely local mock-state mutation | None | No network/WebSocket code exists in `Code/src` | None |
| DTED / terrain honesty | Always "unavailable," never fabricated | None | §7 | None |
| Dive projection wording | On-map label reads "Dive projection (simulated — no terrain data)" | None | `DiveProjectionLayer.jsx` label text | None |
| Wind source disclosure | Labeled "(simulated)" in the panel | None | `TelemetryPanel.jsx` | None |
| Fuel/range disclosure | Labeled "(simulated)" | None | Same | None |
| Center of gravity disclosure | Labeled "(simulated)" | None | Same | None |
| No real UAV command integration | Confirmed — no autopilot/hardware/network API calls anywhere in the new code | None | Full read of all 10 new/modified `Code/src` files this review cycle | None |
| No unsafe operational claims | No targeting/strike language anywhere; "dive" is framed purely as a geometric projection | None | `telemetryMath.js`/`DiveProjectionLayer.jsx` comments and UI text | None |

---

## 15. Documentation Review

| Document | Exists? | Matches Implementation? | Missing Content | Required Action |
|---|---|---|---|---|
| Week 2 README | Yes (`Docs/week02/README.md`) | Yes | Self-discloses the centre-of-mass gap already | None |
| Requirements traceability | Yes (`requirements-traceability.md`) | Yes | Self-discloses all 3 partial/missing items found independently in this review | None |
| Architecture/data flow | Yes, as `architecture-dependencies.md` | Yes | Confirms the same zero-diff file list this review independently re-verified via `git diff` | None |
| Telemetry data model | Covered within `issue-mapping.md` §29 + `phase-a-plan.md` §4, not a standalone file | Yes | Project convention groups this rather than splitting into a dedicated file | None |
| Formation command model | Covered within `issue-mapping.md` §28 + `phase-a-plan.md` §4 | Yes | Same convention | None |
| Mouse position / DTED | Covered within `issue-mapping.md` §28 | Yes | Same convention | None |
| Dive projection | Covered within `issue-mapping.md` §28 | Yes | Same convention | None |
| Inter-swarm switching | Covered within `issue-mapping.md` §30 | Yes | Same convention | None |
| Alarm/fault model | Covered within `issue-mapping.md` §30 | Yes | Same convention | None |
| Validation plan | Yes (`acceptance-test-plan.md`) | Yes | Explicitly separates "test procedure" from "what was actually run" (`week02-signoff.md`) | None |
| Known limitations | Yes, distributed across `README.md`'s Open Questions and `requirements-traceability.md`'s gap flags | Yes | None found overstated — every gap this review independently found was already self-disclosed in the docs before this review began | None |

**Overall finding:** documentation does not overstate implementation maturity anywhere checked — every gap this independent review surfaced (centre-of-mass, reference-dropdown scope, swap colour highlighting) was **already disclosed by the project's own documentation**, which is a positive signal for documentation honesty specifically, though it does not substitute for fixing the gaps themselves.

---

## 16. Testing Summary

| Test / Check | Status | Evidence | Notes |
|---|---|---|---|
| Branch verification | Passed | `git branch --show-current` → `week02` | — |
| Working-tree status | Passed (with note) | `git status --short` → one staged, uncommitted doc file | Not a blocker, just not fully clean |
| Changed-files review | Passed | `git diff --stat origin/dev...HEAD`, full per-commit breakdown in §2 | — |
| Package script inspection | Passed | `Code/package.json` scripts block read before any script was run | No `lint` or `test` script exists in this project |
| Lint | **Not Run** | No `lint` script defined in `package.json` | Nothing to run — not a Week 2 regression, pre-existing project state |
| Tests | **Not Run** | No `test` script or test files/framework present anywhere in `Code/` | No automated test suite exists in this project at all, pre-existing |
| Build | Passed (evidence from earlier this session) | `npm run build` completed successfully, `dist/` produced, no errors | Not re-run during this specific review pass since no code changed since the last successful build; re-running would be safe (non-mutating to tracked files, `dist/` is gitignored) but was not repeated to respect the read-only scope of this task |
| App launch | Not Run (this review pass) | — | No dev server was started during this specific review turn; live-testing evidence cited throughout this report is from the implementation session earlier in this conversation |
| Console errors | Not Run (this review pass) | — | Same — evidence cited is from the earlier implementation/testing session (confirmed zero console errors, zero failed network requests at that time) |
| Manual UI review | Partial (from earlier session) | Extensive live interaction with FormationPanel, TelemetryPanel, SwapPanel, MousePositionReadout, DiveProjectionLayer, alarm badges — all via the actual rendered DOM | Conducted in an earlier turn of this same conversation, by the same agent that wrote the code — see §17 for the independence caveat |
| Real middle-mouse test | **Not Verifiable** | Synthetic right-click dispatch was attempted and found unreliable in this session's Electron-based preview browser | Per this task's own explicit instruction, this is marked Not Verifiable rather than claimed working from synthetic events |
| Week 1 regression smoke test | Partial | Code-diff-confirmed zero changes to all interaction-critical files (§2, §10, §11); a subset (Select via debug hook, SwarmSummary, CameraPanel) was live-exercised; right-click/middle-click/drag-select were not | Manual pass recommended before final approval |

---

## 17. Approval Decision

**Conditionally approved — Minor fixes required.**

Nothing found rises to Critical or blocks a merge outright — the one Critical-class issue found (formation teleport/stall) was already caught and fixed within the same session, with evidence. What remains are one missing PRD deliverable, two partial implementations, and one verification gap.

### 1. Required fixes before approval
- Implement (or explicitly, formally descope with the repo owner's sign-off) **swarm centre-of-mass display** (PRD SWM-006) — currently entirely missing, and it's a named Week 2 deliverable, not an optional one.
- Extend the telemetry panel's reference dropdown to include **Markers**, not just Targets (PRD UAV-003e).
- Add an **on-map** colour highlight for both UAVs during a swap, not just inside the dialog (PRD SWM-005/US-CMD-04).
- Run a **real manual click-through** of right-click cancellation, middle-click direct-to-point, middle-drag pan, and middle-double-click context menu — the code is unchanged (verified by diff), but "unchanged code" is not the same claim as "verified working," and this project's own prior review (Week 1) already flagged synthetic-event testing as unreliable in this environment.

### 2. Recommended improvements that are not blockers
- Get explicit team sign-off on the invented numeric constants (formation spacing 40 m, closing speed 80 m/s, fuel burn rate 6–10%/hr, alarm thresholds 15%/5%/2000 ms) — all are disclosed as placeholders in the docs already, but none are ratified.
- Benchmark the new per-tick `evaluateAlerts` call at a synthetic 250-UAV scale before Week 5, since it's additive per-UAV work with no scale evidence yet.
- Decide whether `window.__debug` stays as a permanent dev tool (it's already confirmed safely stripped from production).

### 3. Features that should be moved to later milestones
- None identified as mis-scoped into Week 2 — everything built maps to an actual Week 2 deliverable in the PRD/notes.

### 4. Suggested order for resolving findings
1. Manual right-click/middle-click regression pass (cheapest, highest-value — resolves the single biggest verification gap).
2. Swarm centre-of-mass (biggest scope gap).
3. Reference-dropdown Markers fix (small, mechanical).
4. Swap on-map colour highlight (small-to-medium UI addition).
5. Constant/threshold ratification with the team (no code change required, just a decision).

### 5. Suggested validation tests after fixes
- Re-run the full right-click cancellation matrix (per-tool, per-depth) with real mouse input, not synthetic dispatch.
- Re-verify the swap dialog's on-map highlight appears/disappears correctly with dialog open/close/cancel.
- Confirm the reference dropdown correctly computes distance/ETA to a selected Marker, not just a Target.
- Re-poll `fleetRef` live for at least 2 different formation types (not just COLUMN, which is what was tested) to confirm the convergence fix generalizes to LINE/WEDGE/ECHELON offsets, which were verified mathematically but not all individually live-polled.

---

## 18. Final Summary for Project Owner

**Biggest strength:** the formation-motion bug. It's rare for a bug this subtle (teleport under one condition, permanent stall under another, both stemming from the same root cause) to get caught, root-caused, fixed, and *re-verified with live data* rather than just "looks right now" — that's the standard the rest of this review holds everything else to, and it's the one area where that standard was fully met.

**Biggest risk:** the interaction-model verification gap. Every file in the right-click/middle-click/drag-select path is provably unchanged by `git diff`, which makes regression *unlikely*, but "unlikely by inspection" is not the same claim as "verified" — and this project has now hit the same synthetic-event testing limitation twice (Week 1 and Week 2), which means it needs an actual human at a mouse before either week can be called fully closed.

**Most urgent fix:** the manual right-click/middle-click pass — it's the cheapest item on the list and the one piece of unfinished verification that could theoretically hide a real problem, unlike the three known-and-disclosed feature gaps.

**Should the branch be merged now?** The branch is already pushed to `origin/week02` and is technically mergeable with no conflicts expected — but I'd recommend holding final sign-off until the centre-of-mass gap is resolved or explicitly waived by the owner, since it's a named PRD deliverable, not a nice-to-have.

**Is another review required after fixes?** A light one — re-check the 4 items in §17.1 specifically, not a full re-review of everything already marked Complete here.
