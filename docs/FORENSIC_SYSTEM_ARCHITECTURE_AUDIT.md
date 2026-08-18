# Forensic System Architecture Audit

**Status:** v1, 2026-08-15 — evidence-based audit, no code changes.
**Scope:** What the system actually is today, component by component, mapped against the four technology-selection studies already in this directory. Every claim below traces to a file:line citation gathered by six parallel, evidence-required research passes across the repository; confidence tags (**Confirmed** / **Strong inference** / **Weak inference** / **Unknown**) are preserved from that research wherever they matter.

## Document family

| Doc | Question it answers |
|---|---|
| [`UAV_PHYSICS_LAYER_TECHNOLOGY_DECISION_STUDY.md`](./UAV_PHYSICS_LAYER_TECHNOLOGY_DECISION_STUDY.md) | Are DroneKit/MAVSDK/ROS2+MAVROS/Pymavlink physics engines? |
| [`AUTOPILOT_ARCHITECTURE_DECISION_STUDY.md`](./AUTOPILOT_ARCHITECTURE_DECISION_STUDY.md) | Which autopilot firmware belongs behind the execution backend? |
| [`UAV_SIMULATION_ENGINE_DECISION_STUDY.md`](./UAV_SIMULATION_ENGINE_DECISION_STUDY.md) | How do we generate believable, deterministic UAV motion and sensor data? |
| [`UAV_INTEGRATION_API_DECISION_STUDY.md`](./UAV_INTEGRATION_API_DECISION_STUDY.md) | How does the mission platform talk to whichever backend is active? |
| **This document** | What does the *actual system* do today, and how does it map onto the four studies above? |
| [`TARGET_ARCHITECTURE_EVOLUTION_PLAN.md`](./TARGET_ARCHITECTURE_EVOLUTION_PLAN.md) | Given this forensic baseline, what's the target architecture and how do we get there? |

---

## 1. Executive Summary

The system is a **kinematic, mission-first UAV swarm simulator with a real, if narrow, MAVLink relay path bolted on** — not, and never claiming to be, an autopilot. Every one of the prior four studies' core assumptions is now evidence-confirmed rather than inferred: there is no autopilot-like control loop, state estimation, or autonomous failsafe anywhere in the codebase (§8); the routing engine is a genuine, sophisticated A* implementation with an admissible energy heuristic, not a placeholder (§12); and the mission/routing layer is architecturally decoupled from *how* motion is produced, which is the one property everything else in the target architecture depends on (§17 of the companion evolution plan).

Three findings materially refine or extend the prior studies:

1. **A third, previously-unknown backend persistence subsystem exists**: `operational_store.py` — a SQLite-backed, revision-versioned fleet/drawings configuration store, entirely separate from both the `/plan` mission-simulation path and the timeline task ledger. It is auth-open by default (§16, §22).
2. **`physics.py` is not *purely* kinematic.** It contains a real, physically-parameterized drag-polar/propulsion-power/energy model (mass, wing area, CD0, induced drag) — but it's a one-way "shadow" calculation that only drives fuel-burn telemetry and never feeds back into position/velocity integration. The prior studies' "no F=ma anywhere" framing needs this precise correction (§6, §7).
3. **The frontend runs two entirely separate, mutually exclusive telemetry/command engines** (`useTelemetrySocket.js` — raw MAVLink over the gateway relay — vs. `useBackendTelemetryEngine.js` — the simulated `/plan` path), selected by an env flag. The gateway's documented lack of command validation is real and serious, but applies only to the non-default engine, which is itself explicitly commented as "currently unconnected to any real server in this repo" (§9, §14).

The system's biggest architectural asset is one nobody had to build deliberately: the mission/routing domain (`routes.py`, `timeline_store.py`, `flight_state.py`, `mission_tasks.py`) never assumes anything about what produces telemetry. That's exactly the boundary a simulation-first, execution-backend-swappable target architecture needs — see the companion evolution plan for what to build on top of it.

---

## 2. Audit Methodology

Six parallel, independently-scoped research passes (frontend/GCS state, backend simulation/physics, backend state/persistence, gateway/MAVLink pipeline, routing/coordinates, tests/observability/determinism), each required to read full source files (not just grep excerpts) and cite `file:line` evidence with a confidence tag on every major claim. Three of the six hit a session/usage limit partway through on the first attempt and were re-run with narrower, prioritized mandates; all six ultimately completed. No runtime instrumentation or execution was performed — this is a static, source-level forensic audit. Confidence tags below follow the same convention used by the research passes.

---

## 3. Component Inventory

| Component | Path | Runtime Role | Responsibility | Confidence |
|---|---|---|---|---|
| Mission API + orchestration | `Code/backend/kinematik/routes.py` | HTTP/WS endpoint layer, in kinematik process | `/plan`, `/plan/*`, `/timeline/tasks*`, `/sim/time`, `/debug/*` — validates, gates, dispatches, logs | Confirmed |
| Kinematic motion engine | `Code/backend/kinematik/physics.py` | In-process, driven by `simulation_loop()` | `CoordinatedUAVEngine`/`SwarmEngine` — position/velocity/attitude integration, formation pursuit, one-way energy/fuel shadow model, alarms wiring | Confirmed |
| Simulation tick driver | `Code/backend/kinematik/simulation.py` | Background asyncio task, one per process | 50 Hz physics wake loop, 20 Hz telemetry cadence, orphan cleanup, flight-state settling, command-log advancement | Confirmed |
| Flight-state legality gate | `Code/backend/kinematik/flight_state.py` | In-process, imported by routes.py | Per-aircraft phase state machine; rejects illegal command_type transitions before dispatch | Confirmed |
| In-memory state hub | `Code/backend/kinematik/state.py` | In-process module-level dicts | Sole source of truth for live missions/flight-state/command-log; capped/evicted (see §16) | Confirmed |
| Durable task ledger | `Code/backend/kinematik/timeline_store.py` | In-process, file-backed | Operator-scheduled task lifecycle (QUEUED→…→terminal), JSON file persistence with atomic-replace+retry | Confirmed |
| Operational config store | `Code/backend/kinematik/operational_store.py` + `operational_runtime.py`/`operational_routes.py`/`operational_hub.py`/`operational_watch.py` | In-process, SQLite-backed | Fleet/drawings roster (client-authored, durable, revision-versioned) + a 1s-interval one-way projection of `state.py` for display; **not previously documented in any prior study** | Confirmed |
| Route planning engine | `Code/backend/uav/*` (`gridgraph.py`, `search.py`, `service.py`, `energy.py`, `zonemask.py`, `terrain.py`, `postprocess.py`, `config.py`) | In-process library, wrapped by `uav_adapter.py` | A* over a precomputed 3D grid graph with an admissible energy heuristic, ALT acceleration, zone masking, corridor widening, path smoothing/fillet | Confirmed |
| Mission-facing routing adapter | `Code/backend/kinematik/uav_adapter.py` | In-process | Translates MissionPayload → `uav/` planner calls; formation offset/validation; multi-leg/multi-region orchestration; altitude clamping (`_clamp_alt`) | Confirmed |
| Cross-region stitching | `Code/backend/kinematik/global_route.py` | In-process | Chains multiple regional `PlannerService`s for a mission spanning region boundaries | Confirmed |
| Alarm evaluation | `Code/backend/kinematik/alarms/{manager,rules,config,telemetry}.py` | In-process, per tick | 9 advisory rules (battery, GPS, connection, altitude, speed, motor, geofence, separation); **purely advisory, never alters flight behavior** | Confirmed |
| Static reference data | `Code/backend/database/skypath_data/<region>/*` | Read-only files (SQLite `store_v2.db` + terrain binaries) | Precomputed regional routing graph + terrain, read-only at serve time (no write statements found in `uav/`) | Strong inference (absence of writes) |
| Structured logging | `Code/backend/console_logging.py` | In-process | `log_event()` — structured, session-file-persisted; carries `mission_id` on most mission-lifecycle calls | Confirmed |
| MAVLink byte relay | `Code/gateway/{main,vehicle,hub,registry}.py` + `transports/*` | **Separate OS process** | Pure byte relay, browser WS ↔ real MAVLink transport (udp/tcp/serial); zero field-level parsing, zero validation, zero auth | Confirmed |
| Frame boundary scanner | `Code/gateway/frame_scan.py` | In-process (gateway) | CRC-boundary reassembly for TCP/serial only; UDP forwarded unvalidated; **not** a MAVLink parser by design | Confirmed |
| Gateway logging | `Code/gateway/gateway_logging.py` | In-process (gateway) | Independently hand-mirrored copy of `console_logging.py`'s format; keys by `vehicle` label, **never** by `mission_id` | Confirmed |
| Simulated-mission telemetry codec (backend side) | `Code/backend/kinematik/mavlink_codec.py` | In-process | Encodes simulation state as MAVLink-shaped bytes for wire-format consistency — not real vehicle bytes | Confirmed |
| Simulated-mission telemetry parser (frontend side) | `Code/proxy/backendAdapter/MavlinkStreamParser.js` | Browser (bundled) | Decodes only 5 message types the simulation emits; stateful (`leftoverBuffer` reassembly) | Confirmed |
| Real-MAVLink codec (frontend side) | `Code/frontend/src/services/{mavlinkEncoder,mavlinkDecoder}.js` | Browser | Full v1/v2 codec, all 4 dialects, CRC-validated, resyncing; authoritative decoder for the raw-relay engine | Confirmed |
| Real-MAVLink command client | `Code/frontend/src/services/mavlinkCommandClient.js` | Browser | Builds/sends real `CommandLong`/`CommandInt`/mission-item messages with ack/retry; gated by `VITE_MAVLINK_COMMANDS_ENABLED` (client-side only) | Confirmed |
| Raw-MAVLink telemetry engine | `Code/frontend/src/hooks/useTelemetrySocket.js` + `services/TelemetrySocket.js` + `services/telemetryReconciler.js` + `services/operationalState.js` | Browser | The **non-default** engine — real MAVLink over the gateway; own reconnect/backoff, own state machine | Confirmed |
| Simulated-mission telemetry engine | `Code/frontend/src/hooks/useBackendTelemetryEngine.js` (2065 lines) + `@proxy/backendMissionClient.js` + `@proxy/telemetryReconciler.js` | Browser | The **default** engine — drives state from kinematik's `/plan` + per-mission WS; dispatch, batching, ground-ops log | Confirmed |
| Fleet-aware merge layer | `Code/frontend/src/hooks/useFleetAwareEngine.js` + `engine/fleetReconciliation.js` | Browser | Joins whichever engine is active with `fleetStore`'s configured roster by systemId — the actual "what's on screen" source | Confirmed |
| Configured fleet/drawing stores | `Code/frontend/src/store/{fleetStore,drawingStore}.js` | Browser | Mirrors `operational_store` via `operationalSyncClient.js`; local CRUD + revision-based sync | Confirmed |
| Operational sync client | `Code/frontend/src/services/{operationalSyncClient,operationalAuthority,operationalMutationCoordinator}.js` | Browser | WS+HTTP client for `operational_store`; per-domain mutation serialization, revision-gap detection | Confirmed |
| Client-side advisory validation | `Code/frontend/src/engine/fleetValidation.js`, `hooks/useRouteTool.js` (avoidance pre-check) | Browser | GCS-range/separation/capacity checks, no-fly-zone pre-check — explicitly non-authoritative, duplicating backend checks | Confirmed |
| Cesium rendering layers | `Code/frontend/src/components/{MapWindow,FleetTrailLayer,GcsLayer,TargetLayer,...}.jsx` | Browser | Write-only projection of app state onto Cesium entities; confirmed never read back as state | Confirmed |
| Mission timeline/history | `Code/frontend/src/hooks/useMissionTimeline.js` + `services/missionHistoryStorage.js` | Browser | Local (IndexedDB) history reconstruction, merges real backend command history | Confirmed |

---

## 4. Actual Runtime Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ BROWSER (single process, two mutually-exclusive telemetry engines)      │
│                                                                           │
│  VITE_TELEMETRY_ENGINE=backend (DEFAULT)   VITE_TELEMETRY_ENGINE=other  │
│  ┌────────────────────────────┐            ┌──────────────────────────┐│
│  │ useBackendTelemetryEngine  │            │ useTelemetrySocket       ││
│  │  - REST: POST /plan        │            │  - raw MAVLink WS        ││
│  │  - WS: /ws/telemetry/{id}  │            │  - mavlinkCommandClient  ││
│  │  - @proxy reconciler       │            │  - real command issuance ││
│  │  ("currently unconnected   │            │  - own reconciler        ││
│  │   to any real server")     │            │                          ││
│  └──────────────┬─────────────┘            └────────────┬─────────────┘│
│                 │ HTTP/WS (localhost:8000-ish)           │ WS           │
│  ┌──────────────┴────────────────────────────────────────┴───────────┐│
│  │ useFleetAwareEngine (merges active engine + fleetStore by sysid)   ││
│  └──────────────┬───────────────────────────────────────────────────┘│
│                 │                                                       │
│  ┌──────────────┴─────────────┐   ┌──────────────────────────────────┐│
│  │ Cesium render layers        │   │ operationalSyncClient (WS+HTTP)  ││
│  │ (write-only, confirmed)     │   │  - fleet/drawings CRUD           ││
│  └──────────────────────────────┘   └──────────────┬───────────────────┘│
└──────────────────────────────────────────────────────┼──────────────────┘
                                                          │
        ┌─────────────────────────────────────┐          │
        │ Code/backend/kinematik (FastAPI, one │◄─────────┘ /operational/* HTTP+WS
        │ Python process)                       │            (auth-open by default)
        │                                        │
        │  routes.py ─┬─ /plan → uav_adapter.py │
        │              │         (A* planning)   │
        │              ├─ flight_state.py (gate) │
        │              ├─ state.py (in-memory)   │
        │              ├─ simulation_loop()      │
        │              │   (50Hz physics /       │
        │              │    20Hz telemetry)      │
        │              ├─ timeline_store.py      │
        │              │   (JSON file, atomic)   │
        │              └─ operational_* (SQLite, │
        │                  WAL, revision-based)  │
        └───────────────┬────────────────────────┘
                         │ reads Copernicus GLO-90 (backend terrain,
                         │ ungeoid-corrected) + skypath_data (read-only)
                         │
        ┌────────────────────────────────────────┐
        │ Code/gateway (separate Python process)  │
        │  main.py → registry.py → vehicle.py     │
        │  → transports/{udp,tcp,serial}.py       │
        │  ZERO validation/auth/rate-limit on      │
        │  browser→vehicle traffic (Confirmed)     │
        └───────────────┬──────────────────────────┘
                         │ real MAVLink (udp/tcp/serial)
                         ▼
                 real/SITL vehicle
                 (fake_vehicle.py in dev)
```

**Trust boundaries (Confirmed):** browser↔kinematik (`/plan`, `/timeline/*`) is validated server-side (`flight_state.py`, `validation.py`). browser↔operational_store is **not authenticated by default** (`OPERATIONAL_API_TOKEN` unset ⇒ open, wildcard CORS + credentials=True). browser↔gateway↔vehicle has **no validation at any hop** — the gateway is a deliberate byte relay; the only gate is a client-side env flag.

**Process independence:** `kinematik` and `gateway` are genuinely separate OS processes with separate venvs and can restart independently; `Code/proxy` is not a process at all (bundled into the frontend); the frontend is a single browser process running one of two engines at a time, never both.

---

## 5. Actual Command & Telemetry Flow

### Simulated path (default engine)
```text
UI → useBackendTelemetryEngine#dispatchToBackend → planMission (proxy/backendAdapter/backendMissionClient.js)
  → POST /plan → routes.py#api_plan → validate_mission_payload → flight_state.check_command_legal
  → flight_state.transition → state.record_command → uav_adapter.plan_uav_mission (A*)
  → state.active_missions[id] = SwarmEngine → simulation_loop() ticks it at 50Hz
  → mavlink_codec encodes state → WS /ws/telemetry/{mission_id} (20Hz)
  → MavlinkStreamParser.js (proxy) → @proxy/telemetryReconciler.js → useBackendTelemetryEngine state
```
No MAVLink touches any real transport in this path. Confirmed end-to-end (§ from gateway/frontend research pass + backend state pass).

### Raw-MAVLink path (non-default engine)
```text
UI → useTelemetrySocket#sendToTarget → mavlinkCommandClient (CommandLong/CommandInt/MissionItem)
  → mavlinkEncoder.encodeMavlinkV2 → TelemetrySocket.send() → WS ws://127.0.0.1:8765
  → gateway main.py#pump_from_browser → registry.route_outbound (broadcast to ALL configured vehicles,
     unconditional — Confirmed, no target_system inspection)
  → vehicle.py#enqueue_outbound (bounded queue, drop-oldest) → transports/*.write() (verbatim bytes)
  → real/SITL vehicle
```
Telemetry runs the same pipeline in reverse: vehicle → transport.read() → (UDP: unvalidated forward; TCP/serial: `StreamFrameScanner` CRC-validates frame boundaries only, never fields) → `hub.broadcast()` → WS → frontend `mavlinkDecoder.js` (the only place fields are actually decoded/validated) → `telemetryReconciler.js` → `operationalState.js`.

**Confirmed gap:** no correlation ID connects a browser session's command to the gateway's relay log to the vehicle's eventual action — gateway logs key by `vehicle` label only.

---

## 6. Actual Simulation Architecture

| Property | Finding | Evidence |
|---|---|---|
| Driver | `simulation_loop()`, a single background `asyncio.create_task` started once at app startup | `simulation.py:166-284`, `main.py:188,241` |
| Tick rate | Physics wakes at 50 Hz (`SIM_TICK_SECONDS`, default 0.02s); telemetry broadcasts at 20 Hz, decoupled | `config.py:428,463` |
| dt model | Variable — each wake measures **real elapsed wall-clock time** (`time.perf_counter()`), clipped to 0.25s for GC spikes, scaled by `sim_clock["scale"]`, subdivided into ≤0.05s substeps | `simulation.py:174-227` |
| Sim clock | Real, separate from wall time in that it's pausable and scalable (0.1x–50x, `GET`/`POST /sim/time`), but **not a controllable logical/steppable clock** — cannot be set to a fixed value, and its per-tick advance derives from measured (non-reproducible) wall-clock deltas | `state.py:189`, `routes.py:467-498`, `simulation.py:207-213` |
| Isolation | Each mission's `swarm.update()` call is independently try/excepted; one mission's crash never stops the shared loop | `simulation.py:222-240` |

---

## 7. Physics/Kinematics Analysis — the corrected classification

The prior studies' "no mass, no thrust, no drag, no lift, no wind — kinematic, not dynamic" framing for `CoordinatedUAVEngine.update()`'s **position/velocity/turn integration** is **Confirmed correct and unchanged**. What's new:

| Sub-model | Present? | Feeds back into motion? | Evidence |
|---|---|---|---|
| Position/velocity/turn integration | Kinematic (fixed 4 m/s² accel ramp, coordinated-turn V_target, gamma-clamped vz) | — (this *is* the motion) | `physics.py:700-799` |
| Drag-polar / propulsion-power / energy model | **Real** — `P = [D(V,φ)·V + W·max(vz,0)]/η_prop`, calibrated mass/wing-area/CD0/induced-drag-k | **No** — read-only against already-computed speed/vz/roll; drives only fuel-burn rate and cosmetic `motor_rpm`/pitch | `physics.py:35-190,345-358,652-802` |
| Wind | Real random vector, held constant per mission | **No** — explicitly self-documented in the code as telemetry-only ("deliberately never touches the physics/motion equations"), unseeded | `physics.py:990-997` |
| Battery drain | Constant-rate | N/A (display/ETA only, no degradation of flight behavior) | `physics.py:25,345-358,383` |
| GPS/IMU noise or any sensor uncertainty model | **Confirmed absent** | — | repo-wide grep for kalman/EKF/estimator/fusion/noise: zero hits |

**Verdict for the report:** `physics.py` is a **kinematic trajectory-follower with a one-directional aerodynamic/energy shadow model**. It is not "just kinematics" and it is not a physics engine either — a third, precise category the prior studies didn't need to distinguish because they were evaluating *external* candidates, not auditing this file's actual contents.

| Responsibility | Component | Classification | Evidence |
|---|---|---|---|
| Position integration | `physics.py: CoordinatedUAVEngine.update()` | Kinematic | `physics.py:785-788` |
| Velocity calculation | same | Kinematic (ramped accel) | `physics.py:719-732` |
| Acceleration | same | Kinematic (fixed constant, not force/mass-derived) | `physics.py:720` |
| Attitude (roll/pitch) | same + `angle_of_attack_rad()` | Kinematic feedback formula dressed as aero (real CL/alpha math, but never closes the loop) | `physics.py:790-799,166-182` |
| Heading/yaw | same | Kinematic (coordinated-turn model) | `physics.py:756-765` |
| Flight mode management | `flight_state.py` + `simulation.py:_settle_flight_states` | Rule-based state machine (legality gate, not autonomous mode logic) | `simulation.py:104-159` |
| State estimation / sensor fusion | — | **Not implemented** | absence confirmed |
| Waypoint following | `_route_lookahead_target` + `update()` | Kinematic pure-pursuit, not a guidance-law autopilot | `physics.py:570-650` |
| Mission execution | `mission_tasks.py`, `simulation.py` housekeeping | Rule-based orchestration | `mission_tasks.py:179-388` |
| Route/trajectory planning | `uav_adapter.py`, `global_route.py` | **A\* graph search** (see §12) | — |
| Failsafe | `physics.py: inject_fault → fault_motor → glide_without_thrust()` | Scripted reflex to an **operator-injected** flag, not autonomous fault detection | `physics.py:1468-1494,659-660` |
| Actuator behavior | — | **Not modeled** — no control-surface/throttle/servo model | absence confirmed |
| Sensor simulation | `physics.py: reported_latlon` (GPS-freeze fault demo only) | Not a sensor model — ground truth everywhere else | `physics.py:1496-1505` |
| Telemetry generation | `physics.py: _build_telemetry_snapshot`, `mavlink_codec.py` | Direct read of ground-truth state, no noise/uncertainty | `physics.py:1507-1537` |

---

## 8. Autopilot Analysis — definitive verdict

**The system has no autopilot, by any of the definitions the prior autopilot study used.** Precisely:

- **Control loop with state estimation**: absent. Every quantity the "aircraft" reports is exact ground truth; there is no belief state, no filtering.
- **Navigation/guidance layer distinct from kinematic integration**: absent — lookahead-pursuit *is* the integration, not a separate onboard layer reasoning over estimated state.
- **Failsafe reacting to an in-flight fault** (as opposed to `flight_state.py`'s pre-dispatch legality rejection, which is correctly a different thing): the closest analog (`fault_motor`/`fault_gps` → hardcoded glide/frozen-GPS response) is triggered **only by an explicit operator API call** (`POST /debug/inject/{mission_id}`), never by autonomous detection. There is no engine-health model that could set these flags on its own.
- **Autonomous RTB on low battery**: confirmed absent. `RTB_BATTERY_THRESHOLD_PCT` computes a display ETA only; the code's own historical comment confirms RTB-triggering logic lives in the frontend/operator, not the backend.
- **Alarms** (§ below) are purely advisory — evaluated every tick, never alter `V_target`, route, or dispatch anything.

This is **exact evidence-level confirmation** of what the physics and autopilot studies already assumed architecturally (that no autopilot exists, so the question was purely "which external one to add later"). Nothing here changes those studies' conclusions; it removes the last shred of ambiguity about whether some autopilot-like behavior was hiding somewhere in `physics.py`. It was not.

---

## 9. MAVLink/Communication Analysis

Two independent MAVLink surfaces exist, confirmed cleanly separated by data source (not merely by convention):

| | Simulated-mission telemetry (`MavlinkStreamParser.js`) | Real-vehicle relay (`mavlinkDecoder.js`) |
|---|---|---|
| Source | kinematik's own `/ws/telemetry/{mission_id}`, encoded by `mavlink_codec.py` from simulation state | Gateway relay of real/SITL vehicle bytes |
| Coverage | 5 message types only (exactly what the sim emits) | All 4 dialects, generic registry |
| Used by | Default engine (`useBackendTelemetryEngine.js`) | Non-default engine (`useTelemetrySocket.js`) |

Both independently reimplement MAVLink v2 framing/CRC (a third implementation exists in `frame_scan.py` on the gateway side) — three separate CRC-table implementations across the codebase, kept in sync only by convention (`frame_scan.py`'s table is a hand-copied snapshot of the frontend's `mavlink-mappings` version, a real drift risk given the pinned-version constraint already tracked in project memory).

**The gateway's zero-validation posture is real** (§4) but applies exclusively to the non-default raw-MAVLink engine, which is itself commented in-source as not yet wired to a real server in this repo. This materially changes the *urgency* (not the correctness) of the safety finding already made in the autopilot study — it's a real gap in a real, working code path, but that path is not what an operator using the system today is exercising by default.

---

## 10. UAV Adapter Analysis — a naming disambiguation

**Important for anyone cross-referencing this audit against the prior studies' vocabulary**: `Code/backend/kinematik/uav_adapter.py` is **not** the "UAV Adapter" / "Vehicle abstraction" concept used throughout the physics/autopilot/simulation-engine studies (a swappable execution backend behind a stable interface). It is the **route-planning adapter** — it translates a `MissionPayload` into calls against the `uav/` A* planning package, handles formation offset geometry, and orchestrates multi-leg/multi-region planning. The prior studies' "UAV Adapter" concept (SimulatedUAV / PX4SITLUAV / RealMAVLinkUAV behind one interface) **does not exist in this codebase today** — see the companion evolution plan's gap analysis (§ real-mode readiness) for what would need to be built to introduce it.

---

## 11. Mission and Timeline Analysis

Two related but distinct command/task representations exist, reconciled one-way:

- `state.mission_command_log` — in-memory, per-mission deque (maxlen 50), the **physics/dispatch-level** history, written via `state.record_command`.
- `timeline_store.py` — durable JSON file, the **operator scheduling ledger**, with its own state machine (`QUEUED→READY→WAITING→DISPATCHING→PLANNED→EXECUTING→{COMPLETED|FAILED|REJECTED|CANCELLED}`).
- `routes.py#_reconcile_timeline_tasks` (`routes.py:72-108`) is the one-directional bridge: physics/dispatch outcomes get forwarded into the timeline ledger, never the reverse.

**Documentation drift, Confirmed:** `docs/MISSION_COMMAND_CONTRACT.md` under-documents this state machine — it omits `WAITING` from `ACTIVE_STATUSES` and `REJECTED` from `TERMINAL_STATUSES`, both real, exercised states in `timeline_store.py:27,38`.

`timeline_store.py`'s durability mechanism (`os.replace` + 30-attempt retry, falling back to a non-atomic direct write) is a deliberate, documented accommodation for this repo's OneDrive-synced deployment — matching the already-known project fact, now confirmed at the implementation level.

---

## 12. Routing Analysis

**Confirmed: weighted A\* over a static, precomputed 3D grid graph, not a placeholder or a simple grid BFS.**

| Element | Finding |
|---|---|
| Graph | Regular 3D lattice, 16-direction horizontal adjacency at 500m spacing, vertical nodes only at 4 fixed MSL altitude layers (1500/2000/2500/3000m) |
| Heuristic | Admissible **energy/distance** lower bound derived from drag-polar physics (`e_min_per_m = 2W·sqrt(C_D0/(π·e·AR))`), tightened per-graph, with optional disk-mapped ALT (landmark) acceleration |
| Search | Classic A*, Numba-JIT-compiled kernel, tie-broken `(f, -g, counter)` |
| Post-processing | `raw_path_gate → shortcut_multipass → fillet_path → final_validate` — belt-and-suspenders, each stage re-validated against terrain/zones/gamma |
| Restricted areas | **Hard constraint baked into the search** (node/edge bitmasks passed directly to A*), reinforced by post-hoc geometric re-validation after smoothing |
| Corridor widening | Automatic 2×/4×/8× retry on `NoPathError`, tracked and surfaced in mission metadata |
| Multi-region | Real, wired-in cross-region stitching (`GlobalRegionCoordinator`), consistent with the "Large-scale roadmap" project memory |

This is a materially more sophisticated planner than the earlier autopilot study's hedged "A*? grid-based? something else?" — that hedge should be read as resolved: **A\*, confirmed, with genuine physics-derived heuristic engineering.**

---

## 13. Multi-UAV Analysis

- **No VRP-like joint optimization and no conflict-aware multi-route planning.** Every mission plans exactly one reference/center-line route; every formation follower's path is a rigid geometric offset of that single route, validated (not independently planned) via a post-hoc terrain/zone sweep across all slots.
- **No cross-mission awareness at all.** Each mission is an independent `SwarmEngine`; `_update_separation()` only checks pairwise distance *within* the same swarm. Two unrelated missions' aircraft can occupy the same airspace with zero detection.
- The only inter-aircraft signal that exists anywhere is the intra-formation `SeparationBreachRule` alarm (8m threshold) — advisory only, never alters a route.
- MAVLink's own `MAV_SYS_ID` ceiling (255) remains an unaddressed protocol-level constraint for any future large-scale deployment, as already flagged in the general architecture-research doc.

---

## 14. State Ownership Analysis

| State | Current owner | Other writers | Authoritative? | Durable? |
|---|---|---|---|---|
| UAV/aircraft identity + per-mission roster | `state.mission_client_aircraft_ids` | `routes.py` (`api_plan`, `api_join_swarm`) | Yes, for sysid↔stable-id mapping within a mission | No |
| Flight-state phase (cross-mission) | `state.flight_state_by_aircraft_id`, written via `state.record_flight_state` | `flight_state.py` transition/settle/revert | Yes | No — capped at 5,000 aircraft (hardcoded literal, not in `config.py`) |
| Mission status | `state.mission_statuses` | `routes.py`, `simulation.py`, `mission_tasks.py` | Yes | No — capped via 200-entry `mission_requests` FIFO cascade |
| Route/waypoint data (planned + followed) | `state.mission_route_packets`/`mission_followed_route_packets` | planning worker, followed-route thread | Yes | No — freed only by orphan cleanup (WS-client-count-driven), not the request-log cap |
| Command log (dispatch-level) | `state.mission_command_log`, via `state.record_command` | `routes.py`'s command endpoints, `simulation.py:_advance_command_log` | Yes, for physics/dispatch history | No — capped 50/mission |
| Timeline tasks (operator schedule) | `timeline_store.py` | `routes.py`'s `/timeline/tasks*` | Yes | **Yes** (JSON file, atomic-replace+retry, capped 1,000 tasks / 32MiB) |
| Simulation clock | `state.sim_clock` | `routes.py:/sim/time`, `simulation.py` | Yes | No |
| Fleet/swarm roster (operator-facing) | `operational_store` SQLite `fleet[]` | Frontend clients via `POST /operational/mutations` | Yes, for the operator's fleet concept — **but structurally unrelated to `mission_client_aircraft_ids`, not the same roster, not reconciled** | **Yes** (SQLite, revision-versioned) |
| Drawings (zones/routes/targets) | `operational_store` SQLite `drawings[]` | Frontend clients | Yes | **Yes** |

**The single most important finding in this table:** there are **two independently-evolving "fleet" concepts** — the mission-scoped, ephemeral `mission_client_aircraft_ids` and the operator-facing, durable `operational_store` fleet roster. `operational_runtime.py` only *projects* mission/aircraft/command data derived from `state.py` into the *`aircraft`/`missions`* fields of its snapshot; it never touches `fleet`. Anyone conflating "the fleet" with "the mission roster" is working with two different, non-synchronized data sources.

**Unbounded-growth risk: low, by deliberate and apparently successful design** — every in-memory structure has a cap or cascade-eviction path, retrofitted after a documented real production incident (20 accumulated missions, GB-scale leak). This substantially validates the "recurring bug: new accumulators added without capping" project memory as *already remediated* in the files audited, rather than a live open issue.

---

## 15. Coordinate/Altitude Analysis

| Field | Location | Datum | Confidence |
|---|---|---|---|
| `GeoPoint.alt`/`alt_reference` | `models.py:72-83` | MSL (default, absolute) or AGL (relative to backend's own terrain) | Confirmed |
| `svc.terrain`/`_clamp_alt` | `uav/terrain.py`, `uav_adapter.py:895-954` | Raw Copernicus GLO-90 value treated as MSL — **no geoid model (EGM96/EGM2008) anywhere in the backend** | Confirmed |
| Frontend terrain rendering | `engine/verticalDatum.js`, `terrainSampling.js`, `cesiumProviders.js` | Explicit, named, geoid-model-backed: WGS84 ellipsoid (Cesium native) ↔ EGM96 MSL (operator display) ↔ EGM2008 MSL (terrain source), via real 5-arcmin geoid grids | Confirmed |
| `/plan` request payload (`altSpecFromPoint`) | `useBackendTelemetryEngine.js:1128-1247` | Sends the raw operator-entered number tagged only `"MSL"` — the frontend's own `EGM96_MSL` datum tag (set in `RouteDetailsPanel.jsx`) is **never included in the outbound payload** | Confirmed |

**Confirmed finding:** a codebase that treats vertical datums with unusual rigor everywhere else (real geoid grids, named conversion functions, per-source datum tags) has a completely ungeoid-aware backend, and the frontend's own datum tag never crosses the `/plan` API boundary. The numeric impact today is likely small — EGM96 vs. EGM2008 vs. raw Copernicus "MSL" typically differ by low single-digit metres over this region, well inside the 100m+5m normal-flight clearance floor — but it erodes almost entirely during the 2m `GROUND_HUGGING_CLEARANCE_M` taxi/liftoff phase, where the margin for a silent few-metre datum disagreement is genuinely thin.

**Confirmed: frontend and backend terrain are independently-sourced, different-resolution Copernicus DEM products** — backend uses GLO-90 (90m), frontend uses GLO-30 (30m), downloaded by separate scripts from separate buckets with no shared manifest, checksum, or version pin tying them together.

---

## 16. Persistence Analysis

| Data class | Current store | Authority | Durable? | Transactional? |
|---|---|---|---|---|
| Missions (lifecycle) | `state.mission_statuses` (in-memory) | Yes for live sim | No — capped, restart-loses-all | No |
| Missions (physics engine) | `state.active_missions` (`SwarmEngine` objects) | Sole authority | No — restart loses all running sims | No |
| Routes/waypoints | `state.mission_route_packets`/`_followed_route_packets` | Yes | No | No |
| UAV/fleet metadata | Split: `operational_store` SQLite `fleet[]` (operator-authored) **and** `state.mission_client_aircraft_ids` (mission-scoped) — two different things | Split, not reconciled | SQLite: yes. In-memory: no | SQLite: yes. In-memory: no |
| Telemetry | Never persisted at full rate; a decimated (≤40-point) per-aircraft trail is projected into `operational_store` every ~1s | No single telemetry store | Trail durable, heavily lossy; raw telemetry never durable | N/A |
| Commands | `state.mission_command_log` (in-memory) + `timeline_store.py` (durable) | Two related, one-way-reconciled logs | Command log: no. Timeline: yes | Command log: no. Timeline: yes (RLock + atomic-replace) |
| Events (operational audit) | `operational_store` SQLite `operational_events` | Yes, for operational-state changes | Durable, trimmed to 512/workspace | Yes |
| Events (application logs) | Flat files, `logs/<component>/session-*/*.log` | Yes for log lines | Durable, no cap observed | N/A (append) |
| Simulation state (flight-state phase) | `state.py` in-memory | Sole authority | No — capped 5,000 aircraft | No |
| Timeline tasks | `timeline_store.py` JSON file | Sole authority | **Yes** | Best-effort atomic |

Two SQLite databases exist with materially different postures worth not conflating: `database/graph_db.db`/`skypath_data/*/store_v2.db` (static, read-only reference data, no writes found in the `uav/` package) vs. `kinematik/runtime/operational_state.db` (live, read-write, application state, WAL mode).

---

## 17. Frontend/GCS Analysis

- **State classification (owned/mirrored/derived) is coherent and well-separated**, not accidental: `fleetStore`/`drawingStore` mirror `operational_store` via a revision-based sync client; MAVLink-path telemetry mirrors vehicle-reported frames; mission/command lifecycle state is genuinely *derived* via a client-side state machine reconstructing status from raw protocol events (with explicit provenance tracking, e.g. `MAVLINK_MISSION_ITEM_REACHED` vs `LOCAL_FROM_MAVLINK_POSITION`); route/formation-offset math and fleet-safety validation are **owned** client-side, with no confirmed backend equivalent for that specific advisory rule set.
- **Cesium is confirmed purely a renderer** — exhaustive grep found only write-side (`entity.position = ...`) assignments; no code reads state back out of Cesium entities.
- **No single authoritative fleet-state representation exists** — at least five distinct places hold aircraft state (configured roster, two independent live-telemetry reconcilers depending on active engine, the merged view, and Cesium's own render-only projection), reconciled through a deliberate layered-merge pipeline rather than a single store. Any bug in the merge step (`fleetReconciliation.js`, not itself audited) silently determines the entire on-screen fleet.
- **A real, if narrow, race exists** in the raw-MAVLink transport: frames buffered before a disconnect are decoded after reconnect with no frame-level staleness check (only aircraft-level, timestamped at merge time, not frame time) — stale buffered frames can look perfectly fresh to the stale-detector.
- **A real silent-failure gap exists** in the operational-sync mutation path: a failed fleet/drawing edit resolves the pending-state tracking (clearing the unload-warning guard) without necessarily surfacing the failure loudly enough to prevent an operator believing an edit persisted.
- **Bounded-growth discipline is strong and apparently deliberate** across nearly every buffer/cache examined (trail rings, event logs, command history, mission-history IndexedDB, telemetry queues) — several with comments citing a real prior OOM incident as precedent, consistent with the "audit for unbounded growth" project memory describing an already-largely-remediated pattern.
- **Naming collision, worth a cosmetic fix:** `operationalState.js` (MAVLink/mission state machine) and the `operational*` sync-client trio (`operationalAuthority.js`, `operationalMutationCoordinator.js`, `operationalSyncClient.js` — fleet/drawings config sync) share a prefix but are two unrelated subsystems.

---

## 18. Observability Analysis

- **Correlation works within the backend**: `mission_id` threads through nearly every mission-lifecycle log call in `routes.py`, and Timeline tasks carry a real `task_id`/optional `client_command_id`.
- **Correlation breaks at the gateway boundary, Confirmed**: gateway logs key exclusively by `vehicle` label — `mission_id`, `aircraft_id`, and any browser-side session identifier never appear in gateway log context. An incident spanning "operator action → backend mission → gateway relay → vehicle behavior" cannot be automatically reconstructed; only manual timestamp correlation is possible.
- **What's logged is genuinely structured** (JSON-serialized context alongside free text), but the set of context keys is ad hoc per call site with no enforced schema across the backend/gateway boundary.

---

## 19. Testing Analysis

| Category | Rough count | Confidence |
|---|---|---|
| Unit | Backend ~15, Frontend ~40+ | Confirmed |
| Integration (real FastAPI TestClient) | Backend ~20 | Confirmed |
| Simulation-behavior (physics/formation correctness) | Backend ~15 | Confirmed |
| Contract (wire-format, byte-exact) | Gateway ~3, Frontend ~6 | Confirmed |
| Fault-injection/resilience | Gateway ~3, Backend ~2 | Confirmed |
| Regression (explicitly pinned to a past incident) | Backend ~5+ | Confirmed |
| End-to-end (HTTP→engine→WS) | Backend ~4 | Confirmed |
| Performance/load | **None found anywhere** | Confirmed absence |

**Coverage on the safety-critical flight-state legality path is strong** (unit + HTTP-boundary tests together). **MAVLink relay/reconnection coverage is also reasonable** (disconnect-survival, backpressure, frame reassembly, multi-vehicle fan-out, all against real fixtures, not mocks).

**The CI workflow is almost certainly non-functional as committed**: `.github/workflows/node.js.yml` runs `npm ci`/`npm test` at the repo root, where no `package.json` exists (only under `Code/frontend` and `Code/proxy`). Even if fixed, it never invokes pytest — the ~370+ backend tests and 7 gateway test files currently have **zero CI coverage** and run only when a developer manually invokes them locally.

---

## 20. Determinism Analysis

**Verdict: an exact simulation run cannot be reconstructed/replayed today.** Five independently-sufficient reasons:

1. Sim-time's per-tick `dt` derives from measured real wall-clock deltas (`time.perf_counter()`), not a fixed logical step — the exact substep sequence differs run to run even at identical `scale`.
2. Wind (`physics.py:996-997`) is unseeded — differs every mission instantiation. (Cosmetic-only per the code's own comment; not independently re-verified against the motion equations by this audit.)
3. No config-version stamp anywhere (`PlannerConfig`, `BackendConfig`, `MissionPayload`) — a silent constant change between two runs is undetectable after the fact.
4. No app/build version (git SHA, `__version__`) is logged or stored with any mission/task record.
5. No seed parameter exists anywhere a client could supply for later exact replay — reproducibility was never designed as a first-class capability.

What **is** captured well enough for *approximate* reconstruction: full mission request payloads (`plan.received` log event), durable Timeline task params, and structured session logs — enough to re-issue the same inputs, not enough to guarantee the same output trajectory.

---

## 21. Performance/Resource Analysis

No fabricated numbers are asserted here, consistent with the autopilot study's own evidence rule. What's confirmed: extensive, apparently effective bounded-growth discipline (§14, §17); no performance/load/benchmark test suite exists anywhere in the repo despite the platform's own stated large-scale roadmap; a documented real prior incident (mission-leak OOM) already drove the current capping design, suggesting the team has genuine operational signal on resource behavior even without an automated benchmark harness.

---

## 22. Security Analysis

| Boundary | Posture | Evidence |
|---|---|---|
| Browser → `/plan`, `/timeline/*` | Validated server-side (`flight_state.py`, `validation.py`) | Confirmed |
| Browser → `/operational/*` | **No auth by default** (`OPERATIONAL_API_TOKEN` unset ⇒ open), wildcard CORS + `allow_credentials=True`, both explicitly self-flagged in `config.py` comments as "preserved as-is" pre-existing risk | Confirmed |
| Browser → gateway → vehicle | **Zero validation, zero auth, zero rate-limiting** — the only gate is a client-side build-time env flag (`VITE_MAVLINK_COMMANDS_ENABLED`), trivially inert against anyone with devtools access | Confirmed |
| Multi-vehicle fan-out | Every outbound frame reaches **every** configured vehicle transport unconditionally; correctness depends entirely on receiving firmware self-filtering by `target_system` | Confirmed |
| MAVLink signing | Recognized/parsed but **never signature-verified** anywhere in the stack (gateway and frontend both explicitly punt to "the authenticated transport," which doesn't exist here) | Confirmed |
| UDP telemetry | Forwarded to every connected browser completely unvalidated (no CRC check at all — only TCP/serial get the frame scanner) | Confirmed |

---

## 23. Architecture Debt Register

| ID | Severity | Category | Finding | Evidence |
|---|---|---|---|---|
| D-01 | **Critical** | Security | Gateway performs zero validation/auth/rate-limiting on browser→vehicle MAVLink commands; only gate is a client-side env flag | `gateway/main.py:51-55`, `registry.py:29-40` |
| D-02 | **Critical** | Security | `/operational/*` (fleet/drawings, durable, revision-versioned) is auth-open by default with wildcard CORS + credentials | `config.py:163-196` |
| D-03 | High | Determinism | No replay/reproducibility capability — no seed capture, no config-version stamp, no app-version capture, wall-clock-derived dt | §20 |
| D-04 | High | Testing/CI | CI workflow almost certainly non-functional (wrong directory); ~370+ backend/gateway tests have zero CI execution | §19 |
| D-05 | High | Coordinate/altitude | Backend terrain/altitude handling is ungeoid-aware; frontend's EGM96 datum tag never crosses the `/plan` boundary | §15 |
| D-06 | Medium | Multi-UAV | No cross-mission collision/deconfliction of any kind — only intra-formation separation is alarmed (not avoided) | §13 |
| D-07 | Medium | Data consistency | Frontend and backend terrain are independently-sourced, different-resolution DEM products with no shared manifest | §15 |
| D-08 | Medium | State ownership | Two independently-evolving "fleet" concepts (`mission_client_aircraft_ids` vs. `operational_store` fleet), never reconciled | §14 |
| D-09 | Medium | Observability | Correlation ID (`mission_id`) breaks entirely at the gateway boundary | §18 |
| D-10 | Medium | Documentation | `docs/MISSION_COMMAND_CONTRACT.md` omits real, exercised timeline states (`WAITING`, `REJECTED`) | §11 |
| D-11 | Low | Frontend robustness | Raw-MAVLink transport can decode stale buffered frames post-reconnect as if fresh (frame-level staleness not checked) | §17 |
| D-12 | Low | Frontend robustness | Operational-sync mutation failures can resolve without loudly surfacing to the operator | §17 |
| D-13 | Low | Code hygiene | `operationalState.js` vs. `operational{Authority,MutationCoordinator,SyncClient}.js` naming collision across two unrelated subsystems | §17 |
| D-14 | Low | Code hygiene | Three independent MAVLink v2 CRC/framing reimplementations (`frame_scan.py`, `mavlinkDecoder.js`, `MavlinkStreamParser.js`'s predecessor) kept in sync only by convention | §9 |
| D-15 | Low | Config hygiene | `FLIGHT_STATE_MAX_AIRCRAFT` (5,000) is a bare literal, not routed through `config.py` like every sibling cap | §14 |

---

## 24. System-to-Study Traceability Matrix

| Existing component | Actual layer (this audit) | Relevant prior study | Candidate technologies | Current fit | Direction |
|---|---|---|---|---|---|
| `physics.py`/`simulation.py` | Flight/Motion Model (kinematic + one-way energy shadow) | Physics-layer study; Simulation-engine study | JSBSim (selective, high-fidelity validation) | Good for current fleet; no fidelity gap for supported commands | Keep as default; add JSBSim-backed adapter later |
| `uav_adapter.py` + `uav/*` | Route/Trajectory Planning | (not previously audited in depth) | — | Strong, already sophisticated | Keep |
| `flight_state.py` | Mission Execution (legality gate) | Autopilot study §3 (responsibility separation) | — | Correctly scoped, correctly NOT duplicating autopilot failsafe | Keep |
| `timeline_store.py` | Mission Planning (durable ledger) | — | — | Solid, deliberate OneDrive-aware design | Keep |
| `operational_store.py` subsystem | **New** — Mission Platform (fleet/drawings config authority) | Not covered by any prior study | Consider PostgreSQL/PostGIS if multi-instance write scale ever requires it (per general research doc §17 commodity-infra guidance) | Adequate for current scale; auth posture is the real issue | Keep, fix auth (D-02) |
| Gateway (`main.py`/`vehicle.py`/`registry.py`/transports) | MAVLink/Transport | Physics study §6, Autopilot study §14/§17 | — | Correctly scoped as a dumb relay; missing the trust-boundary layer both prior studies already called for | Keep design, add server-side command validation (§17 finding) |
| `useTelemetrySocket.js`/`mavlinkCommandClient.js` | Autopilot/control-interface client (browser-resident) | Integration-API study | MAVSDK-Python (recommended for a NEW server-side equivalent) | Real, working, but wrong trust tier for real hardware | Keep for dev/telemetry display; do not extend as the real-hardware command path |
| `useBackendTelemetryEngine.js` | Mission execution client (default) | — | — | Working, well-bounded | Keep |
| A* planner (`uav/search.py` etc.) | Physics-adjacent (feasibility) / Routing | Not itself a prior-study subject | OR-Tools/CP-SAT only if genuine VRP/multi-mission conflict resolution becomes a requirement (§13) | Strong for single-mission planning; the gap is cross-mission, not single-mission | Keep; consider a cross-mission reservation layer if scale demands it |
| Frontend Cesium terrain pipeline | GCS/UI | — | — | Rigorous datum handling, independent dataset from backend | Keep; reconcile dataset provenance with backend (D-07) |
| Backend terrain (`uav/terrain.py`) | Routing/planning input | — | — | Functionally adequate; datum-unaware | Refactor (D-05) |

---

## 25. Architecture Gap Matrix

| Capability | Target (per prior studies) | Current system | Gap | Severity |
|---|---|---|---|---|
| Deterministic simulation | Behaviorally deterministic given fixed inputs | Not achievable — wall-clock dt, unseeded RNG, no version stamping | Real | High |
| Autopilot-in-the-loop | Optional, phase-2, behind Vehicle-adapter | Does not exist; no Vehicle-adapter abstraction exists either | Real, expected at this stage | Medium (expected, not urgent) |
| UAV/Vehicle abstraction | SimulatedUAV/PX4SITLUAV/ArduPilotSITLUAV/RealMAVLinkUAV behind one interface | **Does not exist** — `uav_adapter.py` is route planning, not a vehicle abstraction; the two frontend engines are hand-selected by env var, not runtime-swappable behind one interface | Real | Medium — this is the actual prerequisite for simulation-first mode-switching |
| Multi-UAV coordination (cross-mission) | Not explicitly required by prior studies, but implied by "thousands of aircraft" roadmap | Zero cross-mission awareness | Real | Medium, grows with scale |
| Command-issuance trust boundary for real hardware | Server-side validated (autopilot study §17) | Client-side only, zero gateway validation | Real, already identified | Critical when real hardware is introduced; low urgency today (non-default path) |
| Terrain/altitude datum consistency | Not explicitly scoped by prior studies | Two independent datasets, unreconciled datum tag | Real | Medium |
| Replay/audit trail | Not explicitly required, but implied by "deterministic simulation" requirement in project's own research doc | Absent | Real | High for any certification-adjacent future use |
| CI coverage of existing tests | Implicit baseline expectation | Broken/non-functional | Real, easy fix | High (cheap to fix, currently zero safety net) |

---

## 26. Technology Replacement Matrix

| Current component | Current technology | Candidate (from prior studies) | Why considered | Migration risk | Recommendation |
|---|---|---|---|---|---|
| Flight/motion model | Custom kinematics (`physics.py`) | JSBSim (selective) | Higher fixed-wing fidelity for validation runs | Low — additive, not replacing | Add later, don't replace default |
| Physics/dynamics simulator | None (folded into motion model) | ArduPilot/PX4 SITL + JSBSim | Real firmware-level validation | Medium — new process orchestration | Add as optional Vehicle-adapter (companion evolution plan) |
| MAVLink comm (server-side, new) | None exists server-side today | MAVSDK-Python | Purpose-built ack/retry, less boilerplate than raw pymavlink | Low — new code, no existing behavior to break | Adopt when server-side command issuance is built |
| MAVLink comm (dev/test tooling) | pymavlink | — | Already correctly scoped | None | Keep as-is |
| Fleet/drawings store | SQLite (`operational_store.py`) | PostgreSQL/PostGIS (only if multi-instance write concurrency becomes a real requirement) | General research doc's commodity-infra guidance | Medium, not justified by current single-instance evidence | **Do not replace** — no measured requirement exceeds SQLite's WAL-mode capability today |
| Routing engine | Custom A* (`uav/*`) | OR-Tools/CP-SAT | Only if genuine multi-mission VRP/conflict resolution becomes required | High — different algorithmic paradigm | **Do not replace** — current gap (§13) is cross-mission awareness, not single-mission algorithm quality |
| ROS 2 / MAVROS | Not present anywhere | — | — | — | **Do not introduce** — no evidence anywhere in this audit that a ROS-ecosystem need exists |

---

## 27. Keep / Refactor / Replace / Externalize Matrix

### KEEP
`physics.py`/`simulation.py` (kinematic engine + tick loop), `flight_state.py`, `timeline_store.py`, `uav_adapter.py`/`uav/*` (A* planner), `state.py`'s capping discipline, the gateway's byte-relay design, the frontend's Cesium-as-renderer-only discipline, the dual-engine env-flag pattern's *intent* (though see Refactor below for its structure), `operational_store.py`'s revision-based optimistic concurrency model.

### REFACTOR
- **The two frontend telemetry engines** — valuable individually, but not unified behind a single Vehicle-adapter interface the way the target architecture requires; refactor toward a common contract (§ companion evolution plan).
- **Altitude/datum handling at the `/plan` boundary** (D-05) — the conversion machinery already exists in the frontend; route it through, and add geoid awareness server-side.
- **`docs/MISSION_COMMAND_CONTRACT.md`** — fix the documented state-machine drift (D-10).
- **Correlation-ID propagation across the gateway boundary** (D-09) — add `mission_id`/session correlation to gateway log context.

### REPLACE
Nothing identified in this audit rises to "a mature external technology provides a clearly superior implementation of a component that should be replaced wholesale." This itself is a finding: the system does not have a "we built the wrong thing" problem; it has a "the boundaries between right things aren't fully closed yet" problem.

### EXTERNALIZE
- **Server-side MAVLink command issuance** (does not exist today) → MAVSDK-Python, per the integration-API study.
- **High-fidelity flight-dynamics validation** (does not exist today) → JSBSim/ArduPilot-or-PX4 SITL, per the physics and autopilot studies, added as an optional Vehicle-adapter, never replacing the default engine.
- **CI execution** → fix the existing GitHub Actions config to actually run from the right directories and include pytest; no new technology needed, just correct wiring.

---

See [`TARGET_ARCHITECTURE_EVOLUTION_PLAN.md`](./TARGET_ARCHITECTURE_EVOLUTION_PLAN.md) for the target architecture, simulation-first mode design, real-mode readiness assessment, evolution roadmap, and final decision questions derived from these findings.
