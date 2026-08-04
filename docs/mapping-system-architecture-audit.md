# Comprehensive Mapping System Discovery and Architecture Audit

Audit date: 2026-07-30  
Audit root: `C:\Users\PC_9667\Desktop\suru_cc`  
Checkout: branch `proto-1.0.0`, commit `7a8dde25b47770f401f0aaabac100b9cbb9a1340` (`-- Logging --`, 2026-07-29 16:59:37 +03:00)  
Method: static, read-only source/config/asset/history inspection  
Runtime verification: **not performed**; the companion [runtime verification plan](mapping-runtime-verification-plan.md) remains unexecuted

Transition planning: [Operational Map Transition Plan: Cesium Columbus View (2.5D)](COLUMBUS_VIEW_2_5D_TRANSITION_PLAN.md)

All abbreviated paths beginning with `<repo>` mean the absolute prefix
`C:\Users\PC_9667\Desktop\suru_cc`.

## Audit boundaries and evidence vocabulary

- **Verified**: directly established by the current checkout’s source, manifests, dependency metadata, or Git metadata.
- **Strongly indicated**: the static path is complete enough to predict the result, but environment, network, browser state, or runtime data can change the observed outcome.
- **Possible**: a credible source-level risk or path exists, but triggering conditions or impact are not statically established.
- **Not found**: no implementation/evidence was found in the inspected current tree and relevant history searches.
- **Cannot determine statically**: requires running the application, a live endpoint, visual inspection, performance capture, or external licensing confirmation.

The working tree was already dirty when the audit began. `git status` reported 79 deletions, all readable entries under tracked backend pytest-runtime output paths; several pytest cache/runtime directories were access-denied. No mapping source modification was visible in the readable status, but the inaccessible cache directories prevent a claim that every filesystem entry was inspectable. No file in the repository was changed.

---

## 1. Executive Summary

### Overall classification

**Verified — the product is a hybrid mapping system.** Its main operational map is a genuine Cesium `SCENE3D` globe with a WGS84 ellipsoid, optional quantized-mesh terrain, altitude-positioned aircraft, terrain collision, and a fully three-dimensional camera. A second, on-demand mission replay viewer uses Cesium `COLUMBUS_VIEW`, which is a 2.5D projected scene. Many operational drawings are ground-clamped/draped onto the globe. There is no implemented main-map 2D scene mode.

### Primary implementation

**Verified — CesiumJS is the sole active general-purpose map engine.** The installed runtime is `cesium@1.143.0`, with `@cesium/engine@26.1.0` and `@cesium/widgets@16.1.0`. No active Leaflet, MapLibre, Mapbox GL, OpenLayers, Resium, ArcGIS, deck.gl, or Three.js import was found. Leaflet survives in comments and earlier Git history only.

### Main architecture

The frontend is a React/Vite application. `main.jsx` establishes `/cesium/` as the Cesium asset root and preloads vertical datum grids, `App.jsx` mounts `MapWindow.jsx`, and `useCesiumViewer.js` owns the main viewer lifecycle. `MapWindow.jsx` composes operational layers and selects one of two telemetry engines:

- the current machine-local `.env.local` selects the backend simulation path;
- if unset, the alternate path connects to the MAVLink gateway.

The FastAPI backend does not serve web-map tiles. Its geospatial role is mission planning, no-fly-zone processing, terrain-aware routing, telemetry production, and authoritative cross-browser operational-state projection. Its multi-gigabyte SQLite/zstd/binary regional graph bundles are planner datasets, not Cesium basemaps.

### Most consequential findings

1. **Critical, Verified — source attribution is effectively suppressed.**  
   `index.css:127` hides the entire `.cesium-viewer-bottom` ancestor. JavaScript attempts to show `creditContainer`, but a visible child cannot override a hidden ancestor. In addition, the JavaScript visibility rule treats local mirrored EOX imagery as “offline” and hides its credit even though `coverage.json` explicitly requires attribution. The replay viewer’s own `display = "block"` is also defeated by the CSS rule. CameraFeed shows Google tiles with no provider attribution.

2. **Critical when network-exposed, Verified — mission, telemetry, debug, and gateway surfaces are unauthenticated.**  
   `/plan`, debug endpoints, `/ws/telemetry/{mission_id}`, `/ws/telemetry-json/{mission_id}`, and the gateway’s root WebSocket have no authentication. Connecting to a valid backend mission WebSocket starts the flight. Operational-state auth is optional and defaults open. Wildcard CORS plus credentials is the configured backend default. Loopback defaults reduce local-development exposure, but Docker or deployment binding changes the threat boundary.

3. **High, Verified — “offline map” is not equivalent to “air-gapped application.”**  
   Main-view `offline` mode suppresses the main provider’s external imagery/terrain probes. It does not govern CameraFeed, which always constructs a Google tile URL, and it does not govern the replay viewer, which independently calls `createImageryProvider()` in default `auto` mode. Airspace can also be configured to fetch an external GeoJSON URL. There is no service worker or CacheStorage-based offline shell.

4. **High, Verified/Strongly indicated — vertical-data provenance is internally sophisticated but source provenance is incomplete.**  
   WGS84, EGM96, and EGM2008 conversions are explicitly implemented with bundled global grids. Regional Cesium terrain is declared EGM2008 and converted to ellipsoid height. However, the terrain-generation toolchain can rename Terrarium-derived gap fillers as Copernicus inputs without recording per-cell provenance or a datum conversion. The resulting committed mesh cannot be proven uniformly EGM2008 from its manifest. The backend DEM loader also clamps all negative elevation to zero, which is incorrect for valid below-sea-level terrain.

5. **High, Verified — current local memory tuning is at every configured hard ceiling.**  
   The source defines conservative defaults for a 16 GiB profile, but this machine’s ignored `.env.local` sets globe tiles, calibrated terrain tiles, terrain samples, in-flight samples, imagery prewarm counts, remembered URLs, and pending images to their maximum accepted values. This is not proof of an OOM, but it removes the intended default headroom. Opening replay creates a second Cesium/WebGL context.

6. **High, Verified — global offline terrain is absent.**  
   The bundled regional Turkey terrain is real quantized mesh through level 10. `public/assets/terrain-global` is absent and Git-ignored. In forced offline mode, terrain outside the regional coverage is the honest ellipsoid/unavailable fallback.

7. **High, Verified — real airspace is unavailable by default and not volumetric when supplied.**  
   The loader supports Polygon/MultiPolygon GeoJSON and preserves lower/upper properties, but `public/assets/airspace.geojson` is absent. The renderer ignores those altitude limits and produces ground-draped polygons, not 3D airspace volumes. No runway geometry dataset was found.

8. **High, Verified — non-default operational workspaces have a live-broadcast defect.**  
   `operational_runtime.py` stores runtime state under `RUNTIME_WORKSPACE_ID` but broadcasts the resulting event to the literal `"default"` workspace. Poll/recovery can eventually reconcile configured workspaces, but the immediate WebSocket route is inconsistent.

### Audit conclusion

The system has a mature and thoughtfully bounded Cesium operational renderer, explicit provider fallback architecture, real regional terrain, real global geoid models, scalable imperative aircraft rendering, and substantial static test coverage for pure geospatial utilities. It is not yet production-ready for a licensed, authenticated, globally accurate, truly air-gapped operational deployment. The highest priorities are attribution/data governance, network/authentication boundaries, whole-application offline control, terrain/datum provenance, and live performance/interaction verification.

---

## 2. Mapping Technology Inventory

| Technology | Version/source | Active role | Evidence | Status |
|---|---|---|---|---|
| CesiumJS | `1.143.0`, Apache-2.0 | Main 3D globe, replay 2.5D view, imagery, terrain, entities/primitives, picking, camera | `<repo>\Code\frontend\package.json`; installed package metadata; `useCesiumViewer.js`; `MissionHistoryPanel.jsx` | **Verified** |
| `@cesium/engine` | `26.1.0`, Apache-2.0 | Transitive Cesium engine | installed package metadata | **Verified** |
| `@cesium/widgets` | `16.1.0`, Apache-2.0 | Viewer/widget implementation | installed package metadata | **Verified** |
| React / React DOM | `19.2.7`, MIT | UI composition and non-hot map state | `package.json` | **Verified** |
| Vite | `8.1.0`, MIT | Dev/build, Cesium static assets, proxy alias | `package.json`; `vite.config.js` | **Verified** |
| WebGL | Browser/Cesium supplied | Main and replay scene rendering | two `new Cesium.Viewer(...)` sites | **Verified** |
| Canvas 2D | Browser supplied | Generated aircraft/airport icons and CameraFeed fallback | `iconCache.js`; `CameraFeed.jsx` | **Verified** |
| Web Worker | Browser supplied | CSV airport parsing fallback | `airportParser.worker.js`; `airportData.js` | **Verified** |
| XYZ/Web Mercator raster tiles | Local JPEG + remote Google URL | Main/replay imagery; CameraFeed | `cesiumProviders.js`; `services/config.js`; `coverage.json` | **Verified** |
| Quantized Mesh 1.0 / TMS / EPSG:4326 | Local and optional remote | Cesium terrain | `terrain/layer.json`; `cesiumProviders.js` | **Verified** |
| Cesium NaturalEarthII | Bundled with Cesium | Last-resort offline basemap | `cesiumProviders.js:416-420` | **Verified** |
| GeoJSON | Polygon/MultiPolygon input; planner restricted areas | Airspace loading and no-fly-zone wire contract | `airspaceData.js`; `useBackendTelemetryEngine.js`; `uav_adapter.py` | **Verified** |
| Custom JSON | App-specific drawings/fleet workspace | Import/export/persistence | `useDrawingFileIO.js`; `useFleetFileIO.js`; stores | **Verified** |
| EGM96 / EGM2008 binary grids | Bundled 5-minute global grids | Vertical conversion | `verticalDatum.js`; geoid manifests | **Verified** |
| FastAPI / Uvicorn | Unpinned Python deps | Mission APIs, telemetry WS, operational sync, gateway | requirements; `main.py`; `routes.py` | **Verified** |
| Shapely | Unpinned | Backend polygon/no-fly geometry | requirements; `uav_adapter.py` | **Verified** |
| pyproj | Unpinned | WGS84 to regional metric CRS transforms | requirements; `uav_adapter.py`; `uav/terrain.py` | **Verified** |
| Rasterio / NumPy | Unpinned | DEM ingestion/reprojection and terrain tools | requirements; terrain code/scripts | **Verified** |
| SQLite + zstd + binary/NumPy artifacts | Local planner bundles | Route graph and terrain planning data | `uav/tileprovider.py`; regional manifests/artifacts | **Verified** |
| MAVLink v2 | `node-mavlink`, `mavlink-mappings`, `pymavlink` | Backend/gateway telemetry and command transport | frontend/proxy/backend/gateway manifests | **Verified** |
| IndexedDB | Browser | Mission history records only | `missionHistoryStorage.js` | **Verified** |
| localStorage/sessionStorage | Browser | HUD, drawings, fleet, sync cache/client ID, UI layouts | source search | **Verified** |
| Service worker / Workbox / CacheStorage | — | Application-shell or managed offline caching | no registration or implementation found | **Not found** |
| Leaflet | Historical only | Replaced map implementation/comments | Git `-Sleaflet` history; current imports absent | **Verified legacy** |
| Mapbox GL / MapLibre / OpenLayers / Resium / ArcGIS / deck.gl / Three.js | — | — | current import/dependency search | **Not found** |
| KML/KMZ/CZML/GPX/Shapefile/MBTiles/PMTiles/3D Tiles/glTF | — | — | source/asset search | **Not found** |

Python runtime package versions are not pinned (except `pydantic>=2`), so the exact installed backend mapping stack **cannot be determined from the dependency manifest alone**.

---

## 3. Map Mode Classification

### System-level mode

**Verified: Hybrid.**

| Surface | Cesium scene | Classification | Evidence |
|---|---|---|---|
| Main operational map | Default `SCENE3D` | **3D globe** | `useCesiumViewer.js:66-77` does not override scene mode; real terrain, ellipsoid, altitude entities, and 3D camera are enabled |
| Mission replay | `COLUMBUS_VIEW` | **2.5D** | `MissionHistoryPanel.jsx:52-67` |
| Operational drawings | Ground-clamped on 3D globe | **2D/2.5D overlays in a 3D scene** | route/zone/measurement/airspace layer code |
| CameraFeed | `<img>` tile plus DOM/SVG HUD; Canvas fallback | **2D raster panel, not a map engine** | `CameraFeed.jsx` |

### Supported versus unsupported

- Main 3D globe: **Verified implemented**.
- Main-map 2.5D scene switch: **Not found**.
- Main-map true 2D scene: **Not found**.
- Replay 2.5D: **Verified implemented**.
- Runtime scene-mode picker: **Explicitly disabled** in both viewers.
- Cross-mode parity: **Cannot determine statically** and is structurally incomplete because only replay uses Columbus view.

Repository prose frequently calls the operational map “2.5D.” Under the audit’s behavioral definitions, that wording is inaccurate: restricted controls and a tilted presentation do not change Cesium’s actual `SCENE3D` globe into Columbus view.

---

## 4. Mapping Architecture Overview

```mermaid
flowchart TD
  A["main.jsx<br/>CESIUM_BASE_URL + datum preload"] --> B["App.jsx"]
  B --> C["MapWindow.jsx<br/>central UI/map coordinator"]
  C --> D["useCesiumViewer.js<br/>main Viewer lifecycle"]
  D --> E["cesiumProviders.js"]
  E --> F["Local EOX XYZ imagery"]
  E --> G["Google XYZ fallback"]
  E --> H["Bundled NaturalEarthII"]
  E --> I["Turkey quantized-mesh terrain"]
  E --> J["Remote global terrain / Cesium ion"]
  E --> K["Ellipsoid unavailable fallback"]
  D --> L["RegionFiltered providers<br/>region + zoom request gates"]
  C --> M["Cesium layers/primitives<br/>aircraft, drawings, facilities, grid"]
  C --> N["Telemetry engine selection"]
  N --> O["Backend engine<br/>REST /plan + per-mission MAVLink WS"]
  N --> P["Gateway engine<br/>shared MAVLink WS"]
  O --> Q["FastAPI mission simulation"]
  Q --> R["uav_adapter + Shapely + pyproj"]
  R --> S["Regional SQLite/zstd/binary routing bundles"]
  Q --> T["Operational SQLite state"]
  T --> U["/ws/operational<br/>cross-browser snapshots"]
  C --> V["MissionHistoryPanel"]
  V --> W["Second Cesium Viewer<br/>Columbus 2.5D"]
  C --> X["CameraFeed<br/>independent Google tile"]
```

### Ownership

- **Viewer ownership:** `useCesiumViewer.js` exclusively constructs/destroys the main viewer. `MissionHistoryPanel.jsx` separately owns replay.
- **Composition root:** `MapWindow.jsx` wires the viewer, telemetry, drawing/fleet stores, operational synchronization, all visible layers, camera actions, and map HUD.
- **Provider ownership:** `cesiumProviders.js` resolves imagery/terrain; `useCesiumViewer.js` installs, replaces, and destroys providers; region wrappers gate requests.
- **High-frequency entity ownership:** `AircraftLayer.jsx` subscribes directly to the telemetry engine and mutates Cesium primitive collections outside React state.
- **Shared business state:** drawing/fleet stores persist locally and synchronize through the operational mutation client/backend store.
- **Planner ownership:** FastAPI `/plan` delegates to the backend adapter and regional routing engine; this path is distinct from Cesium’s visual terrain/imagery path.

---

## 5. File-by-File Mapping Inventory

### Entrypoints, viewer, provider, and configuration

| Absolute path below `<repo>` | Mapping responsibility | Classification |
|---|---|---|
| `Code\frontend\src\main.jsx` | Sets `window.CESIUM_BASE_URL="/cesium/"`; begins vertical datum preload; mounts React | Active |
| `Code\frontend\src\App.jsx` | Mounts `MapWindow` | Active |
| `Code\frontend\src\components\MapWindow.jsx` | Central map composition, telemetry choice, stores, layer visibility, focus/follow, provider status HUD | Active, central coordinator |
| `Code\frontend\src\hooks\useCesiumViewer.js` | Main Viewer lifecycle, camera restrictions, provider hot-swap, prewarm, resize, teardown | Active |
| `Code\frontend\src\engine\cesiumProviders.js` | Imagery/terrain source catalog, probes, fallbacks, composition, metadata | Active |
| `Code\frontend\src\engine\regionFilteredProviders.js` | Per-tile region and zoom-ceiling enforcement | Active |
| `Code\frontend\src\engine\regionFilter.js` | Region/custom-area intersection rules | Active |
| `Code\frontend\src\config\regionBounds.js` | Preset geographic bounds | Active |
| `Code\frontend\src\config\hudConfig.js` | Persisted map mode, layers, datum, filters, terrain preference | Active |
| `Code\frontend\src\config\index.js` | Central runtime constants for camera, providers, rendering budgets, history | Active |
| `Code\frontend\src\config\memoryLimits.js` | Validated frontend memory ceilings | Active |
| `Code\frontend\src\config\geodesy.js` | Horizontal/vertical datum contract and initial view | Active |
| `Code\frontend\src\config\drawingGeometry.js` | Terrain versus legacy drawing-geometry mode | Active |
| `Code\frontend\src\services\config.js` | Hard-coded Google satellite tile template | Active |
| `Code\frontend\src\index.css` | Map mount/cursors/labels; globally hides Cesium credit bar | Active, contains critical defect |
| `Code\frontend\vite.config.js` | Copies Cesium assets/workers; aliases proxy source; excludes map assets from file watch | Active build/deploy |
| `Code\frontend\scripts\copy-public-assets.mjs` | Bounded concurrent copy of all `public` assets into build output | Active build |
| `Code\frontend\package.json` | Cesium/React/Vite dependencies and map-data scripts | Active |

### Coordinates, terrain, geometry, and elevation

| Path below `<repo>` | Responsibility | Classification |
|---|---|---|
| `Code\frontend\src\engine\verticalDatum.js` | Loads/interpolates EGM96/EGM2008; converts orthometric/ellipsoid heights | Active |
| `Code\frontend\src\engine\datumTerrainProvider.js` | Rewrites quantized-mesh heights from declared source datum to WGS84 ellipsoid; bounded cache | Active |
| `Code\frontend\src\engine\fallbackTerrainProvider.js` | Regional/global terrain routing and fallback | Active |
| `Code\frontend\src\engine\terrainSampling.js` | Retained-tile and Cesium terrain sampling, provenance, bounded LRU/in-flight requests | Active |
| `Code\frontend\src\engine\cesiumInteraction.js` | `[lat,lng]`/Cesium conversion, terrain picking, elevation and aircraft display height | Active |
| `Code\frontend\src\engine\geometry.js` | Haversine/planar drawing calculations, polygon operations, screen utilities | Active |
| `Code\frontend\src\engine\drawingGeometry.js` | Mode-aware boundary/area rules | Active |
| `Code\frontend\src\engine\snapGeometry.js` | Drawing snap candidate/nearest geometry logic | Active |
| `Code\frontend\src\engine\routePreflight.js` | Route/zone and waypoint terrain preflight | Active, partial safety analysis |
| `Code\frontend\src\engine\units.js` | Feet/meters and related conversions | Active |
| `Code\frontend\src\hooks\useTerrainHeight.js` | UI terrain-height hook | Active |
| `Code\frontend\src\hooks\useVerticalDatum.js` | React view of datum load state | Active |
| `Code\frontend\src\components\PointCoordinateList.jsx` | Point coordinate/elevation editor and display | Active |

### Map data and facilities

| Path below `<repo>` | Responsibility | Classification |
|---|---|---|
| `Code\frontend\src\engine\airportData.js` | Tiled airport pyramid loading, camera zoom selection, cache, CSV fallback | Active |
| `Code\frontend\src\engine\airportParser.worker.js` | Worker-based OurAirports CSV parsing | Active fallback |
| `Code\frontend\src\components\AirportLayer.jsx` | Imperative airport billboards, hover, labels, ground sampling | Active |
| `Code\frontend\src\engine\airspaceData.js` | Configured/local GeoJSON Polygon/MultiPolygon ingestion | Active loader; default dataset missing |
| `Code\frontend\src\components\AirspaceLayer.jsx` | Camera-bounded, capped ground-draped airspace polygons | Active but unavailable by default |
| `Code\frontend\src\engine\imageryPrefetch.js` | Bounded camera-area XYZ image prewarm | Active |
| `Code\frontend\src\engine\iconCache.js` | Canvas aircraft/airport marker generation and caching | Active |
| `Code\frontend\src\components\CesiumLabelOverlay.jsx` | DOM labels synchronized to Cesium post-render | Active |

### Operational layers

| Path below `<repo>` | Responsibility | Classification |
|---|---|---|
| `Code\frontend\src\components\ZoneDrawLayer.jsx` | Saved/draft zone faces, borders, point labels, drawing preview | Active |
| `Code\frontend\src\components\RouteDrawLayer.jsx` | Saved/draft routes, vertices, hit lines, drawing preview | Active |
| `Code\frontend\src\components\MissionRouteLayer.jsx` | Planned/followed/loiter-entrance 3D mission paths | Active |
| `Code\frontend\src\components\TargetLayer.jsx` | Target markers | Active |
| `Code\frontend\src\components\GcsLayer.jsx` | Ground-control-station marker and coverage | Active |
| `Code\frontend\src\components\FleetConflictLayer.jsx` | Fleet validation conflicts, lines/points/zones/labels | Active |
| `Code\frontend\src\components\MeasureLayer.jsx` | Distance/radius/area measurements and preview | Active |
| `Code\frontend\src\components\MarkerLayer.jsx` | Generic saved markers | Active |
| `Code\frontend\src\components\GraticuleLayer.jsx` | Dynamic latitude/longitude lines and labels | Active, default off |
| `Code\frontend\src\components\DrawingEditHandlesLayer.jsx` | Route/zone/measurement vertex editing and drag coordination | Active |
| `Code\frontend\src\components\AircraftLayer.jsx` | Aircraft billboards, per-aircraft trails, guidance, clustering | Active hot path |
| `Code\frontend\src\components\FleetTrailLayer.jsx` | Optional long-duration per-swarm centroid trail | Active, default off |
| `Code\frontend\src\engine\fleetTrailBuffer.js` | Two-tier bounded whole-mission swarm trail | Active |
| `Code\frontend\src\components\DivePredictionLayer.jsx` | Selected-aircraft dive prediction | Active conditionally |
| `Code\frontend\src\components\SwarmCentroidLayer.jsx` | Swarm centroid visualization | Active |
| `Code\frontend\src\components\TargetPingLayer.jsx` | Transient destination ping | Active |
| `Code\frontend\src\components\TargetGoToButton.jsx` | Screen-space target/marker action control | Active |
| `Code\frontend\src\components\PinpointCaptureLayer.jsx` | One-shot coordinate capture | Active |

### Interaction and camera ownership

| Path below `<repo>` | Responsibility | Classification |
|---|---|---|
| `Code\frontend\src\components\MapLasso.jsx` | Composes always-on pointer actions and mode-aware left-click tool | Active |
| `Code\frontend\src\hooks\usePointerActions.js` | Right-click semantics, middle-click command/menu, middle-drag globe pan, hover | Active |
| `Code\frontend\src\hooks\useLeftClickTool.js` | Selection, left-drag box/pan, entity-aware clicks, drawing actions | Active |
| `Code\frontend\src\hooks\useMapInteractions.js` | Shared callbacks, mouse coordinate/elevation, context menu state | Active |
| `Code\frontend\src\hooks\useCameraTiltControl.js` | Arrow-key pitch control | Active |
| `Code\frontend\src\hooks\useScreenSpaceClickHandler.js` | Reusable Cesium click handler | Active helper |
| `Code\frontend\src\components\MapCommandPanel.jsx` | Map context actions | Active |

### Replay, camera panel, telemetry, and persistence

| Path below `<repo>` | Responsibility | Classification |
|---|---|---|
| `Code\frontend\src\components\MissionHistoryPanel.jsx` | Owns second Columbus-view Cesium viewer and replay tracks | Active on demand |
| `Code\frontend\src\components\CameraFeed.jsx` | Fixed-z17 single Google tile at aircraft position plus HUD/fallback | Active, independent of map mode |
| `Code\frontend\src\hooks\useBackendTelemetryEngine.js` | `/plan` dispatch, mission sockets, reconciled aircraft state, backend route data | Active under current local env |
| `Code\frontend\src\hooks\useTelemetrySocket.js` | Direct gateway telemetry alternative | Active alternative |
| `Code\frontend\src\services\telemetryReconciler.js` | Gateway-side aircraft and bounded trail state | Active alternative |
| `Code\proxy\backendAdapter\backendMissionClient.js` | REST/WS backend contract | Active via Vite alias |
| `Code\proxy\backendAdapter\telemetryReconciler.js` | Backend mission telemetry reconciliation and 20 s/2 km trail | Active under backend engine |
| `Code\proxy\engine\telemetryConstants.js` | Backend-engine trail limits | Active |
| `Code\frontend\src\services\operationalSyncClient.js` | Revisioned snapshot/mutation/WS client and browser cache | Active |
| `Code\frontend\src\hooks\useOperationalSync.js` | Store binding/legacy backup | Active |
| `Code\frontend\src\services\missionHistoryStorage.js` | Bounded IndexedDB replay/history persistence | Active |
| `Code\frontend\src\hooks\useMissionTimeline.js` | Bounded sampling/events/record lifecycle | Active |
| `Code\frontend\src\store\drawingStore.js` | Drawing state, JSON persistence, operational synchronization | Active |
| `Code\frontend\src\store\fleetStore.js` | Fleet/facility state, history, local persistence | Active |
| `Code\frontend\src\hooks\useDrawingFileIO.js` | Custom drawing JSON import/export | Active |
| `Code\frontend\src\hooks\useFleetFileIO.js` | Fleet-workspace and aircraft-only JSON import/export | Active |

### Map assets and generation

| Path below `<repo>` | Responsibility/status |
|---|---|
| `Code\frontend\public\assets\tiles\coverage.json` | Active EOX Sentinel-2 imagery manifest, max z5, attribution-required |
| `Code\frontend\public\assets\tiles\{z}\{x}\{y}.jpg` | 1,365 local imagery tiles |
| `Code\frontend\public\assets\tiles\manifest.json` | Referenced fallback manifest; **missing** |
| `Code\frontend\public\assets\terrain\layer.json` | Active regional quantized-mesh manifest, z0-10, 25E-45E/35N-43N |
| `Code\frontend\public\assets\terrain\layer.json.bak` | Distinct stale backup; not consumed |
| `Code\frontend\public\assets\terrain\{z}\{x}\{y}.terrain` | 7,481 terrain meshes |
| `Code\frontend\public\assets\terrain-global` | Expected global offline mesh root; **missing** |
| `Code\frontend\public\assets\airports.csv` | Full OurAirports fallback |
| `Code\frontend\public\assets\airports-tiles\manifest.json` | 71,064-record world airport pyramid manifest |
| `Code\frontend\public\assets\airports-tiles\...json` | 438 populated data tiles |
| `Code\frontend\public\assets\airspace.geojson` | Default airspace source; **missing** |
| `Code\frontend\public\assets\geoid\*.json|*.bin` | EGM96/EGM2008 global grids |
| `Code\frontend\scripts\mirror_global_imagery.mjs` | License-gated EOX imagery mirroring |
| `Code\frontend\scripts\mirror_global_terrain.mjs` | License-gated global quantized-mesh mirroring |
| `Code\frontend\scripts\download_turkey_dem.py` | Copernicus DEM acquisition |
| `Code\frontend\scripts\fill_dem_gaps.py` | Terrarium fallback conversion; provenance/datum risk |
| `Code\frontend\scripts\generate_turkey_terrain.py` | Current country-scale mesh generation |
| `Code\frontend\scripts\generate_local_terrain.py` | Older/single-file terrain generator |
| `Code\frontend\scripts\generate_western_hemisphere_placeholder.py` | Explicit flat placeholder generator; not active |
| `Code\frontend\scripts\tile_airports.mjs` | Airport pyramid generation |
| `Code\frontend\scripts\build_regional_geoid_grid.py` | Geoid subset/grid generation tool |

### Backend geospatial and deployment

| Path below `<repo>` | Responsibility | Classification |
|---|---|---|
| `Code\backend\kinematik\main.py` | FastAPI assembly, CORS, runtime tasks | Active |
| `Code\backend\kinematik\routes.py` | Mission/timeline/debug/telemetry REST and WS | Active |
| `Code\backend\kinematik\models.py` | `GeoPoint`, MSL/AGL, mission contracts | Active |
| `Code\backend\kinematik\mission_tasks.py` | Isolated planning task orchestration | Active |
| `Code\backend\kinematik\uav_bridge.py` | Planner bridge | Active |
| `Code\backend\kinematik\uav_adapter.py` | WGS84/metric transforms, GeoJSON zones, multi-region planner adapter | Active |
| `Code\backend\kinematik\simulation.py` / `physics.py` | 50 Hz movement authority | Active |
| `Code\backend\kinematik\mavlink_codec.py` | MAVLink telemetry encoding | Active |
| `Code\backend\kinematik\state.py` | Mission registries, bounded logs, worker pools | Active |
| `Code\backend\kinematik\operational_routes.py` | Operational snapshot/mutation/WS API and optional auth | Active |
| `Code\backend\kinematik\operational_store.py` | SQLite authoritative revisioned state | Active |
| `Code\backend\kinematik\operational_runtime.py` | Projects aircraft/routes/trails into shared state | Active, contains workspace broadcast defect |
| `Code\backend\kinematik\operational_hub.py` / `operational_watch.py` | WS fan-out and cross-process DB watch | Active |
| `Code\backend\config.py` | Backend server/security/planning/operational/telemetry configuration | Active |
| `Code\backend\uav\config.py` | Regional metric CRS/planner constants | Active |
| `Code\backend\uav\terrain.py` | DEM reprojection, metric sampling, chunk/source caches | Active |
| `Code\backend\uav\tileprovider.py` | SQLite/zstd tile and assembled-graph LRU | Active |
| `Code\backend\database\skypath_data\...` | Seven current regional planner bundles, 101.677 GB decimal (94.694 GiB) total | Active local deployment data, not web map |
| `Code\backend\database\graph_db.db` | Turkey-only legacy rollback store | Legacy fallback |
| `Code\gateway\main.py` / `config.py` | Optional unauthenticated MAVLink byte-relay WS | Active alternative |
| `docker-compose.yml` | Two backend instances, read-only shared regional DB, 5 GB/container | Deployment |
| `dev.ps1` | Local backend/frontend and optional gateway startup | Development |
| `how_to_run.md` | Setup/architecture documentation; contains map-source drift | Documentation |
| `docs\terrain-data.md` | Terrain/imagery operations; attribution claim contradicts CSS/current logic | Documentation with drift |

---

## 6. Providers and Rendering Engines

### Main Cesium viewer

**Verified implementation**

- One `Cesium.Viewer` is created at `useCesiumViewer.js:66`.
- `baseLayer:false`; imagery is installed asynchronously.
- Starts with `EllipsoidTerrainProvider`, then hot-swaps the resolved provider.
- Continuous rendering is enabled (`requestRenderMode:false`) because aircraft move continuously.
- Atmosphere, fog, globe lighting, and HDR are disabled.
- `tileCacheSize` is configuration-bound.
- Default Cesium rotate/tilt/translate/look are disabled; wheel/pinch zoom remains.
- Terrain collision, 50 m minimum zoom, and depth testing against terrain are enabled.
- Main view begins around 39°N, 35°E at 650 km range with -70° pitch.
- Viewer is destroyed on unmount; terrain sampler and imagery-prewarm bookkeeping are cleared.

### Replay Cesium viewer

**Verified implementation**

- A second Viewer is created only when the replay map component mounts.
- `COLUMBUS_VIEW`, ellipsoid terrain, `requestRenderMode:true`.
- Its own `CustomDataSource("mission-replay")` contains track polylines, aircraft points, and labels.
- It calls `createImageryProvider()` without the main map’s mode/filter/zoom settings.
- It destroys the viewer on unmount.
- **Possible leak:** if the async imagery provider resolves after unmount, the callback returns without destroying the newly created provider.

### Rendering primitives

- Cesium Entity API: drawings, markers, GCS, conflicts, airspace, replay.
- Cesium primitive collections: aircraft billboards/trails/guidance/clusters, airports, fleet trails, graticule.
- DOM overlays: selected/saved labels and action controls synchronized to post-render.
- Canvas-generated texture atlas entries: aircraft and airport icons.
- No 3D model (`glTF`, `3D Tiles`) entity pipeline was found.

---

## 7. Basemaps, Tiles, Terrain, and Imagery

### Imagery selection

| Mode | Resolution chain | Network behavior for main provider | Current checkout assets |
|---|---|---|---|
| `auto` | local manifest/tiles → Google if local absent and reachable → bundled NaturalEarthII | May probe Google only if local imagery is unavailable | Local EOX tiles and `coverage.json` exist; local selection is **strongly indicated** |
| `offline` | local manifest/tiles → bundled NaturalEarthII | Main imagery path does not probe Google | Works to z5 with current EOX mirror; coarser thereafter |
| `online` | Google if reachable → bundled NaturalEarthII with `online-unavailable` tier | Probes Google | No API key or licensed endpoint configuration exists |

Local imagery facts:

- **Verified:** 1,365 JPEG tiles plus two JSON files, 7,128,172 bytes.
- **Verified:** EOX Sentinel-2 cloudless 2023 Web Mercator mirror.
- **Verified:** native resolution stated as 10 m; mirrored maximum zoom is only 5.
- **Verified:** manifest requires attribution and says commercial use requires a separate license; defense/restricted-network use is not addressed.
- **Strongly indicated:** operator zoom beyond z5 will upsample rather than reveal higher local detail.

Online imagery facts:

- **Verified:** `https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}` is hard-coded.
- **Verified:** the same endpoint is used by the main online fallback and CameraFeed.
- **Not found:** repository evidence of an API agreement, API key, terms record, permitted caching policy, provider abstraction, or visible CameraFeed attribution.

### Terrain selection

| Terrain source | Coverage | Delivery | Datum contract | Current availability |
|---|---|---|---|---|
| Turkey quantized mesh | 25E-45E, 35N-43N; z0-10 | Local static | Declared EGM2008 → converted to WGS84 ellipsoid | **Verified present** |
| Offline global quantized mesh | Must be world bounds | Local/mounted | Controlled by `VITE_GLOBAL_TERRAIN_HEIGHT_DATUM`, default WGS84 | **Verified absent** |
| Default remote global | Re:Earth/Mapterhorn endpoint | Online | Code default WGS84 unless env overrides, while attribution text mentions EGM2008 | Runtime reachability **cannot be determined statically** |
| Cesium World Terrain | Global | Online/Ion | WGS84 ellipsoid | Only if a token is configured and default URL probe fails |
| Ellipsoid | Global | None | No real elevation | Always available as honest degraded rendering |

Important behavior:

- Regional terrain is composed over the global provider only from configured minimum regional level 4.
- `preferRegionalTerrain=false` bypasses the regional mesh.
- Forced `offline` mode produces regional terrain inside coverage and unavailable ellipsoid outside it because no global offline mesh exists.
- A region filter and zoom ceiling can prevent fine requests and cause ancestor upsampling.
- Vertex normals and water masks are disabled; hillshade, water, contour, and analytic terrain products are absent.

### Asset footprint

| Asset root | Files | Bytes | Purpose |
|---|---:|---:|---|
| `public/assets/tiles` | 1,367 | 7,128,172 | local imagery |
| `public/assets/terrain` | 7,483 | 143,623,892 | Turkey quantized mesh plus manifests |
| `public/assets/terrain-global` | missing | — | expected offline world terrain |
| `public/assets/airports-tiles` | 439 | 15,624,202 | world airport pyramid |
| `public/assets/geoid` | 4 | 37,343,122 | EGM grids |

The four directory rows total 203.72 MB decimal (194.28 MiB). Including the separate
12,676,311-byte `public/assets/airports.csv` fallback brings the listed web-map data to
216.40 MB decimal (206.37 MiB). Cesium’s own copied runtime assets add more build output.

### Terrain provenance defect

`fill_dem_gaps.py` fetches Terrarium tiles, decodes their heights, writes EPSG:4326 GeoTIFFs named exactly like Copernicus cells, and intentionally makes `generate_turkey_terrain.py` ingest them without further changes. Neither the TIFF nor `layer.json` records which cells came from which source or performs a documented vertical-datum conversion. Therefore:

- the conversion code’s blanket `EGM2008_MSL` declaration is **Verified**;
- uniform EGM2008 provenance of the committed mesh is **Cannot determine statically**;
- mixed-datum seams are **Possible** and should be measured at cell boundaries/control points.

---

## 8. Coordinate and Altitude Architecture

### Horizontal coordinates

- Frontend application convention: **`[latitude, longitude]`**.
- Cesium and GeoJSON conversion boundary: **longitude first**.
- Cesium Cartesian frame: WGS84 ECEF.
- Backend request points: `lat`, `lon`, altitude.
- Backend planner: WGS84 input transformed with `pyproj.Transformer(..., always_xy=True)` to region-specific metric CRS.
- Turkey/default metric projection: regional Lambert Conformal Conic configuration.
- Frontend distance: Haversine with Earth radius 6,371,000 m.
- Frontend polygon area: local planar/equirectangular approximation around an anchor.
- Backend zones: GeoJSON `[lon,lat]`, transformed into metric Shapely geometry.

The explicit boundaries are good, but the coexistence of `[lat,lng]`, GeoJSON `[lng,lat]`, Cesium degrees `(lng,lat,height)`, and pyproj `always_xy` makes axis-order regression a persistent risk.

### Vertical datums

| Domain | Canonical static contract |
|---|---|
| Cesium rendering | WGS84 ellipsoid height |
| Operator display | EGM96 MSL |
| Telemetry assumption | EGM96 MSL unless ellipsoid altitude is supplied |
| Regional terrain source | EGM2008 MSL |
| Backend planner | meters MSL, with request support for MSL or AGL |

### Conversion path

`verticalDatum.js` loads two global 5-minute `uint16` grids and bilinearly interpolates geoid separation:

`ellipsoid height = orthometric height + source geoid separation`

then:

`target orthometric height = ellipsoid height - target geoid separation`

Aircraft rendering prefers:

1. reported WGS84 ellipsoid feet;
2. reported EGM96 MSL feet converted to ellipsoid meters;
3. currently loaded visual ground height as a fallback.

Ground cursor/elevation returns unavailable rather than inventing a terrain measurement when the provider is ellipsoid or filtered outside real coverage.

### Altitude risks

- **Verified:** backend terrain loading clamps negative values to 0, conflating below-sea-level terrain and nodata/sea.
- **Verified:** airspace lower/upper altitude properties are loaded but ignored by rendering.
- **Verified:** replay uses ellipsoid terrain but places recorded aircraft at converted true altitude.
- **Possible:** an aircraft with missing datum metadata is interpreted under the global EGM96 telemetry assumption.
- **Possible:** configured global terrain defaults to WGS84 even though the default endpoint’s source label mentions EGM2008; a wrong environment declaration would systematically offset terrain.
- **Not found:** uncertainty/tolerance metadata propagated with terrain, telemetry, history, exports, or UI values.
- **Not found:** continuous route elevation profile, line-of-sight/viewshed, contour, hillshade, or clearance profile.

---

## 9. Layer and Source Architecture

Cesium does not use Mapbox-style source IDs/layer IDs, so the table uses data owner plus entity/primitive ID conventions.

| Layer | Data source | Geometry/render type | ID/source convention | Visibility/default | Update/selection/persistence |
|---|---|---|---|---|---|
| Zones | drawing store / operational sync | classified polygon faces + ground border + preview | `zone-{id}#faceN` and related | on | React-driven entity rebuild; click/edit; local + shared persistence |
| Routes | drawing store / operational sync | ground-clamped visible, underlay, hit line, vertices | `route-{id}`, `#underlay`, `#hit`, `#vN` | on | edit/select; local + shared persistence |
| Mission routes | engine or synchronized runtime | altitude-positioned planned/followed/entrance polylines | `missionroute-{key}-...` | tied to routes | engine subscription/source-derived; not drawing persistence |
| Targets | drawing store | ground billboard + DOM label | `target-{id}` | on | selectable/actionable; persisted |
| GCS | fleet store | ground billboard + coverage polygon/polyline | `gcs-{id}` | on | selectable/editable; persisted |
| Fleet conflicts | validation output | CustomDataSource line/label/point/zone | conflict-prefixed IDs | on | recomputed from fleet/drawings; event history |
| Measurements | drawing store | fill/border/radius/hit/vertices, ground clamped | `measurement-{id}` family | on | selectable/editable/context delete; persisted |
| Markers | drawing store | ground billboard + label | `marker-{id}` | on | persisted |
| Airports | local tiled JSON or CSV | BillboardCollection; optional DOM labels | `airport-marker-{id}` | on | camera-bounded/cached, selected tooltip; reference data only |
| Airspace | configured/local GeoJSON | ground polygon + dashed ground border | `airspace-{id}` / `#border` | off | camera-bounded, max 350; no editing/persistence |
| Graticule | computed from camera | PolylineCollection + LabelCollection | collection-owned | off | camera changed/moveEnd; throttled |
| Edit handles | current review item | Cesium entities and screen handlers | `edit-*` | contextual | direct point drag; coordinated with other handlers |
| Aircraft | telemetry engine | BillboardCollection + PolylineCollection + labels | primitive `.id = aircraft id` | on | direct engine subscription; selection/follow |
| Per-aircraft trails | telemetry reconciler | polyline per aircraft | primitive map by aircraft id | on | short bounded trail; engine-specific retention |
| Route guidance | current position to target | dashed polyline per aircraft | primitive map by aircraft id | on | staggered update |
| Aircraft clusters | screen grid | cluster billboard + count label | pooled slots | on | hysteresis, every fifth engine tick |
| Fleet trails | swarm centroid buffer | PolylineCollection | swarm id | off | every 60 ticks; bounded two-tier history |
| Dive prediction | engine/selection | predicted path/point entities | `divepredict-*` | conditional | selected aircraft |
| Swarm centroids | engine | centroid markers/labels | `swarmcentroid-*` | on | engine-driven |
| Target ping | current move target | single point | transient | while moving | transient |
| Replay | IndexedDB/in-memory history | CustomDataSource tracks/points/labels | `track-{id}`, `aircraft-{id}` | panel-dependent | sampled history; independent viewer |

### Ordering

The main viewer uses one default entity collection plus multiple primitive/custom-data-source collections. Explicit `zIndex`-style global ordering is not defined; ordering is primarily insertion and Cesium primitive/entity pipeline behavior. Ground classification and `disableDepthTestDistance` are used selectively. Cross-layer depth/order correctness on tilted terrain **cannot be determined statically**.

### Data ownership

- Drawings/fleet: local stores plus operational backend.
- Aircraft/mission routes: selected telemetry authority, with operational state as a cross-browser fallback.
- Reference facilities: static/tiled local data.
- Airspace: optional externally configured GeoJSON.
- Basemap/terrain: browser/static provider chain; independent of planner graph data.

---

## 10. Entity Rendering and Real-Time Update Flow

### Active local engine

The ignored machine-local `.env.local` sets `VITE_TELEMETRY_ENGINE=backend`. Static control flow is:

1. operator action in `MapWindow`;
2. `useBackendTelemetryEngine` creates `/plan` payloads;
3. proxy `backendMissionClient.js` posts to FastAPI;
4. backend process worker performs route planning;
5. a per-mission MAVLink WebSocket streams at configured 20 Hz while simulation physics runs at 50 Hz;
6. proxy telemetry reconciliation updates mutable aircraft state/trails;
7. `AircraftLayer` subscribes directly and mutates Cesium primitives;
8. React panels receive a separately throttled 200 ms snapshot;
9. backend operational runtime publishes a bounded 1 Hz shared snapshot to SQLite/WS.

This is a good separation of high-frequency render state from React UI state.

### Aircraft render strategy

**Verified**

- One persistent `BillboardCollection`, `PolylineCollection`, cluster billboard collection, and label collection per viewer.
- Aircraft are incrementally added/removed rather than recreating all collections.
- Billboard positions/rotations update on engine notifications.
- Icons are three prebuilt aircraft canvases; heading is a GPU-side rotation.
- Per-swarm color-object cache is bounded at 500.
- Scratch Cartesian objects/pools reduce hot-path allocation.
- Trail work is distributed across six tick slots.
- Guidance updates every three ticks.
- Clustering recomputes every five ticks, with a 34 px cell, threshold 4, and sticky threshold 3.
- Billboard altitude follows the explicit ellipsoid/MSL conversion path.

### Replay scaling

Full replay tracks are rendered when 150 or fewer aircraft are selected, or when a group/aircraft filter narrows the set. Above that, only the first snapshot contributes track geometry while points continue to move with sample index. This is a static scalability guard, but the operator-visible degradation/legend is not evident.

---

## 11. Trail and Track Architecture

There are four distinct trail/history concepts:

| Trail | Authority | Retention/bound | Render cadence | Purpose |
|---|---|---|---|---|
| Backend-engine aircraft trail | proxy backend reconciler | 20 s or 2 km logical window; physical ring 600; reset on >3 km jump | renderer every 6 engine ticks | live short/dense trail |
| Gateway aircraft trail | frontend telemetry reconciler | `VITE_TRAIL_POINT_LIMIT`, default 600, clamp 20-5000; min 1 m, max 5 s stationary gap; stale cleanup | renderer every 6 ticks | live gateway trail |
| Operational shared trail | backend operational runtime | 40 points/aircraft default; total store cap 100,000; 1 Hz publish; removed when inactive | cross-browser snapshot | shared/degraded view |
| Fleet whole-mission trail | frontend swarm centroid buffer | 900 recent + archive capped/halved around 2,000 per swarm | push every 60 ticks; LOD by camera height | optional long-duration mission shape |
| Replay snapshots | mission timeline + IndexedDB | 50k aircraft samples/record; 500k aggregate; record/event/byte caps | base 1 Hz, slower for >100 aircraft | post-mission replay |

### Strengths

- All identified trails have explicit count/time/distance bounds.
- The fleet trail preserves mission start by thinning older samples rather than dropping the oldest segment entirely.
- Trail, UI history, and operational snapshot responsibilities are separated.

### Gaps

- Operators cannot configure trail duration/quality from a unified policy.
- Trail gaps/telemetry discontinuities are not represented as explicit segments.
- Four retention models can show materially different histories without a provenance legend.
- Replay stores sampled positions but not a complete source/datum/uncertainty contract.
- Long-duration/full-scale visual and memory behavior **cannot be determined statically**.

---

## 12. Camera, Interaction, and Controls

### Camera controls

- Default Cesium rotate, tilt, translate, and look: disabled.
- Zoom: wheel and pinch only; inertia disabled.
- Pan: custom globe rotation preserving a picked ellipsoid anchor.
- Primary pan: middle-drag.
- Secondary left-drag behavior: mode-dependent in `useLeftClickTool`; selection/pan coordination is custom.
- Tilt: Arrow Up/Down, 60°/s, clamped -90° to -5°.
- Collision: enabled; minimum 50 m from terrain.
- Initial view: 39°N, 35°E, 650 km, pitch -70°.
- Focus/follow: `lookAt` at -45°, preserving current approximate range between 300 m and 400 km.
- Multi-point focus: `flyToBoundingSphere` for 0.55 s.
- Default double-click-to-zoom: disabled.
- No compass, home, geocoder, scene picker, navigation help, timeline, or animation widget.

### Pointer semantics

- Right-click: entity-aware selection/context/cancel.
- Middle single-click: delayed target placement/action.
- Middle double-click: context command menu.
- Middle-drag: pan.
- Hover: target/marker screen-distance tests with throttling.
- Left-click/drag: drawing, entity selection, aircraft/airport selection, or box selection depending on mode.
- Drawing edit handles own separate handlers and coordinate with pointer actions through shared refs.
- Mouse ground coordinates/elevation are throttled and terrain-aware.

### Risks

- Multiple independent `ScreenSpaceEventHandler` instances exist on the same canvas. Coordination code is extensive, which is evidence of known ownership complexity.
- Custom pan anchors to the ellipsoid, not loaded terrain; behavior at extreme tilt/mountains/poles needs runtime confirmation.
- Hover loops iterate targets and markers; practical cost depends on data count.
- Manual real-mouse behavior is required to certify middle-click, drag thresholds, context menus, and edit cancellation. Static or synthetic tests alone are insufficient.

---

## 13. Configuration and Environment Architecture

### Precedence and persistence

1. Build-time `VITE_*` environment values.
2. Persisted `localStorage` HUD configuration for runtime display choices.
3. Source defaults.
4. Provider network/data availability determines fallbacks.

`mapMode`, terrain preference, filters, zoom ceiling, datum display, drawing geometry, and layer visibility are saved under `gcs.hud-config.v1`. The actual browser’s persisted choice **cannot be determined statically**.

### Main frontend environment keys

| Group | Keys |
|---|---|
| Backend/gateway | `VITE_TELEMETRY_ENGINE`, `VITE_BACKEND_API_URL`, `VITE_BACKEND_WS_URL`, `VITE_TELEMETRY_WS_URL`, `VITE_MAVLINK_COMMANDS_ENABLED` |
| Terrain | `VITE_GLOBAL_TERRAIN_URL`, `VITE_CESIUM_ION_TOKEN`, `VITE_GLOBAL_TERRAIN_HEIGHT_DATUM`, `VITE_TERRAIN_SAMPLE_LEVEL` |
| Reference data | `VITE_AIRPORT_TILE_URL`, `VITE_AIRSPACE_GEOJSON_URL`, `VITE_OPENAIP_API_KEY` |
| Operational sync | `VITE_OPERATIONAL_API_URL`, `VITE_OPERATIONAL_WS_URL`, `VITE_OPERATIONAL_API_TOKEN`, `VITE_OPERATIONAL_WORKSPACE_ID` |
| Memory | eight `VITE_*` cache/prewarm limits |
| Flight thresholds | waypoint/route-deviation and MAVLink system/component IDs |

### Current ignored `.env.local`

No secret value was printed. It selects:

- backend telemetry;
- loopback HTTP/WS backend URLs;
- every map-memory tunable at its accepted maximum:
  - globe tile cache 2,000;
  - calibrated terrain 8,000;
  - terrain sample entries 10,000;
  - sample in-flight 128;
  - imagery per level 640;
  - imagery total 1,280;
  - remembered prewarm URLs 19,200;
  - pending prewarm images 64.

Because `*.local` is Git-ignored, this is machine-specific and not a reproducible deployment contract.

### Backend configuration

`Code\backend\config.py` centralizes:

- server port and 2 MiB request cap;
- CORS and optional operational token;
- planning worker count/recycling;
- regional artifact paths/profile;
- operational SQLite budgets, workspace, retention, and publish cadence;
- timeline persistence;
- telemetry cadence;
- simulation cadence and logs.

The production Python requirements are mostly unpinned, so deployment reproducibility is weak.

---

## 14. Backend Geospatial Services

### Network endpoints relevant to mapping

The current FastAPI router exposes:

- `/plan`, reform, prefetch, prefetch-zones, prefetch-route;
- mission status, alarms, telemetry-extra, commands;
- planned/followed path byte endpoints;
- simulation time and debug injection;
- extensive mission debug data/dashboard endpoints;
- `/ws/telemetry/{mission_id}` MAVLink and `/ws/telemetry-json/{mission_id}`;
- timeline task CRUD/claim/complete;
- operational snapshot, mutation, health, and WebSocket.

No backend endpoint was found that serves the Cesium imagery or terrain tile tree. Vite/static deployment serves those files.

### Planning data flow

`/plan` → mission validation/task orchestration → `uav_adapter.py` → regional catalog/runtime → Shapely/pyproj/terrain/tile provider → route bytes/CSV → simulation → MAVLink WebSocket.

The active `global` profile discovers seven regional bundles:

- Balkans;
- East Mediterranean;
- Central Europe;
- Western Europe;
- Middle East;
- Turkey;
- West Asia Lite.

The local bundle footprint is 101,676,762,678 bytes: 101.677 GB decimal (94.694 GiB).
Each region includes a manifest, SQLite tile store, resident/canonical terrain
binaries/manifests, and landmark arrays/checksums. This data supports routing and flight
simulation; it is not browser-display imagery.

### Backend terrain and CRS

- WGS84 points are transformed with `always_xy=True`.
- Regional manifests declare a metric CRS and WGS84 bbox.
- DEM is reprojected/sampled into metric grids.
- Terrain chunks use a bounded per-worker LRU, default 64 entries, described as about 256 MiB.
- Tile provider caches compressed blobs and assembled graphs.
- Planning workers default to at most two and recycle after configured task counts because warmed workers are memory-heavy.

### Operational synchronization

The backend publishes aircraft, mission routes, commands, trails, and simulation state at a default 1 Hz. It bounds per-aircraft trails, per-mission route points, total route points, commands, snapshot size, event state size, and subscriber queues. SQLite revisions support reconnect replay or full resync.

**Verified defect:** store mutation uses configured `RUNTIME_WORKSPACE_ID`, but direct hub broadcast uses literal `"default"`.

---

## 15. Offline and Cache Behavior

### Offline capability by component

| Component | Offline behavior | Status |
|---|---|---|
| Main imagery in forced `offline` | Local EOX z0-5, else NaturalEarthII | **Verified implementation** |
| Main terrain in forced `offline` | Turkey mesh; ellipsoid/unavailable elsewhere | **Verified implementation** |
| Cesium assets/workers | Copied into build under `/cesium` | **Verified** |
| Geoid grids | Bundled local | **Verified** |
| Airports | Bundled tiled JSON/CSV | **Verified** |
| Airspace | Default local file absent | **Unavailable** |
| CameraFeed | Always Google tile URL | **Not air-gapped** |
| Replay | Independent auto provider; can probe online if local imagery unavailable | **Not governed by offline choice** |
| App shell | No service worker/Workbox | **Not implemented** |

### Cache layers

- Cesium globe tile cache, configurable 100-2,000.
- `DatumTerrainProvider` calibrated tile LRU.
- terrain sample LRU and in-flight dedup/cap.
- imagery prewarm remembered-URL LRU and pending-image cap.
- airport tile cache/in-flight dedup; configured 6,000 though the pyramid has at most 680 tiles.
- browser HTTP cache requested with `force-cache` for manifests, images, and geoid assets.
- IndexedDB mission history with record/count/byte caps.
- localStorage fleet/drawings/HUD/operational snapshot cache.
- backend SQLite operational/timeline stores.
- backend planner blob/assembled graph/terrain source/chunk caches.

### Cold-start and failure behavior

- Main viewer renders an ellipsoid immediately, then installs data asynchronously.
- Missing local imagery falls to online or bundled, depending on mode.
- Missing global terrain becomes an explicitly unavailable ellipsoid.
- Missing regional terrain uses global.
- Missing airspace produces an on-map warning when enabled.
- Missing airport tiles fall back to worker-parsed CSV.
- Missing datum assets cause preload failure and unavailable conversions; exact UI recovery needs runtime verification.

### Offline conclusion

**Partially implemented.** The main map can be deliberately forced to local-only provider behavior, but the application as a whole cannot currently be certified air-gapped.

---

## 16. Performance and Scalability

### Strong static design choices

- Imperative primitive collections avoid React reconciliation for hot aircraft updates.
- Direct engine subscription is separated from 200 ms React snapshots.
- Backend physics (50 Hz), network telemetry (20 Hz), slow fields (~1 Hz), operational sync (1 Hz), and history sampling are decoupled.
- Trail/guidance/cluster work is staggered.
- Airport CSV parsing uses a worker; visible data is camera-bounded.
- Airspace is camera-bounded and capped at 350.
- Replay suppresses full tracks above 150 unfiltered aircraft.
- Provider/caches have hard ceilings and teardown paths.
- Vite ignores thousands of map assets during watch and uses bounded concurrent public-copy.
- Backend planning uses bounded workers, worker recycling, mmap artifacts, and multiple LRUs.

### Static bottlenecks and risks

1. Main Cesium uses continuous render mode even when telemetry is idle.
2. Replay adds a second WebGL context and independent asset/provider state.
3. Current local cache settings are all at safety ceilings.
4. A 2,000-tile globe cache can represent substantial decoded CPU/GPU memory; actual bytes depend on source/LOD/browser.
5. Imagery prewarm may enqueue up to 1,280 tile URLs per run across two zoom levels, though concurrent `Image` objects are capped at 64.
6. Global datum grids occupy about 35.6 MiB on disk and become typed arrays in browser memory.
7. Mission history can retain 500,000 aircraft samples and 100,000 events in memory.
8. Airport cache is sized above the entire current pyramid, so it effectively retains every requested airport tile.
9. `renderKey` and entity rebuild patterns in React layers can be costly for large drawing/airspace sets.
10. Follow-camera can invoke focus logic on high-frequency engine updates.
11. Backend regional workers are documented in source as roughly 1.7 GB warmed each; two backends in Compose can multiply memory pressure despite 5 GB limits.
12. The terrain mesh, imagery LOD, GPU texture footprint, and cross-browser WebGL behavior **cannot be quantified statically**.

### Scalability conclusion

The architecture contains many explicit bounds and hot-path optimizations, but the current machine overrides deliberately consume the maximum permitted envelope. No runtime FPS, frame-time, heap, private-working-set, GPU memory, WebSocket throughput, 500-aircraft soak, or browser-recovery evidence was produced by this audit.

---

## 17. Security and Licensing Review

### Security

| Finding | Evidence | Severity |
|---|---|---|
| Mission and debug REST endpoints have no authentication | `routes.py` route handlers | Critical if exposed |
| Telemetry WebSockets have no authentication; a connection starts flight | `routes.py:734-743` | Critical if exposed |
| MAVLink gateway root WS accepts bidirectional bytes without auth | `gateway/main.py:26-45` | Critical if exposed |
| Operational API token defaults unset/open | `backend/config.py:180-195`; `operational_routes.py` | High |
| Backend CORS defaults `*`, credentials true, all methods/headers | `backend/config.py:163-195`; `kinematik/main.py:115-126` | High |
| Operational WS token is placed in query string | `operationalSyncClient.js:133-139` | High |
| OpenAIP key is a Vite client variable and sent from browser | `airspaceData.js:52-58` | High if treated as secret |
| Current local URLs use plaintext `http://`/`ws://` | ignored `.env.local` | Moderate locally; High remotely |
| Operational aircraft/routes/trails cached unencrypted in localStorage | `operationalSyncClient.js:174-181` | Moderate |
| Development terminal forwarder truncates/control-cleans but no sensitive-key redaction was found | logger source | Moderate |
| Workspace IDs are validated against a safe character pattern | `operational_routes.py` | Positive |
| Request body and operational object/snapshot sizes are capped | backend config/routes/store | Positive |

The default hosts are loopback in local scripts/config, which is an important mitigating condition. Deployment exposure, TLS termination, network ACLs, and reverse-proxy authentication **cannot be determined statically**.

### Licensing/data governance

| Source | Repository evidence | Assessment |
|---|---|---|
| Cesium packages | Apache-2.0 package metadata | Clear |
| EOX mirrored imagery | Manifest names provider, source, date, attribution, resolution, and restrictions | Good provenance, but attribution UI is broken and deployment permission requires confirmation |
| OurAirports | Manifest says public domain and records generation date | Clear in repo; update policy still manual |
| EGM96/EGM2008 | Metadata says GeographicLib/NGA | Source recorded; redistribution terms not bundled |
| Turkey terrain | Copernicus script plus Terrarium gap-fill path | Incomplete per-cell source/datum/version provenance |
| Re:Earth/Mapterhorn terrain | Endpoint and attribution string in code/docs | No pinned service agreement/SLA/version in runtime manifest |
| Google imagery | Raw endpoint only | No repository evidence of permission, API contract, attribution compliance, or cache rules |
| NaturalEarthII | Cesium-bundled credit string | Package source known; separate data-license record not found |

### Critical attribution defect

Three independent facts establish the defect:

1. `.cesium-viewer-bottom { display:none; }`.
2. JavaScript toggles only `creditContainer`, a descendant.
3. local EOX imagery never satisfies the “online imagery/terrain” predicate even though its manifest requires attribution.

Therefore attribution is not merely “possibly hidden”; it is **Verified structurally suppressed** in the current CSS/logic.

---

## 18. Test Coverage

### Inventory

- Frontend: **56** Vitest files.
- Proxy: **6** Vitest files.
- Backend kinematik: **28** pytest files.
- Gateway: **5** pytest files.

No test was run during this audit.

### Mapping/geospatial coverage present

- HUD map/filter/zoom persistence and normalization.
- Region bounds/filter and provider request gating.
- Imagery prewarm tile math/bounds.
- Terrain manifest, fallback, datum provider, and sampling utilities.
- Airport tiled-data loading.
- Geometry, snap geometry, route tool/adherence.
- Fleet trail buffer bounds/thinning.
- Mission route layer data behavior.
- Backend formation mapping.
- Frontend memory safety ceilings.
- Backend region catalog/global routing, corridor widening, graph/cache budgets.
- Operational state/store/runtime/routes/hub/watch.
- Gateway routing/backpressure/reassembly/reconnect.

### Major gaps

- No test constructs the main or replay `Cesium.Viewer`.
- No visual regression/screenshot suite was found.
- No WebGL/terrain/imagery integration test was found.
- No automated attribution visibility test.
- No test for whole-application offline/network silence.
- No test for CameraFeed obeying map mode; it currently does not.
- No airspace layer test and no default airspace dataset.
- No known-point global EGM96/EGM2008/terrain accuracy suite was identified.
- No mixed Copernicus/Terrarium boundary test.
- No below-sea-level backend terrain test.
- No true 2D/Columbus/main-scene parity tests.
- No real-mouse interaction suite for middle drag/click, edit-handle cancellation, or lasso.
- No 500-aircraft long-running browser/GPU/memory soak evidence.
- No security/auth/CORS exposure suite.
- No non-default operational workspace broadcast test; current source defect escaped.

---

## 19. Legacy and Duplicate Implementations

| Item | Current status | Risk/recommendation |
|---|---|---|
| Leaflet implementation | Earlier history/comments; no active dependency/import | Keep migration notes concise; remove misleading active-language comments |
| Historical `Code/src` layout | Not active in current checkout; active root is `Code/frontend/src` | Do not port from old snapshots without contract comparison |
| Main and replay Cesium viewers | Both active but independently configured | Extract shared viewer/source/credit policy; preserve intentional scene differences |
| CameraFeed map-like tile view | Independent Google source, mode, retry, and attribution behavior | Put under a central map-source/offline policy |
| Backend planner terrain versus Cesium display terrain | Intentionally separate | Add explicit provenance/correlation contract; never imply same terrain source |
| Direct gateway versus backend simulator telemetry reconcilers | Two active modes with different trail semantics | Document/normalize shared output and retention contracts |
| Local storage plus operational authoritative storage | Layered transitional architecture | Keep server authority clear; minimize stale client fallback ambiguity |
| `terrain/layer.json.bak` | Distinct, unconsumed backup | Remove from deployable public assets after review |
| `manifest.json` versus `coverage.json` | Code supports both; only coverage exists | Standardize one schema/name |
| `generate_local_terrain.py` and `generate_turkey_terrain.py` | Older/general versus current regional generator | Mark canonical tool and archive/deprecate others |
| `generate_western_hemisphere_placeholder.py` | Explicit flat placeholder; no active global tree | Keep out of production data path; label test-only |
| `fill_dem_gaps.py` source renaming | Active-capable build tool erases provenance distinction | Replace with source-aware manifest and datum conversion |
| `graph_db.db` | Turkey-only legacy rollback store | Keep isolated from active global catalog and document expiry |
| Docs saying CameraFeed uses Esri | Code uses Google | Correct immediately |
| Docs saying attribution remains enabled | CSS/provider logic disproves it | Correct after fixing source behavior |
| Docs saying no external service/account required | Main default terrain and camera can call external sources | Scope claim to an explicitly forced offline configuration |

Git history on the current branch shows rapid mapping transitions from July 20-29, including terrain, camera, memory, backend, config, and logging changes. A remote `proto-1.1.2` branch contains a later backend-authoritative command simulation commit not present at the audited HEAD; it was not treated as current implementation.

---

## 20. Capability Matrix

| Capability | Status | Evidence label | Notes |
|---|---|---|---|
| Main 3D globe | Fully implemented statically | Verified | Cesium Scene3D, terrain, altitude entities |
| Replay 2.5D | Implemented | Verified | Columbus view |
| Main true 2D | Missing | Not found | No scene switch |
| Local basemap | Partial | Verified | real EOX, only z0-5 |
| Online basemap | Implemented technically, governance incomplete | Verified | hard-coded Google |
| Bundled degraded basemap | Implemented | Verified | NaturalEarthII |
| Regional real terrain | Implemented | Verified | Turkey z0-10 |
| Global online terrain | Conditional | Strongly indicated | depends on endpoint/token/network |
| Global offline terrain | Missing from checkout | Verified | expected path absent |
| EGM96/EGM2008 conversion | Implemented | Verified | global grids + interpolation |
| Terrain provenance | Partial | Verified/Possible | mixed-source gap-fill not recorded |
| Below-sea-level backend terrain | Incorrect | Verified | negative clamp |
| Airports/airfields/heliports | Implemented as points | Verified | 71,064-record pyramid |
| Runways | Missing | Not found | no dataset/geometry |
| Real airspace | Loader only; data unavailable | Verified | default file absent |
| Volumetric airspace | Missing | Verified | altitude props ignored |
| Drawing zones/routes/targets/GCS/measurements | Implemented | Verified | edit/select/persistence paths |
| GeoJSON airspace import | Partial | Verified | Polygon/MultiPolygon only |
| GeoJSON/KML drawing export | Missing | Not found | custom JSON only |
| Live aircraft rendering | Implemented statically | Verified | imperative Cesium |
| Aircraft clustering | Implemented | Verified | grid/hysteresis |
| Per-aircraft trails | Implemented | Verified | bounded, engine-dependent |
| Whole-mission fleet trail | Implemented, default off | Verified | two-tier bounded buffer |
| Mission replay/history | Implemented | Verified | IndexedDB + second viewer |
| Route terrain/zone preflight | Partial | Verified | waypoint/geometry analysis, no full profile |
| Terrain profile/LOS/viewshed/contours/hillshade | Missing | Not found | — |
| Region request filters | Implemented | Verified | main terrain/imagery + airport |
| Zoom ceiling | Implemented | Verified | main provider + airport |
| Whole-app air-gap mode | Missing | Verified | camera/replay divergence |
| Managed offline app shell | Missing | Not found | no service worker |
| Attribution compliance | Broken | Verified | CSS + logic |
| Authenticated backend/gateway | Missing/default-open | Verified | — |
| Large-fleet runtime proof | Unclear | Cannot determine statically | requires soak/instrumentation |
| Browser/mobile visual compatibility | Unclear | Cannot determine statically | no runtime/visual suite |

---

## 21. Prioritized Risks and Recommendations

| Rank | Severity | Finding | Impact | Recommended action | Confidence |
|---:|---|---|---|---|---|
| 1 | Critical | Cesium/provider credits are structurally hidden; local EOX credit logic is also wrong | License breach, loss of provenance, deployment blocker | Remove ancestor hide; centralize per-source credits; show EOX/Google/terrain credits in main, replay, and CameraFeed; add DOM/visual tests | Verified |
| 2 | Critical if exposed | Mission/debug/telemetry and gateway endpoints unauthenticated; WS connection starts mission | Unauthorized command, flight start, telemetry/location disclosure | Require authenticated principals/scopes, TLS, origin allowlist, mission authorization; make connection observational rather than start trigger | Verified |
| 3 | High | “Offline” does not govern CameraFeed/replay/external airspace | Air-gap violation and unexpected data egress | Introduce one application-wide network policy consumed by every map-like surface and data loader; add zero-network test | Verified |
| 4 | High | Mixed terrain input provenance/datum is erased | Systematic altitude error and unsafe clearance decisions | Preserve per-cell source/datum/version; convert before mesh generation; rebuild manifest; test seams/control points | Verified/Possible impact |
| 5 | High | Backend clamps negative elevation to zero | Incorrect below-sea-level terrain/clearance | Separate nodata/sea policy from valid negative terrain; add Dead Sea/coastal tests | Verified |
| 6 | High | No offline global real terrain | Global operations degrade to unavailable ellipsoid | Install/licence a global offline quantized-mesh dataset or explicitly constrain supported area | Verified |
| 7 | High | All local map-memory overrides are at hard ceilings; replay adds second WebGL context | OOM/GPU pressure risk on 16 GiB systems | Restore conservative defaults; benchmark before raising; expose memory profile; limit/consolidate replay context | Verified configuration; runtime impact unverified |
| 8 | High | Airspace dataset missing; altitude limits ignored; runways absent | Incomplete operational picture and false ground-only representation | Integrate versioned offline/online airspace and runway data; render altitude bands/volumes; expose freshness/no-data | Verified |
| 9 | High | Runtime operational event broadcasts literal default workspace | Non-default workspace live state can lag/misroute | Broadcast `RUNTIME_WORKSPACE_ID`; add multi-workspace WS test | Verified |
| 10 | High | Client-exposed OpenAIP/operational tokens and WS query token | Credential leakage via bundle, URLs, logs, history | Put provider calls behind authenticated backend; use short-lived WS auth/subprotocol/cookie under TLS | Verified |
| 11 | Medium | Replay source/filter/credit policy diverges and may leak an async provider on unmount | Inconsistent source, memory/resource leak | Pass resolved policy into replay; destroy late provider; add mount/unmount stress test | Verified/Possible |
| 12 | Medium | Google raw tile endpoint has no repository governance record or attribution | Uncertain permitted use and caching | Replace with contracted provider/API; document terms, key restrictions, quotas, attribution | Verified gap; legal status cannot be determined statically |
| 13 | Medium | Python deps are unpinned; frontend uses caret ranges | Reproducibility and security drift | Lock production dependencies and generate SBOM/license inventory | Verified |
| 14 | Medium | Four trail/history semantics differ without provenance | Operator sees inconsistent routes/history | Label source/cadence/retention; define canonical history contract | Verified |
| 15 | Medium | No main 2D mode or mode-parity contract | Requirement ambiguity and unsupported workflows | Decide supported modes formally; implement/test only required modes | Verified |
| 16 | Medium | No visual/WebGL/offline/attribution/real-mouse/soak tests | High-risk defects escape unit suite | Execute the separate plan; automate stable portions and retain manual acceptance evidence | Verified gap |
| 17 | Medium | App docs contradict current source | Unsafe operator/deployment assumptions | Correct Esri/Google, offline scope, attribution, and external-service claims | Verified |
| 18 | Low | Distinct public `layer.json.bak` and redundant terrain tools | Deployment clutter/provenance ambiguity | Archive outside public output; designate canonical scripts | Verified |

---

## 22. Final Conclusions

### 1. Which mapping libraries/frameworks are used?

**CesiumJS 1.143.0 is the only active general-purpose map engine.** React/Vite hosts it; Canvas 2D generates icons/fallback visuals; FastAPI/Shapely/pyproj/Rasterio support backend geospatial planning. Leaflet is historical only. No Mapbox/MapLibre/OpenLayers/Resium/ArcGIS/deck.gl/Three.js implementation was found.

### 2. What modes are implemented?

The main map is a **true 3D Cesium globe**. Mission replay is **2.5D Columbus view**. Ground-clamped drawings are 2D/2.5D overlays within the 3D scene. A main true-2D mode and main Columbus-mode switch are not implemented. Overall classification: **hybrid**.

### 3. How is the map initialized?

`main.jsx` sets the Cesium asset base and loads datum grids; `App.jsx` mounts `MapWindow`; `useCesiumViewer` creates the main Viewer with an ellipsoid placeholder, restricted camera controls, continuous rendering, terrain collision, and no standard widgets. An async effect resolves imagery/terrain, wraps them with request filters, installs them, and tears providers/viewer down on changes/unmount.

### 4. Which basemaps and terrain sources are used?

Imagery: local EOX Sentinel-2 z0-5, hard-coded Google XYZ online fallback, and bundled NaturalEarthII. Terrain: local Turkey quantized mesh z0-10, optional offline global quantized mesh (missing), default Re:Earth/Mapterhorn online endpoint, optional Cesium World Terrain token fallback, and an honest ellipsoid-unavailable state.

### 5. How are layers and sources organized?

`MapWindow` composes all layers. Drawings/fleet come from local stores plus operational sync; aircraft/routes come from the selected telemetry engine or synchronized runtime; airports are local tiled JSON/CSV; airspace is configured/local GeoJSON; basemap/terrain are provider chains. Cesium entity IDs and primitive maps replace Mapbox-style source/layer IDs.

### 6. How are 3D entities and trails handled?

Aircraft are canvas-textured Cesium billboards at converted ellipsoid altitude, updated imperatively outside React. Per-aircraft polylines show bounded live trails and guidance. Screen-grid clustering is throttled/hysteretic. Optional per-swarm whole-mission trails use a bounded recent ring plus thinned archive. Replay uses sampled IndexedDB history in a second viewer.

### 7. How do camera and interactions work?

Wheel/pinch zoom and custom globe pan replace most default Cesium navigation. Middle-click/double-click/drag, right-click entity actions, mode-aware left click/box selection, arrow-key tilt, camera focus/follow, terrain collision, and multiple coordinated edit/draw handlers are implemented. Real-mouse behavior was not executed and remains an acceptance requirement.

### 8. What is the coordinate and altitude architecture?

Frontend canonical order is `[lat,lng]`; Cesium/GeoJSON/pyproj boundaries reverse to longitude-first. WGS84/ECEF is the render frame. Operator/telemetry MSL is EGM96; regional terrain is declared EGM2008; Cesium uses ellipsoid height. Bundled global geoid grids perform bilinear conversions. Backend planning uses regional metric CRS and MSL/AGL inputs. Mixed terrain provenance and negative-elevation clamping are major defects.

### 9. How are configuration and backend integration handled?

Source defaults, `VITE_*` build variables, and localStorage HUD preferences govern the frontend. The current ignored local env selects backend telemetry and maximum cache settings. Proxy source bundled through a Vite alias performs `/plan` and WS integration. FastAPI owns planning/simulation/operational synchronization; it does not serve visual map tiles.

### 10. What offline/cache behavior exists?

The main provider can be forced offline and uses bundled/static data. Airports and datum grids are local. There is no global offline real terrain, no default airspace file, and no service worker. CameraFeed is always Google-backed and replay has an independent auto policy, so whole-application air-gap support is missing. Multiple bounded in-memory/browser/backend caches exist.

### 11. What are the likely performance bottlenecks?

Continuous main rendering, a second replay WebGL context, maximum local cache overrides, large globe/terrain/history budgets, provider prewarm bursts, camera-follow updates, and large React entity rebuilds outside the optimized aircraft path are the main static risks. Backend workers are individually memory-heavy. Actual bottlenecks cannot be ranked without live CPU/GPU/heap/network captures.

### 12. What security and licensing concerns exist?

Critical concerns are hidden attribution, raw Google usage without repository governance, unauthenticated flight/telemetry/debug/gateway surfaces, default-open operational auth, wildcard credentialed CORS, client-exposed provider/operational tokens, and plaintext local endpoint defaults if copied to remote deployment. EOX and airport manifests contain useful provenance, but terrain per-cell provenance is incomplete.

### 13. What test coverage exists?

There is substantial unit/contract coverage for geometry, filters, provider wrappers, terrain/datum utilities, airport data, trails, memory ceilings, backend routing/cache/operational behavior, and gateway transport. There is no constructed-viewer integration, visual regression, whole-offline, attribution, main/replay parity, real-mouse, known-point global vertical accuracy, or long-running large-fleet browser/GPU soak evidence.

### 14. What duplicated or legacy implementations remain?

Leaflet and the old layout remain only in history/comments. Active duplication/divergence remains between main/replay viewers, backend/gateway reconcilers, short/shared/fleet/replay trails, planner versus Cesium terrain, and CameraFeed versus main imagery policy. Stale public backup data, multiple terrain generators, an explicit placeholder generator, and source-inaccurate documentation should be consolidated or clearly archived.

---

## Static audit disposition

The requested discovery and architecture audit is complete for the readable current checkout. No runtime behavior was claimed as observed, no service was started, no test was run, no network source was probed by this audit, and no repository/config/cache/database file was modified. The accompanying runtime verification plan remains explicitly unexecuted.
