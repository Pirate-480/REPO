# Requirements Traceability Matrix — Week 2

Maps PRD v1.0 requirement IDs to the GitHub issue(s) that implement them, for parent issue **#27** and sub-issues **#28–#30**. PRD section references point to `Project-UAV-PRD-v1.0-EN.md` (§9.8 Swarm Management, §9.9 UAV Management/Summary Panel, §9.11 Dive Trajectory, §13 Week 2). Written after implementation (unlike the Week 1 matrix, written before any code existed) — cross-checked against the delivered code on `week02`, not just issue text.

## Legend

- ✅ Covered — requirement is implemented and matches its PRD wording
- ⚠️ Partial / Gap — implemented but narrower than the PRD wording, or has no clear owning issue
- ➖ Out of scope (correctly) — belongs to a later week, or was already satisfied by Week 1 work

## Matrix

| PRD ID(s) | Requirement Topic | Issue | Status |
|---|---|---|---|
| SWM-003, OQ-04 | Formation options for the selected swarm; command issuance | #28 | ✅ `engine/formations.js` registry (LINE/COLUMN/WEDGE/ECHELON_LEFT/ECHELON_RIGHT) + `FormationPanel.jsx`. OQ-04 ("what formation types?") resolved as a team-level default — PRD/notes never name specific types. |
| UI-004, UI-005 (§5 of Expanded Requirements) | Pointer lat/lon/DTED display, lower-right corner | #28 | ✅ `MousePositionReadout.jsx` + `hooks/useMapMousePosition.js`. DTED is always shown as `unavailable` — this project has no real terrain provider (flat `EllipsoidTerrainProvider`), so a fabricated elevation value would misrepresent simulated data as real. |
| UI-006, DIVE-002/003/004, OQ-07 | Optional real-time dive trajectory preview; 25° default angle; toggle default off | #28 | ✅ `DiveProjectionLayer.jsx` + `engine/telemetryMath.js` (`DIVE_ANGLE_DEG = 25`). Default state is disabled (`diveEnabled` starts `false`), matching DIVE-004. OQ-07 ("selected UAV only, or all?") resolved as selected-UAV-only, consistent with DIVE-003's own wording ("the selected UAV's instantaneous speed and altitude"). |
| DIVE-001, DIVE-005 | Immediate Dive **command** pop-up naming the recipient; post-command trajectory | *out of scope — Week 4* | ➖ Correctly excluded. Week 2's dive projection is a standing preview tied to selection, not a fired "Immediate Dive" mission command — that command type doesn't exist until §13 Week 4 (PRD Mission Commands, §9.10). |
| UAV-001–UAV-005, UAV-003a–g | Full UAV summary/telemetry panel, all 7 info groups, same data model regardless of selection source, 5 Hz refresh | #29 | ✅ `TelemetryPanel.jsx`, reading the existing `useThrottledSnapshot` (already 200 ms per Week 1 — UAV-004 was satisfied by architecture already in place). |
| UAV-003e | Reference-distance dropdown: "**any marker or target**" | #29 | ⚠️ Partial — the dropdown lists Home + saved Targets, but not Markers. `TelemetryPanel.jsx`'s `referenceOptions` only maps `targets`. |
| SWM-007, OQ-08 | "Centre UAV" single-action re-centring | #29 | ✅ `viewer.camera.flyTo` from a ref bridge in `MapLayers.jsx`. OQ-08 ("flyTo animate vs. instant?") resolved as animated (`duration: 1.2`s), not instant. |
| SWM-006, US-CMD-03 | Swarm **centre of mass** displayed on the map | *none* | ⚠️ **Gap.** No component computes or renders a centre-of-mass indicator per swarm. Not present in the Phase A traceability matrix either — this requirement was missed during Week 2 planning, not deliberately descoped. See [`issue-mapping.md`](issue-mapping.md) §28/§29 and the open question in [`README.md`](README.md). |
| SWM-005, US-CMD-04 | Inter-swarm swap: dropdown selection; **both UAVs highlighted in distinct colours** before swap; confirmation dialog; execute on confirm | #30 | ⚠️ Partial — dropdowns, a small colour swatch per dropdown row, a confirmation checkbox, and execution are all implemented in `SwapPanel.jsx`. The PRD's "highlighted in distinct colours" reads as an **on-map** highlight (consistent with US-CMD-04's framing "before an inter-swarm swap executes"); this implementation only shows colour inside the dialog, not on the map itself. |
| UAV-003f | Alarm/fault warnings, concise and clear | #30 | ✅ `engine/alarms.js` (deterministic fuel/staleness evaluator) + `TelemetryPanel.jsx` alert list + `SwarmSummary.jsx` per-swarm badge. |
| SEL-002, SEL-007, SWM-004, US-OPR-06 (map↔swarm-panel highlight sync) | Selected UAV highlighted consistently regardless of selection source | *pre-existing, Week 1* | ➖ Already satisfied by `AircraftLayer.jsx`'s selection-driven color/size (Week 1) — no new Week 2 work needed. Confirmed unaffected by this week's changes (formation/swap mutate `swarmId`/position, not selection). |
| US-OPR-02, US-OPR-03, INT-004, §9.2 mouse table (Go to Point / Define Target / Define Marker / **Define Area** / Cancel) | Middle-click direct-to-point; middle-double-click context menu | *pre-existing, Week 1* | ⚠️ Partial gap, **inherited from Week 1, not touched this week**: the §9.2 mouse-interaction table lists a "Define Area" option in the middle-double-click menu; `ContextActionMenu.jsx` only offers Go to Point / Define Target / Define Marker / Cancel. The Week 1 user story (US-OPR-03) itself only lists three actions + Cancel, so this is a PRD-internal inconsistency (table vs. user story) rather than a clear Week 1 miss — flagged here since Week 2 is the first pass to re-examine this file's scope. |
| SW-001 / SWM-001 (§7 of Expanded Requirements) | Five-UAV sample swarm, swarm structure | *pre-existing, Week 1* | ➖ Already satisfied. |

## Summary

- **9 of 13** Week 2 PRD requirement groups are fully covered.
- **3 groups are partial gaps**: SWM-006 (centre of mass — not built at all), UAV-003e (reference dropdown missing markers), SWM-005/US-CMD-04 (swap colour highlight is dialog-only, not on-map).
- **1 group is a pre-existing, Week-1-inherited gap** (Define Area in the middle-double-click menu), surfaced during this week's review, not newly introduced.
- Everything else in this week's actual scope (#28's formation/mouse/dive trio, #29's telemetry panel/Center UAV, #30's swap/alarms) is implemented and live-verified — see [`Docs/week02/week02-signoff.md`](week02-signoff.md) for the verification record.
