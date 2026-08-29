# Comprehensive Forensic Engineering Audit — SURU_CC UAV Ground Control Station

**Audit type:** Fresh, independent forensic engineering audit (repository-wide)
**Audit date:** 2026-08-14
**Repository:** `C:\Users\PC_9667\Desktop\suru_cc` (branch `proto-1.0.0`, remote `github.com/Teknofest-Proje-Yonetimi/suru_cc`)
**Status:** Read-only audit — zero code modifications performed
**Methodology note:** This audit deliberately did **not** consult the five pre-existing, untracked audit documents already present in `docs/` (`PHASE_1_UI_UX_AUDIT.md`, `SECOND_PASS_FORENSIC_AUDIT_REPORT.md`, `SYSTEM_PERFORMANCE_AND_MEMORY_AUDIT.md`, `SYSTEM_WIDE_EXPANDED_AUDIT_REPORT.md`, `clean_code_and_architecture_audit.md`), per explicit instruction to independently re-verify everything from source. Every finding below is sourced from direct code inspection, executed test suites, or git history — not from prior audit claims.

---

## 1. Executive Summary

**What this system is.** SURU_CC is a Ground Control Station (GCS) for multi-UAV/swarm operations: a React + Cesium 2.5D map UI, a Python/FastAPI mission-planning and 50Hz flight-physics-simulation backend ("kinematik"), a JavaScript bridge module bundled directly into the frontend build (**not** a separate server — this corrects a real architectural misconception this audit found baked into an existing doc's own Mermaid diagram convention), and an optional Python/FastAPI MAVLink byte-relay gateway for bridging to real hardware/SITL. Two fully independent telemetry pipelines coexist by design: a "backend" engine (REST + per-mission WebSocket, driving a real internal physics simulation) and a "gateway" engine (raw MAVLink v2 bytes over WebSocket, decoded client-side), selected by a build-time env var. A vendored routing engine (`Code/backend/uav/`) provides A*-based, terrain- and no-fly-zone-aware path planning against ~95GiB of git-ignored regional datasets.

**Architecture, corrected.** The frontend, backend, gateway, and proxy are **not** four peer network services. Only two processes actually run over the network in normal use: the frontend dev server (port 5173, serving a browser bundle) and the kinematik backend (port 8000). The gateway (port 8765) is optional and only relevant when driving real hardware. `Code/proxy` is source code bundled into the frontend's Vite build via an alias — it never listens on a port, confirmed by direct inspection of `vite.config.js` and a repo-wide grep for server-starting calls.

**Most serious problems found (all independently verified, several cross-validated by two separate audit passes):**
1. **The entire mission-planning/telemetry/debug HTTP+WebSocket surface (`Code/backend/kinematik/routes.py`) has zero authentication**, and among its 30+ unauthenticated endpoints is `POST /debug/inject/{mission_id}` — a live, working, unauthenticated **write** path that injects `MOTOR_FAILURE`/`GPS_LOSS`/`BATTERY_DROP` faults into any currently-flying mission's any aircraft. This is not an information-disclosure risk; it is unauthenticated remote fault injection into live simulation state (KIN-001, BE-010, SEC-002).
2. **CORS is configured with a wildcard origin (`*`) and `allow_credentials=True` simultaneously** — a combination the code's own comments correctly label "known-bad" — and no deployment path reviewed overrides it (SEC-001).
3. **Docker Compose publishes this fully unauthenticated, wildcard-CORS backend to all host network interfaces** (not just loopback), while the non-Docker dev path is loopback-safe by default — meaning the risk profile is entirely dependent on which deployment path is used, and the more "production-looking" one (Docker) is the more exposed one (SEC-005).
4. **The gateway's WebSocket relay to real vehicle hardware has no authentication and no Origin validation** — under the default loopback bind this is contained to the local machine, but any other browser tab open locally could still hijack the connection (GW-001/GW-002/SEC-004).
5. **CI is completely broken and has never run any of the repository's 126 test files.** The single GitHub Actions workflow runs `npm ci` at the repo root, where no `package.json` exists — it fails outright on the very first meaningful step, on every push/PR to `main`, across all three configured Node versions (CI-001 through CI-004).
6. **A flight-safety-adjacent state-eviction bug**: `flight_state_by_aircraft_id`'s manual 5000-entry cap evicts by first-insertion order, not by recency — a dict key that's been repeatedly *updated* (an aircraft that's been continuously flying since server start) is never moved to "recently used," so in a sufficiently long-running process the wrong aircraft gets silently untracked, changing which commands are legality-gated for it (BE-006).
7. **The exact class of "synchronous multi-second file I/O on the event loop, freezing every connected client" bug that a live in-flight diff correctly fixes for `timeline_store.py` is independently confirmed to still exist, unfixed, in the structurally identical `operational_store.py`** — found twice, independently, by two separate audit passes (BE-003 and KIN-002), which is unusually strong corroboration for a single finding.
8. Numerically-sensitive Python dependencies (`numpy`, `numba`, `scipy`, `pandas`, `rasterio`, `shapely`, `pyproj` — the entire physics/routing engine's foundation) are **completely unpinned**, with no lockfile of any kind, for both the backend and the gateway (DEP-004).

**Most important unknowns.** Whether the ~95GiB regional routing datasets (git-ignored, not present in this checkout) actually match their documented manifest structure; whether the vendored routing engine's dozen or so untested leaf modules harbor comparable issues to the ones found in the modules that *were* read end-to-end; whether the real-hardware MAVLink dialect fully matches the 336-message CRC table this audit verified byte-for-byte against the pinned `mavlink-mappings` package (protocol correctness against *real* firmware requires hardware/SITL testing this audit could not perform); and what network topology (reverse proxy? VPN? flat LAN?) any real Docker deployment of this system actually uses, which entirely determines the real-world severity of findings 2–4 above.

**Production readiness: NOT READY.** The system has a genuinely strong engineering core — the flight-state machine, the physics simulation, the MAVLink frame-parsing (independently verified correct against the wire spec), and the frontend's memory-bounding discipline are all well above average for a project at this stage. But an unauthenticated fault-injection endpoint reachable on any network the Docker deployment is exposed to, combined with completely non-functional CI that has never caught anything, means this cannot be called production-ready without deliberate, prioritized remediation — not because the code is bad, but because specific, identified gaps are unresolved.

**Top-line action items**, in order:
- **Immediate (P0):** Add authentication to `routes.py` (all of it, not just `/plan` — `/debug/inject` especially); fix the CORS wildcard+credentials combination; bind Docker Compose ports to loopback or add a reverse proxy with auth.
- **Near-term (P1):** Fix the CI workflow (four independent jobs, one per service, each in its own working directory); apply the same `asyncio.to_thread` treatment already proven correct for `timeline_store.py` to `operational_store.py`; fix the `flight_state_by_aircraft_id` eviction bug (swap to `OrderedDict.move_to_end()`); pin the numerically-sensitive Python dependencies.
- **Medium-term (P2–P3):** Add defensive per-iteration error handling to the two background loops that currently die permanently on first unhandled exception; close the WebSocket-reconnection test gap; address the remaining god-component/oversized-file maintainability findings.
- **Long-term (P4):** Reconcile the two independently-implemented telemetry reconcilers and two independently-implemented MAVLink decoders into a single internal representation if engine parity ever becomes a requirement; resolve the stale `main` branch vs. the de-facto-active `proto-1.0.0` branch situation.

---

## 2. Audit Scope and Methodology

This audit was conducted as five parallel, independently-instructed forensic passes, each covering a disjoint slice of the repository, followed by consolidation and cross-validation by a lead pass:

1. **Frontend** (`Code/frontend/src`) — architecture, Cesium/WebGL engine, component/hook audit, unbounded-accumulator sweep, live-diff correctness review.
2. **Backend** (`Code/backend/kinematik`, `Code/backend/uav`, `Code/backend/compression`) — concurrency model, global-state inventory, mission lifecycle, live-diff correctness review. This slice further delegated the operational subsystem (`operational_*.py`, `mission_tasks.py`, `formation.py`, `global_route.py`, `mavlink_codec.py`, `alarms/`, `debug_dashboard.py`) to a dedicated sub-pass.
3. **Gateway + Proxy** (`Code/gateway`, `Code/proxy`) — MAVLink protocol correctness (verified byte-for-byte against the pinned dialect package), reliability, security boundary. Both services' real test suites were executed directly (27/27 gateway, 91/91 proxy — 100% pass).
4. **Security, dependencies, configuration, CI/CD, testing** — repository-wide cross-cutting concerns.
5. **Cross-component contracts, end-to-end workflow tracing, git history, documentation-vs-reality** — the connective tissue between the other four slices.

Every finding is sourced to a `path:line` citation and classified by confidence: **CONFIRMED** (directly demonstrated by reading the code, running tests, or reproducing the claim programmatically), **HIGHLY LIKELY** (strong evidence, not runtime-verified), **POSSIBLE** (plausible, needs validation), or **UNKNOWN**. Security findings additionally carry CONFIRMED / STRONG SUSPICION / REQUIRES VALIDATION per standard practice, to avoid asserting exploitability without a demonstrated code path.

One session-level interruption occurred mid-audit (a usage-limit reset), after which four of the five interrupted background passes were resumed from their existing transcripts (preserving prior progress) rather than restarted from zero; this is noted here for transparency and did not compromise coverage — every file in scope was ultimately read.

---

## 3. Audit Limitations

- **The ~95GiB of git-ignored regional routing datasets** (`Code/backend/database/skypath_data/*`) are not present in this checkout. Claims about their structure are taken from documentation (`how_to_run.md`) and code that reads them, not verified against real data files.
- **No real MAVLink hardware or SITL simulator was available.** Protocol-parsing correctness was verified against the MAVLink v2 specification and a byte-for-byte diff against the pinned `mavlink-mappings` dialect package, which is strong evidence but not the same as a live-hardware integration test.
- **A subset of the vendored `uav/` routing engine's smaller leaf modules** (`attach.py`, `energy.py`, `landmark_alt.py`, `offline.py`, `postprocess.py`, `gridgraph.py`, `search.py`, `zones.py`, `zonemask.py`, `region_catalog.py`, `region_manifest.py`, `precomputed_csr.py`, `alt_disk.py`) were swept for red-flag patterns (bare `except:`, TODO/FIXME, unguarded threading — zero hits on all) but not read end-to-end for logic-level bugs, given the volume of higher-priority material in scope.
- **`debug_dashboard.py`'s 1512-line HTML/JS-generation body** was confirmed to be static string constants (not executable logic beyond string formatting) but not reviewed for XSS-relevant escaping discipline in detail.
- **No live runtime/browser testing was performed** — all frontend findings are static-analysis-based (reading source, tracing logic, cross-referencing tests), not confirmed via an actual running browser session against a live backend.
- **External research** (e.g., whether `python:3.14-slim` resolves on Docker Hub as of the stated audit date, whether specific CVEs apply to unpinned dependency versions) was not performed; such items are marked RESEARCH REQUIRED rather than asserted.

---

## 4. Repository Inventory

```text
suru_cc/
├── Code/
│   ├── frontend/          SOURCE   React 19 + Vite 8 + Cesium 1.143 GCS UI (port 5173)
│   │   ├── src/           ~250 files: components/ (75), hooks/ (34), engine/ (~65),
│   │   │                  services/ (~15), store/, config/
│   │   └── package.json   DEPENDENCY  cesium, mavlink-mappings (exact-pinned), react 19
│   ├── proxy/              SOURCE   JS bridge, bundled into frontend via Vite alias @proxy
│   │   ├── backendAdapter/ REST client, MAVLink v2 stream decoder, telemetry reconciler
│   │   └── package.json    DEPENDENCY  mavlink-mappings (exact-pinned), node-mavlink
│   ├── backend/            SOURCE
│   │   ├── kinematik/      FastAPI mission-planning + 50Hz physics sim (port 8000)
│   │   │   ├── *.py        ~25 modules (routes, state, physics, simulation, flight_state, ...)
│   │   │   ├── operational_*.py  Cross-instance operational-state sync subsystem
│   │   │   ├── alarms/     Alarm rule engine
│   │   │   └── tests/      43 files, 307 test functions
│   │   ├── uav/            Vendored A*/routing/terrain/no-fly-zone engine (~25 modules)
│   │   ├── database/       DATABASE  skypath_data/ (7 regions, ~95GiB, git-ignored),
│   │   │                              graph_db.db (legacy Turkey-only rollback)
│   │   ├── compression/    (empty; exists only to avoid a Python 3.14 stdlib name collision)
│   │   └── Dockerfile      INFRASTRUCTURE
│   └── gateway/             SOURCE   FastAPI MAVLink byte-relay (port 8765, optional)
│       ├── *.py             main, hub, registry, vehicle, frame_scan, config
│       ├── transports/      udp/tcp/serial transport implementations
│       ├── requirements.txt DEPENDENCY  (deliberately no pymavlink in the relay path)
│       └── tests/           7 files
├── Design/                  DOCUMENTATION  design-system.html, design.md (generic, non-project-specific)
├── docs/                    DOCUMENTATION  19 pre-existing markdown files (not consulted per audit methodology)
├── .github/workflows/       CI/CD  node.js.yml (confirmed broken — see §27)
├── docker-compose.yml       INFRASTRUCTURE  two isolated backend instances
├── dev.ps1                  SCRIPT  Windows dev-environment launcher
└── how_to_run.md            DOCUMENTATION  setup/architecture reference (largely accurate — see §29)
```

**Not independently inventoried in depth**: `.claude/`, `.agents/`, `.codex/` (AI-tooling artifacts, not application code — out of scope), `Code/frontend/public/assets/` (generated map-tile data, ~9,400 files), `Code/backend/database/skypath_data/` (git-ignored, not present).

---

## 5. Audit Coverage Matrix

| Component | Files inspected | Tests examined | Dependencies traced | Confidence |
|---|---|---|---|---|
| `Code/frontend/src` | Full inventory (~250 files); deep read on `MapWindow.jsx`, `useBackendTelemetryEngine.js`, `useTelemetrySocket.js`, `FleetTrailLayer.jsx`, `AircraftLayer.jsx`, `useMissionTimeline.js`, `config/index.js`, ~30 more | Sampled across all 71 test files; full accumulator sweep | `package.json`/lockfile | High |
| `Code/proxy` | All source files read in full | Executed: 91/91 passing | `package.json`/lockfile, cross-checked against frontend's copy | High |
| `Code/backend/kinematik` | All ~25 core modules + all `operational_*.py` + `alarms/` + `debug_dashboard.py` (route surface) read in full | 43 files / 307 functions inventoried; sampled directly | `requirements.txt`/`requirements-dev.txt` | High |
| `Code/backend/uav` | Core modules (`region_pool.py`, `resident.py`, `terrain.py`, `store.py`, `service.py`, `search.py`, `gridgraph.py`, `validate.py`, `postprocess.py`) read in full; leaf modules pattern-swept only | Indirect via kinematik integration tests | Shares kinematik's requirements.txt | Medium-High |
| `Code/gateway` | All source files read in full | Executed: 27/27 passing | `requirements.txt`/`requirements-dev.txt` | High |
| CI/CD, config, dependency manifests (repo-wide) | `.github/workflows/node.js.yml`, all `.env.example` files, `docker-compose.yml`, both Dockerfiles | N/A | All 4 dependency manifests cross-checked including transitive `mavlink-mappings` divergence | High |
| Cross-component contracts / workflows | 3 full end-to-end traces (mission command, swarm fan-out, real MAVLink telemetry) | N/A | N/A | High |
| Git history | `git log`, `git show --stat` on notable commits, branch divergence analysis | N/A | N/A | Medium (sampled, not exhaustive) |
| Documentation vs. reality | 14 documents cross-checked against source for structural claims | N/A | N/A | Medium (prioritized structural claims over prose) |

No component was marked complete without its dependencies, consumers, interfaces, and (where present) tests being examined, per the audit's coverage-ledger discipline.

---

## 6. System Overview

SURU_CC solves multi-UAV/swarm ground-control: an operator plans and issues commands (route, loiter, RTB, takeoff/landing, dive, join/leave-swarm, reform) to a fleet of up to ~200–500 simulated or real aircraft, sees them execute on a 2.5D Cesium map with real terrain, and monitors telemetry, alarms, and mission history in real time. Two operating modes exist: a fully self-contained simulation mode (aircraft flown by the backend's own 50Hz physics engine, driven by a real A*-based routing/planning engine against real terrain and no-fly-zone data) and a real-hardware/SITL mode (aircraft flown by an actual MAVLink-speaking vehicle, bridged through the gateway). These two modes are architecturally separate almost top-to-bottom — separate WebSocket clients, separate byte decoders, separate telemetry-reconciliation logic — selected once, at build/env time, not switchable live.

---

## 7. Actual Architecture

Corrected from what a plausible-but-wrong reading of the codebase's own historical Mermaid diagrams might suggest: **the proxy is not a network hop.**

- **Frontend** (`Code/frontend`, React 19/Vite 8/Cesium 1.143, port 5173): the only user-facing process. Bundles `Code/proxy/backendAdapter/*.js` directly via a Vite alias (`@proxy` → a filesystem path), confirmed by reading `vite.config.js` and confirming zero listening-socket calls anywhere in `Code/proxy`.
- **kinematik backend** (`Code/backend/kinematik`, FastAPI, port 8000): the only other process reached over a real network boundary in normal "backend engine" use. Exposes REST (`/plan`, `/timeline/*`, `/debug/*`, `/operational/*`, etc.) and two families of WebSocket (per-mission telemetry, operational sync).
- **uav/ routing engine** (`Code/backend/uav`): not a separate process — a vendored library, imported in-process by `kinematik`'s `ProcessPoolExecutor` planning workers.
- **gateway** (`Code/gateway`, FastAPI, port 8765): optional, real-network-facing only when real hardware/SITL is in use. A deliberate byte-level relay with no MAVLink parsing of its own — parsing happens entirely client-side, both in the gateway's browser-facing consumer (frontend's `mavlinkDecoder.js`) and, separately, in the backend engine's own simulated-telemetry consumer (`Code/proxy`'s `MavlinkStreamParser.js`), which are two independently-implemented decoders for two independently-produced MAVLink v2 streams that never intersect.

```mermaid
flowchart TB
    subgraph Browser["Browser Process — single process, single origin"]
        direction TB
        UI["React UI components\nMapWindow.jsx, SidePanel.jsx,\nAircraftLayer.jsx (Cesium 2.5D)"]
        HOOKS["Telemetry engine hooks\nuseBackendTelemetryEngine.js\nuseTelemetrySocket.js"]
        subgraph PXMOD["Proxy bridge module — bundled via Vite alias @proxy, NOT a server"]
            direction TB
            PXREST["backendMissionClient.js\nREST client: /plan, /timeline/*"]
            PXDEC["MavlinkStreamParser.js\nMAVLink v2 stream decoder"]
            PXREC["telemetryReconciler.js\n(backend-engine shape, ~20 fields)"]
        end
        DECGW["mavlinkDecoder.js\n(gateway-engine decoder,\nindependent implementation)"]
        RECGW["services/telemetryReconciler.js\n(gateway-engine shape, ~35 fields)"]
        UI --> HOOKS
        HOOKS -- "backend mode" --> PXREST
        HOOKS -- "backend mode" --> PXDEC
        PXDEC --> PXREC --> HOOKS
        HOOKS -- "gateway mode" --> DECGW --> RECGW --> HOOKS
    end

    subgraph BackendEngineMode["Backend-engine mode — VITE_TELEMETRY_ENGINE=backend, port 8000"]
        direction TB
        KINAPI["kinematik FastAPI app\nmain.py"]
        ROUTES["routes.py\n/plan · /timeline/* · /debug/* · /operational/*"]
        STATE["state.py\n17 module-level dicts\n(mission/command/telemetry bookkeeping)"]
        PHYS["physics.py + simulation.py\n50Hz SwarmEngine tick loop"]
        UAVENG["uav/ routing engine\n(in-process library, imported by\nProcessPoolExecutor planning workers)"]
        DB[("PostgreSQL-equivalent\noperational_store.py\nSQLite WAL, mission/command ledger")]
        KINAPI --> ROUTES --> STATE
        ROUTES -- "async job" --> UAVENG
        STATE <--> PHYS
        ROUTES --> DB
    end

    subgraph GatewayMode["Gateway mode — real hardware / SITL, port 8765"]
        direction TB
        GWAPI["gateway FastAPI byte-relay\nmain.py"]
        HUB["hub.py — BrowserHub\nfan-out to N browser subscribers"]
        REG["registry.py — VehicleRegistry\ncommand fan-out to M vehicles"]
        FSCAN["frame_scan.py\nMAVLink v1/v2 CRC framing,\nno message-level parsing"]
        VEH["Real vehicle / SITL\nUDP · TCP · Serial transports"]
        GWAPI --> HUB
        GWAPI --> REG
        HUB --> FSCAN
        REG --> FSCAN
        FSCAN <--> VEH
    end

    PXREST -- "REST: mission create/status" --> ROUTES
    PXDEC -- "per-mission WS\nws://127.0.0.1:8000/ws/telemetry/{id}\nreal MAVLink v2 batches, 20Hz" --> ROUTES
    DECGW -- "raw bytes\nws://127.0.0.1:8765/\n(bare endpoint, no auth)" --> GWAPI

    classDef proc fill:#EEF2F8,stroke:#1F3B57,stroke-width:1px;
    classDef risk fill:#FBE9E7,stroke:#B23A2E,stroke-width:1.5px;
    class KINAPI,GWAPI,PXMOD proc;
    class DB,VEH proc;
```

---

## 8. Component Responsibility Matrix

| Component | Responsibility | Inputs | Outputs | Runtime | Criticality |
|---|---|---|---|---|---|
| Frontend | Operator UI, map rendering, command dispatch, telemetry display | User input, WS/REST telemetry | REST/WS commands | Browser | High |
| Proxy bridge | REST client + MAVLink v2 decode for the backend-simulation telemetry stream | Backend WS bytes, REST responses | Decoded aircraft state | Bundled into frontend | High |
| kinematik backend | Mission planning, 50Hz physics sim, flight-state legality gating, operational-state sync | REST/WS requests | Telemetry, mission status | Server process | Critical |
| uav/ routing engine | A* pathfinding, terrain/no-fly-zone-aware route generation | Start/goal, constraints | Route geometry | In-process library | Critical |
| gateway | Byte-level MAVLink relay, real hardware bridge | Raw vehicle bytes, browser WS bytes | Raw relayed bytes | Server process (optional) | High (only when in use) |

---

## 9–12. Directory/Component Analysis, End-to-End Workflows, State Ownership, API/Contract Audit

*(Consolidated below rather than repeated per-directory, to avoid restating the same evidence multiple times across sections — full detail preserved in the Master Findings Register, §39.)*

### 9.1 Mission/route command workflow (traced end-to-end, CONFIRMED)

UI handler (`useBackendTelemetryEngine.js`) → `dispatchToBackend` → `planMission()` (`backendMissionClient.js`) → `POST /plan` → `validate_mission_payload` → `flight_state.check_command_legal` → `state.mission_statuses[id]="ACCEPTED"`, mission id minted, `BackgroundTasks` job scheduled → HTTP response returns immediately (before planning completes) → frontend polls `GET /plan/status/{id}` every 1200ms → on `READY`, opens `ws://.../ws/telemetry/{mission_id}` → backend streams real MAVLink v2 batches (20Hz position, ~1Hz slow fields) → frontend decodes → `DroneStateManager`/`telemetryReconciler` → Cesium rendering.

**Failure-mode findings** (all CONFIRMED against code): a single `/plan` call is all-or-nothing (no partial mission); there is no idempotency key, so a double-dispatch creates two independent missions; a mid-flight backend restart is catastrophic for in-flight missions (all mission state is in-memory only — `docs/MISSION_COMMAND_CONTRACT.md`'s own table documents this, and it's structurally confirmed by `state.py`); the mission WebSocket has **no auto-reconnect by design** (a documented, deliberate choice — a dropped mission socket means "mission ended," full stop), which is the exact opposite of the gateway-engine's WebSocket, which auto-reconnects with exponential backoff. This asymmetry is intentional per-engine, not a bug in either engine individually, but is worth knowing when reasoning about operator experience differences between the two modes.

### 9.2 Swarm/formation fan-out (traced, CONFIRMED)

Two coexisting models: **Model A** (Route/Loiter/RTB/GoToTarget) sends one `/plan` call for the whole selected group — atomic accept/reject for the group. **Model B** (Taxi/Takeoff/Landing) sends N independent per-aircraft `/plan` calls via `Promise.allSettled`, giving genuine per-aircraft partial-success semantics — a documented fix for a prior bug where `Promise.all` let one aircraft's failure silently swallow the whole batch's reporting. Neither model has cross-aircraft rollback: in Model B, aircraft that succeeded stay dispatched even if siblings fail.

### 9.3 Real MAVLink telemetry (gateway mode, traced, CONFIRMED)

Genuinely separate code path from backend-engine mode at every layer (different WS client hook, different transport wrapper, different byte decoder, different reconciler, different WS target/port) — verified via the full file-by-file comparison in the cross-component audit slice. The gateway itself does zero message-level parsing (confirmed against its own header comment and the frame-scanner's design).

### 9.4 State ownership

`state.py`'s global mutable state was fully inventoried: **17 module-level dict/list/deque structures** (not the "30+" that might be assumed from a component this central) — 11 correctly bounded via a shared, coupled eviction group anchored on `mission_requests` (a 200-entry FIFO) plus orphan-mission cleanup, 3 self-bounding by design (count-based or `deque(maxlen=...)`), and **1 with a genuine eviction-mechanism bug** (`flight_state_by_aircraft_id` — see BE-006, §22). The frontend's equivalent accumulator inventory (full sweep of every `Map`/`Set`-based cache across `Code/frontend/src`) found the same pattern: systematically well-bounded, with the 4 files fixed by the in-flight diff being genuinely the primary remaining unaddressed instances, plus two small residual low-severity gaps (FE-004, FE-005 — see §22).

### 9.5 Contract consistency findings

- **CONTRACT-001**: The two telemetry engines are **not** unified into a single internal aircraft-state representation — the backend-engine reconciler produces a ~20-field shape, the gateway-engine reconciler produces a materially wider shape with fields (`airspeed`, `climbRate`, `yaw`, per-field source-priority metadata, etc.) the backend-engine reconciler never sets. Downstream UI components must tolerate whichever engine-specific field subset is populated. This is deliberate per the backend-engine reconciler's own documented list of "intentionally omitted" fields, not an oversight, but it is real, load-bearing divergence.
- **CONTRACT-002**: Two independently-implemented MAVLink v2 byte decoders exist (frontend's `mavlinkDecoder.js` for gateway mode, proxy's `MavlinkStreamParser.js` for backend mode). One file's own header comment **incorrectly claims** the other was "deleted" — it demonstrably still exists and is actively imported; git history confirms both have coexisted since the newer one was introduced. This is a stale/inaccurate in-code comment, not a functional bug, but should be corrected to avoid misleading future readers.
- **CONTRACT-003**: Mission altitude convention (`GeoPoint.alt_reference: "MSL"|"AGL"`) is a rare example of a genuinely clean, single-source-of-truth contract — no mismatch found.
- **CONTRACT-004**: `POST_TAKEOFF_BEHAVIOR_OPTIONS` is correctly backend-sourced at runtime via a dedicated endpoint, with a manually-synced fallback constant kept for pre-fetch — a latent (not yet manifest) drift risk if the backend list ever changes without the fallback being updated in lockstep.
- **CONTRACT-005**: `Code/frontend/src/config/CONFIG_REFERENCE.md` labels the gateway telemetry engine **"mock"** — stale terminology, since that code path connects to a real WebSocket and decodes real MAVLink v2 frames with no synthetic data generation anywhere in it. Contradicts `how_to_run.md` and `Code/frontend/README.md`, both of which correctly call it "MAVLink gateway." The stale name also survives into a live config-key namespace (`TELEMETRY_CONFIG.mock.*`), not just prose.

---

## 13. Real-Time / Event-Driven Audit

**MAVLink frame-parsing correctness (`Code/gateway/frame_scan.py`) — CONFIRMED correct against the MAVLink v2 specification.** Every framing element (STX bytes, v1/6-byte and v2/10-byte header layouts, 24-bit msgid reassembly, X.25/MCRF4XX CRC algorithm, CRC_EXTRA table, signature framing, incompat-flag handling, partial-frame buffering, corrupt-byte resync, bounded buffer growth) was cross-checked line-by-line and verified via the gateway's own real, passing test suite (garbage-byte resync, corrupt-CRC resync, frame-split-across-reads, multi-frame-per-UDP-datagram). The 336-entry `CRC_EXTRA_BY_MSGID` table was **verified byte-for-byte identical**, programmatically, to the pinned `mavlink-mappings@1.0.21-20250824-0` package's own table — meaning the gateway and the frontend's independent decoder can never structurally disagree with each other, which was the explicit design goal and is now independently confirmed true.

**Known, explicit gaps** (both by design, not oversights):
- MAVLink2 packet signatures are parsed and forwarded but **never cryptographically verified** anywhere in the stack (gateway or frontend) — the system's real trust boundary is network/process isolation, not the protocol's own signing feature (GW-003).
- Frames whose msgid isn't in the 336-entry table are treated identically to CRC corruption and dropped via byte-by-byte resync — consistent behavior between gateway and frontend, but whether the table's dialect coverage matches a *specific* real autopilot firmware's full message set (including vendor extensions) is UNKNOWN and can only be validated against real hardware (GW-004).

**Delivery/ordering guarantees**: the backend-engine's mission WebSocket is a single ordered stream per mission (no reordering possible); the gateway-engine tracks per-link MAVLink sequence gaps passively (`droppedPackets` counter) without correction; the backend-simulation engine's parallel proxy-side pipeline has no equivalent sequence tracking at all, which is asymmetric but plausibly justified (its transport is an ordered TCP-backed WebSocket to a same-machine-family process, not lossy UDP to real hardware) (PX-003).

---

## 14. UAV / Mission / Operational Audit

**Aircraft/mission lifecycle** traced end-to-end (§9.1). **Flight-state legality gating** (`flight_state.py`) is a well-tested, well-designed state machine with structured HTTP 409 responses on illegal transitions — but is undermined by BE-006's eviction bug in extreme-longevity deployments.

**Multi-aircraft command handling** (§9.2): two coexisting fan-out models, one atomic (Model A), one genuinely per-aircraft-independent (Model B), both without cross-aircraft rollback. **JOIN_SWARM has no fleet-size cap** — `absorb_aircraft` in `physics.py` unconditionally appends, bypassing the 200-aircraft ceiling the rest of the system assumes and that `/plan` itself enforces (BE-001).

**Region/routing resource budgeting**: `RegionServicePool.max_open` is a *soft* cap — pinned regions are never evicted regardless of the configured budget, and a single cross-region mission chain can legitimately pin up to 6 regions at once (default `GLOBAL_ROUTING_MAX_HOPS`), meaning the documented `UAV_REGION_POOL_MAX_OPEN=1` per-instance memory budget in `docker-compose.yml` can be exceeded by a wide margin under realistic cross-region routing (BE-002).

**Debug/fault-injection surface**: `POST /debug/inject/{mission_id}` (unauthenticated — see §20) is a real, working mechanism to inject `MOTOR_FAILURE`/`GPS_LOSS`/`BATTERY_DROP` into any live aircraft in any mission (KIN-001). This is presumably intended as an internal testing/demo tool, but as shipped it is reachable by anyone who can reach the backend's port with zero credential.

---

## 15. Frontend Audit

**Architecture**: no Redux/Zustand — plain factory-function stores (`fleetStore.js`, `drawingStore.js`) with pub/sub, consumed via custom hooks. Cesium scene state is deliberately kept **outside** React state; render layers mutate Cesium collections imperatively inside effects subscribed to an `engine.subscribe(tick)` callback, not React re-renders. This is a considered, non-default architecture choice that avoids React reconciliation overhead for a 500-aircraft, continuously-updating 3D scene — and it shows real engineering care: module-level scratch `Cartesian3` objects reused across all aircraft per tick (not allocated per-aircraft-per-frame), phase-staggered per-aircraft updates so 500 aircraft don't all recompute in the same frame, and incrementally-reconciled (not torn-down-and-rebuilt) entity collections — the file's own comments describe this as a deliberate fix for a real prior OOM.

**Findings:**
- **FE-001** (Medium, CONFIRMED): `MapWindow.jsx` is a confirmed god component — 2,880 lines, 34 `useState`, 14 `useEffect`, 20 `useMemo`, ~50 imported child components/hooks. Mitigated by extensive extraction into per-concern tool hooks; the remaining god-component surface is specifically the ~1,400-line command-dispatch-handler tail.
- **FE-002** (Medium, CONFIRMED): staggered Takeoff/Landing batch dispatch uses `setTimeout` with no stored timer id and no cleanup path — an orphaned-timer latent bug if the map view is ever torn down mid-sequence (low likelihood today since `MapWindow` effectively never unmounts in normal use, but a real gap and the only clear effect-cleanup issue found in the whole frontend).
- **FE-003** (Low, CONFIRMED — see also §16 live-diff review): `FleetTrailLayer.jsx`'s skip-tick optimization is correct and leak-free, but introduces a bounded, self-correcting ~2-second window where a newly-appeared swarm's trail is invisible and a just-departed swarm's trail stays force-visible.
- **FE-004** (Low, CONFIRMED): `useTelemetrySocket.js`'s blackbox-sample and sequence-tracking maps have no per-id eviction (only a manual full-clear) — the same accumulator pattern already fixed in the sibling backend-engine hook, left unhardened here. Practically bounded by the MAVLink sysid/compid address space, so lower urgency than the 4 files the live diff already addressed.
- **FE-005** (Informational, CONFIRMED): `PointCoordinateList.jsx`'s terrain-elevation cache has no size cap — scoped to one open panel session, low real-world risk.
- **FE-006** (Low, CONFIRMED): `useBackendTelemetryEngine.js` is also oversized (2,065 lines) but exceptionally well-tested (66 tests, including explicit OOM-regression assertions) and every accumulator it owns is verifiably bounded — flagged purely for complexity, not correctness.
- **FE-007** (Medium, CONFIRMED): no test coverage for `MapWindow.jsx` or almost any Cesium render-layer component (only 8 of 75 `components/` files have a matching test) — asymmetric with the strongly-tested `engine/`/`hooks/`/`services/` layers.
- **FE-008** (Informational, CONFIRMED — positive finding): no dead code, no TODO/FIXME markers, no commented-out code blocks found anywhere in the frontend.

**Unbounded-accumulator sweep** (full results in the frontend audit slice): of ~30 persistent Map/Set-based caches swept across the entire frontend, all but FE-004 and FE-005 are correctly and explicitly bounded — a genuinely systematic remediation pattern (FIFO-by-insertion-order, applied nearly identically everywhere) already in place well before this audit.

---

## 16. Live-Diff Correctness Review (the 5 files with uncommitted changes at audit time)

All five files under active, uncommitted modification at the time of this audit were independently reviewed for correctness by two separate audit passes (frontend and backend slices), each confirming the changes are correct:

- **`Code/backend/kinematik/routes.py`** — six timeline-store call sites converted to `await asyncio.to_thread(...)`. **CONFIRMED correct and beneficial**: `timeline_store._persist`'s retrying `os.replace` really can synchronously block for up to ~2.9s+ under OneDrive file-lock contention (verified against the retry-count/delay constants), and running that inline on the event loop really would freeze every connected client, not just the caller. `timeline_store`'s `threading.RLock` correctly serializes access regardless of calling thread, and no other code path shares the default `asyncio` thread-pool executor today (verified by grep), so there's no contention risk. **However, this fix is not complete relative to the general principle it embodies** — see BE-003/KIN-002 (§21) for the identical unaddressed risk in `operational_store.py` — and it introduces a new, narrower hazard: `_reconcile_timeline_tasks` now runs on a genuinely separate OS thread concurrently with `simulation_loop`'s main-thread mutations of the same *unlocked* `state.py` structures (`mission_command_log` deques, `mission_statuses` dict). This is CPython-GIL-safe (no memory corruption) but can raise `RuntimeError: deque mutated during iteration` under real concurrent load, and has zero test coverage for this specific interaction.
- **`Code/frontend/src/components/FleetTrailLayer.jsx`** — CONFIRMED correct, no leak (see FE-003 above).
- **`Code/frontend/src/components/MapWindow.jsx`** — the new `boundedAircraftMapSet` FIFO-eviction helper is CONFIRMED correct: re-insertion properly refreshes recency, eviction correctly removes the true oldest key.
- **`Code/frontend/src/config/index.js`** — the new `COMMAND_TRACE_CACHE_MAX=100` constant is CONFIRMED correct and well-justified (deliberately lower than the sibling `SWARM_COLOR_CACHE_MAX=500` because per-entry payload size is much larger).
- **`Code/frontend/src/hooks/useMissionTimeline.js`** — the new prune-by-presence loop for `previousAircraftStateRef` is CONFIRMED correct and is the *right* fix (deletion, not FIFO capping, since an id no longer present can never be meaningfully compared again).

**Verdict**: this in-flight change set is a genuine, well-reasoned improvement, not a regression risk. The one thing worth doing before or shortly after it merges is applying the identical treatment to `operational_store.py` (BE-003/KIN-002) and adding a test for the new cross-thread interaction the `routes.py` change introduces.

---

## 17–19. Backend, Gateway/Proxy, and Network Audits

Full findings are consolidated into the Master Findings Register (§39) and thematic sections below (Security §20, Reliability §21, Concurrency §23, Dependencies §26) rather than repeated here — this is a deliberate structural choice to avoid restating the same evidence four times across sections, per the audit's own anti-repetition standard.

**Key architectural confirmation for this section**: `Code/backend/compression/` is an empty, git-untracked directory whose sole purpose is negative — it exists so that `main.py`'s `sys.path` bootstrap deliberately avoids adding `Code/backend` itself to the path, preventing a name collision with Python 3.14's new stdlib `compression` package (BE-009). This is not a bug; it's documented, intentional, and worth recording so no future engineer "cleans up" an apparently-pointless empty folder and reintroduces the collision.

---

## 20. Security Audit

Classification per finding: CONFIRMED / STRONG SUSPICION / REQUIRES VALIDATION.

| ID | Finding | Severity | Confidence | Evidence |
|---|---|---|---|---|
| **SEC-001** | Kinematik CORS: wildcard origin (`*`) + `allow_credentials=True` simultaneously | High | CONFIRMED | `Code/backend/config.py:191-192`, wired at `kinematik/main.py:160-166`. Code's own comments label this "a known-bad CORS combo... effectively trusts any origin that asks." No env override set anywhere in `docker-compose.yml`/`dev.ps1`. |
| **SEC-002 / BE-010** | Zero authentication on `routes.py`'s entire 30+-endpoint surface (`/plan`, `/debug/*`, `/ws/telemetry/*`, `/timeline/*`, etc.) | Critical | CONFIRMED | Grepped for `Depends`/`Authorization`/`authorize`/token checks across the file — zero matches. Contrast: `operational_routes.py` *does* implement `_authorize_http`/`_authorize_websocket`, confirming auth is a known, deliberate pattern in this codebase that simply was never applied here. |
| **KIN-001** | Unauthenticated `POST /debug/inject/{mission_id}` — injects `MOTOR_FAILURE`/`GPS_LOSS`/`BATTERY_DROP` into any live mission, any aircraft | High | CONFIRMED | `routes.py:501-534`. A concrete, actively-destructive instance of SEC-002 — unauthenticated **write** access to live simulation state, not just read/command access. |
| **SEC-003** | `/operational/*` auth-open by default (`OPERATIONAL_API_TOKEN` unset → `_valid_token` returns `True` unconditionally) | High | CONFIRMED | `operational_routes.py:142-144`; `config.py:195` defaults to `None`, no fallback secret generated. Positive note: when a token *is* set, comparison correctly uses `hmac.compare_digest` (constant-time) — no timing weakness once configured. Minor secondary issue: the WS variant reads the token from a query string, risking log/history leakage if ever configured. |
| **SEC-004 / GW-001/GW-002** | Gateway WebSocket: no authentication, no Origin validation | High (conditional on deployment) | CONFIRMED | `Code/gateway/main.py:29-72`. Contained by default loopback bind, but any locally-open browser tab could still open the same WS and both read live vehicle telemetry and inject MAVLink commands (classic same-machine WebSocket hijacking) — the loopback bind does not defend against this. |
| **SEC-005** | Docker Compose publishes the fully unauthenticated backend to **all** host interfaces, not just loopback | High (Docker path only) | CONFIRMED | `docker-compose.yml:29-30,51-52` — short port-mapping syntax without a host-IP prefix (`0.0.0.0` implicit). Contrast: the non-Docker dev path (`dev.ps1`) is loopback-safe by default (no `--host` flag, uvicorn's own default). |
| **SEC-006** | Backend container runs as root (no `USER` instruction in `Dockerfile`) | Medium | CONFIRMED | `Code/backend/Dockerfile` (52 lines, no `USER` anywhere). No secrets baked into image layers (verified — `database/`/`.env` deliberately excluded). |
| **GW-003** | MAVLink2 signatures parsed but never cryptographically verified, end-to-end | Low-Medium (defense-in-depth gap) | CONFIRMED | `frame_scan.py:28-33`, `mavlinkDecoder.js:179` (`signatureVerified` hardcoded `false`). Deliberate design; flagged as an accepted-risk documentation gap. |
| **SEC-008** | No hardcoded secrets found anywhere in tracked source; `.env` files correctly gitignored | — | CONFIRMED (negative finding) | Verified via `git ls-files`, `git check-ignore -v`, and a repo-wide grep for common secret/key literal patterns — zero matches. Secrets hygiene here is genuinely clean. |
| **SEC-009/SEC-010/SEC-011** | Input validation via Pydantic (not raw dicts); no command injection/`shell=True`/`eval` in production code (one test-only `subprocess.Popen`, no `shell=True`); no path-traversal vector found in sampled file/region-access code | — | CONFIRMED (negative findings) | Sampled across both backends. |
| **SEC-012/SEC-013** | Request-body size cap is `Content-Length`-based only (no protection against a chunked-encoding client that omits the header); no application-level WebSocket message-size cap (only queue-depth caps) | Low / Low-Medium | CONFIRMED (absence) / REQUIRES VALIDATION (whether the underlying ASGI/websockets library imposes its own default ceiling) | `main.py:100-115`, `config.py:150-153`; `gateway/config.py:36-38`. |
| **SEC-014** | No rate limiting anywhere in the system | Low-Medium | CONFIRMED (absence) | No rate-limiting library in any `requirements*.txt`; no manual implementation found. |
| **SEC-007** | `python:3.14-slim` base image version plausibility | — | RESEARCH REQUIRED | Cannot be verified from static analysis; not flagged as a defect, flagged for a live registry check. |

**Second-pass self-challenge on SEC-002/KIN-001/BE-010**: this is the single most consequential finding in the report, independently arrived at by three separate audit passes (security slice, backend slice, and the backend's operational-subsystem sub-pass) with no contradiction between them. The only mitigating factor is deployment topology — under the non-Docker dev path with its loopback-only default, exposure is limited to the local machine; the finding's real-world severity is entirely contingent on whether any actual deployment uses the Docker path (which is unauthenticated-and-network-exposed by default) or sits behind a reverse proxy/VPN that this repository gives no evidence of. This is recorded as an open question (§38) rather than resolved, since it cannot be determined from the repository alone.

---

## 21. Reliability Audit

| ID | Finding | Severity | Confidence |
|---|---|---|---|
| **BE-003 / KIN-002** | `operational_store.py`'s SQLite writes (`BEGIN IMMEDIATE` transactions under a 5000ms busy-timeout) run synchronously, inline, on the event loop — the identical risk class the live `routes.py`/`timeline_store.py` diff just fixed, left unaddressed here, and *worse* (5s worst case vs. ~3s). **Independently found by two separate audit passes with no coordination between them** — unusually strong corroboration. | High | CONFIRMED |
| **BE-004** | `operational_runtime_loop` and `operational_database_watch_loop` lack the defensive per-iteration try/except that every other long-running loop in this codebase (`simulation_loop`) has — a single unhandled exception permanently and silently kills either loop for the remaining life of the process, with only one ERROR log line as evidence and no restart mechanism. | High | CONFIRMED |
| **GW-005** | No inbound-data liveness/staleness detection in the gateway — a silently-dead UDP vehicle link (no OS-level disconnect signal) is invisible to `/health` and any monitor. Explicit TODO already in source. | Medium | CONFIRMED |
| **GW-006 / GW-007** | No TCP connect timeout, no TCP write/drain timeout in the gateway's TCP transport — both explicit TODOs in source; the write-timeout gap is confirmed *not* to cross-block other vehicles (bounded per-vehicle queue). | Low-Medium / Low | CONFIRMED |
| **BE-007** | WS telemetry handlers only catch `WebSocketDisconnect`; other exceptions bypass this codebase's otherwise-consistent structured `log_event` pattern (cleanup still runs correctly via `finally`). | Low | CONFIRMED |
| **PX-004** | Backend-engine mission WebSocket has no auto-reconnect, by explicit design — a transient network blip is treated identically to genuine mission end. Gateway-engine's WS has the opposite behavior (exponential-backoff auto-reconnect). Documented asymmetry, not a bug. | Informational | CONFIRMED |

---

## 22. Performance Audit

- **BE-002**: `RegionServicePool.max_open` is a soft, pin-aware cap — a single cross-region mission can legitimately pin up to 6 regional runtimes concurrently (each carrying its own resident-graph and terrain mmap), which can multiply the per-worker memory footprint well beyond what `docker-compose.yml`'s `UAV_REGION_POOL_MAX_OPEN=1`-anchored `mem_limit: 5g` budget implicitly assumes. With 2 planning workers, a worst case of 2×6=12 concurrently-open regional runtimes is possible in one process. (Medium, CONFIRMED mechanism; HIGHLY LIKELY to matter given the shipped config values.)
- Frontend hot-loop discipline (module-scoped scratch objects, phase-staggering, incremental entity reconciliation in `AircraftLayer.jsx`) is confirmed well-executed and explicitly documented as a fix for a real prior OOM — a positive finding, not a gap.
- The `FleetTrailLayer.jsx` skip-tick optimization (live diff, §16) trades a full 500-aircraft scan 60×/sec down to ~0.5×/sec, at the cost of the bounded ~2s visual-staleness window already discussed (FE-003) — a reasonable, deliberate tradeoff.
- **DEP-004** (see §26) has a performance-adjacent angle: unpinned `numpy`/`numba`/`scipy` versions mean the physics/routing engine's actual runtime performance characteristics are not reproducible across environments — a fresh install could silently resolve a slower (or faster, or behaviorally different) numerical backend with no signal to the team.

---

## 23. Concurrency Audit

- **BE-005**: MAVLink `_mavlink_seq` is a single process-wide global, shared across *every concurrently connected mission's* telemetry stream (`mavlink_codec.py:57-58`). Not a data race (the encode call is fully synchronous with no `await`, so asyncio's cooperative scheduling prevents interleaving-corruption), but it means the `seq` field a client sees is not a reliable per-connection sequence — any downstream loss-detection logic relying on `seq` continuity would be meaningless in a multi-mission deployment. (Low-Medium, CONFIRMED.)
- **BE-006**: `flight_state_by_aircraft_id`'s 5000-entry cap evicts by **first-insertion order**, not recency — plain `dict`s preserve first-insertion order and re-assigning an existing key does *not* move it to the end. In a long-running process that ever tracks more than 5000 distinct aircraft ids, the evicted entry is the earliest-ever-seen one, which could be an aircraft that's been continuously flying since server start, while a truly-abandoned-but-more-recently-touched aircraft survives. Consequence: eviction resets that aircraft to "untracked," and per `flight_state.py`'s own backward-compatibility rule, an untracked aircraft has **no legality restriction at all** for most commands, while `TAKEOFF` specifically becomes newly rejected for it (since the tracked-state requirement can no longer see prior `Taxi` completion). This is a flight-legality-gating correctness gap, not merely a memory-hygiene issue. (High, CONFIRMED mechanism; real-world trigger frequency is UNKNOWN — see §38.)
- **Live-diff cross-thread hazard** (§16): `_reconcile_timeline_tasks` now executes on a worker thread genuinely concurrently with `simulation_loop`'s main-thread mutations of the same unlocked `state.py` structures — CPython-GIL-safe, but can raise `RuntimeError: deque mutated during iteration` under real load; zero test coverage for this specific new interaction.
- **KIN-003**: `mission_tasks.py`'s `cancel_background_futures` only actually stops PENDING futures (standard `concurrent.futures.Future.cancel()` semantics) — already-RUNNING work keeps executing regardless, while the tracking set is cleared unconditionally, so "cancelled" work isn't truly stopped, just untracked. The function name overpromises what it does. (Low-Medium, CONFIRMED.)
- **KIN-004**: `mavlink_codec.py`'s module-level `_mavlink` encoder object is safe today only because of an implicit, undocumented single-thread invariant (verified: the encode function is always called synchronously from the event loop thread). Would corrupt cross-aircraft fields if this invariant were ever violated. (Low today, CONFIRMED pattern.)

---

## 24. Testing / QA Audit

**126 test files exist across the repository** (frontend 71, backend kinematik 42, gateway 7, proxy 6) — **none of them are executed by CI** (§27). Test *quality* where sampled is genuinely strong: both the gateway and proxy suites build and parse real MAVLink v2 frames against real sockets, not mocks (both suites were executed directly during this audit: gateway 27/27 passing, proxy 91/91 passing); the backend's flight-state-transition tests cover meaningful edge cases including race conditions ("a newer command must not be clobbered by an older mission's revert").

**Functional coverage matrix** (critical workflow × real test coverage):

| Workflow | Frontend | Proxy | Backend | Gateway |
|---|---|---|---|---|
| Mission creation (`POST /plan`) | Partial (mocked HTTP) | N/A | Yes | N/A |
| Swarm/formation commands | Yes | N/A | Yes | N/A |
| MAVLink frame parsing | N/A | Yes (real round-trip) | Yes (relay-level, by design) | Yes (real pymavlink frames, real UDP) |
| Flight state transitions | N/A | N/A | Yes (203-line dedicated suite) | N/A |
| Telemetry ingestion/streaming | Partial (transport mocked) | Yes | Yes | Yes |
| **WebSocket reconnection/backoff** | **No — real gap** | N/A | N/A | Partial |
| Gateway multi-vehicle routing/reconnect-teardown | N/A | N/A | N/A | Yes |
| Operational sync (auth, mutation, snapshot) | Yes | N/A | Yes | N/A |

**TEST-001** (CONFIRMED gap): `TelemetrySocket.js` implements a real reconnect state machine with exponential backoff and jitter — but neither its own direct test file nor the hook test that wraps it (which fully mocks the transport) exercises the reconnect/backoff *algorithm itself* (jitter calculation, backoff doubling, cap, reset-on-success). This is a specific, real coverage gap, not a general "needs more tests" observation.

**Backend-side test gaps** (all CONFIRMED): `global_route.py` has exactly one test, happy-path only, against 6 distinct error-raising sites (KIN-007); `formation.py` has zero direct tests (only indirectly exercised via `physics.SwarmEngine`) (KIN-008); `mission_tasks.py`'s background-future machinery (cancellation, queue stats, prefetch submission) has zero direct tests (KIN-009); `mavlink_codec.py`'s actual encoder has zero direct unit tests, only indirect coverage (KIN-010).

---

## 25. CI/CD / DevOps Audit

**Verdict: the CI workflow is completely broken and has never executed any of this repository's test suites.**

`.github/workflows/node.js.yml` is the *only* CI configuration in the repository (confirmed — no other CI platform config exists anywhere). It runs `npm ci` / `npm run build --if-present` / `npm test` at the repository root, across Node 18.x/20.x/22.x. **No root `package.json` or `package-lock.json` exists** (confirmed directly — only `Code/frontend/package.json` and `Code/proxy/package.json` exist, each with its own lockfile). This is not a silent no-op: `actions/setup-node@v4`'s `cache: 'npm'` option requires a lockfile to hash for its cache key and errors out when none is found at the scanned root — the workflow **hard-fails at the setup step**, before `npm ci` even runs, on every push/PR to `main`, across all three configured Node version legs (3 guaranteed-failing jobs per run).

**Blast radius**: zero of the four real test suites (frontend 71 files, proxy 6, backend 42, gateway 7 — 126 total) are ever executed by automation. There is no Python setup step of any kind in the workflow, so the two Python services' 49 combined test files have never once been run by CI regardless of the Node-specific failure.

**What a working pipeline requires**: four independent jobs, each with its own `working-directory` and its own dependency-install step — `actions/setup-node` + `npm ci && npm test` for `Code/frontend` and `Code/proxy` separately (each pointed at its own lockfile via `cache-dependency-path`), and `actions/setup-python` + `pip install -r requirements-dev.txt && pytest` for `Code/backend/kinematik` and `Code/gateway` separately. None of this exists today in any form.

---

## 26. Dependency Audit

| ID | Finding | Severity | Confidence |
|---|---|---|---|
| **DEP-001** | `mavlink-mappings`'s exact pin (`1.0.21-20250824-0`) is correctly honored in both `Code/frontend/package.json` and `Code/proxy/package.json`, and both lockfiles resolve to the identical pinned tarball. The repository's hard invariant (this package must never float to `latest`) is satisfied at the direct-dependency level. | — | CONFIRMED (positive finding) |
| **DEP-002 / PX-001** | `node-mavlink`'s own transitive `mavlink-mappings` dependency is **not** pinned, and resolves to two *different* versions between the frontend (`1.0.17-20230329-2`, older, unvetted) and proxy (`1.0.21-20250824-1`, a different patch suffix than the pinned `-0`) lockfiles. Verified byte-identical in current content via direct diff (no live behavioral divergence today, since production decode paths deliberately import from the pinned top-level package, not through `node-mavlink`), but this is exactly the class of silent-drift risk the "never bump" rule exists to prevent, and it's currently unenforced for this transitive path. `node-mavlink` is used only in test fixtures today, limiting current blast radius to test-fixture drift. | Medium (latent) | CONFIRMED |
| **DEP-003** | `httpx2` in `Code/gateway/requirements-dev.txt` initially looks like a typo for `httpx` — verified via direct package inspection that it is a real, correct, currently-required dependency (the installed Starlette version's `TestClient` explicitly requires it and deprecates plain `httpx`). Recorded so this isn't independently re-flagged elsewhere as a supply-chain concern. | — | CONFIRMED (false-positive ruled out) |
| **DEP-004** | Every numerically/scientifically-sensitive Python dependency (`numpy`, `numba`, `scipy`, `pandas`, `rasterio`, `shapely`, `pyproj`) across both backend services is **completely unpinned**, with no lockfile/`pip freeze` snapshot of any kind. These drive the physics simulation's and routing engine's actual numerical output — an unconstrained install on a fresh machine can silently resolve a different major version with different numerical behavior (breaking reproducibility) or simply fail to build (the native GDAL/GEOS/PROJ bindings risk is already self-acknowledged in the Dockerfile's own comments). | Medium-High | CONFIRMED |
| **DEP-005** | No dependency-scanning/audit tooling (`pip-audit`, `safety`, `npm audit`) exists anywhere in the repository. | Low-Medium | CONFIRMED (absence) |

---

## 27. Configuration Audit

- **CFG-001**: `.env.example` defaults across all three services are consistently safe — real MAVLink commands stay disabled until explicitly opted into (`VITE_MAVLINK_COMMANDS_ENABLED`), gateway defaults to loopback-only targets, and the frontend's operational-API-token default (empty) is intentionally consistent with the backend's auth-open-when-unset default. This consistency is worth noting precisely because it means the frontend's safe-by-default posture is only as strong as the backend's insecure-by-default posture underneath it (see SEC-003).
- **CFG-002**: every environment variable `docker-compose.yml` sets was cross-checked against `Code/backend/config.py` — all nine are genuinely read by the application; no dead/orphaned Docker-Compose configuration was found.
- **CFG-003**: `config.py` is unusually well self-documented about its own risk posture — both the CORS wildcard/credentials combination (SEC-001) and the operational-token default (SEC-003) are explicitly labeled "RISK, PRESERVED AS-IS" in the developers' own comments. This matters for how these findings should be framed: they are **known, accepted-for-now risks that need an explicit decision to address**, not oversights nobody noticed.
- **CFG-004**: a documented, fragile-but-currently-working startup-order coupling exists where `load_dotenv()` must run before `uav_adapter.py` is imported, because that module reads several `UAV_*` env vars at module-import time rather than inside a function. Explicitly and thoroughly commented in-line, including a reference to a real prior incident this ordering caused — flagged only as fragility worth preserving awareness of during any future refactor, not a live bug.

---

## 28. Observability Audit

- Structured, consistent `log_event(...)`-style logging is used throughout most of the backend and gateway (`console_logging.py`, `gateway_logging.py`) — a genuine strength.
- **Gap**: the two background loops affected by BE-004 (`operational_runtime_loop`, `operational_database_watch_loop`) can die silently with only a single ERROR log line and no restart or alerting — an operator watching only `/health` (which doesn't report background-task liveness) would have no way to know either loop had stopped.
- **Gap**: WS telemetry handlers (BE-007) let non-disconnect exceptions bypass the codebase's otherwise-consistent structured-logging pattern, falling back to uvicorn's default ASGI exception logging instead — inconsistent with the rest of the system's diagnostic surface.
- The backend's built-in `/debug/missions` dashboard (raw packet viewer, per-mission physics/timing data) is a genuine observability strength for development — but is part of the unauthenticated surface (§20) and would need gating before being exposed anywhere beyond a trusted local network.

---

## 29. Documentation Audit

A sample of structural (not prose-level) claims across 14 documents was checked against current source:

| Document | Claim | Verdict |
|---|---|---|
| `how_to_run.md` | Engine-mode descriptions, endpoint table, port table | **Accurate** — every checked claim confirmed against current code |
| `docs/MISSION_COMMAND_CONTRACT.md` | "All ten commands implemented," dated 2026-08-03/last-touched 2026-08-06 | **STALE** — the `LANDING` command type was added 2026-08-08, two days after this doc's last edit, and is absent from its command table; current `models.py` defines eleven command types, not ten |
| `Code/gateway/README.md` | Byte-relay design, default ports/connection strings, multi-vehicle unparsed fan-out | **Accurate** |
| `Code/backend/CONFIG_REFERENCE.md` | `OPERATIONAL_API_TOKEN` unset ⇒ every `/operational/*` endpoint auth-open | **Accurate** (and directly corroborates SEC-003) |
| `Code/frontend/README.md` | Backend-mode env vars, gateway-mode described as a real MAVLink WebSocket engine | **Accurate** |
| `Code/frontend/src/config/CONFIG_REFERENCE.md` | Gateway telemetry engine labeled `"mock"` | **CONTRADICTORY / stale terminology** — directly conflicts with `how_to_run.md` and `Code/frontend/README.md`, both of which correctly describe the same code path as a real MAVLink connection (see CONTRACT-005) |
| `Design/design.md` | Self-scoped as a generic, non-project-specific reference | **Accurate by design** — makes no checkable project-specific claims |

The other 12 pre-existing `docs/*.md` files were not deep-verified in this pass (they heavily overlap the frontend/backend/mapping-performance territory already covered independently above, and re-verifying documents this audit deliberately chose not to treat as evidence would be circular).

---

## 30. Dead Code / Technical Debt

- **BE-008**: `warm_region()` in `uav_adapter.py` is dead code — zero call sites anywhere, with an explicit comment elsewhere in the codebase (`mission_tasks.py`) documenting that a call to it was tried and reverted (measured ~4GB/worker cost, no measurable speed benefit). The explanation for its dead status lives in a *different file* than the dead code itself.
- **BE-009**: `Code/backend/compression/` — an intentionally-empty directory (see §17).
- **PX-002**: `Code/proxy/backendAdapter/TelemetryPublisher.js` is complete, exported, tested-adjacent infrastructure with zero live callers anywhere in the frontend or proxy — the file's own header comment admits it isn't wired into any call chain today.
- **KIN-005**: `formation.py`'s `formation_bounding_radius` has zero callers and, unlike its sibling function, has no empty-input guard (would raise on N=0) — currently unreachable since upstream validation already rejects N<1.
- **FE-008**: the frontend was found to have essentially zero dead code or TODO/FIXME markers anywhere — a positive counter-finding worth highlighting precisely because dead code is common enough elsewhere in the repo that its absence here is a real, verified signal of hygiene discipline in that specific area.

---

## 31. Git History Findings

- **Branch divergence**: `main`/`origin/main` are both stuck at a commit from 2026-07-27, **25 commits behind** the merge-base with the current branch `proto-1.0.0`, which itself has **100 commits not in `main`**. `main`'s unique commits are almost entirely early-project setup/docs that appear superseded by `proto-1.0.0`'s independent architectural rebuild. Combined with 20+ branches (`week01`–`week06`, `proto-1.0.0/1.1.0/1.1.1/1.1.2`, `dev`, `prod`, multiple UI/UX variants) and no visible merge-back mechanism, this strongly suggests `main` is not the branch any real deployment actually tracks — worth explicit confirmation, since "which branch is production" materially affects how seriously to weigh several findings above (e.g., whether the live-diff files in this audit's scope are even destined for `main`).
- **Commit-message hygiene is poor but not predictive of code quality**: commits titled "-- temp --," "-- Nice --," or single words routinely contain substantial, real feature delivery (one "-- temp --" commit shipped the entire LANDING command type, including a 246-line test file). Treat commit messages here as unreliable signal — always check the diff, never the title.
- **Revert/reapply churn**: an MGRS grid-coordinate feature (`engine/mgrs.js`, `GraticuleLayer.jsx` expansion) was added, reverted, reapplied, and reverted again within a single 9-minute window and does not exist in the current tree — evidence of in-session experimentation, not a lost or orphaned feature needing recovery.
- **Highest-churn files** (by commit-touch count, counting pre- and post-reorg paths as the same logical file): `MapWindow.jsx` (56 touches, far above everything else), `SidePanel.jsx` (49), `index.css` (44), `useBackendTelemetryEngine.js` and `kinematik/routes.py` (21 each). This independently corroborates FE-001/FE-006's god-component findings via a completely different evidence source (churn frequency, not static line-count) — the files flagged as architecturally overloaded by static analysis are also the files that have been touched most often in the project's history, which is the expected signature of a real, load-bearing maintainability problem rather than a one-off large file.

---

## 32–37. Known Bugs, Architectural Problems, and Category Summaries

These are consolidated in full, with severity/confidence/evidence, in the **Master Findings Register (§39)** rather than repeated narratively here.

---

## 38. Open Research Questions

| ID | Question | Why it matters | Status |
|---|---|---|---|
| Q-001 | Does any real deployment of this system run the Docker Compose path (network-exposed, unauthenticated) versus the loopback-safe dev path, and does anything sit in front of it (reverse proxy, VPN, firewall)? | Directly determines the real-world severity of SEC-001/002/003/005/KIN-001 — the single most consequential open question in this report | UNKNOWN — cannot be determined from the repository alone |
| Q-002 | Does the 336-message MAVLink CRC table (verified byte-identical to the pinned `mavlink-mappings` package) actually cover the full dialect of whatever real autopilot firmware this system is meant to fly against, including vendor extensions? | Determines whether GW-004's "unknown msgid → dropped as corruption" behavior would silently lose real telemetry fields in production | REQUIRES hardware/SITL validation, not statically determinable |
| Q-003 | How often, in real operational use, does a single process instance ever track more than 5000 distinct aircraft ids across its lifetime? | Determines the real-world trigger frequency of BE-006's flight-state eviction bug | UNKNOWN — depends on frontend aircraft-id reuse/churn patterns and how long instances stay up between restarts |
| Q-004 | Do the vendored `uav/` routing engine's ~13 unread leaf modules harbor issues comparable to the ones found in the modules that were read end-to-end? | Coverage gap acknowledged in §3 | UNKNOWN — not read in this pass |
| Q-005 | Does `python:3.14-slim` resolve as a real, currently-published Docker Hub tag? | SEC-007 | RESEARCH REQUIRED |
| Q-006 | Do Starlette/uvicorn's underlying HTTP/WebSocket libraries impose their own default max-body/max-message-size ceiling independent of this application's explicit checks? | Would downgrade SEC-012/SEC-013's severity if a sane library default already exists | REQUIRES VALIDATION against the actual installed library versions, not confirmed from static reading |
| Q-007 | Does the ~95GiB of git-ignored regional routing data actually match the manifest structure `how_to_run.md` and the routing-engine code assume? | Cannot be verified — data not present in this checkout | UNKNOWN |

---

## 39. Master Findings Register

Findings are ranked by severity, then by how many independent audit passes corroborated them (cross-validation is itself a confidence signal).

| ID | Category | Severity | Confidence | Component | Finding | Recommendation |
|---|---|---|---|---|---|---|
| SEC-002 / BE-010 / KIN-001 | Security | **Critical** | CONFIRMED (3× independently) | Backend | Zero auth on `routes.py`'s entire surface, including an unauthenticated fault-injection write endpoint | Add the same bearer-token auth pattern already used in `operational_routes.py` to `routes.py`, prioritizing `/debug/inject` |
| SEC-001 | Security | High | CONFIRMED | Backend | Wildcard CORS + credentials=True | Explicit allowlist + disable credentials unless truly needed |
| SEC-005 | Security | High (Docker path) | CONFIRMED | Infra | Docker Compose exposes unauthenticated backend to all host interfaces | Bind to `127.0.0.1` or front with an authenticated reverse proxy |
| SEC-003 | Security | High | CONFIRMED | Backend | `/operational/*` auth-open by default | Generate a mandatory token at deploy time; fail closed |
| BE-003 / KIN-002 | Reliability | High | CONFIRMED (2× independently) | Backend | `operational_store.py` blocks the event loop synchronously, same class as the just-fixed `timeline_store` bug, worse worst-case | Apply the identical `asyncio.to_thread` treatment |
| BE-006 | Concurrency/Safety | High | CONFIRMED (mechanism) | Backend | `flight_state_by_aircraft_id` FIFO-not-LRU eviction can silently untrack an actively-flying aircraft | Use `OrderedDict.move_to_end()` |
| BE-004 | Reliability | High | CONFIRMED | Backend | Two background loops die permanently and silently on first unhandled exception | Wrap each iteration in try/except; add restart supervision |
| SEC-004 / GW-001/002 | Security | High (conditional) | CONFIRMED | Gateway | No auth, no Origin validation on real-hardware WS relay | Add Origin allowlist check before `accept()` |
| CI-001–004 | DevOps | High | CONFIRMED | Root | CI is completely broken; has never run any of 126 tests | Four independent per-service jobs with correct working directories |
| DEP-004 | Dependencies | Medium-High | CONFIRMED | Backend/Gateway | Numerically-sensitive Python deps fully unpinned, no lockfile | Commit a `pip freeze` snapshot per service |
| BE-002 | Performance | Medium | CONFIRMED (mechanism) | Backend | Region-pool soft cap can be exceeded ~6× by one cross-region mission | Bound `GLOBAL_ROUTING_MAX_HOPS` to fit `max_open`, or re-derive memory budgets |
| BE-001 | Correctness | Medium | CONFIRMED | Backend | `JOIN_SWARM` bypasses the fleet-size cap | Enforce `max_fleet_size` in `absorb_aircraft` |
| FE-001 | Maintainability | Medium | CONFIRMED | Frontend | `MapWindow.jsx` god component (2,880 lines), independently corroborated by highest-churn-file git analysis | Extract command-dispatch handlers into a dedicated hook |
| FE-002 | Correctness | Medium | CONFIRMED | Frontend | Uncancelled `setTimeout` in staggered batch dispatch | Track and clear timer ids |
| FE-007 | Testing | Medium | CONFIRMED | Frontend | No tests for `MapWindow.jsx` or almost any Cesium render layer | Prioritize `AircraftLayer.jsx`/`FleetTrailLayer.jsx` reconciliation tests |
| TEST-001 | Testing | Medium | CONFIRMED | Frontend | WS reconnect/backoff algorithm has no direct test | Add a dedicated timing/backoff test against the real transport |
| DEP-002 / PX-001 | Dependencies | Medium (latent) | CONFIRMED | Frontend/Proxy | `node-mavlink`'s transitive `mavlink-mappings` unpinned and divergent between the two Node manifests | Add `overrides`/`resolutions`, or a CI diff check |
| GW-004 | Protocol | Medium | CONFIRMED (behavior) / UNKNOWN (dialect coverage) | Gateway | Unknown MAVLink msgids treated as corruption and dropped | Validate table coverage against real hardware; upgrade log tier |
| GW-005 | Reliability | Medium | CONFIRMED | Gateway | No vehicle-link staleness detection | Add a `last_rx_at` age check to `/health` |
| Live-diff hazard | Concurrency | Medium | CONFIRMED (mechanism) | Backend | New cross-thread access to unlocked `state.py` structures from `_reconcile_timeline_tasks` | Lock the shared structures or move the read behind the existing `threading.RLock` |
| KIN-007/008/009/010 | Testing | Low-Medium | CONFIRMED | Backend | Several modules (`global_route.py` error paths, `formation.py`, `mission_tasks.py` background machinery, `mavlink_codec.py` encoder) have little-to-no direct test coverage | Add targeted unit tests per module |
| DEP-005 | Dependencies | Low-Medium | CONFIRMED | Root | No dependency-scanning tooling anywhere | Add `pip-audit`/`npm audit` once CI is fixed |
| SEC-012/013/014 | Security | Low-Medium | CONFIRMED (absence) | Backend/Gateway | No body/message size enforcement beyond `Content-Length`; no rate limiting | Add explicit caps once auth is in place (lower priority than SEC-002) |
| SEC-006 | Security | Medium | CONFIRMED | Infra | Backend container runs as root | Add non-root `USER` in Dockerfile |
| BE-005 / KIN-004 | Concurrency | Low-Medium | CONFIRMED | Backend | Shared global MAVLink `seq` counter across concurrent missions | Key `_mavlink_seq` per mission if `seq`-based loss detection is ever needed |
| FE-004 | Memory | Low | CONFIRMED | Frontend | `useTelemetrySocket.js` blackbox maps not incrementally evicted | Mirror the sibling engine's per-id delete, or document as protocol-bounded |
| KIN-003 | Correctness (naming) | Low-Medium | CONFIRMED | Backend | `cancel_background_futures` doesn't actually stop running work | Rename or implement real cancellation semantics |
| GW-006/007 | Reliability | Low-Medium/Low | CONFIRMED | Gateway | No TCP connect/write timeout | Wrap in `asyncio.wait_for` |
| BE-007 | Observability | Low | CONFIRMED | Backend | WS handlers only catch `WebSocketDisconnect` | Broaden except clause to match codebase logging convention |
| CONTRACT-002 | Documentation | Low | CONFIRMED | Proxy | Stale in-code comment claims a still-existing file was deleted | Correct the comment |
| CONTRACT-005 | Documentation | Low | CONFIRMED | Frontend | Config docs call the real MAVLink engine "mock" | Rename `TELEMETRY_CONFIG.mock.*` and update docs |
| BE-008 / PX-002 / KIN-005 | Dead code | Low/Informational | CONFIRMED | Backend/Proxy | `warm_region()`, `TelemetryPublisher.js`, `formation_bounding_radius` unreferenced | Remove or wire in |
| docs/MISSION_COMMAND_CONTRACT.md | Documentation | Low | CONFIRMED | Docs | Stale "ten commands" claim, missing `LANDING` | Update doc |
| FE-005 | Memory | Informational | CONFIRMED | Frontend | Uncapped panel-scoped elevation cache | Optional small FIFO cap for defense-in-depth |
| BE-009 | Documentation | Informational | CONFIRMED | Backend | Empty `compression/` directory is intentional | No action; preserved as-is |
| SEC-008/009/010/011 | Security | — | CONFIRMED (negative findings) | Repo-wide | No secrets, no injection vectors, no path traversal found | No action — genuinely clean |
| FE-008 | Code hygiene | — | CONFIRMED (positive finding) | Frontend | No dead code/TODOs found anywhere | No action |

---

## 40. Root-Cause Analysis

**Root cause cluster 1 — Authentication is opt-in per-subsystem, with no shared middleware layer.** `operational_routes.py` correctly implements auth; `routes.py` (30+ endpoints, including the fault-injection path) and the gateway's WebSocket entirely lack it. This is not ten independent oversights — it's one architectural gap (no repo-wide auth-enforcement convention or shared dependency) manifesting once per subsystem that happened not to opt in. **Preventive solution**: a single shared FastAPI dependency/middleware applied at the app level, with individual routes opting *out* only when explicitly justified, inverting today's opt-in-only pattern.

**Root cause cluster 2 — No convention or lint rule preventing synchronous blocking I/O inside `async def` bodies.** The `timeline_store.py` freeze bug (now fixed) and the `operational_store.py` freeze bug (not yet fixed, BE-003/KIN-002) are the same underlying mistake made in two different files by what appears to have been two different points in the project's history. **Preventive solution**: a project-wide rule (enforced by code review checklist or a custom lint check for known-blocking call patterns like `sqlite3`/`os.replace`/`time.sleep` inside `async def`) rather than fixing each instance reactively as it's individually discovered.

**Root cause cluster 3 — The "unbounded accumulator" bug class is real but has already been the subject of extensive, largely successful remediation.** The live in-flight diff (4 files) and this audit's exhaustive sweep (frontend: ~30 caches checked, only 2 minor gaps found; backend `state.py`: 17 structures, only 1 genuinely unbounded) show a codebase that has systematically applied FIFO-eviction-by-Map-insertion-order almost everywhere. BE-006 is a *different* bug — not absence of eviction, but an eviction mechanism that silently does the wrong thing (evicts by first-insertion order, not recency) — worth keeping conceptually separate from the broader accumulator-bounding effort so it doesn't get miscategorized as "another instance of the same fixed thing" and deprioritized.

---

## 41. Failure-Mode Analysis

| Failure | Trigger | System behavior | Current protection | Gap |
|---|---|---|---|---|
| Backend process restart mid-mission | Crash, deploy, manual restart | All in-memory mission/swarm state lost; mission WS closes with code 1008 for reconnect attempts | None — documented as "no persistence across restart" | Operators need out-of-band awareness; no automatic mission recovery exists |
| OneDrive file-lock contention on `operational_state.db` | Concurrent write during a sync window | Event loop blocks up to 5s, freezing every connected client | None (BE-003/KIN-002) | Same fix already proven correct for `timeline_store.py` not yet applied here |
| Unauthenticated network access to backend (Docker path) | Any reachable client | Full mission control, fault injection, debug data — no credential required | Loopback bind on non-Docker dev path only | No auth exists on the code path itself |
| Cross-region mission with a long routing chain | Start/goal in distant regions | Up to 6 regional runtimes pinned per worker simultaneously | `max_open` config exists but is soft/pin-aware | Real memory use can exceed the documented per-instance budget |
| Long-running process, 5000+ distinct aircraft ids ever tracked | Extended uptime with high aircraft-id churn | Wrong (oldest-ever, not oldest-idle) aircraft evicted from flight-state tracking | 5000-entry cap exists | Eviction targets the wrong entry (BE-006) |
| One background sync loop hits an unhandled exception | Any transient bad-state input | Loop dies permanently, only one log line, no restart | None (BE-004) | No supervision/restart for `operational_runtime_loop`/`operational_database_watch_loop` |
| CI run on any push/PR | Every push/PR to `main` | Guaranteed failure at the `setup-node` step, before any real test runs | None — this *is* the failure | No working CI exists at all |

---

## 42. Production Readiness Assessment

| Dimension | Assessment |
|---|---|
| Functional correctness | Strong core (flight-state machine, physics sim, MAVLink parsing all independently verified correct); several real but scoped correctness gaps (BE-001, BE-006, FE-002) |
| Security | **Not ready** — unauthenticated write access to live simulation state (KIN-001), wildcard CORS+credentials, network-exposed-by-default Docker path |
| Reliability | Mixed — strong orphan-cleanup and per-tick error isolation in the main simulation loop; two background loops with no failure recovery (BE-004); one unaddressed event-loop-freeze risk (BE-003/KIN-002) |
| Performance | Generally strong, deliberate engineering (frontend hot-loop discipline, backend caching); one soft-cap-exceeded resource-budget risk (BE-002) |
| Scalability | Two-instance-per-fleet model is a considered, documented design; unpinned scientific dependencies threaten reproducibility across environments |
| Observability | Good structured logging where present; silent-failure gaps in two background loops |
| Deployment | Docker path exists and is documented, but ships an unauthenticated backend to the network by default |
| Testing | 126 real test files of generally strong quality, but **zero of them are run by CI** |
| Documentation | Mostly accurate on structural claims; a few stale/contradictory items identified and correctable |
| Maintainability | Two confirmed god-components (`MapWindow.jsx`, `useBackendTelemetryEngine.js`), independently corroborated by git-churn analysis; otherwise well-factored |

**Overall Production Readiness: NOT READY.** The blocking issues are specific, identified, and addressable — this is not a verdict on the codebase's underlying quality (which is above average in several respects), but a direct consequence of an unauthenticated fault-injection endpoint and completely non-functional CI both being present simultaneously in the current state.

---

## 43. Architectural Maturity Assessment

| Dimension | Rating | Main gap |
|---|---|---|
| Architecture | Good | Two independently-implemented telemetry pipelines (deliberate, but a long-term consolidation opportunity) |
| Code Quality | Good | Two god-components; otherwise disciplined |
| Testing | Good (suites) / Poor (enforcement) | Strong test quality, zero CI execution |
| Security | Poor | Unauthenticated write-capable API surface |
| Reliability | Fair | Two unsupervised background loops; one known-but-unfixed event-loop-freeze class |
| Performance | Good | One soft-cap resource-budget gap |
| Observability | Good | Silent background-loop death is the main blind spot |
| Deployment | Fair | Docker path's default network exposure undermines an otherwise-solid setup |
| Documentation | Good | A handful of stale/contradictory items, now identified |
| Maintainability | Fair | God-components independently corroborated by both static size and git churn |

---

## 44. Immediate Remediation Plan (P0)

1. **Add authentication to `routes.py`**, prioritizing `/debug/inject/{mission_id}` and every other `/debug/*` route, using the same bearer-token pattern already implemented and proven in `operational_routes.py`.
2. **Fix the CORS configuration** — replace the wildcard origin with an explicit allowlist, and disable `allow_credentials` unless genuinely required.
3. **Bind Docker Compose's published ports to loopback** (`127.0.0.1:8000:8000`) or place an authenticated reverse proxy in front, closing SEC-005.
4. **Add Origin validation to the gateway's WebSocket endpoint** before `accept()`.

## 45. Long-Term Remediation Roadmap

**P1 — Stabilization:**
- Fix the CI workflow (four independent, correctly-scoped jobs).
- Apply `asyncio.to_thread` to `operational_store.py`'s SQLite calls, mirroring the proven `timeline_store.py` fix.
- Fix `flight_state_by_aircraft_id`'s eviction mechanism (`OrderedDict.move_to_end()`).
- Add per-iteration defensive error handling to `operational_runtime_loop`/`operational_database_watch_loop`.
- Pin numerically-sensitive Python dependencies via a committed `pip freeze` snapshot for both backend services.

**P2 — Architectural improvement:**
- Extract `MapWindow.jsx`'s command-dispatch tail into a dedicated hook.
- Add the missing WebSocket-reconnect timing test.
- Add tests for `AircraftLayer.jsx`/`FleetTrailLayer.jsx` entity reconciliation.
- Add direct tests for `global_route.py`'s error paths, `formation.py`, and `mavlink_codec.py`'s encoder.
- Enforce the fleet-size cap on `JOIN_SWARM`.

**P3 — Optimization:**
- Re-derive Docker Compose memory budgets against the real worst-case region-pool pin count, or bound `GLOBAL_ROUTING_MAX_HOPS` to fit `max_open`.
- Add gateway TCP connect/write timeouts and vehicle-link staleness detection.

**P4 — Long-term evolution:**
- Evaluate whether the two independently-implemented telemetry reconcilers/MAVLink decoders should be unified, if engine parity ever becomes a hard requirement.
- Resolve the `main`-vs-`proto-1.0.0` branch divergence with an explicit decision about which branch is authoritative going forward.
- Correct the stale "mock" terminology in `Code/frontend/src/config/CONFIG_REFERENCE.md` and its associated config-key namespace.

---

## 46. Future Work Backlog

**Required:** items in §44–45.
**Strongly recommended:** dependency-scanning tooling (`pip-audit`/`npm audit`) once CI exists to run it; rate limiting and explicit WebSocket message-size caps once auth is in place.
**Optional improvements:** small FIFO cap on `PointCoordinateList.jsx`'s elevation cache; remove or wire in the three identified dead-code items.
**Research projects:** validate the MAVLink CRC table's real-hardware dialect coverage against actual target firmware; determine actual production network topology to resolve Q-001.
**Architectural evolution:** telemetry-pipeline unification (P4, above).

---

## 47. Recommended Target Architecture

The current architecture's core shape — separated frontend/backend/gateway processes, a bundled-not-networked proxy bridge, two deliberately independent telemetry engines — is sound and does not need structural replacement. The recommended target state is the *current* architecture with its identified gaps closed: a uniform, app-level-enforced auth layer instead of today's per-subsystem opt-in; all blocking I/O uniformly offloaded from the event loop; a working CI pipeline actually exercising the already-strong test suites; and, longer-term, a single reconciled telemetry representation if the two engines' consumers ever need to be written against one shared contract instead of two.

---

## 48. Final Risk Assessment

The highest-consequence risk in this system today is the combination of **SEC-002/KIN-001** (unauthenticated fault-injection into live missions) with **SEC-005** (the Docker deployment path exposing that surface to the network by default). Individually, each is serious; together, they describe a concrete scenario — any deployment using `docker compose up` without additional network controls is running a live UAV mission-planning system that any reachable client can both command and actively sabotage, with zero credential. This is the single finding this report recommends treating as blocking for any deployment beyond an isolated development machine.

The second-highest risk is systemic rather than singular: **CI has never run**, meaning every other finding in this report — including ones already fixed correctly, like the `timeline_store.py` live diff — has been verified by nothing but manual review and ad hoc local testing. Fixing CI doesn't close any individual finding, but it's the mechanism that prevents every future finding like these from silently regressing.

---

## 49. Evidence Index

Full evidence for every finding is embedded inline throughout §13–39 with `path:line` citations. Additional detailed evidence (extended code excerpts, full accumulator-sweep tables with every location checked, complete protocol-correctness cross-reference tables, and full workflow hop-by-hop traces) is preserved in the underlying audit-slice working documents:

- Frontend slice — full inventory, unbounded-accumulator sweep (30 locations), live-diff line-by-line review
- Backend slice — full `state.py` inventory (17 structures), region-pool/mission-lifecycle trace, live-diff cross-thread analysis
- Backend operational-subsystem sub-slice — `operational_*.py`/`mission_tasks.py`/`formation.py`/`global_route.py`/`mavlink_codec.py`/`alarms/`/`debug_dashboard.py` full read, module-level accumulator inventory
- Gateway+proxy slice — full MAVLink v2 framing cross-reference table, byte-for-byte CRC table diff methodology, both test suites' execution output
- Security/deps/CI/testing slice — full security-finding evidence, dependency-manifest cross-reference, CI failure-mechanism trace, functional coverage matrix
- Cross-component slice — 3 full end-to-end workflow traces with hop-by-hop file:line citations, contract-consistency evidence, git-history commit-level evidence, documentation-claim-by-claim verification table

---

## 50. Final System Verdict

**If your team inherited this repository tomorrow:**

1. **What is healthy:** the flight-state machine, the 50Hz physics simulation, the MAVLink frame parsing (verified byte-for-byte correct against the pinned dialect), the frontend's memory-bounding discipline (systematically applied, not accidental), and the overall four-component architecture itself. This is a competently-engineered system at its core.
2. **What is dangerous:** `POST /debug/inject/{mission_id}` and the rest of `routes.py`'s unauthenticated surface, especially if anyone ever runs the Docker Compose deployment path without additional network controls.
3. **What is fragile:** the two unsupervised background loops (`operational_runtime_loop`, `operational_database_watch_loop`) that die permanently and silently on their first unhandled exception; the `flight_state_by_aircraft_id` eviction mechanism in very-long-running processes.
4. **What is misunderstood** (by prior documentation, now corrected here): the proxy is not a network service; the gateway telemetry engine is not "mock" — it's real MAVLink over a real WebSocket.
5. **What is missing:** working CI (none exists, ever); authentication on the primary mission-planning API; a WebSocket-reconnect timing test; pinned scientific-computing dependencies.
6. **What is technically debt-heavy:** `MapWindow.jsx` and `useBackendTelemetryEngine.js` (both independently confirmed oversized by two different evidence sources — static analysis and git churn); the two never-unified telemetry reconcilers/decoders.
7. **What cannot currently be trusted:** any claim about test coverage translating into regression protection — the tests are real and often good, but nothing runs them automatically.
8. **What must be fixed first:** the unauthenticated debug/fault-injection surface, before anything else, followed immediately by CI (so every subsequent fix is actually verified going forward rather than trusted on faith).
9. **What requires research:** real-hardware MAVLink dialect coverage against the verified-but-unvalidated-against-real-firmware CRC table; the actual production network topology, which this repository gives no evidence about one way or the other.
10. **What architectural direction the system should take:** stay the current course structurally, but invert the authentication model from opt-in-per-subsystem to enforced-by-default-with-explicit-opt-out, and treat "no synchronous blocking I/O in `async def` bodies" as a project-wide rule rather than a per-incident fix — both of today's most serious findings are, at root, the *same kind* of gap (a good pattern applied inconsistently) rather than evidence of a flawed design.
