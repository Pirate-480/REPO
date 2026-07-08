# Swarm GCS — Data Flow & File Map

A map of every hand-off between the React/Cesium ground control client and the terrain-aware Python mission-planning
backend — which feature is designed where, and which file holds which information.

## Table of Contents

1. [Overview](#1-overview)
2. [Two Engines, One Interface](#2-two-engines-one-interface)
3. [Data Flow — SIM Mode](#3-data-flow--simulation-sim-mode)
4. [Data Flow — Live (WS) Mode](#4-data-flow--live-ws-mode)
5. [Where Is It? Quick Reference](#5-where-is-it-quick-reference)
6. [File Reference — Frontend](#6-file-reference--frontend)
7. [File Reference — Backend](#7-file-reference--backend)
8. [Notes & Dead Code](#8-notes--dead-code)

---

## 1. Overview

The project is two separate processes: a React/Cesium client running in the browser, and a separate Python (FastAPI)
backend process. The client itself is layered — pure logic at the bottom, React at the top.

```
engine/ (pure logic) › services/ (data & telemetry) › store/ (drawing state) › hooks/ (React bridge) › components/ (UI)
```

`engine/` and `services/` have no dependency on Cesium or React — pure functions, directly testable. `hooks/` wire
them into React's lifecycle. `components/` mostly just render; they carry almost no logic of their own.

## 2. Two Engines, One Interface

`MapWindow.jsx` instantiates both engines at once (`useSimulationEngine` and `useHybridEngine`) and picks which one
to use based on the selected data source (SIM / Live-WS). Both return the **exact same** external interface —
`acRef, subscribe, sendToTarget, sendRoute, sendRTB, resetFleet, disbandSwarm, formSwarm, swapSwarmMembership,
blackboxRef, alertLogRef, missionsRef, weatherRef, fleetVersion` (+ `wsStatus`, only on the hybrid engine) — which is
why `AircraftLayer`, `useSelection`, and every tool hook run without ever knowing which engine is active.

| Engine | What it does | Key underlying file |
|---|---|---|
| `useSimulationEngine.js` | Simulates the entire fleet purely on the client — 33ms tick, physics, collisions, RTB, battery. | `engine/simulationEngine.js` |
| `useHybridEngine.js` | Wraps that **same** SIM engine for the idle fleet; on dispatch sends a real mission to the backend, decodes the MAVLink stream, and merges mission aircraft back into the idle fleet. | `services/backendMissionClient.js`, `services/mavlinkDecoder.js` |
| `useTelemetrySocket.js` | ⚠️ No longer used — legacy mock-WS engine, exposes the same interface but isn't wired into `MapWindow.jsx` anymore. | `services/TelemetrySocket.js` |

## 3. Data Flow — Simulation (SIM) Mode

Runs entirely inside the client; never touches the backend. Single chain from fleet initialization to render:

```
TelemetryData.js  (generateInitialAircraftData — initial fleet, home-base coordinates, formation offsets)
  ↓
useSimulationEngine.js  (33ms tick loop — fleet ref is persistent, updated in place every tick)
  ↓
engine/simulationEngine.js — stepSimulation  (movement, RTB target, battery/fuel drain, collision marking)
  ├─ RouteOptimizer.js → calcNextPosition, detectCollisions (backed by spatialGrid.js)
  └─ geometry.js → buildAvoidingRoute (zone-avoidance routing, at dispatch time)
  ↓
MapWindow.jsx  (passes acRef down to AircraftLayer and the panels)
  ↓
AircraftLayer.jsx  (Cesium billboard/cluster render — ~30fps, uses iconCache.js + swarmColors.js)
```

## 4. Data Flow — Live (WS) Mode

Two separate sub-flows: **mission planning** (one-shot HTTP call + background compute) and **telemetry streaming**
(continuous MAVLink WebSocket). `[PY]`-tagged boxes are Python backend files, the rest are frontend files.

### 4.1 — Mission Planning (dispatch → READY)

```
usePointerActions.js  (a single middle-click → triggers sendToTarget)
  ↓
useHybridEngine.js — dispatchToBackend  (selected aircraft stay visible on the map, labeled "PLANNING MISSION")
  ↓
backendMissionClient.js — planMission()  (POST /plan)
  ↓
main.py — plan_mission_task [PY]  (runs in the background, sequentially, under planning_lock)
  ↓
TerrainMap3D.py  (load terrain.tif, convert to UTM, ground elevation + altitude ceiling)
  ↓
build_roadmap.py  (builds the PRM graph + macro-grid FROM SCRATCH; edge weights use ibitstar.py's energy formula)
  ↓
fast_create_path.py  (corridor narrowing via hierarchical_roadmap.py + networkx A* search)
  ↓
trajectory_planning.py  (fillet-arc smoothing → final 3D waypoint list)
  ↓
main.py — SwarmEngine is created  (status → READY)
  ↓
backendMissionClient.js — waitForMissionReady()  (polls /plan/status/{id} every 1200ms)
```

### 4.2 — Telemetry Stream (post-READY, continuous)

```
main.py — simulation_loop [PY, 50Hz]
  (runs continuously in the background, INDEPENDENT of the WS send loop: SwarmEngine.update →
   CoordinatedUAVEngine.update (leader) + _fly_towards (followers, formation.py offsets))
  ↓
main.py — /ws/telemetry/{id} [PY, 20Hz]
  (pymavlink encodes HEARTBEAT (every 50th tick) + GLOBAL_POSITION_INT + ATTITUDE per UAV,
   concatenated into one WS message)
  ↓
mavlinkDecoder.js — decodeMavlinkBatch  (real MAVLink v2 framing + CRC validation, mavlink-mappings dictionary)
  ↓
mavlinkDecoder.js — mavlinkMessagesToWireRows  (GLOBAL_POSITION_INT → [id, swarmId, lat, lon, alt, heading, speed])
  ↓
telemetryReconciler.js — mergeFrame  (merges narrow wire rows into the full aircraft schema in place)
  ↓
useHybridEngine.js — handleMavlinkMessages  (removes mission aircraft from the idle fleet, merges into combinedAcRef)
  ↓
MapWindow.jsx → AircraftLayer.jsx  (render)
```

## 5. Where Is It? Quick Reference

Direct answers to "which file do I go to for this information/feature" — grouped by topic.

### Flight, Physics & Commands

| Question | File | Note |
|---|---|---|
| Where is SIM aircraft movement/physics computed? | `engine/simulationEngine.js` | stepSimulation — every tick |
| How is the return-to-base (RTB) target determined? | `engine/simulationEngine.js` | computeRtbTarget |
| Where is collision detection? | `services/RouteOptimizer.js` | O(n) via spatialGrid.js |
| How is a zone-avoiding route built? | `engine/geometry.js` | buildAvoidingRoute |
| Where does a real mission get dispatched to the backend? | `hooks/useHybridEngine.js` | dispatchToBackend |
| Where is the backend aircraft's physics (formation-following)? | `simülasyon-backend/main.py` | SwarmEngine.update / _fly_towards, 50Hz |

### Swarm & Formation

| Question | File | Note |
|---|---|---|
| Frontend formation offsets (SIM) | `services/TelemetryData.js` | getFormationOffsets |
| Frontend formation name → backend name mapping | `engine/backendFormationMap.js` | toBackendFormationName |
| The backend's real formation geometry | `simülasyon-backend/formation.py` | right_echelon, line, v_formation, wall, turan |
| How is a swarm's color assigned? | `engine/swarmColors.js` | deterministic by swarmId, cached |
| Who computes the swarm centroid? | `engine/swarmMath.js` | consumed by SwarmCentroidLayer.jsx |

### Terrain & Path Planning (Backend)

| Question | File | Note |
|---|---|---|
| Where is terrain.tif loaded, ground elevation read? | `TerrainMap3D.py` | get_height, is_colliding, line_of_sight_3d |
| Where are altitude-ceiling / clearance constants? | `pipeline_config.py` | CONFIG — absolute_altitude_ceiling_msl etc. |
| Where is the PRM (roadmap) graph built? | `build_roadmap.py` | rebuilt FROM SCRATCH per mission, pickled |
| Where's the coarse/corridor pre-search? | `hierarchical_roadmap.py` | macro_astar_path, hub-label lower bound |
| Where does the actual A* search run? | `fast_create_path.py` | networkx.astar_path — **NOT ibitstar.py** |
| Where is route smoothing (fillet/B-spline)? | `trajectory_planning.py` | smooth_trajectory_fillet_arc |

### MAVLink & Telemetry

| Question | File | Note |
|---|---|---|
| Where are MAVLink messages encoded (backend)? | `simülasyon-backend/main.py` | websocket_telemetry — pymavlink |
| Where are MAVLink messages decoded (frontend)? | `services/mavlinkDecoder.js` | decodeMavlinkBatch — CRC + resync |
| Where does a narrow telemetry row merge into the full aircraft schema? | `services/telemetryReconciler.js` | mergeFrame |
| Where's the HTTP/WS contract with the backend? | `services/backendMissionClient.js` | planMission, createMissionSocket |

### Map Interaction (Mouse/Touch)

| Question | File | Note |
|---|---|---|
| Where is left-click / box selection? | `hooks/useLeftClickTool.js` | only active in SELECT mode |
| Where is middle-click (send-to-target / menu)? | `hooks/usePointerActions.js` | single=target, double=menu, drag=pan |
| Who wires those two hooks together? | `components/MapLasso.jsx` | forwards refs from useMapInteractions.js |

### Drawing, Missions & Persistence

| Question | File | Note |
|---|---|---|
| Where is zone/route/target/measurement state held? | `store/drawingStore.js` | single source of truth, pub/sub |
| Where is the black-box (flight recorder) report built? | `hooks/useBlackboxReport.js` | rendered by components/BlackboxReport.jsx |
| Where is save/load of drawings to a file? | `hooks/useDrawingFileIO.js` | drawingStore JSON import/export |

## 6. File Reference — Frontend

Full listing by directory. ⚠️ marks dead code no longer wired into the app.

### src/engine/

| File | Job | Main consumer(s) |
|---|---|---|
| `simulationEngine.js` | SIM's single tick step: movement, RTB, battery/fuel, collisions | useSimulationEngine.js |
| `geometry.js` | Distance/area/centroid/point-in-polygon/zone-avoidance math | useSimulationEngine, MeasureLayer, RouteDetailsPanel… |
| `spatialGrid.js` | Spatial hash grid for collision scanning | RouteOptimizer.js |
| `cesiumInteraction.js` | Cesium coordinate/pixel conversion, camera pan, entity classification | ~15 files — the shared Cesium adapter |
| `cesiumProviders.js` | Builds local imagery/terrain providers | useCesiumViewer.js |
| `iconCache.js` | Cached canvas icons per aircraft state | AircraftLayer, TargetPingLayer |
| `swarmColors.js` | swarmId → color, deterministic and cached | AircraftLayer, ExpanderPanel, SwarmSummary… |
| `swarmMath.js` | Swarm centroid computation | SwarmCentroidLayer.jsx |
| `clustering.js` | Screen-space clustering for dense aircraft rendering | AircraftLayer.jsx |
| `formatters.js` | Distance/area string formatting | MeasureLayer, RouteDetailsPanel, ZoneDetailsPanel |
| `egm96Placeholder.js` | Ellipsoidal→orthometric altitude approximation | RouteDetailsPanel, TargetDetailsPanel |
| `divePrediction.js` | Predicted dive-impact point/time | DivePredictionLayer.jsx |
| `backendFormationMap.js` | Local formation ID → backend formation name | useHybridEngine.js |

### src/services/

| File | Job | Main consumer(s) |
|---|---|---|
| `TelemetryData.js` | Constants + initial-fleet generator (coordinates, formations, task types) | nearly everywhere |
| `RouteOptimizer.js` | Distance/bearing/wind/next-position/collision helpers | useSimulationEngine, simulationEngine.js |
| `config.js` | Static satellite tile service config | CameraFeed.jsx, cesiumProviders.js |
| `binaryTelemetryProtocol.js` | ⚠️ Dead code — legacy custom binary frame encoder/decoder | TelemetrySocket.js (unused) |
| `TelemetrySocket.js` | ⚠️ Dead code — legacy mock WS client | useTelemetrySocket.js (unused) |
| `mavlinkDecoder.js` | Real MAVLink v2 frame decoding + wire-row conversion | useHybridEngine.js, backendMissionClient.js |
| `backendMissionClient.js` | Backend HTTP+WS client: planMission, waitForMissionReady, createMissionSocket | useHybridEngine.js |
| `telemetryReconciler.js` | Narrow wire-row → wide aircraft schema merge (in-place mutation) | useHybridEngine.js, useTelemetrySocket.js |

### src/store/ & src/hooks/

| File | Job |
|---|---|
| `store/drawingStore.js` | Single source of truth for everything drawn on the map (zones, routes, targets, measurements, markers) |
| `hooks/useSimulationEngine.js` | Pure local SIM data source |
| `hooks/useHybridEngine.js` | Hybrid real-backend data source |
| `hooks/useTelemetrySocket.js` | ⚠️ Dead code — legacy mock-WS data source |
| `hooks/useSelection.js` | Set of selected aircraft IDs |
| `hooks/useThrottledSnapshot.js` | ~5Hz React-state snapshot for panels |
| `hooks/useDrawingStore.js` | React binding over drawingStore |
| `hooks/useCesiumViewer.js` | Cesium Viewer setup |
| `hooks/useInteractionMode.js` | Active tool mode (SELECT/NORMAL/DRAW_*) |
| `hooks/useZoneTool.js, useTargetTool.js, useRouteTool.js, useMeasureTool.js` | Per-drawing-type tool logic |
| `hooks/useDrawingFileIO.js` | Save/load drawings to/from a file |
| `hooks/useBlackboxReport.js` | Black-box report generation |
| `hooks/useScreenSpaceClickHandler.js` | Shared click-handler factory for all drawing layers |
| `hooks/usePointerActions.js` | Mode-independent pointer: right/middle click |
| `hooks/useLeftClickTool.js` | Mode-dependent left click: select/box-select |
| `hooks/useMapInteractions.js` | Produces the shared refs/state between MapWindow and MapLasso |

### src/components/ (highlights)

| File | Job |
|---|---|
| `MapWindow.jsx` | **Root orchestrator** — wires every hook and ~20 child components together |
| `AircraftLayer.jsx` | Aircraft billboard/cluster render — ~30fps from engine.acRef |
| `MapLasso.jsx` | Mounts usePointerActions + useLeftClickTool |
| `SidePanel.jsx` | Main side panel — unit list, alerts, swarm summary, data-source selector |
| `UnitDetailsPanel.jsx` | Single-aircraft detail panel |
| `FormationBar.jsx` | Formation-mode selector toolbar |
| `MapCommandPanel.jsx / ContextActionMenu.jsx` | Middle-double-click context menu |
| `ZoneDrawLayer / RouteDrawLayer / TargetLayer / MeasureLayer` | Drawing layers (each feeds its own detail panel) |
| `BlackboxReport.jsx` | Flight-recorder report modal |

## 7. File Reference — Backend

9 Python files under `simülasyon-backend/`, no subpackages. Dependency direction: leaves (independent) → things
depending on them → `main.py` at the top.

| File | Job | Depends on | Used by |
|---|---|---|---|
| `main.py` | FastAPI app — REST orchestration, 50Hz physics loop, MAVLink + JSON WS | formation, pipeline_config, build_roadmap, fast_create_path, TerrainMap3D | — (entrypoint) |
| `TerrainMap3D.py` | terrain.tif loading, UTM conversion, obstacle inflation, ground/collision/line-of-sight queries | none | main.py, build_roadmap.py, fast_create_path.py |
| `pipeline_config.py` | Central CONFIG — PRM sampling and altitude constants | none | main.py, build_roadmap.py, fast_create_path.py |
| `formation.py` | Formation offset generators + yaw rotation | none | main.py |
| `build_roadmap.py` | Builds the PRM graph + macro-grid, pickles to disk | TerrainMap3D, hierarchical_roadmap, ibitstar, pipeline_config | main.py |
| `hierarchical_roadmap.py` | Coarse macro-grid layer + hub-label precomputation | none | build_roadmap.py, fast_create_path.py |
| `ibitstar.py` | 3D IBIT* sampling planner (includes RTree3D) | none | build_roadmap.py *(energy formula only)* |
| `fast_create_path.py` | Runtime path planning: load PRM, run A*, shortcut-prune | TerrainMap3D, hierarchical_roadmap, trajectory_planning, pipeline_config | main.py |
| `trajectory_planning.py` | Fillet-arc / B-spline route smoothing | none | fast_create_path.py |

## 8. Notes & Dead Code

**Dead Code** — The `TelemetrySocket.js` + `binaryTelemetryProtocol.js` + `useTelemetrySocket.js` trio is no longer
wired into `MapWindow.jsx`. Safe to delete since it exposes the same interface — currently only kept alive by its own
tests.

**Unused Path** — `ibitstar.py`'s actual `IBITStar3D.plan()` search algorithm is NEVER called on the live request
path — only its `calculate_energy_between_coords` energy formula is reused for edge weighting in `build_roadmap.py`.
The real search runs in `fast_create_path.py` via `networkx.astar_path`.

**Different Rates** — On the backend, physics (`simulation_loop`, 50Hz) and telemetry sending
(`websocket_telemetry`, 20Hz) are INDEPENDENT loops — the WS loop only reads the current state, it doesn't advance
it.

**Rebuilt Every Mission** — `build_roadmap.py` builds the PRM graph FROM SCRATCH for every mission (no cached/shared
graph) — this is why mission planning can take anywhere from a few seconds to tens of seconds.

---

*This report was produced by directly scanning the project's `src/` and `simülasyon-backend/` directories.*
