# Issue Mapping — Week 2 (#27–#30)

Per-issue breakdown: stated scope, PRD cross-reference, and identified gaps, written after implementation. See [`requirements-traceability.md`](requirements-traceability.md) for the full ID-level matrix.

---

## #27 — Week 2: UAV Summary, Swarm Operations and Telemetry Layer (parent)

**Stated scope:** Complete the UAV data-presentation layer and all swarm-management features started in Week 1 — formation commands, pointer coordinate readout, dive trajectory preview, full UAV summary panel, selected-UAV highlighting, inter-swarm swap, Centre UAV, centre-of-mass display, middle-click/double-click workflows.

**PRD cross-reference:** §9.8 Swarm Management, §9.9 UAV Management and Summary Panel, §9.11 Dive Trajectory, §13 Week 2 (items 2.1–2.10).

**Gaps:**
- Item 2.8 (centre-of-mass display, SWM-006) is listed as a Week 2 deliverable in the PRD's own six-week plan but has no owning sub-issue and was not built — see [`requirements-traceability.md`](requirements-traceability.md).
- Item 2.5 (selected UAV highlighting) and item 2.9 (middle-click/double-click) were already fully satisfied by Week 1 work (`AircraftLayer.jsx`, `useGlobalCancelAndPan.js`) — correctly not rebuilt.

---

## #28 — Formation Commands and Mouse Position

**Stated scope:** Formation catalogue and single-swarm eligibility for the selected swarm; deterministic leader assignment; mouse lat/lon/DTED readout in the lower-right corner; toggleable dive-trajectory projection for the selected UAV.

**PRD cross-reference:** SWM-003, OQ-04, UI-004, UI-006, DIVE-002–DIVE-004, OQ-07.

**Implementation:**
- `engine/formations.js` — registry of 5 formation types, along/across-track offset math, deterministic leader rule (`resolveLeader`), single-swarm eligibility resolver (`resolveEligibleSwarm`).
- `engine/mockTelemetry.js`'s `stepFleet` — formation-aware follower positioning, bounded-speed convergence (see the bug writeup in [`risk-and-performance-plan.md`](risk-and-performance-plan.md)).
- `hooks/useMapMousePosition.js` + `components/MousePositionReadout.jsx` — live ground-position readout, DTED always `unavailable`.
- `components/DiveProjectionLayer.jsx` + `engine/telemetryMath.js` — 25° projection, isolated Cesium entity set.

**Clarifications needed:**
- No formation type names or spacing values exist anywhere in the PRD/notes. `formations.js` uses the fallback catalogue (LINE/COLUMN/WEDGE/ECHELON_LEFT/ECHELON_RIGHT) and a 40 m default spacing — both invented, not sourced, and worth a team sign-off (mirrors Week 1's OQ-03 precedent of documenting an unratified engineering decision).
- Formation "closing speed" (80 m/s, the rate followers use to catch up to their slot) is similarly invented — chosen only to exceed typical swarm cruise speed (26–32 m/s) so followers can keep pace once assembled.

---

## #29 — UAV Summary and Telemetry Panel

**Stated scope:** Full UAV summary panel with all seven PRD information groups (identity, live telemetry, fuel/range, mission status, reference-point distance, warnings, environmental data); Centre UAV action.

**PRD cross-reference:** UAV-001–UAV-005, UAV-003a–g, SWM-007, OQ-08.

**Implementation:** `components/TelemetryPanel.jsx`, reading the Week 1 `useThrottledSnapshot` (already 5 Hz, UAV-004 required no new work); `engine/telemetryMath.js` for range/ETA formulas; Centre UAV via a ref bridge into `MapLayers.jsx` calling `viewer.camera.flyTo`.

**Clarifications needed:**
- UAV-003e ("dropdown to select any marker **or target**") is only half-built — the reference dropdown in `TelemetryPanel.jsx` lists Home + Targets but not Markers. Small, mechanical fix (markers are already available via the same `drawings` store Targets come from) — flagged rather than silently left off the traceability matrix.
- Fuel burn rate, wind model, and centre-of-gravity values are all invented simulated inputs (no source data exists for any of them) — see `Docs/week02/phase-a-plan.md` §4 for the specific assumptions and why each was necessary just to make the fields non-empty.

---

## #30 — Inter-Swarm UAV Switching and Alarm/Fault Display

**Stated scope:** Swap two UAVs between swarms via dropdown selection, with distinct-colour highlighting and a confirmation dialog before executing; a structured, deterministic alarm/fault model with concise display.

**PRD cross-reference:** SWM-005, US-CMD-04, UAV-003f.

**Implementation:** `components/SwapPanel.jsx` (two dropdowns, confirmation checkbox, validation matrix, atomic `swarmId` exchange with formation-membership cleanup); `engine/alarms.js` (deterministic fuel/staleness evaluator) surfaced in `TelemetryPanel.jsx` and as a count badge in `SwarmSummary.jsx`.

**Clarifications needed:**
- SWM-005/US-CMD-04's "both UAVs shown in different colours" reads as an on-map highlight in the PRD's own persona framing (Mission Commander "wants both UAVs highlighted... before an inter-swarm swap executes so I prevent accidental reassignments" — i.e., visible on the map, not just inside a dialog). The current implementation shows colour only as a small swatch next to each dropdown inside `SwapPanel.jsx`. Recommend a follow-up to also flash/outline the two UAV entities on the map while the dialog is open.
- No capacity or formation-membership constraint blocks a swap in Week 2 — none is defined anywhere in the source material. A swap always succeeds once both UAVs exist, differ, are in different swarms, and the checkbox is confirmed. If either affected swarm has an active formation, it is cleared (not silently left stale) rather than the swap being blocked.
- Alarm/fault thresholds (15%/5% fuel, 2-second staleness) are invented, not sourced — same caveat as Week 1's OQ-03 precedent: a de facto engineering decision, not a ratified team one.
