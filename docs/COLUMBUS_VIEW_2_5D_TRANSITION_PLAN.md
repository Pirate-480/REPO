# Operational Map Transition Plan: Cesium Columbus View (2.5D)

Plan date: 2026-07-30  
Repository: `C:\Users\PC_9667\Desktop\suru_cc`  
Baseline branch: `proto-1.0.0`  
Baseline commit: `7a8dde25b47770f401f0aaabac100b9cbb9a1340`  
Status: **PLAN ONLY — NOT IMPLEMENTED OR RUNTIME-VERIFIED**

Companion documents:

- [Comprehensive mapping-system architecture audit](mapping-system-architecture-audit.md)
- [Mapping runtime verification plan](mapping-runtime-verification-plan.md)

## 1. Executive decision

The target state is for the main operational map owned by
`Code/frontend/src/hooks/useCesiumViewer.js` to start directly in
`Cesium.SceneMode.COLUMBUS_VIEW`. Cesium defines Columbus View as a perspective
2.5D scene: the map is projected onto a plane while objects with non-zero
height remain above it. This is different from `SCENE2D`, which is an
orthographic top-down map, and different from the current main-map default,
`SCENE3D`.

The transition should preserve the current operational data model, provider
chain, terrain/datum pipeline, layer set, telemetry authority, drawing stores,
and command workflows. The work is primarily a viewer, camera, interaction,
visibility, and verification migration. It is not a rewrite to Leaflet,
MapLibre, OpenLayers, or another rendering engine.

The recommended rollout is:

1. establish a reproducible 3D baseline;
2. prove the Columbus-specific camera and terrain contracts in a bounded spike;
3. add a startup-only scene policy and a rollback switch;
4. migrate camera and pointer behavior;
5. certify every layer and screen-space overlay;
6. run automated, visual, real-mouse, performance, and memory acceptance;
7. make Columbus View the production default;
8. remove the temporary 3D rollback path only after an agreed stability period.

Do **not** begin by changing only the `Cesium.Viewer` constructor. That would
make the canvas report Columbus View while leaving globe-rotation pan math,
camera-height heuristics, focus/follow behavior, picking fallbacks, and
screen-space selection insufficiently validated.

## 2. Verified current baseline

### 2.1 Viewer ownership

The current checkout has two separate Cesium viewers:

| Surface | Owner | Current scene mode | Current terrain |
|---|---|---|---|
| Main operational map | `Code/frontend/src/hooks/useCesiumViewer.js` | Implicit Cesium default, `SCENE3D` | Ellipsoid placeholder, then asynchronously resolved terrain |
| Mission replay map | `Code/frontend/src/components/MissionHistoryPanel.jsx` | Explicit `Cesium.SceneMode.COLUMBUS_VIEW` | `EllipsoidTerrainProvider` |

The replay viewer is useful evidence that Cesium 1.143.0, the current build
pipeline, imagery provider, replay polylines, replay points, and labels can
render in Columbus View. It is **not** proof that the operational viewer is
ready: replay does not install the main terrain chain, operational layers,
custom interaction model, follow camera, airport/airspace view culling, or the
continuous aircraft hot path.

### 2.2 Main-view construction

`useCesiumViewer` currently:

- constructs the viewer without `sceneMode`, so Cesium starts in `SCENE3D`;
- starts with `EllipsoidTerrainProvider`;
- asynchronously installs imagery and terrain from
  `Code/frontend/src/engine/cesiumProviders.js`;
- wraps sources with `Code/frontend/src/engine/regionFilteredProviders.js`;
- keeps continuous rendering because aircraft move continuously;
- disables atmosphere, fog, lighting, HDR, and the standard Cesium widgets;
- enables terrain collision and terrain depth testing through
  `applyTerrainAwareCameraSettings`;
- disables Cesium rotate, tilt, translate, and look;
- leaves wheel and pinch zoom enabled with zero zoom inertia;
- frames `GEODESY_CONFIG.initialView` with `camera.lookAt`, then restores the
  identity camera transform;
- owns provider replacement, resize, prewarm listeners, cleanup, and viewer
  destruction.

These responsibilities must remain in one lifecycle owner after the
transition.

### 2.3 Camera and pointer behavior

The operational interaction contract is custom:

- middle-drag is the only map-pan gesture;
- middle single-click and middle double-click also have operational meanings;
- left-drag is selection-box behavior only when Select is active;
- left-drag in normal mode is intentionally a no-op;
- right-click is entity-aware context/cancel behavior;
- wheel and pinch zoom;
- Arrow Up/Down changes pitch;
- Center/Follow uses `camera.lookAt`;
- multi-point focus uses `camera.flyToBoundingSphere`.

`Code/frontend/src/hooks/usePointerActions.js` implements middle-drag by:

1. picking an ellipsoid anchor;
2. picking the current ellipsoid point under the cursor;
3. computing a rotation axis from two Earth-centered Cartesian vectors;
4. rotating camera position, direction, up, and right.

That is intentionally globe-oriented math. Columbus View has a projected map
plane and Cesium has a separate translate path for it. The current custom
rotation must not be carried over unchanged.

`Code/frontend/src/hooks/useCameraTiltControl.js` directly calls
`camera.setView` with `camera.position`, heading, a clamped pitch, and zero
roll. Its behavior must be demonstrated in Columbus View before it is retained.

### 2.4 Picking and screen transforms

`Code/frontend/src/engine/cesiumInteraction.js` is the shared boundary for:

- latitude/longitude to Cartesian conversion;
- terrain-first ground picking;
- `camera.pickEllipsoid` fallback;
- ground elevation;
- world-to-window projection;
- pixel-distance hit tests;
- aircraft display height.

In the installed Cesium 1.143.0 source, `camera.pickEllipsoid` is
scene-mode-aware: in Columbus View it intersects the projected map and
unprojects the result. This means the function name is misleading but the API
itself is not automatically 3D-only. The application still must verify the
combined `globe.pick` → `pickEllipsoid` fallback at all supported pitch and
terrain states.

### 2.5 View-dependent loading and rendering

Several systems derive behavior from camera state:

- `Code/frontend/src/engine/imageryPrefetch.js` uses
  `camera.computeViewRectangle`;
- `Code/frontend/src/components/AirportLayer.jsx` uses
  `computeViewRectangle` and `positionCartographic.height`;
- `Code/frontend/src/components/AirspaceLayer.jsx` uses
  `computeViewRectangle`;
- `Code/frontend/src/components/GraticuleLayer.jsx` uses
  `computeViewRectangle` and camera height;
- label visibility and airport marker budgets use camera height;
- `Code/frontend/src/components/CesiumLabelOverlay.jsx`,
  `TargetGoToButton.jsx`, lasso selection, hover, and cluster calculations use
  world-to-window coordinates.

Every one of these paths needs a Columbus View acceptance case. A valid scene
mode alone does not prove correct data loading or hit-testing.

### 2.6 Naming constraint

`Code/frontend/src/config/hudConfig.js` already defines `MAP_MODE` with
`auto`, `online`, and `offline`. That setting selects imagery/terrain delivery;
it does not select a Cesium scene. The transition must not overload
`mapMode`, “map mode,” or the existing UI label with scene-mode semantics.

Use explicit terms:

- **map source mode** for `auto` / `online` / `offline`;
- **scene mode** or **view mode** for `SCENE3D` / `COLUMBUS_VIEW`.

## 3. Target architecture

### 3.1 Production target

The production operational viewer should have these properties:

- created with `sceneMode: Cesium.SceneMode.COLUMBUS_VIEW`;
- created with an explicit projection decision;
- no user-triggered morph animation during normal operations;
- provider and datum behavior identical to the verified main-map contract;
- middle-drag translates the projected map while preserving click/double-click
  semantics;
- camera pitch remains bounded and operationally useful;
- Center, Follow, multi-point focus, and initial framing are mode-aware;
- all ground drawings remain aligned with loaded terrain;
- aircraft, mission routes, predictions, and centroids preserve non-zero
  altitude;
- layer culling and prefetch use a shared, tested viewport contract;
- screen-space selection and DOM overlays match the rendered pixels;
- the mission replay viewer uses the same explicit scene/projection policy
  where practical;
- the temporary rollback switch can select `SCENE3D` only at application
  startup.

### 3.2 Projection decision

Cesium 1.143.0 defaults Columbus View to `GeographicProjection`. The first
implementation should make that choice explicit:

```js
sceneMode: Cesium.SceneMode.COLUMBUS_VIEW,
mapProjection: new Cesium.GeographicProjection(Cesium.Ellipsoid.WGS84),
```

Reasons:

- it matches Cesium's current default instead of introducing a second behavior
  change at the same time as the scene transition;
- the application and airport pyramid already reason in latitude/longitude and
  equirectangular bounds;
- it keeps the transition reversible and makes the projection contract visible
  in source.

`WebMercatorProjection` should be evaluated as a separate, evidence-driven
decision only if the product requires Web Mercator planar geometry or visual
alignment semantics. It must not be introduced merely because the imagery
URLs use XYZ/Web Mercator tiles; Cesium already reprojects imagery through its
rendering pipeline.

The projection choice is construction-time policy. Do not persist a mutable
projection in the HUD and do not try to swap projection on an existing scene.

### 3.3 Startup policy and rollback

Add a narrowly scoped scene policy with two allowed values:

- `columbus` — production target and eventual default;
- `3d` — temporary rollback/diagnostic path.

Recommended configuration precedence during rollout:

1. a validated build-time environment value such as
   `VITE_CESIUM_SCENE_MODE`;
2. a checked-in default of `columbus`.

Do not add it to `gcs.hud-config.v1` unless product requirements later demand
an operator-facing choice. A startup-only policy avoids:

- destroying and recreating the viewer during a mission;
- migrating live Cesium entities and primitive collections between viewers;
- handling input during morph animations;
- persisting different map behavior per browser unexpectedly;
- confusing scene choice with online/offline source choice.

After the stabilization window, remove the 3D branch and its environment
override if Columbus View is confirmed as the sole supported operational mode.

### 3.4 Minimal ownership boundaries

Retain the existing composition shape:

```text
MapWindow
  -> useCesiumViewer
       -> viewer construction and scene policy
       -> providers and terrain
       -> controller configuration
       -> initial camera
       -> lifecycle/cleanup
  -> MapLasso
       -> operational pointer semantics
  -> operational Cesium layers
```

Introduce one small camera/viewport boundary only where reuse justifies it.
Recommended responsibilities:

- scene-policy validation: existing configuration layer or a small new
  `Code/frontend/src/config/cesiumScene.js`;
- mode-aware initial/focus/pan/scale helpers: a small new
  `Code/frontend/src/engine/cesiumCamera.js`;
- ground picking and world/screen conversion: continue in
  `Code/frontend/src/engine/cesiumInteraction.js`.

Avoid a parallel map abstraction, duplicate viewer wrapper, or generalized
multi-engine interface. The target still uses Cesium.

## 4. Scope

### 4.1 In scope

- main viewer scene mode and projection;
- camera initialization, pan, zoom, pitch, Center, Follow, and geometry focus;
- ground picking and coordinate/elevation readout;
- selection, hover, context actions, drawing, editing, and pinpoint capture;
- imagery, terrain, prewarm, region filters, and zoom ceiling;
- every layer mounted by `MapWindow`;
- screen-space DOM overlays and clustering;
- replay viewer policy alignment;
- configuration, diagnostics, tests, documentation, rollout, and rollback;
- performance, memory, network, and real-mouse acceptance.

### 4.2 Out of scope

- replacing Cesium;
- changing telemetry or command transports;
- changing planner REST/WebSocket contracts;
- changing `[latitude, longitude]` application storage;
- changing GeoJSON axis order;
- changing vertical datum policy;
- creating a new basemap or terrain dataset;
- implementing `SCENE2D`;
- adding 3D Tiles, buildings, photogrammetry, or glTF aircraft;
- redesigning Fleet, drawing, mission, or command UI;
- fixing unrelated audit findings unless they block Columbus acceptance.

## 5. Non-negotiable invariants

The implementation must preserve:

1. `[latitude, longitude]` inside frontend application state.
2. Longitude-first conversion at Cesium and GeoJSON boundaries.
3. WGS84 ellipsoid height for Cesium rendering.
4. EGM96 MSL as the operator display convention.
5. Existing imagery/terrain source precedence and offline behavior.
6. Region filtering and zoom-ceiling enforcement before disallowed fetches.
7. Attribution visibility for licensed active sources.
8. Bounded tile, sampling, history, trail, primitive, and request state.
9. Imperative high-frequency aircraft updates outside React render state.
10. Drawing and Fleet persistence contracts.
11. Middle single-click, middle double-click, middle-drag, right-click, and
    left-selection semantics.
12. Viewer/provider cleanup on replacement or unmount.
13. No claim of UAV/backend integration from map rendering alone.

## 6. Delivery phases

### Phase 0 — Freeze the baseline and define evidence

#### Objectives

- make current 3D behavior reproducible;
- capture the evidence needed for an honest before/after comparison;
- prevent a visually pleasing Columbus result from hiding functional
  regressions.

#### Tasks

1. Record the exact Git branch, commit, dirty-worktree summary, Node version,
   browser versions, GPU/driver, display resolution, device-pixel ratio, and
   map-source environment.
2. Run the existing frontend unit suite and production build.
3. Capture 3D baseline screenshots at:
   - initial load;
   - top-down operational view;
   - the minimum and maximum supported pitch;
   - close terrain view;
   - Turkey-wide view;
   - selected aircraft with trail and route;
   - active zone/route/measurement edit;
   - airport labels;
   - coordinate graticule;
   - mission replay.
4. Record interaction video with a physical mouse for middle click, middle
   double-click, middle-drag, wheel zoom, right-click, left selection, lasso,
   and edit-handle drag.
5. Record baseline metrics for the workloads in Section 12.
6. Save network logs for `auto`, `online`, and `offline`.
7. Define a structured evidence folder outside production source or in the
   project-approved test-artifact location. Do not commit large captures unless
   repository policy explicitly requires it.

#### Exit gate

- baseline build/tests are either green or every pre-existing failure is
  recorded;
- every planned after-state comparison has a baseline;
- no source transition begins with an unknown dirty-worktree overlap.

### Phase 1 — Run a Columbus feasibility spike

#### Objective

Resolve the high-risk Cesium behavior with a disposable or feature-gated spike
before production interaction code is refactored.

#### Spike configuration

Use the operational viewer options, not the replay viewer's reduced options:

- `COLUMBUS_VIEW`;
- explicit `GeographicProjection`;
- ellipsoid placeholder followed by real resolved terrain;
- operational imagery;
- `requestRenderMode:false`;
- terrain collision and depth testing;
- the operational camera limits;
- representative entity and primitive types.

#### Experiments

1. **Scene startup**
   - confirm `viewer.scene.mode === Cesium.SceneMode.COLUMBUS_VIEW` immediately
     after construction;
   - confirm there is no visible startup morph;
   - confirm the scene is not constructed with `scene3DOnly:true`.
2. **Terrain**
   - load local/regional and global terrain paths;
   - verify ground mesh, terrain exaggeration value, depth testing, and
     collision;
   - inspect steep terrain at multiple pitches.
3. **Camera**
   - test `setView` to a position/orientation;
   - test `setView` to a rectangle;
   - test `lookAt` plus identity-transform reset;
   - test `flyToBoundingSphere`;
   - verify `positionCartographic.height`, heading, pitch, and roll during
     translation, zoom, and focus.
4. **Picking**
   - compare `globe.pick`, `camera.pickEllipsoid`, `scene.pick`,
     `scene.drillPick`, and `SceneTransforms.worldToWindowCoordinates`;
   - repeat before terrain tiles load, after load, over mountains, over sea,
     near the view edge, and at minimum pitch.
5. **Rendering**
   - verify Entity polygons, classified polygons, ground-clamped polylines,
     billboards with `CLAMP_TO_GROUND`, altitude billboards, primitive
     polylines, labels, and custom data sources.
6. **Viewport**
   - verify `computeViewRectangle` at top-down and oblique pitches;
   - exercise antimeridian and the graticule's supported latitude envelope;
   - compare camera height with actual visible geographic span.
7. **Input**
   - test Cesium native Columbus translation using
     `enableTranslate:true`,
     `translateEventTypes:Cesium.CameraEventType.MIDDLE_DRAG`, and zero
     translation inertia;
   - verify that the application can still distinguish middle click,
     double-click, and drag.

#### Required decision record

At spike completion, record:

- explicit projection choice;
- native versus application-owned Columbus pan;
- exact pitch/range representation used by Center and Follow;
- whether terrain-first picking works at every supported pitch;
- whether any layer primitive must change;
- camera-height versus ground-clearance metric used for thresholds;
- any Cesium limitation that changes acceptance scope.

#### Exit gate

The spike must prove a viable path for real terrain, the custom middle-button
contract, Center/Follow, ground picking, and altitude rendering. If any of
those fails, stop and revise the design before modifying all layers.

### Phase 2 — Add scene policy and construct the viewer correctly

#### Primary files

- `Code/frontend/src/hooks/useCesiumViewer.js`
- `Code/frontend/src/config/index.js`, or proposed
  `Code/frontend/src/config/cesiumScene.js`
- `Code/frontend/src/components/MissionHistoryPanel.jsx`

#### Tasks

1. Define a validated application scene-policy value.
2. Map only recognized policy strings to Cesium constants.
3. Default to `columbus` for the transition branch.
4. Pass `sceneMode` and `mapProjection` directly to the main
   `Cesium.Viewer` constructor.
5. Keep `sceneModePicker:false`.
6. Keep `scene3DOnly` false or unset.
7. Emit one structured development diagnostic containing:
   - requested scene policy;
   - actual `viewer.scene.mode`;
   - projection class;
   - imagery tier;
   - terrain source/provenance.
8. Do not include credentials, signed URLs, full provider objects, or large
   scene graphs in logs.
9. Align replay with the same explicit projection helper so operational and
   replay maps do not silently diverge.
10. Preserve the current provider hot-swap, credit visibility, resize, prewarm,
    and teardown effects.

#### Acceptance

- Columbus is active at the first rendered frame;
- 3D rollback works only after a reload;
- invalid override values fall back safely and produce a bounded warning;
- changing map source does not recreate the viewer or reset the camera;
- unmount still destroys the viewer and clears terrain/prewarm state.

### Phase 3 — Replace globe-rotation pan with Columbus translation

#### Primary files

- `Code/frontend/src/hooks/usePointerActions.js`
- `Code/frontend/src/components/MapLasso.jsx`
- `Code/frontend/src/hooks/useLeftClickTool.js`
- `Code/frontend/src/hooks/useMapInteractions.js`
- `Code/frontend/src/hooks/useCesiumViewer.js`

#### Recommended design

Use Cesium's Columbus-specific translation path for the actual camera
movement:

```js
ctrl.enableTranslate = true;
ctrl.translateEventTypes = Cesium.CameraEventType.MIDDLE_DRAG;
ctrl.inertiaTranslate = 0;
```

Continue using application handlers to classify the gesture and run
operational click/double-click behavior. Remove
`rotateCameraToKeepGroundAnchor` from the Columbus path. If the temporary 3D
rollback remains, isolate its old pan behavior behind the explicit scene
policy; do not branch on incidental camera values.

#### Gesture state machine

Define one shared middle-button gesture state:

```text
IDLE
  -> PRESSED
       -> RELEASED under threshold: pending single click
       -> second release in time/distance threshold: double click
       -> movement beyond threshold: DRAGGING
  -> IDLE
```

Rules:

- the native camera may translate only after physical middle movement;
- crossing the drag threshold cancels pending click behavior;
- a completed drag never places a target and never opens the command menu;
- a single click remains delayed only as long as required to distinguish a
  double-click;
- right-click or tool cancellation clears pending middle gesture state;
- losing window focus, pointer cancellation, or canvas teardown cannot leave
  `pan-active` styling stuck;
- left-drag remains non-pan behavior;
- drawing/edit-handle owners retain priority.

#### Alternative

If the spike proves that native translation cannot coexist with the click
classifier, implement application-owned projected-plane translation using
camera rays and the Columbus map plane. Keep that math in
`cesiumCamera.js`, use reusable scratch objects, and test it independently.
Do not adapt the existing ECEF cross-product rotation by trial and error.

#### Acceptance

- a point under the cursor stays visually stable during middle-drag within the
  chosen tolerance;
- no lateral drift accumulates after repeated opposite drags;
- behavior is consistent at top-down and maximum operational tilt;
- drag speed is usable at near, regional, and country-wide scales;
- middle click and double-click have zero false dispatch after a drag;
- drag continues or cancels predictably when the pointer crosses the canvas
  boundary;
- Chrome and Edge physical-mouse evidence passes.

### Phase 4 — Make camera framing and scale scene-aware

#### Primary files

- `Code/frontend/src/hooks/useCesiumViewer.js`
- `Code/frontend/src/hooks/useCameraTiltControl.js`
- `Code/frontend/src/components/MapWindow.jsx`
- proposed `Code/frontend/src/engine/cesiumCamera.js`
- `Code/frontend/src/config/geodesy.js`
- `Code/frontend/src/config/index.js`

#### 4.1 Initial view

Replace implicit globe-oriented initialization with one named helper that:

1. accepts target latitude/longitude, desired visible scale, heading, and
   pitch;
2. samples or safely falls back for target ground height;
3. frames the target in Columbus View;
4. restores the identity transform if `lookAt` is used;
5. verifies finite camera vectors and a valid view rectangle;
6. requests a render only when needed.

Keep `GEODESY_CONFIG.initialView` as the geographic source. Rename
`rangeMeters` only if the implementation proves it no longer represents the
same visual quantity. If a new projected scale is required, migrate the config
explicitly instead of silently reinterpreting 650,000.

#### 4.2 Center and Follow

Move the `MapWindow` camera math into a tested helper. Center and Follow must:

- target loaded terrain height when available;
- preserve the operator's current visual scale;
- retain bounded minimum/default/maximum behavior;
- avoid resetting zoom on every follow tick;
- avoid leaving a non-identity transform;
- avoid changing heading unless the product intentionally requests it;
- tolerate temporarily unavailable terrain;
- stop following cleanly when selection changes or the aircraft disappears.

The current approximation derives range from
`positionCartographic.height / sin(|pitch|)`. Treat that formula as a
3D-specific candidate until the spike proves it accurately represents
Columbus scale.

For Follow, do not call a heavy camera flight or allocate new Cesium objects
on every telemetry tick. Reuse scratch values and update only the camera fields
required to keep the target framed.

#### 4.3 Multi-point focus

Validate `flyToBoundingSphere` for projected geometry. If it produces unstable
range or pitch, compute a geographic rectangle from valid points and use the
tested Columbus rectangle framing path. Required cases:

- one point;
- two identical points;
- a small route;
- a large polygon;
- antimeridian-crossing geometry;
- invalid or partially missing coordinates.

#### 4.4 Tilt

Preserve the current operator contract:

- Arrow Up/Down;
- time-based rate;
- no key-repeat dependency;
- pitch bounded between the approved limits;
- roll forced or corrected to the approved value.

Change the implementation if direct `setView` with `camera.position` does not
preserve the projected ground target. The preferred behavior is to tilt around
the screen-center ground anchor, not to make the map slide away while the
operator changes pitch.

#### 4.5 Scale vocabulary

Introduce explicit helper names for:

- camera altitude above ellipsoid;
- loaded terrain height below camera;
- camera ground clearance;
- focus range;
- visible geographic span.

Do not use one value interchangeably for airport density, label thresholds,
focus range, and collision clearance without tests showing the equivalence.

#### Acceptance

- initial target is centered and within the intended country-scale envelope;
- Center and Follow preserve scale within the approved tolerance;
- Follow remains zoomable;
- geometry focus includes every valid point with expected padding;
- tilt preserves center and does not expose invalid blank regions;
- camera never becomes NaN, points away indefinitely, or remains in a
  non-identity transform;
- rollback 3D behavior remains unchanged while the rollback path exists.

### Phase 5 — Certify the terrain, altitude, and picking contract

#### Primary files

- `Code/frontend/src/engine/cesiumInteraction.js`
- `Code/frontend/src/engine/terrainSampling.js`
- `Code/frontend/src/engine/verticalDatum.js`
- `Code/frontend/src/engine/datumTerrainProvider.js`
- `Code/frontend/src/engine/fallbackTerrainProvider.js`
- `Code/frontend/src/engine/cesiumProviders.js`
- `Code/frontend/src/hooks/useTerrainHeight.js`

#### Tasks

1. Keep `latLngToCartesian` and the vertical-datum conversion path unchanged
   unless a failing test identifies a real defect.
2. Add an explicit ground-pick result type in comments/tests:
   - geographic coordinate;
   - render/ellipsoid height when known;
   - operator elevation when real terrain is known;
   - pick source/provenance;
   - unavailable state.
3. Verify terrain-first picking in Columbus View.
4. Verify the mode-aware `camera.pickEllipsoid` fallback returns a geographic
   map point and does not fabricate terrain elevation.
5. Clear the short pick memo whenever viewer identity or scene policy changes.
6. Verify `globe.getHeight` and terrain sampling at the same coordinate agree
   within the provider/LOD tolerance selected by the test owner.
7. Verify `depthTestAgainstTerrain` with:
   - ground-clamped icons;
   - aircraft behind a ridge;
   - altitude route segments;
   - labels configured to ignore depth.
8. Confirm filtered or ellipsoid-only coverage continues to display elevation
   as unavailable rather than false zero.
9. Do not change EGM96/EGM2008 conversions merely to make visual alignment look
   better. Investigate source datum, sampled height, and projection
   independently.

#### Test locations

Add or extend focused tests near:

- `Code/frontend/src/engine/cesiumInteraction.test.js` — proposed if absent;
- `Code/frontend/src/engine/terrainSampling.test.js`;
- `Code/frontend/src/engine/verticalDatum.test.js` — proposed; no dedicated
  vertical-datum test file exists in the baseline;
- provider/fallback/datum tests already present in the engine test set.

#### Acceptance

- cursor coordinate follows the visible ground at all supported pitches;
- cursor altitude is real or unavailable, never invented;
- target, GCS, airport, marker, drawing vertex, and edit-handle picks land on
  the rendered feature;
- aircraft altitude remains visibly non-zero;
- known datum fixtures remain unchanged from the 3D baseline;
- no new terrain request loop or unbounded sampling queue appears.

### Phase 6 — Migrate view-dependent loading and prewarm

#### Primary files

- `Code/frontend/src/engine/imageryPrefetch.js`
- `Code/frontend/src/components/AirportLayer.jsx`
- `Code/frontend/src/components/AirspaceLayer.jsx`
- `Code/frontend/src/components/GraticuleLayer.jsx`
- `Code/frontend/src/engine/airportData.js`

#### Tasks

1. Create one tested function that obtains a usable geographic viewport from
   the active camera.
2. Use `computeViewRectangle` when valid.
3. Define fallback behavior for:
   - strongly oblique camera;
   - blank/off-map pixels;
   - antimeridian crossing;
   - degenerate rectangle;
   - view outside supported latitude.
4. Normalize longitude ranges without turning an antimeridian view into a
   near-global request.
5. Keep imagery prewarm at the current bounded center/coarser levels and
   existing total/per-level ceilings.
6. Keep airport request filtering before tile fetch.
7. Recalibrate camera-height thresholds only from captured Columbus evidence.
8. Verify the graticule's line height does not create a floating sheet,
   terrain z-fighting, or label drift.
9. Ensure camera-change listeners remain throttled/debounced and are removed on
   cleanup.

#### Acceptance

- panning into a new area loads the expected imagery, airports, and airspace;
- no invisible hemisphere/world-scale prefetch occurs;
- antimeridian requests are split correctly;
- `offline` produces no external imagery/terrain requests;
- marker and label budgets remain bounded;
- graticule lines and labels correspond to the displayed projection;
- moving the camera does not multiply listeners or repeat identical fetches.

### Phase 7 — Layer-by-layer compatibility work

Every layer must be evaluated independently. “Cesium supports Columbus View”
is not an acceptance result.

| Layer/system | Source file | Columbus-specific verification/adaptation |
|---|---|---|
| Zones | `Code/frontend/src/components/ZoneDrawLayer.jsx` | Classified faces, terrain border, preview, invalid/self-crossing feedback, selection IDs |
| Routes | `Code/frontend/src/components/RouteDrawLayer.jsx` | Ground-clamped visible/underlay/hit lines, vertices, draft preview |
| Mission routes | `Code/frontend/src/components/MissionRouteLayer.jsx` | True-altitude segments, followed/planned distinction, waypoint labels, depth |
| Targets | `Code/frontend/src/components/TargetLayer.jsx` | Ground clamp, label anchoring, pick ID, hover action |
| GCS | `Code/frontend/src/components/GcsLayer.jsx` | Marker, coverage geometry, selection, conflict state |
| Fleet conflicts | `Code/frontend/src/components/FleetConflictLayer.jsx` | Lines, points, zones, labels, classification |
| Measurements | `Code/frontend/src/components/MeasureLayer.jsx` | Line/radius/area geometry, wide hit targets, labels, preview |
| Markers | `Code/frontend/src/components/MarkerLayer.jsx` | Ground clamp, labels, pick accuracy |
| Airports | `Code/frontend/src/components/AirportLayer.jsx` | View culling, terrain lock, drift during LOD, hover, click, label threshold |
| Airspaces | `Code/frontend/src/components/AirspaceLayer.jsx` | View culling, polygon classification, dashed border, cap |
| Graticule | `Code/frontend/src/components/GraticuleLayer.jsx` | Projection alignment, longitude wrapping, line height, label visibility |
| Edit handles | `Code/frontend/src/components/DrawingEditHandlesLayer.jsx` | Drag ground pick, handler ownership, no lasso leak-through |
| Aircraft | `Code/frontend/src/components/AircraftLayer.jsx` | Altitude position, heading icon, selection ring, trails, guidance, clustering |
| Fleet trails | `Code/frontend/src/components/FleetTrailLayer.jsx` | Centroid altitude/ground policy, bounded history, line visibility |
| Dive prediction | `Code/frontend/src/components/DivePredictionLayer.jsx` | Altitude path, predicted impact, depth and label |
| Swarm centroids | `Code/frontend/src/components/SwarmCentroidLayer.jsx` | Position, label, selection, overlap |
| Target ping | `Code/frontend/src/components/TargetPingLayer.jsx` | Transient ground location |
| Pinpoint capture | `Code/frontend/src/components/PinpointCaptureLayer.jsx` | One-shot pick and handler priority |
| DOM labels | `Code/frontend/src/components/CesiumLabelOverlay.jsx` | World-to-window alignment, viewport clipping, cleanup |
| Target action | `Code/frontend/src/components/TargetGoToButton.jsx` | Screen anchor, viewport edges, no stale hover |
| Replay | `Code/frontend/src/components/MissionHistoryPanel.jsx` | Projection parity, track framing, provider cleanup |

#### Required scenarios per layer

For each applicable layer:

1. create/show;
2. hide/show;
3. select/hover;
4. edit or update;
5. camera translate;
6. wheel zoom;
7. top-down pitch;
8. maximum operational tilt;
9. terrain unavailable then available;
10. delete/teardown;
11. remount viewer or reopen panel;
12. inspect CPU/GPU/object counts for leaks.

#### Layer exit gate

Maintain a signed matrix with one of:

- pass unchanged;
- adapted and passed;
- intentionally unsupported with product approval.

No layer may be omitted because it defaults off. This specifically includes
airspace, graticule, and Fleet trails.

### Phase 8 — Screen-space correctness and clustering

#### Primary files

- `Code/frontend/src/engine/cesiumInteraction.js`
- `Code/frontend/src/hooks/useLeftClickTool.js`
- `Code/frontend/src/hooks/usePointerActions.js`
- `Code/frontend/src/components/AircraftLayer.jsx`
- `Code/frontend/src/components/CesiumLabelOverlay.jsx`
- `Code/frontend/src/components/TargetGoToButton.jsx`
- `Code/frontend/src/components/AirportLayer.jsx`

#### Tasks

1. Verify one canonical world-to-window helper is used for the same rendered
   height as the target feature.
2. Reject points with undefined/non-finite window coordinates.
3. Define how behind-camera and off-projection points are excluded.
4. Test selection boxes at each supported pitch.
5. Test hover distance against the actual billboard pixel.
6. Test cluster grid membership while translating and tilting.
7. Verify labels and action buttons are hidden or clipped when their anchors
   leave the usable viewport.
8. Ensure post-render listeners do not call React state setters every frame
   when the visible value did not change.
9. Preserve the current hot-path rule: aircraft movement and cluster primitive
   updates remain imperative.

#### Acceptance

- lasso contains exactly the features whose rendered anchors intersect the
  selection policy;
- hover is not offset from ground or altitude billboards;
- cluster membership does not oscillate from stale screen positions;
- DOM labels do not remain at old pixels after pan/focus;
- no NaN CSS coordinates or detached overlay nodes accumulate.

### Phase 9 — Replay consolidation

#### Primary file

- `Code/frontend/src/components/MissionHistoryPanel.jsx`

#### Tasks

1. Reuse the explicit Columbus scene/projection policy.
2. Decide deliberately whether replay remains ellipsoid-only or adopts the
   operational terrain provider. Do not silently change it as part of main-map
   migration.
3. Keep replay's `requestRenderMode:true` and explicit `requestRender` calls
   unless profiling demonstrates a defect.
4. Preserve recorded-aircraft altitude conversion.
5. Verify rectangle framing under the chosen projection.
6. Fix provider cleanup if an imagery promise resolves after unmount before
   calling replay parity complete.
7. Confirm opening/closing replay repeatedly does not leak viewers, WebGL
   contexts, providers, data sources, or event listeners.

#### Acceptance

- replay and operational map use a documented common projection;
- replay tracks and points are aligned;
- repeated panel lifecycle is bounded;
- the independent replay terrain decision is visible in documentation/UI where
  necessary.

### Phase 10 — Configuration, UI, diagnostics, and terminology

#### Primary files

- `Code/frontend/src/config/hudConfig.js`
- `Code/frontend/src/config/index.js`
- `Code/frontend/src/components/MapWindow.jsx`
- map-source controls in the Side Panel
- `Code/frontend/src/index.css`
- environment examples and deployment documentation, if present

#### Tasks

1. Preserve `MAP_MODE` as source delivery only.
2. Name the new startup value `sceneMode`, `cesiumSceneMode`, or
   `operationalViewMode`; do not call it `mapMode`.
3. Do not add a scene picker to the production HUD for a mandatory transition.
4. During rollout, show scene/projection in development diagnostics or a
   bounded diagnostic panel.
5. Update operator-facing help so “2.5D” describes the view, not the accuracy
   of terrain or UAV altitude.
6. Keep map-source attribution visible and unobstructed in Columbus View.
7. Document the rollback environment value and planned removal date/criterion.
8. If configuration is added to local storage despite this plan, increment the
   HUD config version, normalize legacy values, and test corrupted storage.

#### Acceptance

- operators cannot confuse offline/online with 3D/2.5D;
- production starts predictably in Columbus View;
- invalid configuration is safe;
- attribution remains readable;
- diagnostic output is useful, sanitized, and bounded.

### Phase 11 — Automated testing

#### Unit tests

Add focused tests for pure policy/math:

- scene policy normalization and default;
- projection selection;
- geographic rectangle normalization;
- antimeridian splitting;
- camera scale/clearance calculations;
- Center/Follow range bounds;
- gesture state transitions;
- finite-coordinate guards;
- mode-aware fallback decisions;
- cleanup/idempotency helpers.

Do not duplicate Cesium's implementation tests. Test application policy and
the application's transformations.

#### Component tests

Where Cesium objects can be safely stubbed:

- `useCesiumViewer` passes the expected constructor options;
- controller inputs are configured for middle translation, wheel/pinch zoom,
  and zero inertia;
- viewer cleanup removes listeners and destroys owned resources;
- map-source changes preserve viewer identity;
- view-dependent layers handle an unavailable view rectangle;
- replay destroys a late imagery provider after cancellation.

#### Browser integration tests

Use a real browser/WebGL environment for:

- actual viewer construction in Columbus View;
- terrain/imagery installation;
- camera movement;
- picking;
- world-to-window projection;
- classified and clamped geometry;
- screenshots;
- WebGL context lifecycle.

JSDOM is not proof for these contracts.

#### Existing commands

From `Code/frontend`:

```powershell
npm.cmd test
npm.cmd run lint
npm.cmd run build
```

Run focused tests first, then the complete suite. Record exact command,
environment, result, duration, and any pre-existing failure.

#### Test quality constraints

- prefer small fixtures over duplicating the full map;
- do not test implementation trivia such as private Cesium fields;
- avoid broad snapshots that hide meaningful geometry changes;
- do not use arbitrary sleeps for camera/terrain readiness;
- clean up every viewer, handler, timer, listener, provider, and DOM node;
- keep performance/soak tests separate from deterministic unit tests.

### Phase 12 — Runtime acceptance matrix

#### Browsers and input

At minimum:

- current supported Chrome on Windows;
- current supported Edge on Windows;
- physical mouse;
- representative touchpad/pinch device if touchpad operation is supported;
- normal and high-DPI display scaling.

#### Map-source matrix

| Source mode | Imagery | Terrain | Required result |
|---|---|---|---|
| `auto` with local sources | Local preferred path | configured preferred terrain | Columbus view works; source badges accurate |
| `auto` with local failure/network available | online fallback as configured | fallback chain | bounded failure and correct attribution |
| `online` | configured online imagery | configured online terrain | correct provider and credits |
| `offline` | bundled/local only | bundled/local/ellipsoid fallback | zero unauthorized external requests |

#### Geographic matrix

- initial Turkey view;
- Atatürk/Istanbul area;
- steep terrain;
- sea/flat terrain;
- regional coverage boundary;
- global fallback area;
- Greenwich crossing;
- antimeridian crossing;
- near the graticule's ±85° display cap;
- a point with below-sea-level terrain if supported by the selected data.

#### Camera matrix

- initial load;
- top-down;
- maximum operational tilt;
- minimum and maximum zoom envelope;
- rapid wheel input;
- rapid alternating pan;
- Center;
- Follow while zooming;
- multi-point geometry focus;
- mini-map/PIP resize;
- sidebar open/collapse resize;
- browser resize and device-scale change.

#### Interaction matrix

- middle single-click;
- middle double-click;
- middle-drag below and above threshold;
- release inside/outside canvas;
- right-click during pending middle click;
- left normal click on each entity type;
- Select-mode aircraft click;
- modifier selection;
- lasso;
- every drawing tool;
- route/zone/measurement edit handle;
- pinpoint capture;
- target/GCS/airport hover;
- context menu and cancellation.

#### Telemetry matrix

- local engine;
- backend telemetry engine;
- direct gateway telemetry if supported in the deployment;
- no telemetry/degraded connection;
- 1 aircraft;
- representative swarm;
- 500-aircraft target workload;
- selection/follow while telemetry updates;
- route/trail visibility changes;
- operational state update from a second browser.

### Phase 13 — Performance and memory campaign

#### Baseline principle

Compare the same build type, dataset, camera path, browser, hardware, and
duration between 3D rollback and Columbus View. Do not compare a development
build to a production build or a warm cache to a cold cache.

#### Workloads

1. cold start at the initial view;
2. warm reload;
3. five-minute scripted pan/zoom/tilt tour;
4. 30-minute representative mission;
5. multi-hour soak;
6. 500 aircraft with trails/guidance/clustering;
7. all operational drawing layers populated;
8. airports plus labels;
9. graticule and airspace enabled;
10. replay open/close cycle;
11. repeated map-source failure/recovery;
12. repeated component resize.

#### Metrics

- frame time distribution, not only average FPS;
- main-thread long tasks;
- React commit frequency;
- Cesium primitive/entity counts;
- rendered/loaded terrain and imagery tile behavior where observable;
- network request counts and bytes by provider;
- JS heap;
- GPU process memory where the browser exposes it;
- WebGL context count;
- event listener/timer counts in targeted diagnostics;
- provider, worker, image, and in-flight request counts;
- time to first usable map;
- time for terrain/cursor altitude to become authoritative.

#### Proposed regression gates

These are plan defaults and should be approved against the captured baseline:

- no more than 10% regression in median frame time for the representative
  operational workload;
- no more than 20% regression in p95 frame time;
- no new repeated long-task pattern during ordinary pan;
- no monotonic heap/GPU growth after warm-up in the soak window;
- no increase in retained viewer/WebGL-context count after replay lifecycle;
- no unbounded provider request growth after camera settles;
- no violation of existing memory ceilings.

If Columbus materially improves a metric, record it, but do not loosen another
gate without an explicit tradeoff decision.

### Phase 14 — Security, offline, and licensing acceptance

1. Verify `offline` produces no Google or external terrain request.
2. Verify source forcing and fallback cannot bypass region restrictions.
3. Verify zoom ceilings still cap provider requests.
4. Verify active online imagery/terrain credits remain visible.
5. Verify scene/projection diagnostics expose no secret, token, authorization
   header, or signed URL.
6. Verify no new public runtime endpoint is required for scene selection.
7. Verify errors do not dump large provider/scene objects into persistent logs.
8. Keep Cesium and data-source license/attribution obligations unchanged and
   documented.

### Phase 15 — Rollout and rollback

#### Rollout stages

1. **Developer opt-in:** Columbus behind startup override; 3D remains default.
2. **Internal default:** Columbus default for development/test; 3D rollback
   remains.
3. **Operational trial:** approved users run Columbus with evidence capture.
4. **Production default:** Columbus is the checked-in default.
5. **Rollback removal:** delete the 3D switch after the stability criterion is
   met.

#### Rollback trigger examples

- lost or incorrect command-point placement;
- selection/edit gestures dispatch unintended actions;
- incorrect cursor coordinate/elevation;
- Center/Follow loses the tracked aircraft;
- terrain or altitude alignment is materially wrong;
- licensed attribution disappears;
- offline mode performs external requests;
- sustained frame-time or memory regression beyond the approved gate;
- unrecovered blank map, invalid camera, or WebGL lifecycle leak.

#### Rollback mechanics

- change the startup scene override to `3d`;
- reload the application;
- do not mutate stored drawings, Fleet state, missions, or telemetry;
- retain diagnostic/evidence logs;
- open a defect with scene policy, projection, camera state, provider source,
  geographic location, interaction sequence, and reproduction capture.

The rollback must not require database migration because scene choice is a
rendering policy, not persisted operational data.

## 7. Detailed file change map

### Files expected to change

| File | Planned change |
|---|---|
| `Code/frontend/src/hooks/useCesiumViewer.js` | Constructor scene/projection, mode-aware controller setup, initial camera helper, diagnostics |
| `Code/frontend/src/hooks/usePointerActions.js` | Remove globe rotation from Columbus path; consolidate middle gesture state |
| `Code/frontend/src/hooks/useCameraTiltControl.js` | Mode-aware anchored tilt |
| `Code/frontend/src/components/MapWindow.jsx` | Delegate Center/Follow/focus math; expose diagnostics if approved |
| `Code/frontend/src/engine/cesiumInteraction.js` | Explicit pick provenance/guards and Columbus tests |
| `Code/frontend/src/engine/imageryPrefetch.js` | Shared/tested Columbus viewport handling |
| `Code/frontend/src/components/AirportLayer.jsx` | View/scale and terrain-lock validation/adaptation |
| `Code/frontend/src/components/AirspaceLayer.jsx` | Columbus viewport culling validation/adaptation |
| `Code/frontend/src/components/GraticuleLayer.jsx` | Projection/view/height validation/adaptation |
| `Code/frontend/src/components/AircraftLayer.jsx` | Screen-space/altitude/clustering validation/adaptation |
| `Code/frontend/src/components/CesiumLabelOverlay.jsx` | Projected visibility/finite-coordinate guards |
| `Code/frontend/src/components/TargetGoToButton.jsx` | Projected visibility/anchor guards |
| `Code/frontend/src/components/MissionHistoryPanel.jsx` | Shared projection policy and lifecycle cleanup |
| `Code/frontend/src/config/index.js` or proposed `config/cesiumScene.js` | Validated startup scene policy |
| relevant frontend tests | Policy, camera math, gestures, viewport, cleanup, component contracts |
| environment/deployment docs | Temporary override and rollback |

### Files that should normally remain behaviorally unchanged

| Area | Reason |
|---|---|
| `Code/backend` planner and operational routes | Scene projection is frontend rendering policy |
| `Code/proxy` telemetry/mission adapters | Transport contracts do not depend on scene mode |
| `drawingStore.js` and `fleetStore.js` | Persist geographic operational state, not Cesium scene coordinates |
| `verticalDatum.js` grids/conversions | Height datum is independent of planar display projection |
| imagery/terrain source catalogs | Providers are reused; only rendering/view validation changes |
| mission-history record schema | Replay data remains geographic plus altitude |

If implementation pressure suggests changing these “normally unchanged”
areas, require a separate justification and contract review.

## 8. Work breakdown and dependency order

```text
Baseline evidence
  -> feasibility spike
      -> projection + pan + focus decisions
          -> viewer construction policy
              -> camera and pointer migration
                  -> picking/terrain certification
                      -> viewport/loaders
                          -> layer matrix
                              -> replay consolidation
                                  -> full runtime/performance campaign
                                      -> production rollout
```

Parallel work is safe only after the spike decisions are frozen:

- camera/pointer work and layer visual checks can proceed in parallel;
- terrain/picking and viewport/loading tests can proceed in parallel;
- performance baselines can be captured while unit-test scaffolding is added.

Do not parallelize competing edits to `useCesiumViewer.js`, `MapWindow.jsx`, or
shared interaction handlers without an explicit ownership split.

## 9. Risk register

| Risk | Likelihood | Impact | Mitigation | Evidence required |
|---|---:|---:|---|---|
| Globe-rotation pan behaves incorrectly on projected map | High | Critical | Native Columbus translate or projected-plane helper | Physical-mouse anchor test |
| Middle drag triggers single/double-click action | Medium | Critical | Shared gesture state and cancellation | Repeated real-mouse sequence |
| Center/Follow changes scale or loses target | High | High | Scene-aware camera helper | Moving-aircraft video and camera telemetry |
| Tilt moves map away from intended center | Medium | High | Center-anchor tilt | Pitch sweep at three scales |
| `computeViewRectangle` fails at oblique angles | Medium | High | Shared fallback and bounded requests | Network/view matrix |
| Camera height thresholds misclassify density | High | Medium | Separate ground-clearance/span helpers | Airport/graticule screenshots and counts |
| Terrain pick differs from visible map | Medium | Critical | Terrain-first mode-aware tests | Known-point picks at multiple LODs |
| Ground-clamped geometry z-fights or disappears | Medium | High | Per-layer classification/depth checks | Layer screenshot matrix |
| Aircraft altitude appears flattened or hidden | Medium | Critical | Preserve ellipsoid height and depth policy | Known-altitude fixtures |
| DOM labels/hover/selection are offset | High | High | Canonical world-to-window contract | Pixel-alignment captures |
| Antimeridian causes global requests | Medium | High | Rectangle normalization/splitting | Request-count test |
| Projection choice distorts expected operations | Medium | Medium | Explicit Geographic baseline; separate Mercator ADR | Geographic comparison |
| Replay leaks provider/viewer resources | Medium | Medium | Cancellation ownership and lifecycle stress | Repeated open/close memory trace |
| Dual startup paths diverge | Medium | Medium | Short rollback lifetime; shared helpers | Both-path CI/runtime matrix |
| Offline or attribution behavior regresses | Low | Critical | Preserve provider effects and network/credit tests | HAR and screenshots |
| Performance appears better while memory grows | Medium | High | Long soak plus heap/GPU evidence | Stabilized memory curves |

## 10. Architecture decision records required

Record these decisions before production-default rollout:

1. **ADR-CV-001: Projection**  
   Geographic versus Web Mercator, with operational reasons and comparison
   evidence.
2. **ADR-CV-002: Pan ownership**  
   Cesium native Columbus translation versus application-owned projected pan.
3. **ADR-CV-003: Camera scale**  
   The canonical values for Center/Follow and layer density thresholds.
4. **ADR-CV-004: Replay terrain**  
   Ellipsoid-only versus operational terrain parity.
5. **ADR-CV-005: Rollback lifetime**  
   Entry criteria for enabling 3D rollback and exit criteria for deleting it.

These may be short Markdown records. They should capture the chosen option,
alternatives, evidence, and consequences, not repeat this entire plan.

## 11. Review checkpoints

### Checkpoint A — after spike

Review:

- projection;
- pan architecture;
- camera framing;
- terrain/pick behavior;
- any unsupported primitive.

No broad migration proceeds without approval.

### Checkpoint B — after camera and interaction

Review:

- physical-mouse behavior;
- Center/Follow/tilt;
- coordinate/elevation correctness;
- no command-side effects.

### Checkpoint C — after layer matrix

Review:

- every mounted layer;
- screen-space selection/labels;
- default-off layers;
- replay lifecycle.

### Checkpoint D — before production default

Review:

- automated suite/build;
- browser/runtime matrix;
- offline/attribution;
- performance/memory;
- rollback drill;
- outstanding risks and waivers.

## 12. Definition of done

The transition is complete only when all of the following are true:

- the operational viewer starts directly in
  `Cesium.SceneMode.COLUMBUS_VIEW`;
- the projection is explicit and documented;
- the temporary override, if still present, is documented and tested;
- map-source mode remains independent of scene mode;
- initial framing, Center, Follow, focus, tilt, zoom, and middle-drag pass;
- single/double-click and drag never cross-dispatch;
- all drawing, editing, selection, hover, context, and pinpoint workflows pass;
- all operational and default-off layers have a recorded result;
- aircraft and route altitude remain correct under the datum contract;
- cursor coordinate/elevation matches the visible ground or reports
  unavailable;
- imagery, terrain, region filters, zoom ceiling, offline behavior, and
  attribution pass;
- replay projection/lifecycle is intentional and bounded;
- focused tests, complete frontend tests, lint, and production build pass;
- Chrome and Edge physical-mouse evidence passes;
- the 500-aircraft workload and soak meet approved performance/memory gates;
- no new unbounded listener, timer, request, provider, primitive, viewer,
  worker, heap, or GPU lifecycle is observed;
- user/operator documentation describes the final interaction model;
- rollback has been exercised;
- every accepted limitation has an owner and explicit approval;
- the final report distinguishes static proof, automated proof, runtime proof,
  and anything still unverified.

## 13. Recommended first implementation increment

The first implementation increment should be intentionally small:

1. add the validated startup scene policy;
2. construct the main viewer in Columbus View with explicit
   `GeographicProjection`;
3. configure native middle-drag translation behind the Columbus path;
4. refactor middle gesture classification so drag cannot dispatch a click;
5. add focused scene-policy and gesture tests;
6. manually verify initial view, pan, zoom, Center, Follow, coordinate pick,
   one ground drawing, one altitude aircraft, and provider cleanup;
7. stop for Checkpoint A/B review.

Do not include every layer rewrite in the first patch. The point of the first
increment is to establish a correct viewer/camera/input foundation that later
layer work can rely on.

## 14. Plan disposition

No source-code transition, browser run, map-source request, UAV workflow,
automated test, build, or performance measurement was performed by writing
this document. The plan is derived from the current checkout and the installed
Cesium 1.143.0 contracts. Runtime conclusions remain pending until the phases
and gates above are executed.
