# Week 1 PRD Compliance Audit

**Scope:** Every requirement Section 13 ("Six-Week Delivery Plan") assigns to Week 1 (deliverables 1.1–1.11), verified directly against the current codebase — not against prior claims or memory. Each finding below cites the exact file/line evidence it's based on.

**Method:** Read every relevant source file end-to-end (`App.jsx` and everything it wires together); cross-checked each Week 1 deliverable's own description against the code, then checked the fuller Section 8/9 requirement IDs that deliverable implies. Where a requirement ID exists but the PRD's own Section 13 schedules it for a later week, that is called out explicitly and NOT counted as a Week 1 defect.

**Verdict: Week 1 is substantially complete, with four concrete gaps worth fixing before calling it done** (Marker object type entirely missing; Target/Area geometry not editable after creation; Ruler measurements incorrectly persist across sessions; no README). Details below.

---

## 1. Fully compliant (verified against code, evidence cited)

| Deliverable / Req ID | Evidence |
|---|---|
| 1.1 Main 2.5D operations screen (SYS-001, SYS-005, SYS-009, UI-001) | `MapView.jsx` — Cesium `Viewer` on a flat `EllipsoidTerrainProvider`, fixed -45° pitch, no install step (Vite SPA). Map fills the workspace (`app.css` `.map-container--main { inset: 0 }`). |
| 1.2 Collapsible tool panel, 5 buttons (UI-002, INT-005, USE-001) | `ToolPanel.jsx` — Select/Ruler/Target/Draw + Expander, collapse toggle, active-tool CSS highlight. |
| 1.3 Select tool (SEL-001–006) | `useCircularSelect.js` — plain click (opens target/route/area panel or selects a UAV) and true circular drag-select (≥25m radius sweeps `fleetRef` via `haversineMeters`); `AircraftLayer.jsx` gives selected UAVs a distinct color/size (SEL-002/004). Middle-drag pan is on a separate button in `useGlobalCancelAndPan.js`, so it can't conflict with drag-select (SEL-006). |
| 1.4 Ruler tool — 3 modes (RUL-001–005) | `MeasureLayer.jsx` — LINEAR (m), CIRCLE (m²), AREA/polygon (m²); labels shown on the map (RUL-004); right-click delete via `ENTITY_PREFIX.MEASUREMENT` in `useGlobalCancelAndPan.js` (RUL-005). Live-verified this session: a real linear measurement was placed and produced a correct `"62.44 km"`-style label. |
| 1.5 Target tool (TGT-001–006, TGT-008 n/a until Week 3/4) | `TargetLayer.jsx` + `TargetDetailsPanel.jsx` — click creates + opens panel; 3 priority levels with distinct colors; name/color/priority/location/altitude shown; Save/Delete; right-click reopens for editing. Live-verified this session (create → edit name/priority/altitude → save → confirmed in storage). |
| 1.6 Draw tool — polyline (DRW-001–008) | `RouteDrawLayer.jsx` + `RouteDetailsPanel.jsx` — click vertices, double-click finish; name **and every vertex's lat/lon/alt are individually editable**; single-action Reverse Route; total length shown; Save/Delete. This is the most complete of the three Draw sub-tools. |
| 1.6 Draw tool — polygon (DRW-009–013, DRW-017 partial) | `AreaDrawLayer.jsx` + `AreaDetailsPanel.jsx` — click vertices, double-click finish; name/color/icon/hatch editable; m² auto-recalculated at creation. Geometry itself is not re-editable after creation — see gap #2 below. |
| 1.7 Expander/Timeline scaffold (TML-001, TML-003, TML-009) | `ExpanderPanel.jsx` — open/close without side effects elsewhere; accordion-by-swarm expands to per-UAV rows by tail number; fixed-size corner panel (320px), map stays visible (`app.css`). Its own comment correctly states TML-002/004–008 are Week 4 scope — not a gap. |
| 1.8 Sample swarm (SWM-001) | `mockTelemetry.js` — 5 UAVs total, split 3/2 across two named, colored swarms (Alpha/Bravo) rather than one swarm of 5. This reading of "sample five-UAV swarm" actually satisfies AC-02 (two distinguishable swarms) in the same stroke — a reasonable, beneficial interpretation, not a shortfall. |
| 1.9 UAV clustering (UI-005) | `clustering.js` (screen-space grouping) + `AircraftLayer.jsx`'s `applyClustering` — verified in earlier sessions this project; aggregate label reads `"N UAVs"` exactly as required, diffed by membership so a stable cluster doesn't flicker. |
| 1.10 Camera panel (CAM-001–004) | `CameraPanel.jsx` — feed area, enlarge toggle, map/camera swap; `App.jsx` renders `ToolPanel`/`SwarmSummary` unconditionally regardless of swap state, satisfying CAM-004. |
| 1.11 Right-click cancellation (SYS-006, INT-002, INT-007) | `useGlobalCancelAndPan.js` — cancel-in-progress-first, then object-hit-test, then Select-fallback, applied identically to Ruler/Target/Route/Area via the shared `onCancel`/`activeToolCancelRef` contract. Live cross-tool-priority test this session (in-progress route + underlying target under cursor) produced the exact required result: tool reverted to Select, target left untouched, no partial route saved. |
| Architecture foundation (§11.3/§11.4, PERF-006, TEL-001–003) | `useSimulation.js` (33ms/30Hz tick, React-external `fleetRef`, no `setState` in the hot path) and `useThrottledSnapshot.js` (200ms/5Hz bridge to React state) — the decoupled two-cadence architecture the PRD specifies for Week 3's real telemetry is already in place and correctly separated, ready for the mock generator to be swapped for a WebSocket parser without touching anything downstream. |

---

## 2. Gaps found (evidence-based, not yet fixed)

### Gap 1 — "Marker" object type does not exist at all
- **Requirements affected:** SAVE-003 (Must-Have), US-OPR-03 (Must-Have), Glossary "Marker".
- **Evidence:** `engine/constants.js`'s `DRAWING_TYPE` has only `TARGET`/`ROUTE`/`AREA`/`MEASUREMENT` — no `MARKER`. There is no `MarkerLayer.jsx` in `Code/src/components/`. `ContextActionMenu.jsx`'s own top comment admits it: *"Middle-double-click positional action menu (PRD §9.2 / US-OPR-03): Go to Point, Define Target, Cancel"* — three of the four required options; "Define Marker" is missing, and `App.jsx` never passes an `onDefineMarker` handler.
- **Note:** Section 13's own Week 1–6 tables never explicitly schedule "Marker" in any week's deliverable list, despite it being Must-Have elsewhere — so this may be an oversight in the delivery plan itself, not purely an implementation miss. Worth a decision either way, but it should be a decision, not a silent gap.

### Gap 2 — Target and Area geometry isn't editable after creation
- **Requirements affected:** TGT-007 (Must-Have: "target's map location shall be editable"), DRW-017 (Must-Have: "Colour, size and position of any drawing object shall be adjustable... without redrawing").
- **Evidence:** `TargetDetailsPanel.jsx` shows location as a read-only `<div className="form-value">` — no input, no drag-to-move. `AreaDetailsPanel.jsx` shows `Size` as a read-only value with no way to change radius/vertices; only name/color/icon/hatch are editable.
- **Contrast:** `RouteDetailsPanel.jsx` gets this right — every vertex's lat/lon/alt is a live-editable `<input>`. The same pattern isn't applied to Target or Area.

### Gap 3 — Ruler measurements incorrectly persist across sessions
- **Requirement affected:** RUL-007 (Should-Have: *"non-persistent; cleared on session end"*).
- **Evidence:** `MeasureLayer.jsx` calls `store.add(DRAWING_TYPE.MEASUREMENT, ...)` — the same `drawingStore` that unconditionally `localStorage`-persists every drawing type on every `add()`. This is directly confirmed by this session's own testing: a measurement placed during verification was still present in `localStorage` after a full page reload and had to be manually cleared. This is the opposite of what RUL-007 specifies.

### Gap 4 — No README
- **Requirement affected:** MNT-005 (Must-Have: README covering install/dev-server/build/WebSocket config).
- **Evidence:** No `README.md` anywhere in the repo (checked root and `Code/`). `package.json`'s scripts (`dev`/`build`/`preview`) are fine but undocumented for a new developer.

### Minor/soft findings (lower confidence or lower severity)
- **RUL-006** (Should-Have, live label during placement): implemented for CIRCLE mode only (`MeasureLayer.jsx`'s draft `label.text` updates live); LINEAR/AREA drafts show the live shape preview but no live distance/area number until the measurement is finished.
- **SAVE-005** (explicit success feedback): failure is handled correctly and explicitly (`saveError` state + `.form-error` message in all three details panels, confirmed real via a prior forced-failure test). Success is only implicit — the panel silently closes — not an explicit "Saved" confirmation.
- **R-03 mitigation not applied:** the PRD's own risk register calls for Cesium to be loaded via Vite dynamic import/code-splitting to protect initial load time; `MapView.jsx` and others `import * as Cesium from "cesium"` statically. Not measured against the actual <10s target either way — flagged as an unapplied mitigation, not a confirmed timing failure.
- **`AircraftLayer.jsx` accepts an unused `swarmMeta` prop** — `MapLayers.jsx` never passes it. Dead code, not a compliance issue.

---

## 3. Correctly out of scope for Week 1 (not defects — confirmed against Section 13's own plan)

These looked like gaps in isolation but are explicitly scheduled for later weeks in the PRD itself:

- Full UAV summary panel, all 7 info groups (UAV-001–005) — Week 2 item 2.4. No such panel exists yet, which is correct; Select still applies a visible highlight to a clicked UAV (`AircraftLayer.jsx`), satisfying Week 1's own narrower "selected-state highlight" bar.
- Selected-UAV-highlighted-in-swarm-panel (SEL-007, SWM-004) — Week 2 item 2.5. `SwarmSummary.jsx` intentionally only shows aggregate per-swarm rows in Week 1.
- Formation commands, UAV swap, centre-of-mass, "Centre UAV" (SWM-003/005–007) — Week 2 items 2.1/2.6–2.8.
- Pointer lat/lon/DTED display (UI-004) — Week 2 item 2.2.
- WebSocket integration, connection-status badge, disconnect handling (SYS-007/008, TEL-006/007, COM-001–006) — Week 3.
- Full 10-command mission set, timeline drag-and-drop, dive trajectory/pop-up (MSN-*, DIVE-*, TML-005–007) — Weeks 3–4.
- Circle mission command referencing a drawn circle (DRW-016) — Week 3 item 3.7; drawing a circle itself (DRW-014/015) is correctly done in Week 1.
- 250-UAV load test, bulk-cancel resilience (SYS-003, PERF-001–004, MSN-009) — Week 5.

---

## 4. Suggested next action

The four numbered gaps are all small, well-scoped fixes (a Marker data type + one context-menu entry; a location input in Target's panel and a way to resize/reposition an Area; excluding `measurement` from `drawingStore`'s persistence; one README file) — recommend treating them as a short follow-up pass rather than blocking, since none of them touch architecture and all are cleanly isolated to the files named above.

Nothing in this document has been acted on — it's the audit only. No code was changed to produce this report.
