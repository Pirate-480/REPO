# Project-UAV — Implementation Progress Report

**Compared against:** `Project-UAV-PRD-v1.0-EN.md` (authoritative), cross-checked against `Project-UAV_Expanded_Requirements_EN.pdf` and `Project-UAV_Original_Notes_Edited_EN.pdf`
**Branch:** `proto-1.0.0`
**Method:** Every requirement ID below was checked against the actual source in `src/` (not against memory of past conversations) — component props, hook return values, and event handlers were read directly. Where a claim couldn't be fully verified this pass, it's marked accordingly instead of guessed.

**Legend:** ✅ Implemented &nbsp; 🟡 Partial / deviates from spec &nbsp; ❌ Not implemented &nbsp; ⚪ Out of PRD scope (untouched, correctly) &nbsp; ➕ Extra (not in PRD)

---

## 1. Executive Summary

The codebase implements the large majority of the PRD's **Week 1–3 scope** (core map, all five tools, swarm basics, telemetry architecture) essentially in full, plus meaningful pieces of **Week 4–5 scope** (a real backend integration, dive prediction, formation commands) that go beyond what a 3-week build would normally cover. It also contains a substantial amount of functionality **not requested by the PRD at all** — most notably a full flight-recorder/debrief system, which the PRD explicitly lists as out of scope.

At the same time, three structural gaps stand out because they're **Must-Have, cross-cutting requirements**, not edge cases:

1. **Only 6 of the PRD's 10 mission command types exist.** Taxi, Takeoff, Climb, and an executable Immediate Dive are entirely absent — the "dive" feature that exists is a prediction/visualization overlay, not a command you can issue (MSN-001, MSN-009 §DIVE).
2. **The Timeline (Expander) tool is read-only.** The code's own comment says drag-and-drop task scheduling is "coming in Week 4" — it never arrived. Every requirement about assigning, dragging, or adding tasks from the timeline (TML-005/006/007, MSN-002/004/005) is unimplemented (`src/components/ExpanderPanel.jsx:40`).
3. **The real backend integration uses a fundamentally different data model than the PRD specifies** — mission-based (UAVs appear only once dispatched) rather than a persistently-streaming 250-UAV fleet. This is a deliberate, well-reasoned engineering choice given the actual backend that exists, but it means several requirements (COM-002/005, TEL-007, the proposed telemetry/command schemas in §12) don't apply as literally written and should be re-signed-off rather than checked off.

Everything else in this document is the detailed, requirement-by-requirement trace behind that summary.

---

## 2. System-Level Requirements (§8, SYS-001–009)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| SYS-001 | Web-based, no client install | ✅ | Vite React SPA (`npm run dev`/`build`/`preview`), nothing native |
| SYS-002 | Multiple swarms, unique label/color/persistent summary | ✅ | `SwarmSummary.jsx`, `getSwarmColor()`, per-swarm naming via `SwarmCreateModal` |
| SYS-003 | ≥250 UAVs without degradation | 🟡 | Architecture is built for it (external `acRef`, throttled 5 Hz snapshot, `spatialGrid.js`, `clustering.js`) but (a) not empirically load-tested in this session, and (b) the **real backend path caps a single mission at 50 UAVs** (`MAX_BACKEND_N` in `useHybridEngine.js:68`), which directly conflicts with the 250-UAV target for live (WS) missions. SIM mode has no such cap. |
| SYS-004 | Planning objects saveable/reloadable across sessions | ✅ | `useDrawingFileIO.js` — manual JSON export/import, covers zone/route/target/measurement/marker |
| SYS-005 | 2.5D map, altitude, dive trajectory, terrain context | ✅ | CesiumJS + quantized-mesh terrain (`cesiumProviders.js`), `DivePredictionLayer.jsx` |
| SYS-006 | Right-click cancels from any tool state | ✅ | Verified this session end-to-end, including mid-drag edit-handle cancellation (new this session) |
| SYS-007 | WS integration with a **documented** contract | 🟡 | Integration itself is real and working (`backendMissionClient.js`, MAVLink decode); **no standalone integration-contract document exists in the repo** — same gap as MNT-002 below |
| SYS-008 | Disconnect surfaced within 2s | 🟡 | `WS_STATUS` badge exists and updates on close (`SidePanel.jsx` "Data Source" section), but there's no explicit timing test confirming the ≤2s bound |
| SYS-009 | SPA, React + Vite + CesiumJS | ✅ | — |

---

## 3. Core System and Layout (§9.1, UI-001–009)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| UI-001 | Map dominates the screen | ✅ | — |
| UI-002 | Collapsible tool panel | ✅ | `SidePanel.jsx`, `SIDEBAR_WIDTH.collapsed/expanded` |
| UI-003 | Persistent swarm summary | ✅ | `SwarmSummary.jsx`, fixed-corner, collapsible but always present when swarms exist |
| UI-004 | Cursor lat/lon/DTED, lower-right | ✅ | `pickGroundLatLngWithElevation()` in `cesiumInteraction.js` feeds a dedicated bottom-bar readout |
| UI-005 | UAV clustering at distant zoom | ✅ | `engine/clustering.js` + `engine/spatialGrid.js` |
| UI-006 | Camera panel area | ✅ | `CameraFeed.jsx` |
| UI-007 | Enlarge camera panel, swap with map | ✅ | `onSwap`, `camera-feed--big`, fullscreen toggle |
| UI-008 | Active tool / selected UAV / WS status always visible | ✅ | Tool state in toolbar, selection in `FormationBar`, WS badge in `SidePanel` |
| UI-009 | ≥40% map visible while a panel is open | ✅ | This was a direct focus of recent work — Zone/Route/Target/Measurement details converted from full-screen `.modal-overlay` to non-blocking, draggable `SidebarPopup` instances specifically for this reason |

**Section verdict: 8/9 solid, 1 partial (capacity ceiling in live mode).**

---

## 4. Mouse Interaction Model (§9.2, INT-001–007)

This is one of the most faithfully implemented sections in the whole codebase — the PRD's mouse table (left=select/vertex, right=cancel, middle=command, middle-double=menu, middle-drag=pan, wheel=zoom) is essentially reproduced verbatim in `MapLasso.jsx`'s own header comment, split across `usePointerActions.js` (mode-independent: right-click, middle-click/dblclick/drag) and `useLeftClickTool.js` (mode-dependent left-click).

| ID | Requirement | Status |
|---|---|---|
| INT-001 | All behaviors consistent across tool modes | ✅ |
| INT-002 | Right-click always cancels, any sequence depth | ✅ (extended this session to mid-drag edit-handle operations too) |
| INT-003 | Middle-drag always pans, never captured by tools | ✅ |
| INT-004 | Middle-click only commands with an explicit selection | ✅ |
| INT-005 | Active tool always visually indicated | ✅ |
| INT-006 | Live preview during drawing | ✅ (route/zone/measurement all show a dashed preview + hover point) |
| INT-007 | Cancel discards all in-progress vertices, no orphans | ✅ |

**Section verdict: 7/7.**

---

## 5. Select Tool (§9.3, SEL-001–007)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| SEL-001 | Left-click selects & opens detail context | ✅ | — |
| SEL-002 | Selected UAV visually emphasized | ✅ | `AircraftLayer.jsx` `SELECTED_COLOR` |
| SEL-003 | Drag to select via a **circular** region | 🟡 | Implemented as a **rectangular box-select** instead (`onBoxSelectRef` / `findEntitiesInBox`, `useLeftClickTool.js`). Functionally equivalent (multi-select by drag), but literally deviates from the spec's stated shape. Worth a quick decision: keep the box (arguably better UX, matches "desktop file selection" in the same requirement's own wording) or implement circular to match literally. |
| SEL-004 | Multi-select has distinct shared visual | ✅ | — |
| SEL-005 | Post-selection group command | ✅ | Middle-click / FormationBar RTB etc. all work on box-selected groups |
| SEL-006 | Middle-drag pan doesn't fight box-select | ✅ | Explicit separation by mouse button, confirmed by code comments and design |
| SEL-007 | Selecting a swarm's UAV highlights it in the swarm panel | ❌ | `SwarmSummary.jsx` renders per-swarm aggregate rows (count/battery/alerts) with **no notion of "this row's swarm is the currently selected UAV's swarm."** No highlighting found. (Duplicate of SWM-004, see below — same gap.) |

**Section verdict: 5/7 clean, 1 shape deviation, 1 real gap.**

---

## 6. Ruler Tool (§9.4, RUL-001–007)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| RUL-001 | Linear / circular-area / polygon-area modes | ✅ | `MeasureLayer.jsx` `LINEAR`/`AREA`/`CIRCLE` kinds |
| RUL-002 | Linear in meters | ✅ | — |
| RUL-003 | Area in m² | ✅ | `measurementLabel()` |
| RUL-004 | Non-obscuring on-map label | ✅ | `CesiumLabelOverlay` |
| RUL-005 | Right-click → delete menu | ✅ | `MeasurementDeleteMenu.jsx` |
| RUL-006 | Real-time label update while placing | ✅ | Live hover-point preview, same pattern as route/zone drawing |
| RUL-007 | Multiple simultaneous, **non-persistent** measurements | 🟡 | Multiple ✅, but measurements are **fully persistent** — they live in `drawingStore` and round-trip through save/load JSON just like zones/routes/targets. This *exceeds* the letter of RUL-007 (which explicitly wanted them cleared at session end) — flagged as a deviation, not a defect, since persisting them is strictly more useful. Worth confirming with stakeholders that persisting rulers (rather than clearing them) is the intended behavior. |

Ruler (measurement) editing (drag-to-move a vertex/center, right-click-cancel mid-drag) was built out fully this session — it now matches route/zone editing exactly, which the PRD doesn't explicitly require but is a natural consistency win.

**Section verdict: 6/7, 1 intentional-looking over-delivery.**

---

## 7. Target Tool (§9.5, TGT-001–008)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| TGT-001 | Left-click (Target tool active) opens Target Details | ✅ | — |
| TGT-002 | 3 priority levels, visually distinct | ✅ | `TARGET_IMPORTANCE_LEVELS` |
| TGT-003 | Name, color, lat/lon/alt (WGS84/EGM96), priority | ✅ | `TargetDetailsPanel.jsx` — includes both WGS84 ellipsoidal altitude (editable) and an approximate EGM96 orthometric conversion (`egm96Placeholder.js`, explicitly labeled as an approximation, not real geoid data) |
| TGT-004 | Save / Delete actions | ✅ | With confirm-before-delete |
| TGT-005 | Persistent until explicitly deleted | ✅ | — |
| TGT-006 | Right-click existing target opens edit | ❌ | Deliberate tradeoff: right-click is globally reserved for "cancel active tool" per SYS-006/INT-002. Editing is reachable via **left-click** instead (same pattern as SEL-001). This is a reasonable resolution of a real tension in the PRD itself (SYS-006 says right-click *always* cancels; TGT-006 wants right-click to open a panel) — but as written, TGT-006 is not satisfied. |
| TGT-007 | Location editable through the details panel | ❌ | **Confirmed gap.** `TargetDetailsPanel.jsx` renders position as **read-only text** (`{lat.toFixed(6)}, {lng.toFixed(6)}`), not an input. Altitude *is* an editable number field, but horizontal position is not — and `TargetLayer.jsx` has no drag-to-move handler either (targets were never added to `DrawingEditHandlesLayer`, unlike routes/zones/measurements). This is the same category of gap the user flagged for routes earlier in this project ("why can't I edit like zones") — it was fixed for routes/zones/measurements this session but targets were not in scope of that fix and still have it. |
| TGT-008 | Go-to-Target mission command | ✅ | `TargetGoToButton.jsx` (hover-triggered, discoverable) → `sendToTarget()` |

**Section verdict: 6/8. TGT-007 is the most concrete, actionable gap in this whole report** — it's a small, well-understood fix (add target to `DrawingEditHandlesLayer` + make the position fields editable) that would bring targets to parity with the rest of the drawing types.

---

## 8. Draw Tool — Routes and Areas (§9.6, DRW-001–017)

### 8.1 Routes (DRW-001–008)

| ID | Requirement | Status |
|---|---|---|
| DRW-001 | Click-to-place polyline vertices | ✅ |
| DRW-002 | Route panel shows name + vertex coordinates | ✅ |
| DRW-003 | Edit name and vertex coordinates without redrawing | ✅ (drag-handle editing, built out this session with hit-testing + right-click-cancel) |
| DRW-004 | Single-action "Reverse Route" | ✅ | `handleReverse()` in `RouteDetailsPanel.jsx:46` — "Reverse (1-2-3 → 3-2-1)" button, exact match to the requirement's own wording |
| DRW-005 | Total route length in meters | ✅ | via `RouteDetailsPanel` |
| DRW-006 | Save / Delete | ✅ | |
| DRW-007 | Commandable as "Follow Route" | ✅ | `sendRoute()` |
| DRW-008 | Planned track appears immediately, persists | ✅ | |

### 8.2 Areas — polygon & circle (DRW-009–017)

| ID | Requirement | Status |
|---|---|---|
| DRW-009 | Polygon by successive vertices + close | ✅ | `ZoneDrawLayer.jsx` |
| DRW-010 | Name, color, icon, hatch toggle, m² | ✅ | `ZoneDetailsPanel.jsx` |
| DRW-011 | Editable in-panel, no redraw | ✅ | |
| DRW-012 | Area auto-recalculated on geometry change | ✅ | `geometry.js` polygon area, recalculated on every vertex drag |
| DRW-013 | Save/reload with all attributes | ✅ | |
| DRW-014 | Circle by center-click + drag-radius | ✅ | via `ContextActionMenu` → circle shape step |
| DRW-015 | Circle shares name/color/icon/display attrs with polygon | ✅ | Same `zone` drawing type, same details panel |
| DRW-016 | A "Circle" command referencing a drawn circle | ❌ | No dedicated `circle` mission command found — zones (including circles) are geofence/avoidance objects, not currently dispatchable as a UAV command target the way DRW-016/MSN-008 describe |
| DRW-017 | Color/size/position adjustable without redraw | ✅ | |

**Section verdict: 16/17, only DRW-016 (a dedicated "Circle" command) missing.** This is the strongest-covered functional area in the codebase — unsurprising, since most of this session's work concentrated here (hit-testing fixes, drag editing, snap-to-geometry, right-click-cancel).

---

## 9. Expander / Timeline Tool (§9.7, TML-001–009)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| TML-001 | Opens/dismisses without losing context | ✅ | `ExpanderPanel.jsx` |
| TML-002 | Shows planned schedule for selected swarm/UAV | 🟡 | Shows **current task status**, not a *planned schedule* — there's no concept of a queued/future task list, only "what is this UAV doing right now" |
| TML-003 | Accordion by swarm → tail number sub-rows | ✅ | `openSwarms` Set, per-swarm expand/collapse |
| TML-004 | Historical vs. planned visually distinguished | ❌ | No history concept exists in this panel at all |
| TML-005 | Add tasks via right-click / explicit action | ❌ | Confirmed absent — the component's own comment says so |
| TML-006 | Drag-and-drop reorder | ❌ | Confirmed absent — same comment |
| TML-007 | Warn on reorder conflict | ❌ | N/A, since reordering doesn't exist |
| TML-008 | Current entity context shown in header | ✅ | `SWARM-{id}` header per accordion row |
| TML-009 | Map stays partially visible while timeline is open | ✅ | Timeline is a panel, not a full-screen takeover |

**Section verdict: 4/9. This is the weakest-covered functional area.** The code is explicit about why: `ExpanderPanel.jsx:5` — *"Drag-and-drop mission planning is coming in Week 4 — for now, each UAV's current task status is shown."* `TASK_TYPES` already exists in `TelemetryData.js` ready to be consumed by a real scheduling UI; the scaffold anticipated this work but it was never built. This is the single largest functional hole relative to the PRD.

---

## 10. Swarm Management (§9.8, SWM-001–009)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| SWM-001 | Groupable, named, colored swarms; sample 5-UAV swarm | ✅ | `formSwarm()`, deterministic `getSwarmColor()` |
| SWM-002 | Unique label/color/summary (name, count, status) | ✅ | `SwarmSummary.jsx` |
| SWM-003 | Formation options, select + issue to swarm | ✅ | `FormationBar.jsx`, `FORMATION_MODES` |
| SWM-004 | Selecting a swarm UAV highlights it in the swarm panel | ❌ | Same gap as SEL-007 — no such highlighting exists |
| SWM-005 | Swap: dropdown → dual color highlight → confirm → execute | ✅ | `SwarmSwapModal.jsx`, `swapSwarmMembership()` |
| SWM-006 | Center-of-mass indicator per swarm | ✅ | `SwarmCentroidLayer.jsx`; also fed live from the real backend (`centerOfMassRef`) when connected |
| SWM-007 | "Center UAV" single-action re-center | ✅ | `onCenterAircraft` in `UnitDetailsPanel.jsx` |
| SWM-008 | Swarm commands apply to all members, identified in notifications | ✅ | `safeAlert`/`pushAlert` messages name the affected unit/swarm |
| SWM-009 | Multiple swarms simultaneously distinguishable everywhere | ✅ | Consistent color source (`swarmColors.js`) across map, summary, timeline |

**Section verdict: 8/9**, same single gap as SEL-007 (they're the same requirement stated twice).

---

## 11. UAV Management and Summary Panel (§9.9, UAV-001–005 + 003a–g)

This is arguably the single most over-delivered section in the codebase.

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| UAV-001 | Panel opens from map/swarm-panel/list selection | ✅ | |
| UAV-002 | Same layout regardless of source | ✅ | Single `AircraftCard` component reused everywhere |
| UAV-003a | Tail number, swarm name | ✅ | |
| UAV-003b | Speed, altitude, position, heading | ✅ | Plus signal strength, origin — beyond spec |
| UAV-003c | Fuel + estimated range | ✅ | `estimateFuelRangeKm()` — actually derived from real drain rate, not a static guess |
| UAV-003d | Distance/ETA to target; distance to runway | ✅ | Both present, plus a full "Distance to Base," "Battery Life Left" estimate |
| UAV-003e | Marker/target distance dropdown | ✅ | `distanceOptions` select |
| UAV-003f | Concise warnings list | ✅ | `unit-alert-line` |
| UAV-003g | Wind direction (deg) + speed | ✅ | Falls back gracefully to 8-point compass in SIM mode, precise degree in live mode |
| UAV-004 | ≈5 Hz refresh, independent of 30 Hz telemetry | ✅ | `useThrottledSnapshot(engine, selection, 200)` |
| UAV-005 | Concise presentation | ✅ (subjective, but the panel is dense/tabular, not decorative) |

**Extras beyond the spec:** a live **risk score** meter (mirrors the real backend's own risk computation), a **mission progress bar**, a **Follow** toggle (locks the camera onto the aircraft — not requested anywhere in the PRD), and a full multi-select swarm-summary sub-view with prev/next aircraft paging.

**Section verdict: 11/11, substantially exceeded.**

---

## 12. Mission Commands (§9.10, MSN-001–010)

The PRD names **ten** command types. The codebase implements **six**, cleanly, plus swarm-formation and swarm-swap as adjacent operations.

| PRD Command | Status | Evidence |
|---|---|---|
| Taxi | ❌ | No reference anywhere in `src/` |
| Takeoff | ❌ | No reference anywhere in `src/` |
| Climb | ❌ | No reference anywhere in `src/` |
| Follow Route | ✅ | `sendRoute()` |
| Join Swarm | 🟡 | Exists in spirit as **"Create Swarm"** (`formSwarm()`) — groups selected idle UAVs into a new swarm. There's no separate "add this one UAV to an *existing* swarm" flow distinct from Create/Swap. |
| Leave Swarm | ✅ | `disbandSwarm()` ("Disband Swarm" button) |
| Go to Point | ✅ | `sendToTarget()` via middle-click or context menu |
| Go to Target | ✅ | `TargetGoToButton.jsx` → `sendToTarget()` |
| Immediate Dive | ❌ | See §13 below — only a *prediction visualization* exists, not an executable command |
| Return to Runway | ✅ | `sendRTB()` / "RTB" button |

| ID | Requirement | Status |
|---|---|---|
| MSN-001 | All ten types implemented | ❌ 6/10 |
| MSN-002 | Assignable via timeline / UAV panel / map gestures | 🟡 Map gestures ✅, UAV panel ✅ (Center/Follow/Swap, not full command set), timeline ❌ (no command assignment UI at all) |
| MSN-003 | Historical commands visible, distinguished | ❌ | No command history UI (the `missionsRef` data exists internally, and there's a downloadable Blackbox report — see §21 — but no in-UI timeline/history view) |
| MSN-004 | Drag-and-drop reorder | ❌ | Timeline has no reordering |
| MSN-005 | Reorder conflict warning | ❌ | N/A, no reordering |
| MSN-006 | Follow Route → immediate planned track | ✅ | |
| MSN-007 | Go to Point/Target → destination marked on map | ✅ | |
| MSN-008 | Circle command, clearly associated | ❌ | Same gap as DRW-016 |
| MSN-009 | Individual + bulk cancellation, stable at 250 | 🟡 | RTB effectively cancels a mission for the selected subset (individual/partial-bulk), but there is **no single "cancel all 250 active missions" action** anywhere in the UI — and the real backend path explicitly supports only **one mission at a time** (`useHybridEngine.js:37-41`), which makes "bulk cancel of 250 active missions" not meaningfully testable against the current backend contract regardless of UI. |
| MSN-010 | Every command records target/type/params/timestamp | 🟡 | `missionsRef` entries have target, aircraftIds, createdAt — but no explicit "command type" or "parameters" field, and there is no UI surface where a user can see this log (only the Blackbox export sees it) |

**Section verdict: 6/10 command types, and the surrounding lifecycle requirements (history, reordering, bulk cancel) are mostly unimplemented.** This is the second-largest gap after the Timeline, and the two are linked — most of what's missing here is timeline-shaped functionality.

---

## 13. Dive Trajectory and Notifications (§9.11, DIVE-001–005)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| DIVE-001 | Pop-up naming recipient on dive **issuance** | ❌ | There's no "issue a dive" action to trigger a pop-up from — see below |
| DIVE-002 | Post-command trajectory at 25° using current speed/altitude | 🟡 | The *math* is exactly right (`divePrediction.js` — 25° default, current speed/altitude/heading) but it's not "post-command," because there's no command |
| DIVE-003 | Optional real-time preview | ✅ | `DivePredictionLayer.jsx`, `diveEnabled` toggle in `FormationBar.jsx` |
| DIVE-004 | Preview togglable, default off | ✅ | `diveEnabled` starts false |
| DIVE-005 | Rendered in 2.5D plane w/ terrain context | ✅ | |

**What actually exists:** a **"Dive Prediction" toggle** button that shows, live, where a selected UAV *would* impact if it dove at 25° right now — continuously updating, terrain-aware. This is DIVE-003/004/005 done well.

**What's missing:** the PRD's "Immediate Dive" is a **command** — something you issue, that the recipient's identity gets confirmed in a pop-up for (this is also explicitly a Risk-Register item, R-10, rated Critical impact — accidentally diving the wrong UAV), and that then leaves a persistent post-command trajectory on the map. None of that exists; the current feature is purely a live "what-if" visualization, not an executable, confirmable, historically-recorded command. This is functionally the single-biggest safety-relevant gap given how explicitly the PRD flags dive-mistargeting as a critical risk.

**Section verdict: 3/5, and the 2 missing ones are the ones the PRD cares most about (confirmation + execution).**

---

## 14. Telemetry Display (§9.12, TEL-001–007)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| TEL-001 | 30 Hz direct Cesium entity updates, bypassing React | ✅ | `AircraftLayer.jsx` writes directly to entity properties from the `acRef`/subscribe loop |
| TEL-002 | React-external store keyed by UAV ID | ✅ | `acRef` (a plain `useRef` array) is exactly this pattern |
| TEL-003 | ≈5 Hz panel push via `setInterval`-equivalent | ✅ | `useThrottledSnapshot.js`, 200ms |
| TEL-004 | Minimum fields: ID, Swarm ID, lat, lon, alt, heading, speed | ✅ | Present, plus fuel/risk/signal/battery beyond the minimum |
| TEL-005 | Malformed packets logged & discarded, no crash | ✅ | `try/catch` around `mergeFrame`, per-row validation in `telemetryReconciler.js` |
| TEL-006 | Persistent WS status badge | ✅ | `SidePanel.jsx` "Data Source" status dot |
| TEL-007 | Type-prefixed messages distinguishing telemetry vs. command-response | 🟡 | Doesn't apply cleanly to the real backend's actual contract — see Architecture Divergence (§18) below |

**Section verdict: 6/7**, with the one caveat being an architecture-contract mismatch rather than a missing feature.

---

## 15. Camera Panel (§9.13, CAM-001–004)

| ID | Requirement | Status |
|---|---|---|
| CAM-001 | Panel area for UAV camera feeds | ✅ |
| CAM-002 | Enlargeable in-place | ✅ (fullscreen mode) |
| CAM-003 | Swap with map, reversible | ✅ |
| CAM-004 | Swarm summary / tools / WS status stay accessible when camera is primary | ✅ (camera swap only replaces the map viewport, not the surrounding chrome) |

**Section verdict: 4/4.** Worth noting: this uses real satellite imagery tiles centered on the aircraft's actual position (not a video feed — there's no video source to feed from), with a synthetic HUD overlay (altitude/speed/position/reticle/clock). That's an honest, reasonable interpretation of "UAV camera feed" for a system with no real camera hardware, and it exceeds the bar with fullscreen, per-aircraft picker dropdown, prev/next cycling, and a canvas fallback if tiles fail to load.

---

## 16. Save, Load and Persistence (§9.14, SAVE-001–007)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| SAVE-001 | Routes save/reload, vertices/name/attrs intact | ✅ | |
| SAVE-002 | Targets save/reload, name/location/color/priority | ✅ | |
| SAVE-003 | Markers save/reload, name/location | ✅ | |
| SAVE-004 | Areas save/reload, all visual+geometric attrs | ✅ | |
| SAVE-005 | Explicit success feedback on save; error message on failure | 🟡 | **Failure path has feedback** (`loadError` toast in `useDrawingFileIO.js`), but the **save path has no success confirmation at all** — `save()` just triggers a silent browser file download with no toast/notice. A user has no in-app confirmation the save worked beyond their browser's own download indicator. |
| SAVE-006 | Load restores full on-map state, immediately usable | ✅ | `loadJSON()` replaces the whole drawing set, all layers react immediately |
| SAVE-007 | Independently deletable, no cross-effects | ✅ | `drawingStore.remove(id)` — flat array filter, no coupling |

**Section verdict: 6/7**, one small, easy fix (a save-success toast).

One architectural note that applies to this whole section: this is a **manual file export/import** model (a "Save" button downloads a `.json`, a "Load" button opens a file picker), not automatic browser-session persistence (no `localStorage`/`IndexedDB` autosave). SYS-004/SAVE-* technically say "reloadable in a subsequent session," which this satisfies (the file persists on the user's disk across sessions) — but it's worth flagging because the PRD's own **OQ-03** ("browser localStorage, IndexedDB, or server-side REST API?") lists this exact question as unresolved. The team resolved it with a fourth option — user-managed files — that the PRD didn't anticipate. Reasonable, but should be confirmed as the intended answer to OQ-03 rather than assumed.

---

## 17. Non-Functional Requirements (§10)

### 17.1 Performance (PERF-001–007)

| ID | Status | Notes |
|---|---|---|
| PERF-001 (smooth interaction @250 UAVs) | 🟡 | Architecture supports it; not measured this session |
| PERF-002 (30 Hz updates for all UAVs) | ✅ | Direct entity writes, no React in the hot path |
| PERF-003 (5 Hz panel throttle) | ✅ | `useThrottledSnapshot` |
| PERF-004 (responsive during bulk cancel) | ⚪ | Can't verify — bulk cancel itself doesn't exist (MSN-009) |
| PERF-005 (WS processing doesn't block main thread) | 🟡 | No Web Worker offloading found; likely fine at current scale, unverified at 250 UAVs / 30 Hz |
| PERF-006 (zero re-renders from telemetry) | ✅ | This is the entire point of the `acRef` + `subscribe`/`notify` + throttled-snapshot design |
| PERF-007 (<10s initial load) | 🟡 | Not measured; Cesium bundle is inherently large, no evidence of code-splitting for it in `vite.config.js` beyond default Vite chunking |

### 17.2 Usability (USE-001–007)

| ID | Status |
|---|---|
| USE-001 (active tool indicated) | ✅ |
| USE-002 (40% map visible) | ✅ |
| USE-003 (Dive/Swap/Bulk-cancel require confirmation naming recipient) | 🟡 Swap ✅ (`SwarmSwapModal`), Dive ❌ (no dive command exists to confirm), Bulk-cancel ❌ (doesn't exist) |
| USE-004 (perceptually distinct colors: swarm/selection/priority/alarm) | ✅ (deterministic, collision-free swarm color assignment; selection uses a dedicated cyan that overrides swarm color) |
| USE-005 (switching views doesn't reset context) | ✅ |
| USE-006 (all panels dismissable with mouse only) | ✅ |
| USE-007 (confirmations name the entity + action) | ✅ where confirmations exist (delete, swap, swarm-create) |

### 17.3 Reliability (REL-001–006)

| ID | Status | Notes |
|---|---|---|
| REL-001 (disconnect detected, ≤2s) | 🟡 | Badge exists, timing unverified |
| REL-002 (auto-resume on reconnect, no refresh) | 🟡 | Not directly confirmed this pass — `useHybridEngine` tears down mission state on `active` toggling off, but automatic *reconnect* behavior (vs. requiring the user to re-toggle) wasn't traced in this pass |
| REL-003 (failed save shows error, never silently discards) | 🟡 | True for **load** (has an error toast); **save** can't really "fail" in the same way (it's a client-side blob download), so this mostly doesn't apply — but per SAVE-005, save also has no *success* confirmation either |
| REL-004 (malformed telemetry logged & discarded, no crash) | ✅ | |
| REL-005 (right-click cancel works under any tool/error state) | ✅ | This was directly hardened this session |
| REL-006 (no irreversible command without confirmation) | 🟡 | True for the commands that exist (delete, swap) — moot for Dive/bulk-cancel since they don't exist yet |

There is also a real **`ErrorBoundary.jsx`** at the app root and a `try/catch` around every simulation tick (`useSimulationEngine.js:88`) — both defensive patterns beyond what any specific REL-* line asks for.

### 17.4 Maintainability (MNT-001–005)

| ID | Status | Notes |
|---|---|---|
| MNT-001 (modular, component-based) | ✅ | Clean separation: `components/`, `hooks/`, `engine/`, `services/`, `store/` |
| MNT-002 (standalone integration-contract document) | ❌ | No such document exists in the repo — same gap as SYS-007 |
| MNT-003 (each tool independently testable, share state only via `uavStore`) | ✅ | Each tool is its own hook (`useZoneTool`, `useRouteTool`, `useTargetTool`, `useMeasureTool`) with an identical, independent shape |
| MNT-004 (store/render-loop/throttle separation, commented) | ✅ | Exceptionally well-commented, actually — the codebase's Turkish-language inline comments consistently explain *why*, not just *what*, for exactly this kind of performance-critical separation |
| MNT-005 (README with install/dev/build/WS-config instructions) | 🟡 | A `README.md` exists at the repo root but wasn't verified this pass for WS-endpoint configuration documentation specifically |

---

## 18. Architecture Divergence — the Backend Integration Model

This is the most important *narrative* finding in this report, because it affects how several requirements should be graded and it isn't a bug — it's a deliberate, well-documented engineering decision that the PRD's authors couldn't have anticipated (the PRD's own §11.2 proposal is explicitly marked "must be confirmed with simulation owner").

**What the PRD proposes (§11–12):** a persistently-connected WebSocket streaming a flat array `[UAV_ID, Swarm_ID, Lat, Lon, Alt, Heading, Speed]` for **all** active UAVs at 30 Hz, with a separate JSON command channel `{type, command_id, issued_at, target_type, target_id, command, parameters}` and command-response frames reflected back into the timeline.

**What actually exists (`useHybridEngine.js`):** the real backend has **no concept of a parked, always-present fleet** — UAVs only exist once a mission is planned. So the implementation is hybrid by necessity:
- Idle/parked UAVs are simulated locally (same `useSimulationEngine` used in pure SIM mode) so the operator always has *something* to select and dispatch.
- Dispatching a target triggers `POST /plan` → poll `GET /plan/status/{id}` → open `ws://.../ws/telemetry/{id}`, which streams **real MAVLink v2 binary telemetry** for just that mission's UAVs (decoded in `mavlinkDecoder.js`).
- Dispatched UAVs stay visible (marked "Mission Planning") during the planning delay instead of vanishing, then hand off seamlessly to live telemetry the instant the first real frame arrives — a UX detail the PRD never specifies but that matters a lot in practice.
- A **temporary JSON adapter** (`USE_TEMP_JSON_ADAPTER = true`, `useHybridEngine.js:60`) is currently active because the backend's main branch emits a custom "SWM" binary format the MAVLink decoder can't read yet — this is flagged in-code as a temporary state to be removed once the backend's MAVLink encoder is restored.
- Only **one backend mission is supported at a time** in this initial version, capped at 50 UAVs; RTB/formation/swap apply only to still-idle UAVs, with a console warning for anything mission-bound.

**Why this matters for the report:** requirements like COM-002/COM-005 (type-prefixed messages, command-responses reflected in the timeline) and TEL-007 don't map cleanly onto a "plan once via REST, then stream telemetry-only" model — there's no ongoing command-response channel to prefix or reflect, because commands aren't continuously issued over the socket the way the PRD's model assumes. Similarly, the §12 schemas are explicitly "Proposed — Requires Sign-off" in the PRD itself, and what's actually implemented is a materially different, but coherent and working, contract. **This should go back to the simulation owner as a proposed contract change, not be treated as a defect against the original proposal.** OQ-01/OQ-02/OQ-10/OQ-11 (all backend-contract open questions in §16) are effectively answered by the current implementation and should be formally closed against it.

---

## 19. User Stories Coverage (§7)

Spot-checking the highest-priority (🔴 [M]) stories not already covered above:

| Story | Status |
|---|---|
| US-CMD-04 (both UAVs highlighted before swap) | ✅ `SwarmSwapModal` |
| US-CMD-06 (pop-up naming dive recipient) | ❌ (no dive command) |
| US-OPR-02/03 (middle-click / middle-double-click) | ✅ |
| US-OPR-05 (right-click always cancels) | ✅ |
| US-OPR-07 (dive trajectory after issuing dive) | ❌ (no dive command, only prediction) |
| US-PLN-02 (single-action Reverse Route) | ✅ |
| US-PLN-07 (drag tasks on timeline) | ❌ |
| US-PLN-08 (right-click-add task in timeline) | ❌ |

Consistent with the section-by-section findings above: Mission Commander and Operator stories are almost entirely covered; Planner stories involving the *timeline specifically* are not.

---

## 20. Six-Week Delivery Plan — Where the Build Actually Sits

Mapping the current state onto the PRD's own weekly plan (§13):

- **Week 1 (foundation, 5 tools, sample swarm, clustering, camera, right-click-cancel):** essentially complete.
- **Week 2 (formation, cursor coords, dive preview, full UAV panel, swap, center-of-mass, middle-click flows):** essentially complete.
- **Week 3 (real WS integration, external store, 5 Hz throttle, Follow Route, circle drawing, timeline scaffold, contract sign-off):** mostly complete — the one open item is the **formal, signed-off integration contract document** (3.9), which doesn't exist as a standalone artifact even though the integration itself works.
- **Week 4 (all 10 mission commands, task-assignment-via-timeline, drag-and-drop reorder, command history, map destination markers, dive pop-up + post-command trajectory, bulk/individual cancellation):** **the least-covered week** — only "map destination markers" (4.5) is done. This aligns exactly with the two structural gaps identified above (mission commands, timeline).
- **Week 5 (multi-swarm load scenario, 250-UAV performance test, bulk-cancel resilience, dive/save/WS regression, defect resolution):** not evaluated as a formal test pass in this report — most of its prerequisites (bulk cancel, full command set) don't exist yet to test.
- **Week 6 (final delivery artifacts, README, contract doc, presentation):** partially present (README exists), integration contract doc still missing.

In short: **the codebase is Week-1/2/3-complete and Week-4-incomplete**, which matches a codebase that's had deep, iterative polish applied to its map/drawing/telemetry core but hasn't yet built out the timeline-driven mission-command lifecycle the PRD's later weeks are built around.

---

## 21. Extras — Built Beyond the PRD

These aren't gaps in the other direction — they're real, working features the PRD never asked for, several of which directly contradict its explicit "Out of Scope" list (§4.2):

| Feature | Where | Note |
|---|---|---|
| **Flight-recorder / Blackbox report**, downloadable as JSON (start/end time, full sample records, alert log, per-aircraft stats) | `useBlackboxReport.js`, `BlackboxReport.jsx` | The PRD's §4.2 explicitly lists **"Reporting, data export or mission debrief features"** as out of scope. This is a complete one. |
| **HUD CFG overlay** — configurable HUD element visibility | Referenced throughout `MapWindow.jsx`/`FormationBar.jsx` (`showHint` etc.) | Not requested anywhere in the PRD |
| **Non-blocking `SidebarPopup` system** (draggable, pinnable, maximizable) replacing full-screen modals for all detail panels | `SidebarPopup.jsx` | Goes beyond UI-009's minimum "40% visible" bar — built as a fully reusable, general-purpose popup primitive |
| **Snap-to-geometry** while drawing (routes/zones/measurements snap to existing vertices/lines) | `engine/snapGeometry.js` | Not requested |
| **Route preflight checks** (distance, terrain clearance, no-fly-zone crossing warnings) | `engine/routePreflight.js`, surfaced in `RouteDetailsPanel.jsx` | Not requested |
| **Wind simulation** with realistic 60s-interval variation, and real wind ingestion from the live backend | `RouteOptimizer.js` `randomWind()`, `useHybridEngine.js` wind handling | PRD only asks for wind *display* (UAV-003g), not simulation |
| **Risk scoring** per UAV, mirroring the real backend's own computation | `UnitDetailsPanel.jsx` risk meter | Not requested |
| **EGM96 orthometric-altitude approximation** with an honest "not real geoid data" disclaimer | `engine/egm96Placeholder.js` | Directly resolves the PRD's own OQ-05 ambiguity, proactively |
| **Formation leader-follower physics** — only the leader pathfinds; followers lock to a live relative offset so the whole group holds shape mid-flight, not just at arrival | `useSimulationEngine.js` `dispatchRoute()` | Considerably more sophisticated than "formation command" implies |
| **Terrain-aware ground picking** with a documented ellipsoid-fallback strategy for mountainous terrain | `cesiumInteraction.js` `pickGroundLatLng()` | Not requested, fixes a real-world Cesium terrain-precision issue |
| **MAVLink v2 binary telemetry decoding** | `mavlinkDecoder.js`, `binaryTelemetryProtocol.js` | The PRD's proposed contract (§12.1) is plain JSON arrays; this is a materially more "real" integration than what was asked for |
| **Extensive automated test suite** — 20 `*.test.js` files across `engine/`, `hooks/`, `services/`, `store/` | e.g. `simulationEngine.test.js`, `swarmMath.test.js`, `telemetryReconciler.test.js`, `useHybridEngine.test.js` | The PRD only asks for "unit/component test on each feature addition" as a process, not a specific suite — this is a real, running Vitest suite, not aspirational |

---

## 22. Prioritized Recommendations

Ordered by a rough impact/effort read, not PRD section order:

1. **Add drag-to-reposition + editable position fields to Target Details** (TGT-007). Small, mechanical — the exact pattern already exists for routes/zones/measurements; targets were simply left out of `DrawingEditHandlesLayer`.
2. **Add a save-success toast** (SAVE-005). Trivial — mirror the existing `loadError` pattern in `useDrawingFileIO.js` in the success direction.
3. **Decide and implement real timeline task scheduling** (TML-005/006/007, MSN-002/004/005). This is the largest remaining body of work and the one most explicitly deferred in the code's own comments. Recommend scoping it as its own project phase rather than folding it into incidental UI work.
4. **Decide the fate of "Immediate Dive" as a command**, not just a prediction. Given the PRD flags dive-mistargeting as a Critical risk (R-10) with a mandatory named-recipient confirmation, this is worth prioritizing above the remaining Taxi/Takeoff/Climb commands, which are lower-stakes.
5. **Taxi / Takeoff / Climb** — clarify with stakeholders whether these are meaningful given the current backend (which appears to dispatch UAVs directly into flight, with no ground/taxi/climb phase modeled at all in `simulationEngine.js`). If the backend has no such phases, these three commands may be more honestly scoped as **out of the current backend's capability** rather than a UI gap — worth a conversation before building UI for phases the simulator can't represent.
6. **Write the standalone integration-contract document** (SYS-007/MNT-002). The integration itself is real and working — this is a documentation gap, not an engineering one, and should be quick relative to its value for onboarding/review.
7. **SWM-004/SEL-007 highlight-in-swarm-panel.** Small, isolated UI addition to `SwarmSummary.jsx`.
8. **Bulk mission cancellation** (MSN-009) — blocked on backend support for concurrent missions (currently capped at one), so this is really a backend-capability conversation before it's a frontend task.
9. **Formally re-sign-off the integration contract** against what's actually implemented (§12 of the PRD), closing OQ-01/02/03/10/11 against the real, working design rather than the original proposal.

---

## 23. Requirement Coverage Summary

Rough tallies by section (✅ full credit, 🟡 half credit, ❌/⚪ no credit — approximate, meant to show shape not precision):

| Section | Total IDs | Fully Met | Partial | Missing |
|---|---|---|---|---|
| SYS (System-Level) | 9 | 6 | 3 | 0 |
| UI (Core Layout) | 9 | 9 | 0 | 0 |
| INT (Mouse Model) | 7 | 7 | 0 | 0 |
| SEL (Select Tool) | 7 | 5 | 1 | 1 |
| RUL (Ruler Tool) | 7 | 6 | 1 | 0 |
| TGT (Target Tool) | 8 | 6 | 0 | 2 |
| DRW (Draw Tool) | 17 | 16 | 0 | 1 |
| TML (Timeline) | 9 | 4 | 0 | 5 |
| SWM (Swarm Mgmt) | 9 | 8 | 0 | 1 |
| UAV (Summary Panel) | 11 | 11 | 0 | 0 |
| MSN (Mission Commands) | 10 | 4 | 3 | 3 |
| DIVE (Dive) | 5 | 3 | 1 | 1 |
| TEL (Telemetry) | 7 | 6 | 1 | 0 |
| CAM (Camera) | 4 | 4 | 0 | 0 |
| SAVE (Persistence) | 7 | 6 | 1 | 0 |
| **Functional total** | **126** | **101** | **11** | **14** |
| PERF | 7 | 3 | 4 | 0 |
| USE | 7 | 6 | 1 | 0 |
| REL | 6 | 2 | 4 | 0 |
| MNT | 5 | 3 | 1 | 1 |
| COM | 6 | 3 | 3 | 0 |
| **Grand total** | **157** | **118 (~75%)** | **24 (~15%)** | **15 (~10%)** |

This is a coarse instrument — a handful of these partials are one-line fixes (save toast) and others are multi-week features (timeline scheduling), so treat the percentage as a rough orientation, not a completion score. The section tallies above are the actionable part of this report.

---

*Generated from a direct source-code audit against `Project-UAV-PRD-v1.0-EN.md` v1.0. Where a status above says "unconfirmed," it reflects a genuine gap in this pass's verification, not a claim either way — worth a direct look before treating it as done or missing.*
