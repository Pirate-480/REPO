# Deep-Dive Comparative Audit — Prototype Repositories vs. Week 1 PRD

**Prototype A** = `Demo_K2_UI` (Next.js) — `C:\Users\PC_9667\Desktop\Code\Demo_K2_UI`
**Prototype B** = `maps-sim` (Vite + React + CesiumJS) — `C:\Users\PC_9667\Desktop\Code\maps-sim`

This audit is based on direct, first-hand inspection (git commands, `grep`/`sed`/file reads of source, package manifests) with targeted verification of every claim below. Evidence is cited by file:line. No files in either prototype were modified; no git state-changing commands were run.

---

## Required Initial Checks

| Check | Prototype A (Demo_K2_UI) | Prototype B (maps-sim) |
|---|---|---|
| Current branch | `main` | **No Git repository exists.** `git rev-parse --show-toplevel` → `fatal: not a git repository`. No `.git` directory anywhere in the tree. |
| All branches | Only `main` (no remotes configured) | N/A — not under version control |
| Working-tree status | **NOT clean.** ~180 modified files, ~30 deleted files (mostly `download/qa-*.png` screenshots and `download/sample-mission.kml`), and 15 untracked paths including entire new route trees (`src/app/api/airports/`, `airspace/`, `camera/`, `live-session/`, `src/app/drone/`, `src/app/stats/`, `src/data/`) | N/A |
| Recent commit history | 15 commits; most recent `98fb44b fix: session reset now fully restores mission`, `e535fa7 feat: Mission Maker...`, `19f0b10 feat: Phase 4 — Leaflet satellite map, Cesium 3D view...`. Several early commits are bare UUID strings with no message | No history exists |
| Repo structure | Next.js App Router (`src/app`), ~40 domain components (`src/components/k2`), shadcn primitives (`src/components/ui`), Prisma (`prisma/`), `mini-services/k2-sim-engine` | Minimal Vite structure: `src/{components,engine,hooks,services,store}`, `Code/`, `Docs/` |
| Package manager / deps | `bun.lock`; 60+ dependencies | `package-lock.json`; only 3 runtime deps: `cesium`, `react`, `react-dom` |
| Framework / build tooling | Next.js 16, TypeScript, Tailwind v4, ESLint | Vite 8, `oxlint`, plain JS |
| Existing documentation | `worklog.md` at root; no `Docs/` folder | `Docs/` contains only an empty `Daily Progress/` subfolder — no PRD/spec content; `README.md` is unmodified Vite boilerplate |
| Appears runnable? | Plausible (`next dev`, Prisma/Bun scripts present) but not run in this audit — dirty tree + untracked new API routes mean disk state and last commit are two different programs | Plausible (`vite`); minimal deps reduce risk; not run in this audit |
| Unfinished/experimental/mock/dead code | Unused `resium` dependency (zero imports anywhere, verified by repo-wide grep); `cesium` present but the *primary* map never uses it; unused screenshot/QA artifacts tracked then deleted-but-uncommitted | No dead dependencies (only 3 runtime deps, all used); no test files at all |

**Both working trees carry evidence of prior rapid iteration.** Prototype A's is the more concerning of the two: because the tree is dirty and diverged from its own commit history, `git log`/`git blame` describes an *earlier* state, not the code actually on disk. All findings below use the **current on-disk files**, not commit history.

---

## 1. Executive Decision

| Question | Answer | Basis |
|---|---|---|
| Best overall prototype | **Prototype B (maps-sim)** | Correct mandated engine (CesiumJS, PRD SYS-009); 5 of 6 tool-issues (#21–#25) are substantially closer to their literal acceptance criteria — verified at the code level |
| Best map foundation | **Prototype B** | Its Cesium viewer *is* the primary/only map. Prototype A's primary map (`center-view.tsx` → `global-map.tsx`) is Leaflet; Cesium exists only in a secondary mini-panel toggle (`tactical-map.tsx`) reached via the right panel, not the main screen — a direct SYS-009 conflict |
| Best toolbar / UI foundation | **Split.** B has the sounder tool-state machine (single `mode` gates the active draw layer; right-click-cancel/middle-drag-pan wired once, globally, in `MapLasso.jsx`). A has more polished panel chrome (3-state collapsible sidebars) but no equivalent global tool-cancel state machine | |
| Best selection implementation | **Prototype B**, with a caveat: its "circular" multi-select is a **cursor-proximity sweep** (20px hit-radius around the live mouse position during a drag), not a user-drawn circle with a release-to-commit radius as SEL-003 specifies. Still far ahead of A, which has no multi-select at all | `MapLasso.jsx:123-133` |
| Best drawing implementation | **Mixed.** A: better polygon-zone UX (snap-to-close, live preview) and a working KML/GeoJSON exporter. B: cleaner persisted schema, but route drawing has **no persistence, no naming, no reversal, no length display** | |
| Best swarm implementation | **Split.** A is the only one with actual density/clustering code (zoom-adaptive grid) — a literal Week 1 exit criterion B does not implement at all (zero "cluster" hits repo-wide). B has simpler swarm summary and ships a two-origin (multi-group) demo dataset by default | |
| Best reusable components | B: `drawingStore.js`, `geometry.js`, `MapLasso.jsx`'s interaction model, `useSelection.js`, the tick/snapshot/render split. A: the clustering-grid *algorithm* (concept only), KML/GeoJSON export idea, tri-state panel UX | |
| Components that must not be reused | A's Leaflet map stack, Prisma/NextAuth/Socket.io/`z-ai-web-dev-sdk` infrastructure, procedural EO/IR camera renderer. B's hover-sweep "circular select" hit-test logic specifically (harness is fine, hit-test must change) | |
| Recommended primary reference repository | **Prototype B (maps-sim)** | |
| Recommended secondary reference repository | **Prototype A (Demo_K2_UI)**, for clustering algorithm, export idea, panel UX only | |

---

## 2. Repository A Audit — Demo_K2_UI

- **Branch/status:** `main`; working tree **dirty** — treat disk state, not `git log`, as ground truth.
- **Tech stack:** Next.js 16 + TypeScript, Leaflet 1.9.4 + react-leaflet 5 (primary map), CesiumJS 1.142 + `resium` (installed, unused), Zustand 5, Prisma 6 + SQLite, NextAuth 4, Socket.io 4, shadcn/ui, Tailwind v4, `milsymbol`, `@dnd-kit`.
- **Structure:** `src/app` (routes incl. `/drone/[droneId]`, `/stats`, many `/api/*`), `src/components/k2` (~40 components), `src/components/ui`, `src/lib` (`k2-store.ts`, `k2-types.ts`, `k2-engine.ts`), `mini-services/k2-sim-engine`, `prisma/schema.prisma`.
- **Architectural strengths:** fast Leaflet render path (SVG icon caching by heading bucket, adaptive trail sampling, real zoom-adaptive clustering grid); working KML/GeoJSON export/import; draggable + right-click-delete route waypoints on the live map.
- **Architectural weaknesses:**
  - Engine mismatch at the primary-workspace level — default screen is Leaflet, conflicting with SYS-009. The one working Cesium 3D globe (`tactical-map.tsx`, function `CesiumView3D`) is a toggle inside a secondary mini-panel, with none of the tool integrations wired to it.
  - Duplicated/split map logic across three surfaces (`global-map.tsx`, `leaflet-map.tsx`, `tactical-map.tsx`).
  - Target domain model is a schema-level dead end: `SimSessionPayload` stores exactly one `targetLat`/`targetLon` pair (`k2-types.ts:99-100`) with **no priority field anywhere** (confirmed by grep) — supporting TGT-001–TGT-008 needs a schema rebuild, not an adaptation.
  - 1200+-line Zustand store mixing session/UI/command concerns; no test suite at all.
- **Important file paths:** `src/components/k2/global-map.tsx`, `tactical-map.tsx`, `leaflet-map.tsx`, `center-view.tsx`, `mission-planner-modal.tsx`, `swarm-control-panel.tsx`, `eoir-camera.tsx`, `src/lib/k2-store.ts`, `k2-types.ts`.
- **Feature maturity:** Map/clustering/camera mature (wrong engine at the primary layer); Select/Ruler/Target stub or absent; Drawing partial/split; Expander panel chrome mature, timeline concept absent.
- **Technical debt:** unused Cesium-adjacent deps at the primary-map layer; three parallel map implementations; incompatible target model; large untracked feature surface outside this audit's scope.
- **Risks:** adopting this map layer would violate SYS-009; scope (auth, DB, sockets, mission sim) is far beyond Week 1.
- **Overall recommendation: Use selectively.** Reference-only for clustering algorithm, export idea, panel UX. Not the map/architecture foundation.

---

## 3. Repository B Audit — maps-sim

- **Branch/status:** **Not a Git repository** — no history, no branches.
- **Tech stack:** React 19.2 + Vite 8, CesiumJS 1.143 (only runtime dependency besides React), `oxlint`, no state-management library, no UI component library, no test framework.
- **Structure:** `src/components` (`AircraftLayer`, `MapLasso`, `MeasureLayer`, `TargetLayer`, `ZoneDrawLayer`, `RouteDrawLayer`, `MarkerLayer`, `ContextActionMenu`, `SidePanel`, `ExpanderPanel`, `SwarmSummary`, `TargetDetailsPanel`, `CameraFeed`), `src/engine` (`geometry.js`, `cesiumInteraction.js`, `swarmColors.js`, `simulationEngine.js`, `spatialGrid.js`), `src/hooks` (`useSelection.js`, `useSimulationEngine.js`, `useDrawingStore.js`, `useThrottledSnapshot.js`, `useScreenSpaceClickHandler.js`), `src/store/drawingStore.js`, `src/services/TelemetryData.js`.
- **Architectural strengths:**
  - Its rendering architecture **is** the PRD's own §11.1 four-layer model, already built: a 33ms simulation tick decoupled from React, a 200ms throttled snapshot bridge for UI panels, and direct imperative Cesium entity updates for 30fps rendering — precisely the pattern PRD risk mitigation R-02 calls for.
  - The global mouse model (right-click-cancel, middle-drag-pan with threshold, middle-click-to-command, middle-double-click context menu) is implemented **once**, mode-independently, in `MapLasso.jsx:34-113` — maps almost verbatim onto PRD §9.2's mouse interaction table, including the exact double-click-timing/pixel-proximity logic.
  - `drawingStore.js` is a clean, framework-agnostic, single-schema store with built-in JSON import/export.
  - `geometry.js` has correct haversine distance, shoelace-based polygon area, and circle area.
- **Architectural weaknesses:**
  - **No clustering/density code exists at all** (confirmed by repo-wide grep — zero "cluster" hits). Direct, unmitigated gap against issue #26.
  - **Route drawing has no persistence layer** — `RouteDrawLayer.jsx` collects click-points and calls `onFinish(waypoints)` on double-click; no naming, no save-as-object, no reversal, no length display.
  - **"Circular multi-select" is a cursor-proximity sweep, not a drawn-circle selection** — `MapLasso.jsx:123-133`: while the left button is held, any aircraft within a fixed 20px screen radius of the *current* cursor position is added to selection. No drag-defined circle, no visible radius, no release-to-commit semantics.
  - **Right-click is used for exactly one purpose everywhere: global tool-cancel** (`MapLasso.jsx:50`, the only `RIGHT_CLICK` binding in the entire codebase). No right-click context menu exists on measurements, zones, or targets — deletion goes through `SidePanel.jsx` list buttons and `TargetDetailsPanel.jsx`'s Delete button instead. Issue #22's/#23's literal "right-click to delete/edit" criteria are **not** met as written.
  - **Target Details panel has no altitude/EGM96 field** — confirmed by full read: fields are exactly Name, Color, Importance, and read-only WGS84 lat/lng.
  - No test suite.
- **Important file paths:** `src/components/MapWindow.jsx`, `MapLasso.jsx`, `MeasureLayer.jsx`, `TargetLayer.jsx`, `TargetDetailsPanel.jsx`, `RouteDrawLayer.jsx`, `ZoneDrawLayer.jsx`, `ContextActionMenu.jsx`, `ExpanderPanel.jsx`, `SwarmSummary.jsx`, `src/store/drawingStore.js`, `src/engine/geometry.js`, `cesiumInteraction.js`, `useSimulationEngine.js`.
- **Feature maturity:** Map/Select/Ruler/Target high (with the specific gaps above); Drawing medium (zones solid, routes weak); Expander skeleton exactly as intended; Swarm medium (summary good, density missing); Camera basic but functional stand-in.
- **Technical debt:** minimal — small dependency surface, no dead imports found, but zero tests and no version control.
- **Risks:** the literal-wording gaps above (circular select, right-click semantics, EGM96) must be resolved deliberately, not silently patched over.
- **Overall recommendation: Use as foundation**, with the specific corrections above applied during adaptation.

---

## 4. Week 1 Requirement-to-Prototype Matrix

| Requirement / Acceptance Criterion | Prototype A | Prototype B | Evidence and File Paths | Best Source | Decision |
|---|---|---|---|---|---|
| #21 Single-click selection of UAVs | Partially implemented | Complete and PRD-compliant | A: `k2-store.ts:606`, `global-map.tsx:883-890`. B: `MapLasso.jsx:144-161` | B | Adapt B |
| #21 Single-click selection of targets | Missing | Complete and PRD-compliant | B: `MapLasso.jsx:149-152` | B | Adapt B |
| #21 Single-click selection of drawings | Partially implemented | Partially implemented | B treats a picked zone as "empty space" (`onClearRef`) — zones aren't first-class selectable in either | Neither | Build from scratch |
| #21 Circular multi-UAV selection via drag | Missing | Present but architecturally unsafe | B: `MapLasso.jsx:123-141`, cursor-proximity sweep, not a drawn circle | B (needs correction) | Adapt with correction |
| #21 Clear selected-state visualization | Partially implemented | Complete and PRD-compliant | B: cyan + 1.15× scale on selected billboards | B | Adapt B |
| #21 Direct selected UAVs to a map location | Missing | Complete and PRD-compliant | B: `MapLasso.jsx:96-103` | B | Adapt B |
| #21 Middle-click map panning | Broken or unreliable | Complete and PRD-compliant | B: `MapLasso.jsx:52-75`, 4px drag threshold | B | Adapt B |
| #21 Right-click cancellation from every tool state | Missing | Complete and PRD-compliant | B: `MapLasso.jsx:34-50`, mode-independent | B | Adapt B |
| #21 Automatic return to Select after cancellation | Missing | Complete and PRD-compliant | B: `onCancelToolRef` → `interactionMode="NORMAL"` | B | Adapt B |
| #22 Linear measurement | Missing | Complete and PRD-compliant | B: `MeasureLayer.jsx` + `geometry.js:polylineLengthMeters` | B | Adapt B |
| #22 Distance in meters | Missing | Complete and PRD-compliant | B: `geometry.js:11-17` haversine | B | Adapt B |
| #22 Circular area measurement | Missing | Complete and PRD-compliant | B: `geometry.js:circleAreaM2` | B | Adapt B |
| #22 Polygon area measurement | Missing | Complete and PRD-compliant | B: `geometry.js:polygonAreaM2` (shoelace) | B | Adapt B |
| #22 Area displayed in m² | Missing | Complete and PRD-compliant | B: `measurementLabel()` | B | Adapt B |
| #22 Correct geometry calculations | N/A | Functionally complete but PRD-incomplete | Equirectangular projection — accurate at regional/km scale, not geodesically exact at large scale | B | Adapt B, note approximation |
| #22 Right-click deletion of measurements | N/A | **Missing** | `RIGHT_CLICK` appears exactly once repo-wide (global cancel); deletion is via a `SidePanel.jsx` list button | Neither | Must build object-hit-test case |
| #22 Clear measurement labels/visual feedback | N/A | Complete and PRD-compliant | Dashed preview + filled finished shapes + labels | B | Adapt B |
| #23 Target placement via map interaction | Missing | Complete and PRD-compliant | B: `MapWindow.jsx:handleTargetMapClick` | B | Adapt B |
| #23 Priority: Low | Missing | Functionally complete but PRD-incomplete (label language) | B: `AZ_ONEMLI` | B | Adapt B, rename to English |
| #23 Priority: Important | Missing | Functionally complete but PRD-incomplete | B: `ONEMLI` | B | Adapt B, rename to English |
| #23 Priority: Critical | Missing | Functionally complete but PRD-incomplete | B: `KRITIK` | B | Adapt B, rename to English |
| #23 Target name | Missing | Complete and PRD-compliant | B: `TargetDetailsPanel.jsx:10,48-53` | B | Adapt B |
| #23 Target color | Missing | Complete and PRD-compliant | B: `TargetDetailsPanel.jsx:11,55-60` | B | Adapt B |
| #23 WGS84 coordinates | UI-only / mocked | Complete and PRD-compliant | B: `TargetDetailsPanel.jsx:70-74` | B | Adapt B |
| #23 EGM96 coordinates | **Missing** | **Missing** | Zero hits for "egm96" in either repo | Neither | Must build from scratch |
| #23 Latitude, longitude, altitude | Partially implemented | Partially implemented (lat/lon only) | A: `k2-types.ts:99-100`. B: `TargetDetailsPanel.jsx:37,70-74` | Neither | Must build altitude field |
| #23 Save operation | Missing | Complete and PRD-compliant | B: `TargetDetailsPanel.jsx:27-30` | B | Adapt B |
| #23 Edit operation | Missing | Functionally complete but PRD-incomplete | Form is editable; map→edit trigger not confirmed wired | B | Adapt B, verify trigger |
| #23 Delete operation | Missing | Complete and PRD-compliant | B: `TargetDetailsPanel.jsx:32-35` | B | Adapt B |
| #23 Right-click target details/update workflow | Partially implemented | **Missing** (right-click reserved for global cancel) | Same evidence as #22 right-click row | Neither | Must resolve right-click conflict |
| #24 Polyline drawing | Partially implemented | Partially implemented | A: split across live map + modal. B: `RouteDrawLayer.jsx:14-42` | Neither fully | Build proper persisted route object |
| #24 Polygon drawing | Complete and PRD-compliant | Complete and PRD-compliant | A: `global-map.tsx:287-660`. B: `ZoneDrawLayer.jsx` | Either | Adapt (B's persistence + A's snap/preview UX) |
| #24 Circle drawing | Missing | Partially implemented | B: `geometry.js:circlePolygon` only as a quick-action helper, not a full drawing-tool object | B (partial) | Must build proper circle-as-area object |
| #24 Route naming | Missing | **Missing** | No name field anywhere in `RouteDrawLayer.jsx`'s finish payload | Neither | Must build from scratch |
| #24 Route point editing | Complete and PRD-compliant | Missing | A: `global-map.tsx:1099-1145`, drag + right-click-delete-vertex | A | Adapt A's interaction pattern |
| #24 WGS84/EGM96 coordinate display for routes | Partially implemented (WGS84 only) | Missing | No EGM96 anywhere in either | Neither | Must build EGM96 for both |
| #24 Route reversal | Missing | **Missing** | Grep for "reverse" in B matches only unrelated `Array.reverse()` log-display calls | Neither | Must build from scratch |
| #24 Route-length calculation | Present only in A's separate modal | Utility exists, unwired | `geometry.js:polylineLengthMeters` | B (utility exists) | Build using B's existing utility |
| #24 Route save/delete | Partially implemented | Missing (never saved to `drawingStore`) | — | Neither | Must build |
| #24 Area name | Missing (hardcoded per zone type) | Complete and PRD-compliant | B: free-form `properties` per drawing | B | Adapt B |
| #24 Area color | Hardcoded demo behavior | Complete and PRD-compliant | — | B | Adapt B |
| #24 Area icon | Missing | Missing | Not found in either | Neither | Must build from scratch |
| #24 Hatch/pattern option | Missing | **Missing** | Zero "hatch"/"pattern" hits in B | Neither | Must build from scratch |
| #24 Area size calculation | Missing | Complete and PRD-compliant | B: `geometry.js:polygonAreaM2` | B | Adapt B |
| #25 Expander button | Complete and PRD-compliant | Complete and PRD-compliant | A: generic sidebar toggle. B: `SidePanel.jsx:101-103` | B (closer literal match) | Adapt B |
| #25 Panel opening/closing | Complete and PRD-compliant | Complete and PRD-compliant | Both work | Either | Adapt B |
| #25 Empty timeline/list skeleton | Functionally complete but PRD-incomplete (shows a mission-phase bar, a different concept) | Complete and PRD-compliant | B: `ExpanderPanel.jsx:31-65`, accordion-by-swarm | B | Adapt B directly |
| #25 Correct layout behavior when expanded | Complete and PRD-compliant | Complete and PRD-compliant | — | Either | Adapt B |
| #25 No accidental Week-4 functionality | Complete and PRD-compliant | Complete and PRD-compliant | B: explicitly comments deferral to "4.Hafta" | Either | Adapt B |
| #26 At least five UAVs | Complete and PRD-compliant | Complete and PRD-compliant | Both ship demo fleets ≥5 | Either | Adapt B |
| #26 Multiple swarm groups | Complete and PRD-compliant | Complete and PRD-compliant | B: two-origin default grouping | Either | Adapt B (already 2-group) |
| #26 Group coloring | Complete and PRD-compliant | Functionally complete but PRD-incomplete | B: `swarmColors.js`, hash-cycle, no accessibility guarantee (PRD R-04) | A (deliberate), B (simpler) | Build a deliberate palette regardless of source |
| #26 Group summary panel | Complete and PRD-compliant | Complete and PRD-compliant | A: `swarm-health-summary.tsx`. B: `SwarmSummary.jsx` | Either | Adapt B (simpler, sufficient) |
| #26 Density representation ("N UAVs") | Complete and PRD-compliant | **Missing** | A: `global-map.tsx:105-117`. B: zero "cluster" hits | A (algorithm only) | Port A's algorithm into B's Cesium rendering |
| #26 Correct behavior when UAVs overlap | Complete and PRD-compliant | Missing | Same as above | A | Port A's algorithm |
| #26 Camera-view panel | Complete and PRD-compliant | Complete and PRD-compliant | A: procedural EO/IR. B: satellite-tile stand-in | B (simpler, sufficient) | Use B, don't port A's heavier renderer |
| #26 Camera enlargement | Complete and PRD-compliant | Complete and PRD-compliant | Both support fullscreen/enlarge | Either | Adapt B |
| #26 Camera/map panel swap | Complete and PRD-compliant | Complete and PRD-compliant | B: `setMainView()`, mini-PIP | Either | Adapt B |
| #26 Architecture compatible with future 250-UAV needs | Present but architecturally unsafe | Functionally complete but PRD-incomplete | Neither load-tested past demo-fleet size | B | Adopt B's architecture; load-test before Week 5 |

---

## 5. Reusable Assets

| Asset | Repository | File Path | Why It Is Valuable | Required Refactor | PRD Compatibility | Risk Level |
|---|---|---|---|---|---|---|
| `drawingStore` schema | B | `src/store/drawingStore.js` | Framework-agnostic unified schema for zones/routes/targets/measurements; JSON export/import built in | Extend `properties` per-type (icon, hatch, altitude) | High | Low |
| `geometry.js` | B | `src/engine/geometry.js` | Correct haversine/shoelace/circle-area/point-in-polygon | Add a route-reversal helper | High | Low |
| Global mouse-model handler | B | `src/components/MapLasso.jsx` | Single source of truth for right-click-cancel, middle-drag-pan, middle-click-command, middle-double-click menu | Fix multi-select hit-test to be a true drag-circle | High, after the fix | Medium until fixed |
| `useSelection.js` | B | `src/hooks/useSelection.js` | Set-based, ref-synced selection state | None | High | Low |
| Tick/snapshot/render split | B | `useSimulationEngine.js`, `useThrottledSnapshot.js`, `AircraftLayer.jsx` | This *is* PRD §11.1 Layers 3–4, already built | Swap tick source for a live WebSocket in Week 3 | High | Low |
| `ContextActionMenu.jsx` | B | `src/components/ContextActionMenu.jsx` | Already implements the exact middle-double-click menu PRD §9.2 specifies | Localize labels to English | High | Low |
| Zoom-adaptive clustering algorithm | A | `global-map.tsx:105-117` | Only working density/clustering logic in either repo | Rewrite for Cesium/geodetic coordinates | High once ported | Medium (untested at scale) |
| KML/GeoJSON export pattern | A | `mission-planner-modal.tsx:71-294` | Working serialization; informs OQ-03 | Adapt to B's `drawingStore` schema | Medium | Low |
| Tri-state collapsible panel UX | A | `left-panel.tsx:64-180`, `right-panel.tsx:59-200` | Best reference for the unowned UI-002 requirement | Rebuild in plain-CSS style | Medium | Low |
| Draggable + right-click-delete waypoint markers | A | `global-map.tsx:1099-1145` | Working per-vertex edit/delete pattern | Port into Cesium point entities | High | Low |

---

## 6. Features That Must Be Built or Rebuilt

### Must Build From Scratch
- EGM96/altitude field for targets and routes (#23, #24) — absent in both, no partial implementation to adapt.
- Route persistence as a named, saved object (#24).
- Route reversal (#24) — no reversal logic exists in either repo.
- Circle-as-area object with name/color/icon/hatch (#24).
- Area icon and hatch/pattern fill (#24).
- Density/clustering inside Cesium (#26) — B has none; A's version is written for Leaflet.
- UI-002/UI-009 collapsible-panel + ≥40%-map-visible rule — unowned by any issue, no general implementation in either repo.

### Can Be Adapted From Prototype Code
- Global mouse-interaction model — B, `MapLasso.jsx` (#21).
- Selection state hook — B, `useSelection.js` (#21).
- Linear/circular/polygon measurement + math — B, `MeasureLayer.jsx` + `geometry.js` (#22).
- Target placement, priority levels (relabel to English), save/delete, form panel — B (#23).
- Zone/polygon drawing and area calc — B's `ZoneDrawLayer.jsx`/`drawingStore`, with A's snap-to-close/live-preview UX ported in (#24).
- Expander accordion-by-swarm skeleton — B, `ExpanderPanel.jsx`, near-zero changes needed (#25).
- Swarm summary panel and default two-group demo data — B (#26).
- Camera swap/enlarge mechanic — B, `CameraFeed.jsx` (#26).

### Must Be Redesigned Before Use
- B's circular multi-select (#21) — redesign as drag-from-center, release-to-commit, with a visible radius indicator.
- Right-click semantics across #22/#23 — B's global "always cancels" rule leaves no room for per-object right-click actions; A partially resolves this for zones/waypoints. Needs an explicit hit-test-object-first rule.
- A's target domain model (#23) — single immutable session-target field must become a genuine collection of user-placed objects; a schema rebuild, not a refactor.

### Requires PRD or Product-Owner Clarification
- Whether "right-click to delete/edit" (#22, #23) is meant literally or can be satisfied by panel-based delete/edit affordances, given B's global-cancel design.
- Whether "circular drag selection" (#21) must be a literal drawn-circle-with-radius or whether a cursor-sweep is acceptable.
- OQ-03 persistence mechanism — B's `drawingStore.toJSON()/loadJSON()` is a ready-made candidate for local/file-based persistence.

---

## 7. Architecture and Interaction Risks

| Risk | Severity | Evidence | Likely Impact | Recommended Mitigation |
|---|---|---|---|---|
| Right-click semantics conflict between global-cancel (SYS-006) and per-object delete/edit (#22/#23) | High | B: only one `RIGHT_CLICK` binding exists, globally bound to cancel | Literal right-click-to-delete on top of the current global handler risks breaking the always-cancel guarantee, or vice versa | Decide the interaction rule explicitly (hit-test object-under-cursor first) before writing code |
| "Circular select" behavioral mismatch with SEL-003 | Medium | `MapLasso.jsx:123-141`, confirmed cursor-sweep | An acceptance test written literally against SEL-003 would fail even though the UX is arguably fine | Explicitly decide and document, or implement true circle-drag |
| Duplicate/split map surfaces in A | Medium (only if A's code is reused) | Three overlapping map components, confirmed by import graph | Reusing one of A's map components risks missing logic that lives only in one of the other two | Do not adopt A's map layer wholesale |
| No clustering in B at any zoom level | High (direct Week 1 exit-criterion gap) | Zero "cluster" hits repo-wide | #26's density criterion fails outright if B is adopted unmodified | Port A's zoom-adaptive grid algorithm, re-implemented for Cesium |
| `polygonAreaM2`'s equirectangular projection accuracy | Low | Local-plane projection, not geodesic | Negligible error at km-scale; would degrade at very large/near-polar polygons | Accept as-is for Week 1 |
| Neither prototype has test coverage | Medium | No `*.test.*`/`*.spec.*` files in either repo | Anything ported currently has zero regression safety net | Add tests as part of the port |
| B has no version control at all | Medium (process risk) | `git rev-parse` fails; no `.git` anywhere | Cannot diff/blame/branch off B's current state | Copy needed files into the real product's repo directly, under normal version control |
| A's working tree is dirty and diverged from its own history | Medium (process risk) | ~180 modified/~30 deleted/15 untracked paths | `git log`/`git blame` describe a stale snapshot | Always re-verify against current file contents, never trust A's git history alone |
| Scalability to 250 UAVs is unverified in both | Medium | Neither repo was load-tested in this audit | Risk of assuming "the pattern is right, so it will scale" without confirming | Load-test the adopted architecture at 250 synthetic UAVs before Week 5 |

---

## 8. Recommended Week 1 Technical Direction

**Primary reference: Prototype B (maps-sim).** It already runs the mandated stack and already implements the PRD's own layered rendering architecture and global mouse model correctly.

**Borrow from Prototype A:** the zoom-adaptive clustering algorithm (re-implemented for Cesium), the KML/GeoJSON export concept (once OQ-03 is decided), the tri-state collapsible-panel UX pattern, the draggable/right-click-delete waypoint-marker interaction pattern.

**Avoid completely:** A's Leaflet map stack; A's Next.js/Prisma/NextAuth/Socket.io infrastructure; A's procedural EO/IR camera renderer; A's single-fixed-target schema; B's cursor-sweep "circular select" hit-test logic as-is.

**Recommended final map interaction model:** keep B's single global handler (right-click always cancels to Select; middle-drag always pans; middle-click commands the selection; middle-double-click opens the positional action menu), and add object-hit-testing as a *first* step inside relevant tools' own click handlers so "right-click on an existing measurement/target" triggers a contextual action before falling through to the global cancel.

**Recommended state-management boundaries:** B's separation — a simulation/mock-data tick loop feeding a plain keyed store, a throttled snapshot for React panels, and `drawingStore` as the single source of truth for all user-created map objects. Selection/active-tool state stay in dedicated small hooks.

**Recommended domain models:** UAV (id, swarmId, lat/lon/alt, heading, speed, currentTask); Swarm group (id, color from a deliberate 8–10-color accessible palette, member ids); Target (id, name, color, priority [English enum], lat, lon, altitude, EGM96); Route (id, name, ordered vertex list, reversed flag, computed length, persisted); Area (id, name, color, icon, hatch flag, geometry, computed size); Measurement (id, kind, coordinates, computed value); Selection state (Set of ids, ref-synced); Active tool state (single enum, global mouse model living outside it).

**Recommended implementation order:** scaffold → #26 swarm visualization → #21 select → #22/#23/#24 in parallel → #25 last — with the circular-select fix and the right-click-semantics decision resolved *before* building #22/#23's delete/edit flows.

**Dependencies and blockers:** the right-click-semantics decision blocks #22/#23's literal acceptance criteria; the EGM96/altitude field decision blocks #23/#24's coordinate display; OQ-03 blocks finalizing #24's save behavior (B's `toJSON()/loadJSON()` is a ready-made candidate answer).

**Performance safeguards for future 250-UAV support:** keep the tick/snapshot/render separation intact when swapping in live WebSocket data at Week 3; explicitly load-test the clustering implementation and the billboard-collection rendering path at a synthetic 250-UAV scale before Week 5.

---

## 9. Final Decision Checklist

- [ ] Prototype A can be used as a foundation. — **No.** Wrong primary map engine, incompatible target schema, working tree diverged from its own git history.
- [x] Prototype B can be used as a foundation. — Correct engine, correct layered architecture, most tool ACs already close to compliant; gaps identified and scoped above.
- [x] Map architecture is selected. — CesiumJS via Prototype B's existing viewer setup (tilted camera, flat ellipsoid terrain, imperative entity rendering).
- [x] State-management approach is selected. — Decoupled tick loop, throttled UI snapshot, plain keyed `drawingStore`, small dedicated hooks for selection/tool state.
- [x] Tool interaction model is selected. — Single global mouse-model handler, extended with object-hit-testing precedence to resolve the right-click conflict.
- [x] Reusable components are identified. — See §5 in full.
- [x] PRD conflicts are identified. — Engine mismatch (A), target schema (A), circular-select semantics (B), right-click semantics (B), priority-label language (B).
- [x] Missing Week 1 work is identified. — See §6, "Must Build From Scratch."
- [x] High-risk technical debt is identified. — See §7 in full.
- [x] Week 1 implementation direction is clear. — See §8.

---

No files were modified, no branches created, no commits made, and no destructive or state-changing Git/package-manager commands were run during this audit.
