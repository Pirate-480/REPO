# Full Implementation Progress Audit

**Audit date:** 2026-07-15  
**Repository:** `C:\Users\PC_9667\Desktop\suru_cc`  
**Branch / inspected revision:** `proto-1.0.0` at `90b655fb`, including the current uncommitted working tree  
**Scope:** Active Vite/React/Cesium application under `src/`, supporting scripts and data under `public/`, `planning/`, `scripts/`, configuration, tests, documentation, and stale generated copies under `Code/`.

## Audit Basis and Limitations

This report grades actual implementation, not intent. The active runtime entry path is `src/main.jsx` -> `src/App.jsx` -> `src/components/MapWindow.jsx`. The separate `Code/` directory contains generated `dist/`, copied `public/`, and a second `node_modules`; it is not an active source tree but remains repository debris that can confuse future audits.

Verification performed:

- `npm.cmd run test`: **22 test files, 151 tests passed**.
- `npm.cmd run lint`: exit `0`; three warnings in `src/services/mavlinkCommandClient.js` (unused `MissionAck`, two unnecessary array spreads).
- `git diff --check`: exit `0`; only line-ending conversion warnings.
- Static end-to-end data-flow tracing from telemetry decoding through reconciliation, rendering, commands, history, and UI controls.
- Data-file and provider inspection for airports, airspace, terrain, imagery, and global geoid grids.

Runtime limitations:

- The in-app browser control channel failed during setup with `Cannot redefine property: process`; therefore this audit could not execute fresh click/drag/zoom scenarios or capture current screenshots.
- No reachable live MAVLink endpoint, signed production feed, or command-capable vehicle was available. `VITE_MAVLINK_COMMANDS_ENABLED` is not configured in the repository. Command send/acknowledgement paths were inspected and unit-tested, but not proven against a real autopilot.
- No global real terrain is bundled. Outside the Turkey regional quantized-mesh coverage, the map intentionally falls back to an ellipsoid, which prevents global altitude acceptance testing.

## Executive Summary

**Estimated completion: 51%.** This is a strict weighted estimate: a passing build or the presence of controls does not count as an operationally complete feature.

| Primary status | Count |
| --- | ---: |
| Complete | 0 |
| Complete but Needs Improvement | 8 |
| Partially Implemented | 20 |
| Implemented but Broken | 2 |
| Visual Only | 0 |
| Mock or Simulated | 0 |
| Missing | 0 |
| Cannot Be Verified | 1 |

There are no top-level requirements whose best primary classification is `Mock or Simulated` or `Visual Only`, but residual synthetic or fallback behavior exists in four areas: the camera-feed presentation, low-resolution offline imagery fallback, flat global terrain fallback, and simulator-named offline planning tooling. Multiple individual sub-requirements are visual-only or missing, as detailed below.

### Most Critical Blockers

1. **P0 altitude integrity:** real terrain is regional only, and all regional terrain is treated as EGM2008 even though the generated source includes a Terrarium gap-fill path whose vertical datum is not tracked per tile.
2. **P0 route-state integrity:** route upload is real, but active mission/waypoint state is not reconciled into aircraft state; route guidance reads `aircraft.targetCoords`, which the command flow does not populate.
3. **P0 operational history integrity:** `missionsRef` is initialized but never populated, so the timeline records generic trips and inferred progress rather than authoritative mission progress.
4. **P1 zone geometry:** self-crossing face extraction exists, but holes, multipolygons, antimeridian crossings, and degenerate edge cases are not represented or tested.
5. **P1 release integrity:** Training Engine deletions and the new MAVLink path remain uncommitted in a very large working tree; stale simulator documentation and generated duplicate trees remain.

### Most Serious Regressions or Lost Behavior

- Route guidance became disconnected from uploaded missions after the simulation/hybrid engines were removed; the renderer still expects `targetCoords` rather than authoritative `MISSION_CURRENT` / `MISSION_ITEM_REACHED` state.
- `docs/PROGRESS_REPORT.md` still describes deleted simulation, hybrid, route-optimizer, and placeholder-EGM96 modules, making it materially false.
- The old local fallback fleet was correctly removed, but the replacement operational state model does not yet reconstruct mission, loiter, route-deviation, or command progress from MAVLink.
- A generated `Code/` copy and a second dependency tree remain, increasing drift and duplicate-implementation risk.

### Highest-Priority Next Actions

1. Establish authoritative aircraft mission state from MAVLink and use it for active waypoint, guidance, route adherence, loiter, command status, and history.
2. Make vertical datum provenance explicit per terrain source/tile and add global real terrain or an explicit unavailable state outside coverage.
3. Harden zone topology with a GIS-grade polygon model and tests for holes, multipolygons, crossings, antimeridian, and degeneracy.
4. Commit and clean the Training Engine removal, delete stale generated copies, and rewrite stale documentation.
5. Run controlled 250-aircraft, high-frequency telemetry, 2D/2.5D, zoom, and failure-state acceptance scenarios against a real MAVLink source.

## Requirements Traceability

| ID | Requirement | Status | Evidence | Real or Mock Data | Runtime Verified | Main Issue | Priority | Relevant Files |
| -- | ----------- | ------ | -------- | ----------------- | ---------------- | ---------- | -------- | -------------- |
| 1 | Training Engine removal | Partially Implemented | Runtime modules and mock server are deleted; stale references and generated copies remain | Active telemetry is real-only | Static + git only | Removal is uncommitted and repository cleanup is incomplete | P1 | `src/hooks/useTelemetrySocket.js`, deleted `src/engine/simulationEngine.js`, `docs/PROGRESS_REPORT.md`, `Code/` |
| 2 | Mock data removal | Partially Implemented | No replacement fleet; real airports/geoid; synthetic camera and degraded provider fallbacks remain | Mixed real, cached, synthetic presentation, explicit fallbacks | Static + tests | Provenance is not uniformly operational or globally real | P1 | `src/services/telemetryReconciler.js`, `src/components/CameraFeed.jsx`, `src/engine/cesiumProviders.js` |
| 3 | Aircraft/drone stability | Partially Implemented | Stationary XY jitter suppression exists; altitude and heading still update | Real telemetry | Unit-tested reconciliation only | Idle vertical/rotational jitter can remain | P0 | `src/services/telemetryReconciler.js`, `src/components/AircraftLayer.jsx` |
| 4 | Aircraft orientation | Partially Implemented | Billboard rotation and dominant cluster heading exist | Real telemetry heading | Static only | Screen-plane formula is not proven for all camera/geographic cases | P1 | `src/components/AircraftLayer.jsx` |
| 5 | Idle aircraft color | Complete but Needs Improvement | Idle map/list color is light blue | Real state-derived styling | Static + prior visual evidence | Timeline and some badges do not use the same semantic color | P2 | `src/components/AircraftLayer.jsx`, `src/engine/swarmColors.js`, `src/components/MissionHistoryPanel.jsx` |
| 6 | Aircraft trails | Complete but Needs Improvement | Real telemetry ring buffer and solid trails; visibility control exists | Real telemetry history | Unit/static only | No operator length control, gap segmentation, or scale benchmark | P2 | `src/services/telemetryReconciler.js`, `src/components/AircraftLayer.jsx`, `src/config/hudConfig.js` |
| 7 | Route guidance line | Implemented but Broken | Dashed line exists but consumes `targetCoords`, not current mission waypoint | Real aircraft; disconnected route state | No | Uploaded routes do not populate guidance target | P0 | `src/components/AircraftLayer.jsx`, `src/services/mavlinkCommandClient.js`, `src/components/MapWindow.jsx` |
| 8 | Route/waypoint alignment | Complete but Needs Improvement | Lines and numbered points share coordinates and terrain reference | Operator drawings | Static + prior screenshots | High-DPI, deep zoom, and tilted-view behavior require runtime proof | P2 | `src/components/RouteDrawLayer.jsx` |
| 9 | Route adherence | Partially Implemented | Mission upload/start exists; no deviation or adherence state | Real MAVLink commands | Unit-tested encoding/ACK only | No authoritative feedback, deviation metric, or corner behavior | P0 | `src/services/mavlinkCommandClient.js`, `src/hooks/useRouteTool.js` |
| 10 | Go to Target | Complete but Needs Improvement | Target-local and popup actions send `DO_REPOSITION` and await ACK | Real MAVLink command | Unit/static only | No restricted-zone validation or real-aircraft acceptance test | P1 | `src/components/TargetGoToButton.jsx`, `src/components/TargetDetailsPanel.jsx` |
| 11 | Circular loiter | Partially Implemented | Radius command UI and `DO_ORBIT` exist | Real MAVLink command | Unit/static only | No map geometry, direction, duration, turns, entry/exit, or confirmed state | P1 | `src/components/SidePanel.jsx` (`LoiterControl`), `src/hooks/useTelemetrySocket.js` |
| 12 | Non-circular loops | Partially Implemented | User-defined closed route can be uploaded | Real MAVLink mission upload | Static only | Not a persistent loop; racetrack, ellipse, figure-eight absent | P1 | `src/components/SidePanel.jsx` (`LoiterControl`), `src/hooks/useTelemetrySocket.js` |
| 13 | Live preview/save behavior | Partially Implemented | Draft review/undo exists for selected drawing types | In-memory operator data | Static + unit tests | Model is inconsistent across popups and lacks backend conflict handling | P1 | `src/hooks/useDraftEditSession.js`, `src/store/drawingStore.js`, details panels |
| 14 | Airport/facility alignment | Partially Implemented | Airport/heliport markers clamp to ground with typed icons | Real OurAirports static CSV | Prior screenshots + static | No runway geometry; full zoom/DPI/2.5D matrix unverified | P1 | `src/components/AirportLayer.jsx`, `src/engine/iconCache.js` |
| 15 | Real airport/flight-zone data | Partially Implemented | Worldwide OurAirports CSV; optional GeoJSON airspace loader | Real static/cached when present | Static; airspace data unavailable | Local airspace file is absent; no runways dataset or update process | P1 | `src/engine/airportData.js`, `src/engine/airspaceData.js`, `public/assets/airports.csv` |
| 16 | Altitude calculation | Implemented but Broken | Real global geoid models and regional terrain conversion exist | Real geoid; regional real terrain; flat global fallback | Tests/static only | Global elevation is unavailable and terrain datum provenance is mixed | P0 | `src/engine/verticalDatum.js`, `src/engine/datumTerrainProvider.js`, `src/engine/cesiumProviders.js` |
| 17 | Datum selection | Partially Implemented | WGS84, EGM96, Combined controls persist and feed major readouts | Real EGM grids | Unit/static only | Not consistently authoritative in exports, history, and mixed-source terrain | P0 | `src/config/geodesy.js`, `src/config/hudConfig.js`, `src/components/SidePanel.jsx` (`HudConfigOverlay`) |
| 18 | Latitude/longitude grid | Complete but Needs Improvement | Adaptive graticule, labels, antimeridian split, layer controls | Computed WGS84 | Static only | No polar support or operator spacing/format options | P2 | `src/components/GraticuleLayer.jsx`, `src/config/hudConfig.js` |
| 19 | Elevation visualization | Partially Implemented | Terrain, cursor elevation, AGL, and waypoint preflight samples exist | Real only inside regional coverage | Static only | No profile, contour, hillshade, LOS, or waypoint elevation labels | P1 | `src/hooks/useCesiumViewer.js`, `src/engine/routePreflight.js` |
| 20 | 2D/2.5D architecture | Partially Implemented | Main map is a constrained Cesium 3D globe; replay uses Columbus view | Real imagery/terrain tiers | Static only | No true main-map 2D mode or complete cross-mode feature matrix | P1 | `src/hooks/useCesiumViewer.js`, `src/components/MissionHistoryPanel.jsx` |
| 21 | Zone filling | Partially Implemented | Self-crossing faces and terrain-clamped fills exist | Operator geometry | Unit/static only | No holes/multipolygon model, antimeridian logic, or topology test suite | P0 | `src/components/ZoneDrawLayer.jsx`, `src/engine/geometry.js` |
| 22 | Timeline development | Partially Implemented | IndexedDB records, play/pause/scrub/speed, snapshots and alerts | Real telemetry snapshots; inferred trip progress | Static + storage tests | Authoritative missions are never populated; many event families absent | P0 | `src/hooks/useMissionTimeline.js`, `src/components/MissionHistoryPanel.jsx` |
| 23 | Advanced filters | Partially Implemented | Record/group/aircraft/category/severity/text filters combine client-side | Recorded local history | Static only | Most requested filters absent; no server-side/indexed scale strategy | P2 | `src/components/MissionHistoryPanel.jsx` |
| 24 | History pop-ups | Partially Implemented | History panel and event list exist | Recorded local history | Static only | Events lack old/new/source/location/ACK/linkage and event actions | P1 | `src/components/MissionHistoryPanel.jsx`, `src/services/missionHistoryStorage.js` |
| 25 | Map darkness/lighting | Complete but Needs Improvement | Globe lighting, atmosphere, fog, and HDR are disabled | Configuration, not data | Static only | Default fix is present but no operator control or fresh visual verification | P2 | `src/hooks/useCesiumViewer.js` |
| 26 | HUD CFG/Layers controls | Partially Implemented | Persisted datum, barometer, layers, snap, density, alert controls | Real local state | Static + prior visual evidence | Missing controls and some features are configured outside the control model | P1 | `src/config/hudConfig.js`, `src/components/SidePanel.jsx` (`HudConfigOverlay`), `src/components/MapWindow.jsx` |
| 27 | Military-grade UI/UX | Complete but Needs Improvement | Dense tactical shell, popup management, responsive sidebars | N/A | Prior visual evidence + static | Glass effects, tiny text, mixed affordances, and accessibility gaps remain | P2 | `src/index.css`, `src/components/SidebarPopup.jsx`, sidebars |
| 28 | Color system | Partially Implemented | Semantic colors exist for many map entities and states | Real state-derived styling | Static only | Meanings conflict and some surfaces ignore the state palette | P2 | `src/index.css`, `src/engine/swarmColors.js`, map layers |
| 29 | Iconography | Partially Implemented | Central tactical SVG icon component plus generated map icons | N/A | Static + prior visual evidence | Emoji and custom icon families remain; no formal military standard | P2 | `src/components/icons/Icon.jsx`, `src/components/icons/paths.js`, `src/engine/iconCache.js`, zone panels |
| 30 | Performance/scalability | Complete but Needs Improvement | Imperative aircraft renderer, throttling, pooling, workers, camera budgets | Real path architecture | Unit/static only | No 250-aircraft profile; continuous render and history growth remain risks | P1 | `src/components/AircraftLayer.jsx`, `src/hooks/useMissionTimeline.js`, `src/hooks/useThrottledSnapshot.js` |
| 31 | Regression review | Cannot Be Verified | Large uncommitted replacement of simulation with MAVLink; tests pass | Mixed by feature | No full runtime | Browser channel and live MAVLink unavailable; baseline is not committed | P0 | Current git diff, all interaction/command/map modules |

## Detailed Findings

### 1. Training Engine Removal

**Current behavior:** The active app uses `useTelemetrySocket`; deleted files include `simulationEngine.js`, `useSimulationEngine.js`, `useHybridEngine.js`, the mock WebSocket server, backend mission client, pseudo-binary protocol, and the complete duplicate `kinematik/frontend`. No active runtime code creates aircraft when telemetry is absent.

**Sub-check disposition:** Components/modules/producers/demo initializers/routes/backend services and package scripts are removed from the active runtime. Environment flags for the old engine are absent. Test doubles remain only in test files. `docs/PROGRESS_REPORT.md`, `planning/plan_path_for_sim.py`, and generated `Code/` artifacts retain obsolete terminology or copies.

**Expected:** No training engine code, assets, documentation, configuration, imports, or ambiguous duplicate runtime trees.

**Root cause:** Removal was performed as a broad working-tree change but cleanup and documentation reconciliation were not completed or committed.

**Risk / dependencies:** P1 release and maintenance risk; depends on preserving the new MAVLink path before deleting generated residue. **Complexity:** Medium. **Order:** Phase 1.

**Recommended fix:** Commit the functional replacement in reviewable slices; delete `Code/` generated artifacts from version control; rename the simulator-specific planning CLI to an operational name; rewrite or archive the stale progress report; verify no removed import is referenced.

**Acceptance:** `rg` finds no runtime or documentation claims for the removed engine except an explicit migration note; clean install/test/build works; loss-of-telemetry shows an honest no-data state; no replacement fleet appears.

### 2. Mock Data Removal

**Current behavior:** Telemetry is WebSocket/MAVLink-only. Airport and geoid datasets are real static data. Airspace returns unavailable if no real source exists. Imagery falls back to Cesium NaturalEarthII; terrain falls back to a flat ellipsoid. `CameraFeed` composes satellite imagery and a synthetic HUD rather than consuming a real camera stream.

**Sub-check disposition:** No hardcoded aircraft/routes/zones/targets/waypoints or fake API is initialized in active state. User drawings are empty until created/loaded. Reconnect randomness is backoff jitter, not fake telemetry. Planning algorithms use stochastic sampling for optimization, not operational entity generation. Test fakes are valid test infrastructure.

**Expected:** Every operational surface identifies real, cached, degraded, or unavailable provenance; synthetic presentation must not be mistaken for a sensor feed.

**Root cause:** Degraded offline behavior and camera presentation were retained for usability without a complete provenance taxonomy.

**Risk / dependencies:** P1 operator trust risk. **Complexity:** Medium. **Order:** Phase 1.

**Acceptance:** Every data-bearing panel exposes source/freshness; camera feed is connected to a real stream or explicitly labeled unavailable/synthetic; no silent real-looking substitute data appears.

### 3. Aircraft and Drone Stability

**Current behavior:** `telemetryReconciler` suppresses stationary latitude/longitude changes below 3 m, uses a bounded trail, and removes stale entities. It still accepts altitude and heading updates while stationary. `AircraftLayer` imperatively reuses billboards, reducing React/Cesium teardown flicker.

**Sub-check disposition:** XY jump/drift mitigation exists; vertical bounce, idle rotation, and model/icon transition cases are not fully addressed. No active 3D model transition exists. Zoom stability is architecturally improved but not freshly tested.

**Expected:** Stationary position, altitude, and orientation remain stable within configurable telemetry tolerances without hiding genuine movement.

**Root cause:** Stability filtering is two-dimensional and state derivation uses speed thresholds without a stationary heading/altitude hold strategy.

**Risk / dependencies:** P0 misleading map state. **Complexity:** High. **Order:** Phase 2 after authoritative vehicle-state ingestion.

**Acceptance:** Recorded noisy idle telemetry produces no visible XY/Z/heading vibration; genuine takeoff, climb, and turn changes pass within specified latency; zoom and tilt do not move the marker geographically.

### 4. Aircraft Orientation

**Current behavior:** Aircraft billboards rotate from heading and camera heading; clusters compute a dominant 45-degree heading sector. Solo and swarm aircraft use the same renderer.

**Sub-check disposition:** Basic heading, swarm, route, and loiter rendering paths exist. Stopped-heading policy, polar behavior, antimeridian behavior, arbitrary camera roll/pitch, and all zoom levels are not proven. There is no active 3D-model transition.

**Expected:** Nose direction matches geodetic course/heading in every supported camera mode and state.

**Root cause:** A screen-plane angle approximation is used without a projected local tangent-frame calculation or a geographic acceptance suite.

**Risk / dependencies:** P1 tactical interpretation risk. **Complexity:** High. **Order:** Phase 2.

**Acceptance:** Golden-position tests and visual runs cover north/east/south/west headings in 2D and tilted view, near ±180 longitude and high latitude, with stopped heading held intentionally.

### 5. Idle Aircraft Color

**Current behavior:** The renderer uses light blue for ordinary/idle aircraft and gold for selection. Lists use blue status accents.

**Sub-check disposition:** Map, swarm, individual, selected, and unselected states are substantially consistent. Timeline replay uses hash-derived colors, and some popup status badges use neutral grey instead of the idle semantic color. No 3D model styling path exists.

**Expected:** One documented idle color token across map, lists, popups, and history, with selection layered on top rather than replacing identity.

**Risk / fix:** P2 consistency risk. **Complexity:** Low. **Order:** Phase 5. Centralize entity-state tokens and consume them in replay and popup badges.

**Acceptance:** A UI snapshot matrix shows identical idle meaning across all surfaces and sufficient contrast on every imagery tier.

### 6. Aircraft Trails

**Current behavior:** Trails are built from reconciled real telemetry, sampled by distance/time into a 600-point ring, updated less frequently than aircraft positions, rendered as solid translucent lines, and independently toggleable.

**Sub-check disposition:** Real history, visual distinction, zoom stability architecture, visibility, and bounded storage exist. Length is not operator-configurable; gaps are not explicitly segmented; there is no verified many-aircraft benchmark or configurable quality/retention policy.

**Expected:** Accurate gap-aware history with configurable time/length and predictable cost.

**Risk / fix:** P2 performance and interpretation risk. **Complexity:** Medium. **Order:** Phase 4. Store timestamps with segments, expose duration/point budget, and benchmark 250 aircraft.

**Acceptance:** Telemetry outages break or annotate trails; controls persist; 250-aircraft load stays within agreed frame/memory budgets.

### 7. Route Guidance Line

**Current behavior:** `AircraftLayer` can draw a cyan dashed line from an aircraft to `aircraft.targetCoords`; the layer toggle defaults on.

**Sub-check disposition:** Styling, anchoring primitive, zoom-independent world geometry, and control exist. Correct active-waypoint selection and transition do not: route upload does not populate `targetCoords`, and incoming mission progress is not reconciled.

**Expected:** Guidance starts at the aircraft nose/current position and ends at the authoritative first/current incomplete waypoint, updating on `MISSION_CURRENT` or `MISSION_ITEM_REACHED`.

**Root cause:** Renderer state contract survived removal of the simulation engine, while the MAVLink mission-state adapter was never added.

**Risk / dependencies:** P0 broken operational guidance; depends on task 9 mission-state reconciliation. **Complexity:** High. **Order:** Phase 2.

**Acceptance:** Upload and start a route; guidance immediately targets item 1, advances exactly once per reached item, can be disabled, and never points at a stale target.

### 8. Route and Waypoint Alignment

**Current behavior:** Saved and draft routes use the same coordinate array for terrain-clamped dashed polylines and numbered terrain-clamped point entities; labels are centered in circular markers. A wider invisible hit line supports editing.

**Sub-check disposition:** Centers/vertices/labels are synchronized in code. Device-pixel-ratio, deep zoom, tilted terrain, and current 2D/2.5D runtime behavior were not freshly verified.

**Expected:** No visible separation at any supported zoom, tilt, DPI, or edit state.

**Risk / fix:** P2 precision UX risk. **Complexity:** Medium. **Order:** Phase 4. Add browser screenshot scenarios and use one height-resolution path for line, marker, and hit target.

**Acceptance:** Pixel-difference tests at 100/125/150/200% DPI and representative zoom/tilt levels keep route centers within the agreed tolerance.

### 9. Route Adherence

**Current behavior:** The command client uploads mission items and sends mission start with ACK handling. The UI can preflight route distance, user-zone crossings, and sampled waypoint clearance.

**Sub-check disposition:** Command encoding and acknowledgement exist. Navigation-state following, route projection, deviation measurement, continuous terrain/zone validation, turn/corner behavior, and error communication are absent. The renderer does not merely snap the icon, which is correct, but it also cannot prove adherence.

**Expected:** Autopilot-reported mission state and position are compared with route geometry; deviation and transition errors are surfaced without visually falsifying the telemetry.

**Root cause:** Command transport was implemented before mission-state and conformance monitoring.

**Risk / dependencies:** P0 safety/reliability; prerequisite for guidance and history. **Complexity:** Critical. **Order:** Phase 2 first.

**Acceptance:** SITL/real-vehicle scenarios verify mission upload, start, current item, turn behavior, off-route detection, loss/recovery, rejection, and operator-visible status.

### 10. Go to Target

**Current behavior:** The target popup and map-adjacent action use selected target coordinates, require selected aircraft, send `MAV_CMD_DO_REPOSITION`, and display acknowledgement/failure state.

**Sub-check disposition:** Placement, coordinate use, vehicle identification, real command, ACK, and failure UI exist. Restricted-zone validation and live-autopilot verification do not.

**Expected:** Command is preflighted against operational restrictions and accepted/rejected by a real command endpoint.

**Risk / fix:** P1 command-safety gap. **Complexity:** Medium. **Order:** Phase 2. Reuse continuous route/zone validation and record command lifecycle in history.

**Acceptance:** No selection, disabled transport, zone conflict, ACK accepted, timeout, and rejection paths all produce distinct, persisted outcomes.

### 11. Loiter Mode Visualization

**Current behavior:** Circular loiter accepts radius and sends `MAV_CMD_DO_ORBIT` centered on current aircraft position; update and stop actions exist. No map circle is rendered.

**Sub-check disposition:** Circular command and adjustable radius are partial. Clockwise/counterclockwise, altitude, speed, duration, turns, entry/exit, telemetry-confirmed state, and real geometry are missing.

**Expected:** Editable geometry and parameters correspond exactly to command values and confirmed vehicle mode.

**Root cause:** Command UI was added without a loiter domain model or map layer.

**Risk / dependencies:** P1 visual/command divergence; depends on mission-state work. **Complexity:** High. **Order:** Phase 3.

**Acceptance:** Preview, send, ACK, confirmed mode, radius update, stop, rejection, and vehicle-reported center/direction are synchronized and recorded.

### 12. Non-Circular Loop Modes

**Current behavior:** A user-defined closed drawing can be uploaded as a waypoint mission.

**Sub-check disposition:** User-defined closed path is partial and not guaranteed to repeat. Racetrack, ellipse, figure-eight, and explicit polygonal holding are missing.

**Expected:** Supported loop types have domain parameters, preview, repeat semantics, command mapping, confirmation, and cancellation.

**Root cause:** Closing a route was treated as equivalent to a repeatable hold.

**Risk / dependencies:** P1 misleading feature semantics; depends on autopilot capability negotiation. **Complexity:** High. **Order:** Phase 3 after circular loiter.

**Acceptance:** Each advertised pattern maps to supported MAVLink/autopilot behavior; unsupported modes are hidden or clearly rejected, never emulated visually only.

### 13. Live Preview and Save Behavior

**Current behavior:** Route, zone, and measurement editing can enter a draft review mode with snapshot history, undo/redo, comparison, apply, and discard. Name/color forms are local until Save, while point edits can update the store immediately or the draft depending on mode. Targets follow a different pattern.

**Sub-check disposition:** Preview/save/cancel/close are present for selected drawing types. Failed backend save, cross-component leakage, external update races, and uniform popup behavior are not solved. Drawings are local in-memory state with manual JSON persistence, not backend-owned records.

**Expected:** One transaction model across all editable entities, with explicit dirty state, conflict handling, and durable commit.

**Root cause:** Edit review was layered over pre-existing per-panel local/store behavior.

**Risk / dependencies:** P1 accidental edit/lost update risk. **Complexity:** High. **Order:** Phase 3.

**Acceptance:** A shared contract test proves preview, save, cancel, close, failure, concurrent external update, and popup isolation for every entity type.

### 14. Airport, Airfield, Runway, and Helipad Alignment

**Current behavior:** Airports/airfields/heliports use type-specific generated icons, camera-based budgets, ground clamping, labels/tooltips, and selection. Anchor offsets are intentionally bottom-centered to place the icon point on the coordinate.

**Sub-check disposition:** Geographic anchors, type scale, terrain positioning, clustering/budgets, and visibility thresholds exist for airport and heliport records. There is no runway dataset or runway geometry; high-DPI, rotation, all zoom transitions, and 2D/tilted consistency are not fully tested.

**Expected:** Every facility category uses authoritative coordinates and geometry with tested anchors across display modes.

**Risk / dependencies:** P1 location trust; needs real runway/helipad data. **Complexity:** High. **Order:** Phase 3.

**Acceptance:** Known airport/runway/helipad control points overlay reference imagery within dataset accuracy at multiple zoom/DPI/tilt levels.

### 15. Real Airport and Flight-Zone Data

**Current behavior:** `public/assets/airports.csv` is a worldwide OurAirports-format static snapshot. Airspace accepts configured GeoJSON or `assets/airspace.geojson`, but that local file is absent and failure is surfaced. No runway dataset or update metadata is present.

**Sub-check disposition:** Airports/airfields/heliports are real static data. Runways are missing. Airspace/flight/restricted/no-fly support is real-source capable but unavailable by default; user-drawn zones are operational annotations, not authoritative airspace. No silent mock fallback exists.

**Expected:** Versioned, licensed, refreshable authoritative datasets with explicit loading, freshness, attribution, and no-data states.

**Root cause:** Only the airport point dataset was bundled; airspace and runway ingestion were left configurable.

**Risk / dependencies:** P1 incomplete operational picture; legal risk from hidden Google imagery credits (`creditContainer` is disabled). **Complexity:** Critical. **Order:** Phase 1 data governance, then Phase 3 integration.

**Acceptance:** Source, license, version/date, coverage, and update procedure are documented and shown; real runways/airspace load in offline and online deployments; unavailable data never appears as empty truth.

### 16. Altitude Calculation

**Current behavior:** Global EGM96/EGM2008 grids are bilinearly sampled. Turkey quantized mesh is converted from configured EGM2008 source heights to Cesium WGS84 ellipsoid height. Cursor values report unavailable when real terrain is absent rather than inventing zero. Aircraft prefer reported ellipsoid altitude, then convert MSL using EGM96.

**Sub-check disposition:** Coordinate conversion, ellipsoid/orthometric conversion, units, loading/no-data states, caches, and regional terrain exist. Everest and below-sea-level terrain cannot be validated because global terrain is flat. Mixed Copernicus/Terrarium generation is treated as one EGM2008 datum. 2D/tilted parity is unverified.

**Expected:** Known control points meet an agreed vertical tolerance globally, with per-source datum metadata and no silent substitutions.

**Root cause:** Global geoid coverage was mistaken for global terrain coverage, and source-specific terrain datum provenance was flattened.

**Risk / dependencies:** P0 incorrect operational altitude. **Complexity:** Critical. **Order:** Phase 1.

**Acceptance:** Automated fixtures and visual checks cover Everest, Dead Sea, coast/sea level, Turkey peaks, and missing tiles; every value includes source, datum, age, and uncertainty; mixed-source tiles convert correctly.

### 17. Datum Selection

**Current behavior:** HUD configuration offers persisted WGS84, EGM96, and Combined modes. Major cursor/entity/drawing panels consume the mode. Cesium geometry remains internally WGS84 ellipsoid, as required.

**Sub-check disposition:** Cursor, aircraft, waypoints, targets, terrain inspection, and major popups are substantially wired. Measurements are primarily distance/bearing, not elevation-aware. Timeline conversion uses recorded values but lacks authoritative source metadata. Export preserves incidental properties rather than enforcing a versioned datum schema.

**Expected:** One canonical height value plus explicit datum/source metadata flows through telemetry, UI, history, commands, and exports; display mode affects presentation only.

**Root cause:** Display selection was centralized after several entities had already defined their own altitude fields.

**Risk / dependencies:** P0 conversion ambiguity; depends on task 16 provenance. **Complexity:** High. **Order:** Phase 1.

**Acceptance:** Cross-surface contract tests prove that switching modes changes only displayed values/labels, persists, round-trips through export/import/history, and never double-converts command altitude.

### 18. Latitude and Longitude Grid

**Current behavior:** The graticule adapts spacing from 30 degrees to 0.1 degrees, caps line counts, splits at the antimeridian, labels at practical camera ranges, rebuilds on camera move end, and has separate grid/label layer controls.

**Sub-check disposition:** Grid, adaptive spacing, labels, overlap budget, antimeridian, panning/rotation update, and controls exist. Latitude is clamped near ±85 degrees, so polar handling is intentionally incomplete. There are no explicit DMS/decimal or major/minor spacing controls.

**Expected:** Correct, readable global graticule in every supported scene mode with documented polar behavior.

**Risk / fix:** P2 edge-case gap. **Complexity:** Medium. **Order:** Phase 5.

**Acceptance:** Automated geometry tests and visual snapshots cover antimeridian, high latitude, wide/narrow zoom, tilt, labels, and control persistence.

### 19. Elevation Visualization

**Current behavior:** The app renders regional terrain, cursor ground elevation, aircraft ground/AGL-related readouts, and route preflight terrain samples at waypoints.

**Sub-check disposition:** Terrain and cursor elevation are present; route/waypoint sampling is partial. Hillshade, heatmap, contours, terrain profile, continuous route elevation profile, waypoint elevation labels, and line-of-sight are missing.

**Expected:** Real-data-driven, configurable elevation products appropriate to mission planning, with source/coverage states.

**Risk / dependencies:** P1 planning capability gap; depends on global terrain and datum integrity. **Complexity:** High. **Order:** Phase 4.

**Acceptance:** At minimum, continuous route profile and clearance analysis use real samples along segments and clearly mark gaps; optional products have independent layer controls.

### 20. 2D and 2.5D Architecture

**Current behavior:** The main map is a full Cesium 3D globe with terrain and restricted camera controls that create an operational tilted/2.5D experience. There is no main-map scene mode picker. Replay uses Cesium Columbus view.

**Sub-check disposition:** 2.5D-style world view is active. True main 2D mode is absent. Cross-mode behavior for aircraft, facilities, routes, zones, datum, grid, selection, and popups is not certified.

**Expected:** Supported modes are explicitly named and tested; unsupported modes are not claimed.

**Root cause:** Presentation language and requirements evolved without formalizing the Cesium scene-mode contract.

**Risk / dependencies:** P1 scope/behavior ambiguity. **Complexity:** High if true 2D is required, Low to document 2.5D-only. **Order:** Phase 1 decision, Phase 4 implementation.

**Acceptance:** Product decision records supported modes; a feature matrix passes for each mode, including mode switches without entity loss or misalignment.

### 21. Zone Filling

**Current behavior:** Operators can draw crossing boundaries, close through proximity animation, double-click, Enter, or the close prompt. `filledPolygonFaces` decomposes self-crossing boundaries into bounded faces; Cesium renders terrain-clamped fills and the original outline.

**Sub-check disposition:** Simple, concave, small/large, self-crossing, opacity, and terrain-draped paths have implementation. Multipolygons, holes, antimeridian unwrap, extrusion, winding/degenerate handling, and rendering-order acceptance are absent or untested. Current tests still target older crossing-rejection helpers, not the active face extraction.

**Expected:** Every valid enclosed face is filled once, with explicit semantics for even-odd/self-crossing boundaries and no unbounded wedges.

**Root cause:** A custom planar graph algorithm was introduced without a complete geospatial topology model or matching test suite.

**Risk / dependencies:** P0 incorrect zone extent. **Complexity:** Critical. **Order:** Phase 1.

**Acceptance:** Golden geometry and browser tests cover all listed polygon cases, including antimeridian and degeneracy, and compare filled area/topology against a trusted GIS implementation.

### 22. Timeline Development

**Current behavior:** `useMissionTimeline` records telemetry snapshots and selected events into IndexedDB; history provides play, pause, scrub, 0.5x-8x speed, filters, and an isolated replay map. Trip progress is inferred from movement/straight-line calculations.

**Sub-check disposition:** Playback/pause/scrub/speed, entity history, alerts, and some state transitions exist. Jump-to-event, route/waypoint/zone/target/command/connection/data-source history are incomplete. `missionsRef` remains empty, so authoritative mission events/progress are not captured.

**Expected:** Event-sourced mission history from real telemetry/commands with causal identifiers and source timestamps.

**Root cause:** Snapshot recording was built before mission/command state integration.

**Risk / dependencies:** P0 false historical narrative; depends on route-state and command lifecycle. **Complexity:** Critical. **Order:** Phase 2 after mission-state ingestion.

**Acceptance:** A recorded mission replays aircraft/group/all progress, route and waypoint transitions, commands/ACKs, alerts, connections, and source failures with deterministic timing.

### 23. Advanced Filters

**Current behavior:** History can combine record, group, aircraft, event category, severity, and free-text filters in the client.

**Sub-check disposition:** Aircraft/swarm/category/severity/mission-record filters are partial. Time range, target, zone, operator, explicit mission, data source, command/ACK status, region, altitude, speed, state, route, waypoint, and loiter filters are missing. All filtering is client-side.

**Expected:** Composable indexed filters with scale-appropriate execution and clear active-filter state.

**Risk / dependencies:** P2 history usability/scale; requires richer event schema first. **Complexity:** High. **Order:** Phase 4.

**Acceptance:** All requested fields are queryable, combinations are deterministic, large histories remain responsive, and reset/empty/no-result states are tested.

### 24. History Pop-Ups

**Current behavior:** The history panel shows record metadata, replay controls, progress, and event time/message cards.

**Sub-check disposition:** Timestamp/event category/entity message are partial. Previous/new value, operator/source, event location/altitude, mission/route linkage, ACK state, related events, go-to-location, and replay-from-event are absent.

**Expected:** Structured event inspector with provenance, before/after state, causal links, map action, and replay action.

**Risk / dependencies:** P1 forensic/audit gap; depends on event schema. **Complexity:** High. **Order:** Phase 4.

**Acceptance:** Selecting an event opens a structured detail popup, centers the isolated replay map without disturbing live view, and starts replay from the event on request.

### 25. Map Darkness and Lighting

**Current behavior:** Operational readability is forced by disabling globe lighting, atmosphere, fog, and HDR. This removes Cesium day/night shading and the half-dark-world behavior by configuration.

**Sub-check disposition:** Day/night, sun/globe/terrain lighting, atmosphere, fog, HDR, and default readability are controlled statically. There is no HUD/Layers lighting control, imagery brightness control, or current visual runtime verification.

**Expected:** Readable default plus optional, explicit lighting modes that never silently obscure operational data.

**Risk / fix:** P2 UX/config gap. **Complexity:** Low. **Order:** Phase 5. Add an operational/solar-lighting mode control if solar context is genuinely required.

**Acceptance:** Default screenshots show uniform global readability; optional lighting is persisted and clearly labeled; overlays remain legible in both modes.

### 26. HUD CFG and Layers Controls

**Current behavior:** Persisted controls cover density, accent, panels/hints, alert filters, edit review, datum, barometer, snapping, map layers, labels, trails, guidance, clusters, airports, airspace, and grid.

**Sub-check disposition:** Most current binary features are connected through `hudConfig` and `MapWindow`. Missing or misplaced controls include lighting, trail retention/length, loiter geometry, elevation products, runway/airport-type filtering, replay retention/sampling, and authoritative guidance mode. Multi-option datum/barometer correctly use selectors rather than toggles.

**Expected:** Every configurable feature has one authoritative, persisted control at the correct scope; controls do not duplicate or lie.

**Risk / dependencies:** P1 operability gap. **Complexity:** Medium. **Order:** Add controls only after the underlying feature behavior is authoritative.

**Acceptance:** A control-to-consumer matrix and tests prove every control changes exactly one state path, persists, restores defaults, and handles unavailable data.

### 27. Military-Grade UI/UX

**Current behavior:** The interface uses a restrained dark tactical shell, compact typography, clear semantic borders, popup pin/drag/resize/maximize, collapsible sidebars, and dense operational layouts.

**Sub-check disposition:** Hierarchy, panel density, map overlay readability, selection/warning states, and large-screen use are substantially implemented. Remaining issues include blur/glass/shadow effects, 8-10 px text, mixed button affordances, incomplete focus/keyboard paths, color-only cues, and no reduced-motion/accessibility certification.

**Expected:** Stable, low-fatigue, accessible, keyboard-capable operational UI with no decorative consumer styling.

**Risk / fix:** P2 long-session and accessibility risk. **Complexity:** High. **Order:** Phase 5 after functional stabilization.

**Acceptance:** Design-token audit, WCAG contrast/focus checks, keyboard task runs, low-light/bright-imagery screenshots, and long-content/responsive tests pass without hiding information.

### 28. Color System

**Current behavior:** Friendly/idle aircraft use cyan/light blue, selected uses gold, warnings/RTB use amber, critical/hostile uses red, routes/guidance use cyan, zones vary by type, and panels use dark neutral tokens.

**Sub-check disposition:** Many entity and alert meanings exist. Unknown/neutral/suspect/hostile taxonomy is incomplete; timeline uses hash colors; accent choices can collide with warning/success; airport and idle blues overlap; cluster black is weak on dark backgrounds; datum values are not consistently semantic.

**Expected:** One documented semantic palette with non-color reinforcement and map-background contrast variants.

**Risk / dependencies:** P2 misinterpretation risk. **Complexity:** Medium. **Order:** Phase 5.

**Acceptance:** Token inventory has one meaning per color, state/icon/line pattern reinforcement, and contrast snapshots over light/dark/satellite/terrain imagery.

### 29. Iconography

**Current behavior:** A central `Icon` component supplies tactical UI symbols; map icons are generated by `iconCache`; aircraft use custom directional billboards.

**Sub-check disposition:** Core UI family and many hover/active/disabled states exist. Emoji zone icons, custom canvas icons, isolated custom SVGs, and varying stroke/fill styles remain. Tooltips exist for many icon-only controls but are not proven universal. No evidence supports claiming MIL-STD-2525 or NATO compliance.

**Expected:** A consistent, documented icon grammar with states, anchors, tooltips, and accessibility labels.

**Risk / fix:** P2 ambiguity/consistency risk. **Complexity:** Medium. **Order:** Phase 5.

**Acceptance:** Icon catalogue maps every action/entity to one family and state matrix; no emoji remain in operational controls; unknown icons have tooltip and accessible name.

### 30. Performance and Scalability

**Current behavior:** Aircraft use imperative Cesium billboard/polyline collections, pooled Cartesian objects, staggered trail/guidance/cluster updates, WebSocket RAF batching, 200 ms snapshots, worker-based airport parsing, camera-bounded facility/airspace budgets, and bounded trail/history counts.

**Sub-check disposition:** Re-render reduction, mouse throttling, batching, clustering, caching, and many listener cleanups exist. `requestRenderMode` is disabled, five-Hz full-fleet snapshots allocate new objects, history scans fleets and rewrites retained records, filters/lists are unvirtualized, geometry/history have no workers, and the production bundle is large. No 250-UAV profile exists.

**Expected:** Measured frame, latency, CPU, memory, network, and storage budgets at required fleet/telemetry scale.

**Risk / dependencies:** P1 scale failure risk. **Complexity:** High. **Order:** Phase 4 after state correctness.

**Acceptance:** Reproducible 250-aircraft and burst/loss scenarios meet agreed budgets; no listener/entity leaks after repeated mount/tool/popup cycles; IndexedDB retention remains bounded.

### 31. Regression Review

**Current behavior:** Unit tests and lint pass, and many previous visual issues have code-level mitigations. The working tree replaces major architecture and contains broad UI/map changes without a committed baseline.

**Sub-check disposition:** Static review covered map interactions, camera, selection, popups, routes, zones, timeline, orientation, terrain, altitude, layers, HUD, real-time updates, and swarm behavior. Fresh end-to-end interaction and live telemetry/command regression runs could not be completed.

**Verification blocker:** Browser runtime setup fails with `Cannot redefine property: process`; no live MAVLink endpoint/credentials/command authorization or stable pre-change baseline is available.

**Risk / dependencies:** P0 release confidence. **Complexity:** Critical testing effort. **Order:** Continuous, with a formal gate before merge/release.

**Acceptance:** The checklist below passes on a clean clone against a versioned baseline and a controlled real/SITL MAVLink source.

## Ranked Remaining Tasks

1. **P0:** Build authoritative MAVLink mission/command/vehicle state (`MISSION_CURRENT`, reached items, modes, ACK lifecycle, connection/source events).
2. **P0:** Correct global altitude architecture: source-specific vertical datums, global real terrain or explicit unavailability, known-point tests.
3. **P0:** Replace/harden custom zone topology and add complete polygon acceptance coverage.
4. **P0:** Implement route adherence/deviation and drive guidance from the authoritative current waypoint.
5. **P0:** Rebase timeline/history on authoritative mission and command events.
6. **P0:** Establish a committed baseline and execute full regression tests with a real/SITL endpoint.
7. **P1:** Finish Training Engine repository cleanup and reconcile stale documentation.
8. **P1:** Integrate versioned real airspace/runway/helipad geometry and data governance.
9. **P1:** Complete circular loiter state/geometry, then capability-gated non-circular modes.
10. **P1:** Unify transactional preview/save/cancel behavior across entity popups.
11. **P1:** Add continuous route terrain/zone preflight and command safety checks.
12. **P1:** Formalize supported 2D/2.5D modes and certify every layer in each.
13. **P1:** Profile and optimize 250-aircraft telemetry/history/rendering.
14. **P2:** Complete filters/history event inspector, elevation products, controls, colors, icons, accessibility, and responsive polish.

## Recommended Execution Plan

### Phase 1 - Integrity and Baseline

- Commit or split the current architecture replacement into reviewable changes.
- Remove stale generated/training artifacts and correct documentation.
- Define source/datum/provenance contracts for telemetry, terrain, geoid, imagery, facilities, and airspace.
- Fix zone topology and add non-visual geometry tests.
- Decide and document the supported map scene modes.

### Phase 2 - Authoritative Flight State

- Add MAVLink mission/current-waypoint/mode/command lifecycle reconciliation.
- Implement route adherence, deviation, active guidance, command validation, and telemetry-confirmed status.
- Stabilize stationary altitude/heading and certify orientation.
- Rebuild timeline capture on authoritative events.

### Phase 3 - Mission Planning Completeness

- Integrate real runway/airspace data and facility geometry.
- Implement circular loiter geometry/parameters and capability-gated non-circular holds.
- Unify popup edit transactions and durable drawing persistence.

### Phase 4 - Analysis and Scale

- Add continuous route elevation/clearance profile and remaining history filters/actions.
- Benchmark 250 aircraft and optimize snapshots, history indexing, virtualization, workers, and render scheduling.
- Certify routes, waypoints, facilities, zones, grid, and aircraft at zoom/DPI/scene-mode extremes.

### Phase 5 - Operational UI Certification

- Complete HUD/Layers control coverage after behavior is stable.
- Normalize colors and iconography, remove decorative remnants, and complete keyboard/accessibility work.
- Run low-light, bright-map, long-session, failure/no-data, and responsive acceptance suites.

## Task Dependencies

- **Altitude/datum provenance ->** route clearance, facility ground alignment, aircraft AGL, history/export correctness.
- **MAVLink mission state ->** route guidance, adherence, loiter confirmation, command history, mission progress, replay.
- **Zone topology ->** route/target validation and preflight safety.
- **Event schema ->** advanced filters, history popup detail, jump/replay actions, scalable storage.
- **Real datasets ->** facility alignment certification, airspace conflict checks, offline deployment acceptance.
- **Committed baseline ->** reliable regression attribution and release approval.

## Fix Before New Feature Work

1. Altitude/datum source correctness.
2. Route guidance/adherence state disconnect.
3. Zone fill topology and edge cases.
4. Timeline mission-state disconnect.
5. Uncommitted Training Engine/MAVLink migration baseline.

## Mock, Simulator, and Training Elements Still Requiring Removal or Clarification

- Stale claims in `docs/PROGRESS_REPORT.md` referencing deleted simulation/hybrid engines, placeholder EGM96, generated fleet, and route optimizer.
- Simulator-specific naming/text in `planning/plan_path_for_sim.py`; determine whether the operational planner is still needed, then rename rather than deleting useful planning logic.
- Generated duplicate `Code/dist`, `Code/public`, and `Code/node_modules` trees.
- `CameraFeed` synthetic HUD/satellite composition must be replaced by a real video source or explicitly labeled as synthetic/unavailable.
- Cesium NaturalEarthII and flat ellipsoid are valid degraded fallbacks, but must never be described as operational high-fidelity imagery/terrain.

## Real Data-Source Integrations Required

- Global terrain with declared vertical datum, coverage, resolution, version, and license.
- Versioned airspace/restricted/no-fly data with provenance and update process.
- Runway and helipad geometry, not only facility points.
- A licensed imagery source or a documented offline tile package; the current Google tile URL and hidden credits are not a production data-governance solution.
- Real camera/video endpoint if the camera feed remains an operational feature.
- Real/SITL MAVLink endpoint supporting the command and mission dialect/capabilities used by the UI.

## Runtime and Manual Verification Required

- Live MAVLink 1/2 decoding, reconnect, stale/removal, loss, malformed frame, signing policy, high-frequency burst, command ACK/reject/timeout.
- Stationary/flying/loiter/swarm aircraft at zoom and tilt extremes, antimeridian, high latitude, and telemetry gaps.
- Route upload/start/current item/reached/deviation/complete/fail and guidance advancement.
- All zone geometries, edit handles, closure methods, undo/review/apply/discard.
- Known altitude control points and missing/mixed terrain tiles in all datum modes.
- Airport/runway/heliport anchors over reference imagery in supported scene modes and DPI scales.
- Timeline record/reload/filter/replay at fleet and retention limits.
- Every HUD/Layers control after refresh and across popup/sidebar states.

## Regression-Test Checklist

- [ ] Clean clone/install/test/lint/build with no generated source drift.
- [ ] No aircraft appear without real telemetry; no stale aircraft survives timeout.
- [ ] Idle aircraft do not move, bounce, rotate, or recolor unexpectedly.
- [ ] Heading is correct in cardinal, tilted, antimeridian, and high-latitude cases.
- [ ] Trails and guidance remain distinct, aligned, toggleable, and gap-aware.
- [ ] Route upload, ACK, active waypoint, adherence, completion, and failure are visible and recorded.
- [ ] Target and loiter commands validate selection/zones and show ACK/reject/timeout.
- [ ] Routes/waypoints/zones/measurements retain alignment through zoom, tilt, DPI, and edits.
- [ ] Zone fill passes simple, concave, crossing, hole, multipolygon, antimeridian, large/small, opacity, and terrain cases.
- [ ] WGS84/EGM96/Combined values match control points and persist/export/import correctly.
- [ ] Airport/airspace/runway source, freshness, loading, no-data, and alignment are correct.
- [ ] Grid, terrain, imagery, lighting, and all layers work in every supported map mode.
- [ ] History captures telemetry, mission, command, alert, connection, and source events and replays deterministically.
- [ ] Multiple filters combine correctly on large histories.
- [ ] Popup pin/multi-open/drag/resize/maximize/save/cancel behavior has no overlap or data leakage regression.
- [ ] 250-aircraft load meets frame, CPU, memory, network, and storage budgets.
- [ ] Keyboard, focus, contrast, low-light, bright-map, and responsive layouts pass.

## Acceptance Criteria for Declaring the Original Prompt Complete

The original prompt may be declared complete only when all of the following are true:

1. Every traceability row is `Complete`; `Complete but Needs Improvement` is acceptable only for explicitly deferred non-operational polish agreed by stakeholders.
2. No active or silent mock/simulator/training fallback can create operational-looking state.
3. All operational data sources expose provenance, coverage, freshness, loading, unavailable, and failure states.
4. Aircraft position, altitude, orientation, route state, loiter state, and command status are telemetry/ACK authoritative.
5. WGS84/EGM96/Combined values pass known-point tolerances globally or explicitly report unavailable where real terrain is absent.
6. Zone topology passes the complete geometry matrix without missing or extra fill.
7. Routes, guidance, waypoints, facilities, grid, and overlays pass zoom/DPI/scene-mode alignment tests.
8. Timeline/history captures and deterministically replays all required entity, mission, command, alert, connection, and source events.
9. Every configurable feature has one connected and persisted control; no control is decorative.
10. Real/SITL end-to-end tests, failure/no-data tests, 250-aircraft performance tests, and the regression checklist pass on a clean committed baseline.
