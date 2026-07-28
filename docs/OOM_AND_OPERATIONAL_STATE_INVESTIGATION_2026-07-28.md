# OOM and Shared Operational State Investigation

Date: 2026-07-28  
Repository: `C:\Users\PC_9667\Desktop\suru_cc`  
Investigated branch and revision: `proto-1.0.0` at `d7a7c61b`  
Status: Sections 1–16 preserve the pre-remediation investigation and plan. Sections 17–25 record the implemented remediation and final verification.

## 1. Executive summary

The investigation found two independent critical defect families.

First, the current process and cache configuration can exhaust a 16 GB workstation even when no backend port is listening:

- Four Python `multiprocessing.spawn` planning workers survived the death of their two parent processes. Their parent PIDs no longer existed, but the children together retained approximately 8.19 GB of private committed memory. This is a runtime-confirmed process-lifecycle leak.
- The frontend globe cache is configured for 24,000 Cesium tiles. Its adjacent source comment estimates 300–400 KB per decoded tile, which makes the configured capacity approximately 7.0–9.4 GB rather than the 240–320 MB claimed by the comment.
- The calibrated-terrain cache is configured for 96,000 entries. Its own measured estimate of 20–50 KB per entry gives a possible 1.9–4.8 GB JavaScript-heap footprint.
- Imagery prewarming allows 3,200 simultaneous `Image` objects, 6,400 requested tiles, and 96,000 remembered URLs. The `Image` concurrency limit can create a large native/decoded-image and GPU-memory spike.
- The backend resident route provider retains up to 288 derived tiles per planning worker and documents an approximate 3 GB capacity per worker. Two workers therefore have a roughly 6 GB resident-derived-cache envelope before other route, terrain, graph, NumPy, Numba, Rasterio, and interpreter allocations.
- Mission timeline retention is count-bounded but can retain up to 100 records and 180,000 aircraft samples per record, then repeatedly structured-clone the records into IndexedDB. This is bounded but has a very high worst-case heap and serialization cost.

Second, the application has no authoritative shared operational-state service:

- Every mounted `MapWindow` creates its own fleet and drawing stores.
- Fleet and drawing records load from and write to browser-profile `localStorage`.
- There is no `storage` listener, `BroadcastChannel`, `SharedWorker`, service worker, or backend synchronization layer for these records.
- IDs are generated with a tab-local counter. Concurrent clients can generate the same IDs.
- The MAVLink gateway broadcasts only future raw frames. It does not retain or publish a current state snapshot or replay window.
- Kinematik missions, simulation clock, and mission status are in process-local dictionaries. Docker-compose backend instances are independent.
- Local operational mission/action state is reconstructed separately in each tab from whatever telemetry that tab happened to receive.

Consequently, Chrome, Edge, separate profiles, and refreshed tabs can display different fleets even when all code is functioning as currently designed. `localStorage` is not a database or a cross-browser authority, and WebSocket delivery without snapshot/revision/replay semantics cannot guarantee convergence.

The remediation must preserve local-only UI state (camera, hover, panel visibility, uncommitted forms, and selection unless collaboration is explicitly desired), while moving shared fleet, drawing/route/target, mission, action, command, and bounded trail metadata to a durable backend authority.

## 2. Investigation boundaries and evidence

### Source-inspection evidence

The following areas were traced:

- React component ownership and store construction.
- Fleet, drawing, mission, command, trail, history, and telemetry stores.
- Cesium viewer, terrain, imagery, primitive, entity, and provider lifecycles.
- Frontend WebSocket buffering and reconnect paths.
- IndexedDB and `localStorage` persistence.
- Kinematik FastAPI startup/shutdown, process/thread pools, simulation lifecycle, mission state, packet capture, command history, and timeline storage.
- UAV planner graph, tile, terrain, route, zone-edge, region-service, and resident derived-tile caches.
- Gateway browser fan-out, UDP input, per-vehicle output queues, tasks, and transport cleanup.
- Vite build configuration and Cesium static-asset copying.
- Docker/process topology and local development launch behavior.

No session storage, `BroadcastChannel`, `SharedWorker`, or registered service worker was found in the active `Code` application.

### Runtime evidence captured before remediation

- Four `python.exe` children had command lines containing
  `multiprocessing.spawn ... spawn_main(parent_pid=..., pipe_handle=...)`.
- Their recorded PID/parent/private-commit values were:

  | PID | Parent PID | Parent present | Private committed memory |
  |---:|---:|:---:|---:|
  | 6592 | 23912 | No | 1,636,139,008 bytes |
  | 8464 | 23912 | No | 3,283,038,208 bytes |
  | 18704 | 22916 | No | 1,636,220,928 bytes |
  | 27560 | 22916 | No | 1,636,855,808 bytes |

- Combined private committed memory was approximately 8.19 GB.
- Resident working sets had been trimmed to only a few MB each; this does not release their private virtual commitment and does not make the processes healthy.
- No listener was found on ports 8000, 8010, 8765, 5173, or 3000 at the time of inspection.
- The machine had approximately 16.8 GB installed memory. The leaked commitment is therefore operationally material.

This proves the worker-lifecycle failure. Browser heap and GPU before/after measurements remain a Phase 7 runtime requirement; deliberately filling the known multi-gigabyte cache capacities before applying safety bounds would add avoidable OOM risk.

### Repository-state safeguards

- Existing stashes were inspected only with read-only Git commands.
- The stashes were not applied, dropped, recreated, or modified.
- Existing deleted tracked pytest-runtime artifacts are treated as user-owned pre-existing worktree state and are outside this remediation.

## 3. Architecture overview

```mermaid
flowchart LR
  subgraph Browser["Each browser tab/window"]
    MW["MapWindow"]
    FS["Fleet store\nlocalStorage projection"]
    DS["Drawing store\noptional localStorage projection"]
    OE["Operational telemetry state"]
    MH["Mission timeline\nIndexedDB"]
    CV["Cesium viewer\nCPU + GPU resources"]
    TS["Telemetry WebSocket"]
    MW --> FS
    MW --> DS
    MW --> OE
    MW --> MH
    MW --> CV
    TS --> OE
  end

  subgraph Gateway["MAVLink gateway :8765"]
    BH["BrowserHub\nbounded live queues"]
    VR["Vehicle registry"]
    VT["UDP/serial transports"]
    VT --> VR --> BH
  end

  subgraph Kinematik["Kinematik FastAPI :8000/:8010"]
    API["REST + mission WebSockets"]
    PS["ProcessPoolExecutor\n2 spawn workers"]
    SS["50 Hz simulation loop"]
    IMS["Process-local mission dictionaries"]
    TL["JSON timeline store"]
    API --> PS
    API --> IMS
    SS --> IMS
  end

  subgraph Worker["Each planning worker"]
    UA["UAV adapter"]
    RC["Route cache"]
    RP["Resident derived-tile cache"]
    TC["Terrain/graph/tile caches"]
    UA --> RC
    UA --> RP
    UA --> TC
  end

  TS <--> BH
  MW <--> API
  PS --> Worker
```

Current architectural inconsistency: the diagram contains several independent “authorities” (browser `localStorage`, per-tab telemetry projections, each Kinematik process, and each gateway connection), but no single durable operational authority.

## 4. Memory ownership and data-flow map

| Dataset/resource | Origin | Current owner and copies | Update/copy behavior | Retention and release | Classification |
|---|---|---|---|---|---|
| Fleet entities and safety rules | Operator CRUD/import | One `createFleetStore()` per `MapWindow`; one `localStorage` snapshot per browser profile | CRUD replaces arrays/objects; every notification serializes the full entities, audit history, and rules | Store lives for component lifetime; persisted snapshot survives refresh; subscription cleanup exists | Synchronization defect; bounded but expensive persistence |
| Fleet audit history | Fleet store | Per-tab array plus full copies in React state and localStorage | Full previous/new entity snapshots appended; React copies history on every notification | 3,000 entries; no byte limit; released with store | Bounded expensive usage |
| Drawings/routes/zones/targets | Operator drawing tools/import | Per-tab store; optionally browser-profile `localStorage` | Immutable array/object recreation on edits; dragging can publish around 30 Hz | Drawing records have no count/byte cap; audit has 500-entry cap; component/store release | Synchronization defect and unverified size risk |
| Selection, hover, camera, panels | Local UI | React state in a single tab | Local updates | Unmount/normal GC; event-effect cleanup was found | Expected local-only usage |
| Live aircraft state | MAVLink gateway or mission WS | Per-tab engine refs and operational-state maps | High-frequency in-place reconciliation plus throttled React snapshots | Stale aircraft pruning and component socket cleanup exist | Expected bounded projection; not authoritative |
| Browser telemetry buffer | WebSocket | `TelemetrySocket` queue in each tab | Arrival-order decode and bounded batching | 2,048 messages / 16 MiB / 2 MiB max message; close clears ownership | Bounded expected usage |
| Gateway browser queues | Gateway | One `asyncio.Queue` per browser client | Live frames copied/referenced into subscriber queues | 1,024 messages; drop-oldest; unsubscribe on socket exit | Bounded expected usage; no snapshot/replay |
| Gateway vehicle output queue | Gateway | One queue per vehicle connection | Commands enqueued, oldest dropped on overflow | 64 messages; tasks cancel and transport closes | Bounded expected usage |
| Gateway UDP input queue | Gateway | UDP transport | Datagrams enqueued, oldest dropped on overflow | 1,024 datagrams; transport close clears lifecycle | Bounded expected usage |
| Browser operational events | Each tab’s telemetry projection | Per-tab array | Events appended from locally observed frames/actions | 5,000 entries | Bounded but duplicated and divergent |
| Browser command history | Each tab | Per-tab operational state | Commands created/applied locally | 2,000 entries | Bounded but duplicated and divergent |
| Mission history snapshots | `useMissionTimeline` | Per-tab record maps plus IndexedDB structured clones | Up to one object per aircraft per sample; whole retained set is cloned/persisted periodically | 100 records; 180,000 aircraft samples/record; 20,000 events/record | High bounded expensive usage |
| Mock/engine blackbox and alert logs | Frontend engine | Per-tab refs | High-frequency append | 20,000 records each | Bounded expensive usage |
| Per-aircraft live trails | Frontend engine | Per-aircraft ring buffers | Incremental positions; renderer reads projection | 600 points per aircraft; stale aircraft removal | Bounded expected usage |
| Fleet trail archive | Frontend | Per swarm | Incremental points with thinning | 900 recent + 2,000 archive points per swarm | Bounded expected usage |
| Cesium globe tiles | Cesium/native/GPU | Viewer globe cache | Loaded from camera navigation | 24,000 tiles; viewer destruction releases, provider swaps remove/destroy | Critical bounded expensive usage |
| Calibrated terrain tiles | `DatumTerrainProvider` | JavaScript `Map` per provider | Terrain request builds a new calibrated tile; LRU refresh on hit | 96,000 entries; provider destroy/clear exists | Critical bounded expensive usage |
| Terrain point samples | Terrain sampling service | Per-provider `WeakMap` sampler | Deduplicated in-flight requests and LRU insert | 60,000 results; 256 in-flight; explicit clear on provider change | High bounded expensive usage |
| Imagery prewarm URL history | Imagery prefetch module | Module-level maps | Camera movement/end requests neighboring tiles | 96,000 URL records; explicit clear on provider change/unmount | Medium bounded expensive usage |
| Imagery prewarm `Image` objects | Imagery prefetch module/browser native decoder | Module-level pending set plus browser image decoder/GPU | New `Image` for each pending URL | 3,200 concurrent; removed on load/error/clear | Critical burst/native/GPU risk |
| Cesium primitives/entities | Rendering layers | Layer-owned primitive collections and per-ID maps | Reused and updated; removed when aircraft/swarm disappears | Layer cleanup removes collections and subscriptions; viewer destroyed | Expected usage; verify GPU baseline after unload |
| Planning worker processes | Backend parent process | Spawned Python child processes | Workers initialize large Python/native route stack and caches | Pool termination on graceful shutdown only; orphan children proven after parent death | Confirmed process leak |
| Resident derived route tiles | Each planning worker | `ResidentTileProvider._derived` LRU | NumPy arrays derived per tile | 288 tiles, approximately 3 GB documented per worker; no byte accounting | Critical bounded expensive usage |
| Resident tile mmap/views | Each planning worker | Provider | Read-only tile views retained by tile ID | Finite dataset but no explicit provider close/clear | Bounded native/resource risk |
| Planner tile blob cache | Each planning worker | Planner service | Tile blobs loaded during route plans | 512 MiB configured LRU | Bounded expected/expensive usage |
| Planner graph cache | Each planning worker | Planner service | Assembled graphs cached | 256 MiB configured LRU | Bounded expected/expensive usage |
| Terrain chunks/raster handles | Each planning worker | Terrain provider | DEM reads per query | 64 chunks (documented around 256 MiB) and 32 raster handles | Bounded native expensive usage |
| Route result cache | Each planning worker | `uav_adapter` | Full planning result cached by request key | 128 MiB and 32 items | Bounded expected usage |
| Zone edge/soft-penalty caches | Each planning worker | Planner modules | Derived geometry/penalty data | 48 and 192 entries | Bounded expected usage |
| Region planner pool | Each planning worker | Region catalog/service pool | Planner services created per region | Four services; close path exists, except resident provider lacks explicit close | Bounded cleanup gap |
| Active mission engines | Kinematik process | `state.active_missions` | One `SwarmEngine` per planned mission, updated at 50 Hz | Client-count orphan timer, 60-second grace; large mission resources removed | Bounded by lifecycle, not count; cleanup implemented |
| Mission packet debug capture | Kinematik process | One deque per active mission | Optional packet snapshot at 50 Hz | 200 ticks/mission, default disabled; orphan cleanup | Bounded expected usage |
| Mission request/debug dictionaries | Kinematik process | Process-local dicts | One summarized entry per request | 200 mission IDs, correlated dictionaries pruned | Bounded expected usage |
| Mission command log | Kinematik process | Deque per active mission | Command status mutated in place | 50 entries/mission; orphan cleanup | Bounded expected usage |
| Simulation clock/state | Kinematik process | Process-local dictionary | REST mutation and 50 Hz reads | Process lifetime | Architectural inconsistency across instances |
| Timeline task store | Kinematik process and JSON file | In-memory dictionary plus full-file serialization | Mutations rewrite the complete JSON store | 5,000 tasks, 256 KiB each, no total-byte ceiling | High bounded expensive usage |
| Build-time Cesium assets | Vite build process | Node/Vite/plugin process | Static-copy walks/copies Cesium assets; bundler builds chunks | Process lifetime; compressed-size reporting disabled | Build-only memory/IO risk requiring timed stage diagnostics |

## 5. State ownership and synchronization map

| State category | Current source(s) | Is it authoritative? | Persistence and reconnect | Divergence mechanism | Recommended owner |
|---|---|---|---|---|---|
| Fleet membership/configuration | Per-tab fleet store initialized from profile `localStorage` | No | Survives refresh only in that profile | Profiles differ; concurrent tabs overwrite full snapshots; local IDs collide | Backend operational database |
| Fleet safety rules | Same fleet store/localStorage | No | Profile-local | Same as fleet | Backend operational database |
| Drawings, routes, waypoints, targets, zones | Per-tab drawing store and optional localStorage | No | Depending on hook option/profile | No server ordering; concurrent replacement; separate browsers differ | Backend operational database for shared records |
| Live aircraft telemetry | Incoming live frames in each tab | Vehicle is physical authority, but tab projection is incomplete | Reconnect only receives future frames | Connection timing, packet loss, and no initial snapshot/replay | Gateway/backend normalized snapshot plus versioned stream |
| Aircraft action/command intent | Per-tab engine plus transport | No durable shared authority | Usually lost on refresh | Duplicate retry, missed acknowledgement, local reconstruction | Backend command ledger with idempotency key |
| Mission planning state | Kinematik in-memory dictionaries | Authoritative only inside one process | Lost on process restart; a new tab does not discover all live missions | Different backend instances and connection history | Shared database plus runtime coordinator |
| Mission route/waypoints | Frontend drawing/mission state and Kinematik mission | Split authority | Partial | Edit/retry/redirect may reconstruct payload from local copies | Backend mission record with versioned mutations |
| Simulation state/time | Kinematik process-local `sim_clock` and active engines | Only per instance | Lost on restart | Ports/instances can disagree | One runtime leader; persisted durable configuration |
| Aircraft trails/history | Per-tab rings/timeline/IndexedDB | No | Profile-local and connection-time dependent | Each client observes a different event interval | Backend bounded history or canonical metadata plus local rendering window |
| Operational events | Per-tab operational state and process-local backend logs | No single ledger | Partial | Missed/reordered/duplicated events | Durable revisioned event log with retention |
| Shared operational configuration | Various local stores/env/process dictionaries | Split | Mixed | Independent clients/processes | Backend operational database |
| Selection/hover/camera/panel state | Component-local React state | Yes for its intended local scope | Usually not required | None; should not be synchronized by default | Remain local |

## 6. Shared-state root-cause sequence

```mermaid
sequenceDiagram
  participant A as Chrome tab A
  participant LA as Chrome localStorage
  participant B as Edge tab B
  participant LB as Edge localStorage
  participant G as Gateway live stream

  A->>LA: Load Chrome fleet snapshot
  B->>LB: Load different Edge fleet snapshot
  G-->>A: Future telemetry frames only
  G-->>B: Future telemetry frames only
  A->>A: Generate tab-local entity ID and edit fleet
  A->>LA: Replace complete Chrome snapshot
  Note over B,LB: No backend event, storage event, or shared snapshot arrives
  B->>B: Continues rendering stale Edge snapshot
  B->>LB: Later edit replaces its own snapshot
  Note over A,B: Both clients remain internally valid but globally divergent
```

## 7. Prioritized issue inventory

### Issue: Orphaned planning workers retain multi-gigabyte private commitment

**Classification:** Confirmed leak.

**Severity:** Critical.

**Confidence:** Confirmed by runtime testing and source inspection.

**Location:**  
`C:\Users\PC_9667\Desktop\suru_cc\Code\backend\kinematik\main.py`, `start_simulation`, `stop_planning_pool`;  
`C:\Users\PC_9667\Desktop\suru_cc\dev.ps1`, backend termination logic.

**Current behavior:** The parent creates a spawn-based `ProcessPoolExecutor`. Graceful FastAPI shutdown calls `terminate_workers()`, but a force-killed, crashed, or otherwise vanished parent leaves children alive. Port-based cleanup cannot find a worker after its port-owning parent has disappeared.

**Stored or retained data:** Python interpreter state, NumPy/Pandas/Shapely/PyProj/Numba/Rasterio native allocations, planner graphs, terrain data, memory mappings, and route/provider caches.

**Allocation or update trigger:** Backend startup primes each planning worker; real plan requests populate larger native and Python caches.

**Ownership and lifetime:** The parent should own the pool, but the children have no parent-death guard. They can outlive both the HTTP process and its port.

**Boundedness:** Nominally bounded to configured workers per live parent, but unbounded across repeated abnormal parent deaths.

**Cleanup behavior:** Correct only during graceful FastAPI shutdown.

**Root cause:** No child-side detection of parent death, combined with force-stop/development workflows that can bypass application shutdown.

**Evidence:** Four spawn workers with absent parent PIDs retained approximately 8.19 GB combined private committed memory while all relevant application ports were closed.

**Reproduction:** Start the backend and allow worker priming; terminate the parent without FastAPI lifespan shutdown; verify spawn children and private bytes remain; repeat to accumulate another pool.

**Impact:** OOM/page-file pressure, system-wide slowdown, build failures, browser crashes, and misleading low resident-set readings after Windows trims inactive working sets.

**Recommended fix:** Install a child initializer that opens a Windows synchronization handle to the parent and exits the child immediately when that handle signals. Add a POSIX parent-PID polling fallback. Keep graceful pool shutdown. Update the development stop path to find only verified orphan spawn workers and terminate them after confirming that their parent is absent.

**Regression risk:** An incorrect watcher could kill healthy workers. Protect it with parent-alive tests, exact command/process matching, and pool smoke tests.

**Validation:** Reproduce abnormal parent death three times; verify every child exits, no committed-memory accumulation occurs, graceful shutdown remains clean, and plan requests still execute.

### Issue: Cesium globe tile capacity exceeds workstation memory

**Classification:** Bounded expensive usage.

**Severity:** Critical.

**Confidence:** Confirmed by source inspection; peak GPU/native measurement pending.

**Location:** `C:\Users\PC_9667\Desktop\suru_cc\Code\frontend\src\hooks\useCesiumViewer.js`, `GLOBE_TILE_CACHE_SIZE` and viewer setup.

**Current behavior:** Every viewer sets `scene.globe.tileCacheSize` to 24,000.

**Stored or retained data:** Decoded terrain tile geometry, CPU-side metadata, GPU buffers/textures, and Cesium tile objects.

**Allocation or update trigger:** Camera navigation and level-of-detail refinement.

**Ownership and lifetime:** Cesium globe/viewer owns entries until eviction or viewer destruction.

**Boundedness:** Count-bounded to 24,000, but not byte-bounded.

**Cleanup behavior:** Viewer destruction and provider replacement paths are present.

**Root cause:** A configuration change increased the capacity far beyond the adjacent memory estimate; count does not account for tile-size variation.

**Evidence:** The source’s own 300–400 KB estimate implies 7.0–9.4 GB at 24,000 entries.

**Reproduction:** Pan and zoom through many unique detailed regions while recording renderer/GPU/native memory and globe tile counts.

**Impact:** Renderer/GPU process termination, OS OOM, stutter, and failure to recover after navigation until eviction/destruction.

**Recommended fix:** Set a documented conservative operational default, expose a validated build-time override with a hard safety clamp, and record active cache limits in diagnostic output.

**Regression risk:** More terrain re-fetching while revisiting old regions. Validate latency and cache hit rate at representative mission scales.

**Validation:** A 30-minute traversal through unique regions must plateau; return to baseline after viewer unload; compare route/terrain interaction latency.

### Issue: Calibrated terrain cache permits multi-gigabyte JavaScript retention

**Classification:** Bounded expensive usage.

**Severity:** Critical.

**Confidence:** Confirmed by source inspection.

**Location:** `C:\Users\PC_9667\Desktop\suru_cc\Code\frontend\src\engine\datumTerrainProvider.js`, `MAX_CALIBRATED_TILE_CACHE`, `requestTileGeometry`, `clearCache`, `destroy`.

**Current behavior:** Calibrated terrain results are retained in an LRU `Map` up to 96,000 entries.

**Stored or retained data:** Calibrated terrain data and typed arrays.

**Allocation or update trigger:** Each unique terrain-tile request.

**Ownership and lifetime:** Provider instance owns entries until LRU eviction, provider change, or destruction.

**Boundedness:** 96,000 entries; no byte budget.

**Cleanup behavior:** Explicit clear/destroy is present and invoked on provider lifecycle transitions.

**Root cause:** The configured count contradicts the measured sizing comment and is too large for the deployment machine.

**Evidence:** At the documented 20–50 KB/entry, capacity is approximately 1.9–4.8 GB.

**Reproduction:** Navigate through unique calibrated tiles and compare heap snapshots by constructor/typed-array retained size.

**Impact:** JavaScript heap OOM and long garbage-collection pauses.

**Recommended fix:** Restore a documented operational count cap now; instrument estimated bytes and migrate to a byte-budgeted LRU if tile sizes vary materially.

**Regression risk:** Recalibration work on revisits. Cover LRU behavior and provider reset in tests.

**Validation:** Cache-size unit test, 30-minute navigation plateau, heap snapshot after clear/destroy.

### Issue: Imagery prewarm concurrency creates native/GPU allocation bursts

**Classification:** Bounded expensive usage.

**Severity:** Critical.

**Confidence:** Strong source-based conclusion; native/GPU size requires runtime measurement.

**Location:** `C:\Users\PC_9667\Desktop\suru_cc\Code\frontend\src\engine\imageryPrefetch.js`.

**Current behavior:** Camera activity can enqueue thousands of `Image` objects concurrently.

**Stored or retained data:** Pending image objects, decoded bitmap/native buffers, network resources, and URL history.

**Allocation or update trigger:** Camera changed/move-end prewarm requests.

**Ownership and lifetime:** Module-level sets/maps until load/error/clear.

**Boundedness:** 3,200 pending images, 6,400 requested tiles, 96,000 URLs.

**Cleanup behavior:** Load/error handlers remove pending entries; provider change/unmount clears maps and image handlers/sources.

**Root cause:** Concurrency was increased by two orders of magnitude without a memory/connection budget.

**Evidence:** Exact constants and lifecycle paths in source.

**Reproduction:** Rapidly traverse new camera extents while recording pending count, renderer memory, network concurrency, and image-decoder/GPU process use.

**Impact:** Burst OOM, network saturation, UI stalls, and competition with visible-tile loading.

**Recommended fix:** Use a small explicit pending limit, lower per-level/total prewarm counts, keep URL LRU bounded, and expose counters.

**Regression risk:** Less aggressive off-screen warming. Validate visible imagery readiness.

**Validation:** Unit-test concurrency/drop/cleanup; runtime pending count must never exceed the limit.

### Issue: Planning-worker resident derived cache has a 6 GB two-worker envelope

**Classification:** Bounded expensive usage.

**Severity:** Critical.

**Confidence:** Confirmed by source inspection; precise dataset distribution requires runtime sampling.

**Location:** `C:\Users\PC_9667\Desktop\suru_cc\Code\backend\uav\resident.py`, `ResidentTileProvider`, `_derived`, `get_derived`.

**Current behavior:** Each worker retains up to 288 derived tile array pairs by count.

**Stored or retained data:** NumPy `codes` and `src_local` arrays and associated objects.

**Allocation or update trigger:** Planning queries touching new tiles.

**Ownership and lifetime:** Provider/service inside each planning worker.

**Boundedness:** 288 items per provider, estimated around 3 GB per worker; not byte-aware.

**Cleanup behavior:** LRU item eviction exists. No explicit provider `close()` clears arrays/memory-map references when a pooled region service is closed.

**Root cause:** Count-based capacity does not reflect actual NumPy `nbytes`, and the selected count assumes more RAM than the deployment can spare.

**Evidence:** Source constant/comment, two-worker architecture, and observed worker private sizes.

**Reproduction:** Plan routes across unique tiles; record `_derived` item count, exact array `nbytes`, process USS/RSS/private bytes, and eviction.

**Impact:** Backend OOM or paging even without a leak.

**Recommended fix:** Replace item-only eviction with a configurable byte-budgeted LRU, reject invalid budgets, expose stats, and add deterministic `close()`.

**Regression risk:** More repeated tile derivation and slower cross-region plans. Protect with cache correctness/performance tests.

**Validation:** Unit-test byte accounting and eviction; two-worker route sweep must plateau under the configured aggregate envelope.

### Issue: Mission history is count-bounded but serialization-amplified

**Classification:** Bounded expensive usage.

**Severity:** High.

**Confidence:** Confirmed by source inspection; peak heap requires profiling.

**Location:**  
`C:\Users\PC_9667\Desktop\suru_cc\Code\frontend\src\hooks\useMissionTimeline.js`;  
`C:\Users\PC_9667\Desktop\suru_cc\Code\frontend\src\services\missionHistoryStorage.js`.

**Current behavior:** Up to 100 records can each retain up to 180,000 aircraft samples and 20,000 events. Persistence structured-clones retained records and rewrites the IndexedDB object store.

**Stored or retained data:** Snapshot objects, event objects, command objects, runtime maps, and transient serialization clones.

**Allocation or update trigger:** Mission/trip sampling and debounced persistence.

**Ownership and lifetime:** Hook refs plus browser IndexedDB; records survive until pruning/clear.

**Boundedness:** Count bounds exist, but no total-byte budget.

**Cleanup behavior:** Record pruning and store clear exist.

**Root cause:** Independent per-record count limits permit a pathological aggregate, and whole-dataset persistence amplifies peak memory.

**Evidence:** Constants and persistence implementation.

**Reproduction:** Run high-aircraft missions until record and sample caps while measuring heap and IndexedDB write allocations.

**Impact:** Tab OOM or large GC pauses during history persistence.

**Recommended fix:** Add an aggregate sample/estimated-byte budget, prune terminal oldest records first, cap persistence batch size, and avoid full-store rewrite when incremental updates are sufficient.

**Regression risk:** Less local historical resolution. Surface retention policy and test newest-data preservation.

**Validation:** Unit-test aggregate eviction and incremental persistence; sustained mission workload must plateau.

### Issue: Timeline JSON store permits an excessive aggregate

**Classification:** Bounded expensive usage.

**Severity:** High.

**Confidence:** Confirmed by source inspection.

**Location:** `C:\Users\PC_9667\Desktop\suru_cc\Code\backend\kinematik\timeline_store.py`, `MAX_TASKS`, `MAX_TASK_VALUE_BYTES`, load/write/mutation functions.

**Current behavior:** Up to 5,000 tasks can each contain large params/results while mutations retain and serialize the full store.

**Stored or retained data:** Python dictionaries, decoded JSON strings, temporary encoded JSON, and filesystem buffers.

**Allocation or update trigger:** Timeline creation/update/result claims and startup load.

**Ownership and lifetime:** Kinematik process plus JSON file.

**Boundedness:** 5,000 tasks and 256 KiB per value, but no aggregate serialized-byte cap.

**Cleanup behavior:** Terminal tasks are evicted only when count capacity is reached.

**Root cause:** Per-item validation is not an aggregate memory/storage policy.

**Evidence:** Worst-case values permit more than 1 GB of retained payload before object/serialization overhead.

**Reproduction:** Insert near-limit terminal tasks and measure Python heap/RSS plus full-file rewrite peak.

**Impact:** Backend memory spikes, slow event loop/filesystem operations, corruption risk on interruption.

**Recommended fix:** Add an aggregate serialized-byte budget, prune oldest terminal tasks, fail safely when only active tasks remain, and migrate operational shared state to SQLite transactions.

**Regression risk:** Earlier task-history eviction. Make policy explicit and observable.

**Validation:** Boundary and reload tests, write-failure recovery, and process-memory plateau.

### Issue: Browser-local fleet and drawing stores are falsely treated as shared state

**Classification:** Synchronization defect and architectural inconsistency.

**Severity:** Critical.

**Confidence:** Confirmed by source inspection.

**Location:**  
`C:\Users\PC_9667\Desktop\suru_cc\Code\frontend\src\hooks\useFleetStore.js`, `useFleetStore`;  
`C:\Users\PC_9667\Desktop\suru_cc\Code\frontend\src\store\fleetStore.js`, `loadPersisted`, `persist`, `createFleetStore`;  
`C:\Users\PC_9667\Desktop\suru_cc\Code\frontend\src\hooks\useDrawingStore.js`;  
`C:\Users\PC_9667\Desktop\suru_cc\Code\frontend\src\store\drawingStore.js`.

**Current behavior:** Each tab creates its own store from its browser profile. Mutations write complete snapshots locally. Other browsers receive nothing.

**Stored or retained data:** Fleet entities, safety rules, audit history, drawings, routes, targets, zones, and waypoint geometry.

**Allocation or update trigger:** `MapWindow` mount and every local mutation.

**Ownership and lifetime:** The browser tab owns in-memory state; the profile owns persisted localStorage.

**Boundedness:** Fleet history is count-bounded; entity/drawing payload and serialized bytes are not.

**Cleanup behavior:** React subscriptions unsubscribe, but browser persistence deliberately survives.

**Root cause:** A local persistence mechanism is being used for shared operational data without a server authority or version protocol.

**Evidence:** No backend operational routes/database, no cross-tab channel, and no storage-event listener. The store’s ID counter and notify/persist behavior are tab-local.

**Reproduction:** Open Chrome and Edge with different profile storage; add/remove aircraft in one; the other never converges. In two same-profile tabs, make concurrent edits; each keeps its own in-memory state and later writes can overwrite the profile snapshot.

**Impact:** Different fleet membership, properties, routes, and safety configuration across operators; stale deletions can reappear; IDs can collide.

**Recommended fix:** Make a backend SQLite state store authoritative, assign/reject stable IDs server-side, use expected revisions and idempotent command IDs, and turn frontend stores into projections. Local storage may cache a non-authoritative bootstrap only and must never upload itself over a newer server snapshot.

**Regression risk:** Existing local-only fleets need one-time import/migration. Prevent automatic last-writer migration; require explicit import when server state is empty.

**Validation:** Cross-browser convergence, conflict, refresh, reconnect, deletion-tombstone, and stale-client tests.

### Issue: Live WebSocket fan-out has no snapshot/revision/replay contract

**Classification:** Synchronization defect.

**Severity:** Critical.

**Confidence:** Confirmed by source inspection.

**Location:**  
`C:\Users\PC_9667\Desktop\suru_cc\Code\gateway\hub.py`, `BrowserHub`;  
`C:\Users\PC_9667\Desktop\suru_cc\Code\gateway\main.py`, `gateway_ws`;  
`C:\Users\PC_9667\Desktop\suru_cc\Code\frontend\src\services\TelemetrySocket.js`;  
`C:\Users\PC_9667\Desktop\suru_cc\Code\frontend\src\services\operationalState.js`.

**Current behavior:** Subscribers receive future raw frames through bounded queues. A newly connected or temporarily disconnected client does not receive a canonical current state or missed-event replay.

**Stored or retained data:** Per-client bounded queues and per-tab reconstructed aircraft/mission state.

**Allocation or update trigger:** WebSocket subscription and vehicle frame arrival.

**Ownership and lifetime:** Gateway queue for socket lifetime; browser projection for tab lifetime.

**Boundedness:** Queues are bounded and drop oldest under pressure.

**Cleanup behavior:** Subscriber unsubscribe and socket/task cleanup are present.

**Root cause:** Transport delivery is mistaken for state synchronization. Dropping frames is appropriate backpressure for telemetry but requires a later authoritative snapshot/reconciliation mechanism.

**Evidence:** No snapshot, revision, acknowledgement, event ID, replay cursor, or resync message exists in the gateway contract.

**Reproduction:** Connect client A, receive aircraft; disconnect it; change/remove state while disconnected; reconnect A or connect B after the change. Clients reconstruct different projections until future messages happen to converge them, and deletions may never be observed.

**Impact:** Silent client divergence and inconsistent mission/action displays.

**Recommended fix:** Add a separate authoritative operational WebSocket protocol: atomic snapshot first, then strictly increasing revisions; bounded replay; `resync_required` if the cursor is too old; idempotent command IDs; snapshot size limits; slow-client eviction. Keep high-rate raw telemetry separate and reconcile it into the authority at a controlled frequency.

**Regression risk:** Ordering errors between snapshot and queued increments. Serialize initial snapshot and post-snapshot revision under one hub/store coordination boundary.

**Validation:** Delayed/duplicate/reordered event tests, reconnect within/outside retention, snapshot race tests, and slow-client backpressure tests.

### Issue: Multiple Kinematik instances hold isolated mission and simulation state

**Classification:** Architectural inconsistency.

**Severity:** High.

**Confidence:** Confirmed by source inspection.

**Location:**  
`C:\Users\PC_9667\Desktop\suru_cc\Code\backend\kinematik\state.py`;  
`C:\Users\PC_9667\Desktop\suru_cc\docker-compose.yml`.

**Current behavior:** Each process owns independent `active_missions`, status dictionaries, command logs, and `sim_clock`.

**Stored or retained data:** Full simulation engines and per-mission resources.

**Allocation or update trigger:** Plan requests and simulation-control requests routed to each instance.

**Ownership and lifetime:** Kinematik process lifetime.

**Boundedness:** Mission orphan cleanup is present; cross-instance duplication is not coordinated.

**Cleanup behavior:** Per-process only.

**Root cause:** There is no shared database revision or runtime-leader/ownership lease.

**Evidence:** Module globals and isolated compose services/ports.

**Reproduction:** Send plans or simulation-time changes to different instances; query each; results differ.

**Impact:** Inconsistent clients, duplicate command execution, and independent simulation.

**Recommended fix:** Share the operational SQLite database only for single-host deployments; for multiple active instances, use a database that supports cross-process/network transactions plus one runtime owner lease per mission, or explicitly deploy one Kinematik authority until that coordination layer exists.

**Regression risk:** SQLite on unsupported network filesystems and dual runtime leaders. Deployment must enforce the topology.

**Validation:** Two-process conflict/revision tests and single-owner lease tests before claiming active-active support.

## 8. Expected usage and lower-risk findings

- Cesium layer ownership is generally explicit. Aircraft, route, fleet-trail, and drawing layers remove their primitives/entities and unsubscribe on teardown. This reduces the likelihood that the main OOM is a missing React cleanup rather than cache capacity.
- The viewer is destroyed on unmount, and terrain/imagery provider swaps clear and destroy previous providers.
- High-frequency telemetry and Cesium position updates primarily use refs and primitive mutation rather than placing every tick into React state.
- Browser and gateway queues have explicit count/byte caps and drop policies.
- Per-aircraft and per-swarm live trails use bounded rings/archives.
- Mission packet capture is a bounded deque and is disabled by default.
- Kinematik mission orphan cleanup removes the large engine, route packets, followed-route packets, packet log, and command log after a 60-second zero-client grace period.
- Backend request bodies and several debug payloads have explicit limits.
- `requestRenderMode: false` causes continuous rendering and higher expected CPU/GPU activity, but is not by itself a retained-reference leak.

These findings still require repeated mount/unmount and long-run verification; source cleanup does not prove that Cesium/native resources return fully to baseline.

## 9. Unverified risks

1. Exact GPU/renderer memory retained per Cesium terrain/imagery tile on the installed Chrome and Edge versions.
2. Whether Vite’s static-copy plugin or antivirus/file-indexing causes the previously reported production-build stall.
3. Native allocator fragmentation after repeated Rasterio/Numba/NumPy planning-worker recycling.
4. Actual mission-history aggregate under production aircraft counts and duration.
5. Whether any third-party Cesium object remains retained after repeated scenario/provider replacement despite correct application-level destruction.
6. Database/filesystem locking behavior if the JSON timeline store is mutated from multiple backend processes.
7. Multiple active backend instance semantics beyond shared durable records; the simulation engine itself is not safely active-active.
8. Browser behavior under background-tab throttling and WebGL context loss.

## 10. Diagnostic and reproduction plan

| Test | Setup | Load and duration | Metrics | Expected bounded result | Leak/failure signal | Isolation method |
|---|---|---|---|---|---|---|
| Worker abnormal-parent death | One backend, two planning workers; run one representative plan, then terminate parent without lifespan | Repeat three cycles | PID tree, parent existence, private bytes, RSS/USS, handles | All children exit promptly; no cumulative commit | Any child remains after parent disappears | No frontend/gateway; exact child command lines |
| Worker graceful recycle | Backend with `max_tasks_per_child=2` | 10 sequential plans | Worker PIDs, private bytes, latency | Old workers exit and aggregate returns to steady envelope | Old PIDs accumulate | Planning only |
| Resident cache sweep | One worker, routes spanning unique tiles | Until two full eviction cycles | Entry count, exact NumPy `nbytes`, worker USS/RSS/private bytes, hit/miss/evictions | Bytes stay at/below configured limit plus bounded overhead | Monotonic growth after evictions | Disable frontend; single worker |
| Cesium terrain traversal | One browser, backend telemetry disabled, production build | 30 minutes; unique regions then return | JS heap, renderer/GPU memory, globe tiles, calibrated cache, pending images, FPS | Counts hit limits; memory plateaus; clear/unmount returns toward baseline | Counts/memory continue beyond policy or remain retained after destroy | Enable one provider/capability at a time |
| Cesium mount/unmount | Repeatedly mount/unmount map or reload scenario | 30 cycles | Heap snapshots, detached DOM, Cesium primitives, WebGL contexts, GPU memory | No linear retained growth | Positive slope tied to cycles | Compare layer-by-layer builds |
| Mission history | Synthetic 250-aircraft updates at production sample rate | 60 minutes plus clear | Heap, ArrayBuffer, record/sample bytes, IndexedDB write duration/size | Aggregate budget plateaus; clearing releases records | Whole-store clone spikes or monotonic retained heap | Disable map rendering |
| Telemetry backpressure | Gateway plus one normal and one deliberately slow client | 100–1,000 frames/s for 30 minutes | Queue depth, drops, payload bytes/s, event-loop lag, RSS | Queue caps hold; slow client resyncs/disconnects | Queue or memory growth | Fixed synthetic frames |
| Backend mission lifecycle | Create missions, connect/disconnect WS | 100 missions in batches, wait grace | Active mission/resource dict sizes, RSS | Large dictionaries return to zero/baseline | Engines remain past grace | No planning cache sweep |
| Fleet cross-client baseline | Two Chrome tabs, two Edge tabs, Chrome+Edge | Create/update/delete records | Exact snapshot hash per client | Before fix: divergence reproduced | N/A baseline | Empty gateway telemetry |
| Snapshot/increment sync | Same client matrix after fix | 1,000 ordered mutations | Revision, event ID, snapshot hash, socket count | All hashes/revisions equal | Missing/duplicate/out-of-order apply | Deterministic action script |
| Conflict | Two clients mutate same entity with same base revision | 100 paired conflicts | HTTP/WS status, winning revision, refresh count | One accepted; one 409/reconcile; all converge | Last-write silently overwrites | Synchronization service only |
| Reconnect within replay | Disconnect one client, make fewer changes than retention, reconnect | 500 events | Resume cursor, events replayed, final hash | Exact increments recover | Snapshot unnecessary or events missed | Disable raw telemetry |
| Reconnect outside replay | Disconnect beyond retention | Retention + 100 events | `resync_required`, snapshot revision/hash | Full snapshot replaces stale projection | Stale events applied after snapshot | Small test retention |
| Duplicate commands | Retry same command ID across tabs/network timeout | 100 retries | Command ledger/execution count | One execution and repeated same result | More than one execution | Fake command executor |
| Backend restart | Persist state, stop/start authority | Representative fleet/routes/config | Snapshot hash/revision before/after | Durable state restored; clients resync | Empty/stale server overwritten by client cache | No simulation initially |
| Build-stage diagnosis | Vite production build with timed/plugin debug output | One clean build, 15-minute ceiling | Stage timestamps, child processes, RSS, file counts | Command exits successfully and identifies expensive stage | Silent wait, orphan child, lock | Build only |

### Browser profiling procedure

1. Record baseline browser, renderer, and GPU process private/RSS memory before navigation.
2. Capture a heap snapshot and Cesium resource counters.
3. Run deterministic camera/aircraft load.
4. Capture allocation sampling and a second heap snapshot.
5. Remove all missions/aircraft, change provider, and unmount the viewer.
6. Force GC only for measurement in a test browser, never as a production fix.
7. Capture a third snapshot and compare constructors and retainer paths.
8. Repeat in Chrome and Edge because native image/GPU allocation and GC scheduling differ.

### Backend profiling procedure

1. Sample parent and every descendant independently; never infer child memory from parent RSS.
2. Record RSS, USS/private committed bytes, virtual size, thread count, handles, and child PID lineage.
3. Record planner cache item counts and exact byte counters before/after every route sweep.
4. Attribute Python heap with `tracemalloc` in a low-load diagnostic run, while using process metrics for native NumPy/Rasterio/Numba allocations.
5. Treat a lower working set with unchanged private commitment as trimming, not recovery.

### Interpretation

- Confirmed leak: ownership has ended but a live process/resource/reference remains.
- Bounded expensive usage: the implementation evicts, but its configured aggregate can exceed the memory budget.
- Leak confirmation: retained memory/resource count grows linearly with repeated equivalent cycles and does not return toward a stable plateau after cleanup.
- Suspicion disproved: counts stop at policy limits and post-cleanup retained memory repeatedly returns to the same bounded range.

## 11. Authoritative-state design

```mermaid
flowchart TB
  C1["Client A projection"]
  C2["Client B projection"]
  C3["New/reconnected client"]
  API["Validated command API\nexpected revision + command ID"]
  DB[("Operational database\nsnapshot + monotonic revision")]
  LOG["Bounded revision/event log"]
  HUB["Operational WebSocket hub\nbounded per-client queues"]
  RT["Mission/simulation runtime owner"]
  TEL["High-rate telemetry ingress"]

  C1 --> API
  C2 --> API
  API --> DB
  DB --> LOG
  LOG --> HUB
  HUB --> C1
  HUB --> C2
  DB -->|"atomic snapshot"| C3
  LOG -->|"replay after cursor"| C3
  API --> RT
  RT --> DB
  TEL --> RT
  RT -->|"throttled canonical updates"| DB
```

Protocol requirements:

- Database transaction assigns one monotonic revision to each accepted mutation.
- Client supplies a globally unique command ID. Repeating that ID returns the stored result without re-execution.
- Mutations that can conflict supply `expected_revision`; stale mutations receive HTTP 409 with the current revision.
- Socket connection sends one complete snapshot before any later event is applied.
- Event messages contain revision, event ID, kind, normalized payload, and origin client/command ID.
- Client applies only `current_revision + 1`; duplicates are ignored; gaps trigger replay/resync.
- Replay is bounded by age/count. A cursor older than retention receives `resync_required`.
- Snapshot and replay payload sizes are capped. Trails/histories use separate bounded endpoints or chunks rather than inflating the operational snapshot.
- Each subscriber queue is bounded. A client that cannot keep up is told to resync or is disconnected.
- Frontend store updates received from authority must not be echoed back as new mutations.
- `localStorage` is migration/cache input only, never an authoritative write source after synchronization is initialized.
- Selection, camera, hover, uncommitted forms, and panel layout remain local.
- Multi-process active simulation requires a single runtime owner/lease; a shared snapshot database alone does not make simulation active-active.

## 12. Implementation sequence

Dependency order is intentional.

1. Add regression tests that assert cache/queue/history/process policies and document a memory envelope.
2. Add the planning-worker parent-death watcher; preserve graceful shutdown; verify with a real killed-parent subprocess test.
3. Re-resolve and terminate only the already orphaned spawn workers whose parent is still absent and whose command line still matches the Kinematik worker shape.
4. Replace the resident provider’s item-only derived cache with configurable byte accounting and deterministic close behavior; expose stats.
5. Set validated, documented frontend cache/concurrency defaults and hard clamps; add diagnostic counters and cleanup tests.
6. Add aggregate budgets for mission history and backend timeline storage, preserving newest/active data and explicit error behavior when eviction is unsafe.
7. Introduce a versioned operational contract, SQLite WAL store, bounded event retention, snapshot-size cap, idempotency ledger, and optimistic-conflict handling.
8. Introduce a bounded WebSocket hub with atomic snapshot-first subscription, incremental revision events, replay, gap detection, `resync_required`, and deterministic disconnect cleanup.
9. Convert fleet and drawing stores to synchronized projections. Add `replaceFromAuthority`/source metadata, suppress echo, and do not let local persistence overwrite the server.
10. Wire `MapWindow` through one synchronization hook/client. Keep local UI state local.
11. Feed mission/action/route/waypoint/configuration mutations through the authoritative command path. Reconcile high-rate telemetry at a bounded rate and keep raw telemetry transport separate.
12. Add explicit one-time local fleet import for migration only when chosen by the operator; never silently merge two authorities.
13. Add health/metrics for revision, event retention, subscriber count/queue drops/resyncs, snapshot bytes, command deduplication, worker PIDs, and cache bytes.
14. Run focused unit/contract tests, then complete backend/frontend/gateway/proxy suites, lint, production build diagnostics, runtime startup, browser interaction, multi-client synchronization, and memory stress.

## 13. Validation strategy and acceptance thresholds

### Memory

- No worker may remain alive after its parent exits, except during a short documented shutdown interval.
- Cache item/byte counters must never exceed their configured limits.
- Per-client queues must never exceed their configured capacity.
- Long-running tests must reach a repeatable plateau; a monotonic positive slope over three equal load/unload cycles fails.
- After viewer/provider/scenario teardown and measurement GC, application-owned Cesium object counts must return to baseline and browser process memory must return toward a stable range.
- Build must exit successfully; a timeout is a failure, not a pass.

### Synchronization

- All connected clients have identical authoritative revision and normalized snapshot hash after quiescence.
- Duplicate command IDs execute once.
- A stale expected revision cannot overwrite newer state.
- A gap cannot be silently skipped.
- Reconnect within retention replays exactly the missing revisions.
- Reconnect outside retention performs an atomic full resync.
- A refreshed/new browser builds shared state from the backend, not profile storage.
- Deleted entities do not reappear from delayed or cached client data.
- Socket/listener counts return to baseline after repeated mount/unmount/reconnect.

## 14. Migration, deployment, and rollback

### Migration

- Create the operational database without importing browser data automatically.
- If the server is empty, provide an explicit operator action to validate and import one chosen fleet/drawing export.
- The server assigns/validates stable IDs and commits the import as one revisioned operation.
- Preserve browser snapshots temporarily as backup but mark them non-authoritative.

### Deployment

- Deploy one Kinematik operational authority first.
- Store the SQLite database on a local durable volume with WAL enabled and backups.
- Do not advertise active-active multi-host Kinematik until a network-capable transactional database and mission runtime lease are implemented.
- Roll out memory limits before stress testing to prevent diagnostic runs from reproducing avoidable workstation OOM.
- Expose effective limits and authority health at `/health`.

### Rollback

- Keep schema migrations additive and preserve the pre-migration browser export path.
- The operational authority can be disabled through one explicit feature flag only for emergency rollback; clients must then clearly show that they are in local/non-shared mode.
- Reverting synchronization must not delete the operational database.
- Reverting memory settings should restore the last validated bounded values, not the current oversized capacities.
- Planning-worker watchdog code can be disabled independently if it causes false exits, while graceful pool termination remains.

## 15. Regression risks

- Lower caches can increase terrain/route re-fetch and latency.
- Byte-budget eviction can expose hidden assumptions that a derived tile remains resident.
- Frontend projection changes can create echo loops unless authority-origin notifications are tagged.
- Snapshot/event ordering errors can overwrite newer state.
- Conflict responses can surprise workflows that previously relied on silent last-write-wins behavior.
- Importing local fleet data can create duplicate stable IDs if it is not validated transactionally.
- SQLite is appropriate for one host/process group but not a substitute for multi-host coordination.
- Parent-death handling is platform-specific and must be tested on Windows and POSIX.
- History budgets can reduce forensic detail; retention must be visible and newest data preserved.

## 16. Pre-implementation decision

The evidence supports implementation. The first fixes will address proven OOM causes and establish the state protocol foundation; speculative Cesium third-party changes will not be made. Every issue will remain classified as source-confirmed, runtime-confirmed, or unverified until the corresponding Phase 7 measurement is complete.

## 17. Implementation outcome

### Fully implemented

- Planning workers now install a parent-death watcher. Windows waits on a real
  parent-process handle; POSIX polls the parent PID. The development launcher
  also removes only matching `multiprocessing.spawn` workers whose recorded
  parent no longer exists.
- The resident derived-tile cache now evicts by exact NumPy byte count. Its
  default budget is 512 MiB, its minimum configurable budget is 16 MiB, and
  `close()` clears derived arrays and memory-mapped ownership.
- Frontend terrain, imagery, globe, history, and audit structures use explicit
  defaults and hard maximums. Invalid environment values cannot restore the
  former multi-gigabyte capacities.
- Timeline storage is limited to 1,000 tasks and 32 MiB. Terminal tasks are
  pruned before an active-task write is rejected, and a failed write restores
  the previous in-memory state.
- Mission-history persistence is limited to 50 records, 8 MiB per record, and
  32 MiB total. In-memory mission samples and events also have aggregate caps.
- Shared fleet, safety rules, drawings, routes, targets, aircraft projections,
  mission summaries, commands, bounded trails, simulation state, and sampled
  backend planned/followed routes now flow through a server-authoritative
  SQLite WAL store.
- Mutations use command IDs, expected revisions, schema validation, HTTP 409
  conflict responses, and an idempotency ledger.
- `/operational/snapshot`, `/operational/health`,
  `POST /operational/mutations`, and `/ws/operational` provide snapshot,
  incremental event, replay, and resynchronization behavior.
- Operational events retain 512 revisions, one replay is limited to 256
  events, snapshots are limited to 2 MiB, and each socket queue is limited to
  256 events. A slow client receives `resync_required`.
- The frontend waits for server state, applies only ordered revisions, ignores
  duplicates, detects gaps, reconnects with its last revision, refreshes after
  conflict, and suppresses server-to-client-to-server echo.
- Existing browser fleet/drawing data is preserved once under
  `gcs.pre-authority-operational-backup.v1`; it is not silently uploaded over
  the backend authority.
- Stable client aircraft IDs are included in all inspected mission-planning
  paths. Backend telemetry/runtime projections translate internal system IDs
  back to those stable client IDs.
- Backend GPLN planned and followed paths are projected into shared mission
  state with CRC change signatures. Projection is capped at 500 points per
  mission, 3,750 planned points total, and 1,250 followed points total; the
  original endpoints are retained. The projection cache is bounded to active
  missions and reuses the immutable packet object.
- Vite no longer watches the immutable offline map asset tree. Production
  builds disable Vite's synchronous public-directory copier and run the
  bounded 32-way copier in `scripts/copy-public-assets.mjs`, which reports
  progress every 1,000 files.

Camera position, hover, panel expansion, unsaved forms, viewport preferences,
and aircraft selection remain per client. The requirements identify these as
interface state unless collaborative selection is explicitly requested.

## 18. Root-cause corrections

| Issue | Classification | Correction | Verification |
|---|---|---|---|
| Orphan planning processes retained 8.19 GB private commit | Confirmed leak, critical | Parent-death watcher, graceful pool cleanup, and narrowly scoped launcher cleanup | Runtime verified |
| Derived cache could retain about 3 GB per worker | Bounded expensive usage, critical | Exact-byte LRU with configurable budget and deterministic close | Automated tests |
| Cesium/terrain/imagery limits exceeded workstation envelope | Bounded expensive usage, critical | Validated defaults and hard clamps; existing cleanup retained | Automated tests; GPU profiling remains open |
| Vite watched 9,295 immutable public assets | Bounded expensive development usage, high | Watch ignore for `public/assets` | Runtime measurement |
| Production build appeared hung in public copying | Build-time operational defect, high | Bounded copier with progress and explicit completion | Production build passed |
| Timeline and mission histories had high aggregate envelopes | Bounded expensive usage, high | Count and byte ceilings with deterministic pruning/rejection | Automated tests |
| Fleet/drawings were browser-profile authorities | Synchronization defect, critical | Backend SQLite authority plus derived frontend stores | Two-client runtime verification |
| Snapshot/replay/conflict/idempotency were absent | Synchronization defect, critical | Revisioned snapshot, bounded replay, 409 conflict, command ledger | Automated and runtime verification |
| Backend processes published isolated runtime views | Architectural inconsistency, high | Shared store, cross-process SQLite watcher, runtime-owner merge | Two-backend runtime verification |
| New clients lacked backend planned routes | Synchronization defect, high | Bounded GPLN projection and Cesium override | Backend and frontend tests |

## 19. Before-and-after measurements

### Planning processes

- Before: four verified orphan workers retained 8,192,253,952 bytes of private
  committed memory in total while their parents and backend listeners were
  absent.
- After: those exact workers were rechecked and terminated. Three subsequent
  abnormal-parent tests left no child behind. The final Uvicorn verification
  left zero listeners and zero matching planning workers after shutdown.

### Frontend development server

| Measurement | Before watch ignore | After watch ignore |
|---|---:|---:|
| Node private memory | 1,548,476,416 bytes | 306,180,096 bytes |
| Working set | 560,570,368 bytes | 211,079,168 bytes |
| Handles | 10,699 | 996 |

The measured change reduced private memory by approximately 1.24 GB and
removed 9,703 handles.

### Backend operational load

- One backend parent increased from 1,419,608,064 to 1,429,704,704 private
  bytes after the 250-aircraft load; its planning worker remained near
  1.398 GB.
- After 600 sequential operational mutations, the parent measured
  1,430,413,312 private bytes and the worker remained stable. This is a
  bounded-load observation, not a multi-hour soak result.
- The measured Python/NumPy/native import baseline remains approximately
  1.4 GB for the parent and approximately 1.4 GB for one planning worker.

### Production build

- The original diagnostic run reached approximately 1.025 GB private memory
  and continued copying public files only a few files per second. It was
  terminated after the slow stage was identified and was not counted as a
  pass.
- Final build: 1,611 modules transformed; Vite completed in 6.39 seconds.
  The bounded copier reported all 9,295 files and completed in 112.20 seconds.
  The command exited with code 0.
- The final JavaScript chunk is approximately 5.57 MB and still triggers
  Vite's chunk-size warning.

Browser JavaScript-heap, GPU-process, WebGL-resource, and native-image
before/after measurements were not available from the connected browser
surface and are not claimed.

## 20. Synchronization runtime results

### Fully runtime verified

- Two in-app Chromium tabs connected at the same authoritative revision.
- Creating `SYNC-RUNTIME-01` in one tab appeared in the other tab without
  refresh; refresh reconstructed it from backend state.
- Deleting that aircraft removed it from both clients, and it remained deleted
  after refresh.
- Killing backend A moved both clients to reconnecting state. Its planning
  worker exited. Restarting against the same database returned both clients to
  open state with shared state preserved.
- A mutation accepted by backend A reached a socket client connected to backend
  B; both instances returned identical snapshots.
- A stale expected revision returned HTTP 409. Repeating one command UUID
  returned its stored result and did not execute twice.
- An idle WebSocket disconnect immediately returned the subscriber count to its
  baseline.
- A 250-aircraft/10,000-trail-point snapshot was 352,739 bytes. Both tabs
  reached revision 14 and rendered the projected fleet.
- Six hundred sequential mutations completed in 1.901 seconds. The store kept
  512 events, the database measured 1,417,216 bytes, both clients reached
  revision 616, and a cursor at zero received a snapshot instead of an
  unbounded replay.

### Automated-test verification only

- Duplicate/gap handling, malformed WebSocket JSON, slow-client
  resynchronization, token rejection, validation limits, aggregate history
  limits, cache eviction, and abnormal worker exit.
- The sampled backend planned/followed-route projection was added after the
  browser session closed. Its decoder/budget behavior and Cesium renderer
  handoff are automated-test verified, not final-browser verified.

### Unable to verify in this environment

- Two actual Google Chrome tabs, two actual Microsoft Edge tabs, Chrome and
  Edge simultaneously, multiple browser profiles, and physical devices. The
  available browser control exposed in-app Chromium only.
- Multi-hour simulation, telemetry, reconnect, mount/unmount, and scenario
  soaks.
- Browser heap snapshots, React Profiler captures, GPU-process memory, WebGL
  counts, detached-DOM retainer paths, and context-loss recovery.
- Login/logout cycles: the application has no user login/logout workflow.
- Service-worker reset: no service worker is registered by the active app.

## 21. Final validation

| Check | Result |
|---|---|
| Backend compilation and imports | Passed |
| Backend pytest | 132 passed, 3 skipped, 4 deprecation warnings |
| Frontend Vitest | 50 files, 377 passed |
| Frontend lint | Passed |
| Proxy Vitest | 5 files, 70 passed |
| Proxy lint | Not configured in `Code/proxy/package.json` |
| Gateway pytest | 14 passed, 37 warnings |
| Frontend production build | Passed; exit code 0 |
| `git diff --check` | Passed; line-ending warnings only |
| Uvicorn startup | Passed |
| `/health` | Returned `status: ok` |
| `/debug/missions` | HTTP 200, 43,075 bytes |
| `/operational/health` | HTTP 200 |
| Uvicorn shutdown | No listener or matching planning worker remained |
| In-app Chromium two-tab synchronization | Passed |
| Actual Chrome/Edge matrix | Unable to verify |
| Long browser/GPU/memory soak | Unable to verify |

FastAPI emits existing `on_event` deprecation warnings in backend and gateway
tests. They do not fail the suites but should be migrated to lifespan handlers
in a separate compatibility change.

## 22. Files changed by this remediation

Modified:

```text
.gitignore
Code/backend/kinematik/main.py
Code/backend/kinematik/models.py
Code/backend/kinematik/routes.py
Code/backend/kinematik/simulation.py
Code/backend/kinematik/state.py
Code/backend/kinematik/timeline_store.py
Code/backend/kinematik/uav_adapter.py
Code/backend/kinematik/validation.py
Code/backend/uav/resident.py
Code/frontend/package.json
Code/frontend/src/components/MapWindow.jsx
Code/frontend/src/components/MissionRouteLayer.jsx
Code/frontend/src/engine/datumTerrainProvider.js
Code/frontend/src/engine/imageryPrefetch.js
Code/frontend/src/engine/terrainSampling.js
Code/frontend/src/hooks/useBackendTelemetryEngine.js
Code/frontend/src/hooks/useBackendTelemetryEngine.test.js
Code/frontend/src/hooks/useCesiumViewer.js
Code/frontend/src/hooks/useDrawingStore.js
Code/frontend/src/hooks/useFleetStore.js
Code/frontend/src/hooks/useMissionTimeline.js
Code/frontend/src/hooks/useRouteTool.js
Code/frontend/src/hooks/useRouteTool.test.js
Code/frontend/src/services/missionHistoryStorage.js
Code/frontend/src/store/drawingStore.js
Code/frontend/src/store/fleetStore.js
Code/frontend/vite.config.js
Code/proxy/backendAdapter/backendMissionClient.test.js
dev.ps1
docker-compose.yml
```

Added:

```text
Code/backend/kinematik/operational_contract.py
Code/backend/kinematik/operational_hub.py
Code/backend/kinematik/operational_routes.py
Code/backend/kinematik/operational_runtime.py
Code/backend/kinematik/operational_store.py
Code/backend/kinematik/operational_watch.py
Code/backend/kinematik/worker_lifecycle.py
Code/backend/kinematik/tests/test_client_aircraft_identity.py
Code/backend/kinematik/tests/test_operational_hub.py
Code/backend/kinematik/tests/test_operational_routes.py
Code/backend/kinematik/tests/test_operational_runtime.py
Code/backend/kinematik/tests/test_operational_store.py
Code/backend/kinematik/tests/test_operational_watch.py
Code/backend/kinematik/tests/test_resident_cache_budget.py
Code/backend/kinematik/tests/test_timeline_aggregate_budget.py
Code/backend/kinematik/tests/test_worker_lifecycle.py
Code/frontend/scripts/copy-public-assets.mjs
Code/frontend/src/components/MissionRouteLayer.test.jsx
Code/frontend/src/config/memoryLimits.js
Code/frontend/src/engine/memorySafetyLimits.test.js
Code/frontend/src/hooks/useOperationalSync.js
Code/frontend/src/services/missionHistoryStorage.test.js
Code/frontend/src/services/operationalSyncClient.js
Code/frontend/src/services/operationalSyncClient.test.js
Code/frontend/src/store/authoritativeStoreSync.test.js
docs/OOM_AND_OPERATIONAL_STATE_INVESTIGATION_2026-07-28.md
```

The tracked deletions under `Code/backend/kinematik/runtime/pytest-*` predated
this remediation and were neither restored nor modified.

## 23. Remaining risks and limitations

1. The Python/NumPy/native baseline is still high. Two backend instances with
   two planning workers each require a larger memory budget or fewer workers.
2. SQLite WAL provides a consistent single-host authority and was verified
   across two backend processes. It is not a supported multi-host active-active
   database, and mission simulation engines remain process-local.
3. Runtime-owner merging prevents one process from deleting another process's
   projection, but it does not migrate an active simulation after owner failure.
4. Long mission history remains a bounded client-side forensic record.
   Authoritative shared history is the server's bounded 40-point aircraft trail
   plus command/mission projection, not a durable full-flight archive.
5. Operational planned/followed routes are sampled for bounded rendering. The
   existing GPLN endpoints remain the full display-route source.
6. Authentication is an optional shared token through `OPERATIONAL_API_TOKEN`
   and `VITE_OPERATIONAL_API_TOKEN`; user identities and roles are not present.
7. No operator-driven legacy-data import UI was added. Old local state is
   backed up once but intentionally cannot overwrite the server automatically.
8. The 5.57 MB frontend chunk should be split in a separate performance change.
9. Browser heap/GPU behavior and long-duration stability require the manual
   Chrome/Edge profiling matrix before production capacity is signed off.

## 24. Deployment, monitoring, and rollback

- Deploy one authority first. `docker-compose.yml` mounts one shared runtime
  volume and sets `OPERATIONAL_STORE_PATH` plus a distinct
  `OPERATIONAL_INSTANCE_ID` per backend.
- Keep SQLite on a local durable filesystem and back up the database and WAL
  consistently.
- Set the same `OPERATIONAL_API_TOKEN` on every backend and the matching
  `VITE_OPERATIONAL_API_TOKEN` in the frontend outside a trusted local network.
- Poll `/health` and `/operational/health`. Alert on orphan workers, rejected
  snapshots, repeated `resync_required`, queue saturation, conflict rate,
  resident-cache budget pressure, and private-memory growth across equal
  load/unload cycles.
- Revert frontend synchronization and backend authority files together.
  Preserve `operational_state.db` and
  `gcs.pre-authority-operational-backup.v1`.
- Restore only validated bounded cache values; do not restore the former
  24,000/96,000/3,200 capacities on the 16 GiB workstation.

## 25. Final checklist

- [x] Investigation and plan completed before edits.
- [x] Confirmed orphan workers removed after identity/parent recheck.
- [x] Cache, history, timeline, snapshot, replay, and queue limits tested.
- [x] Authority, conflict, idempotency, replay, and cross-process watch tested.
- [x] Frontend echo suppression, reconnect, and gap handling tested.
- [x] Fleet create/delete/refresh/reconnect verified in two in-app Chromium tabs.
- [x] 250-aircraft/10,000-trail-point and 600-event loads verified.
- [x] Backend, frontend, proxy, and gateway suites passed.
- [x] Frontend lint and production build passed.
- [x] `git diff --check`, Uvicorn startup, endpoint checks, and shutdown passed.
- [x] Existing stashes remained unchanged.
- [ ] Actual Chrome/Edge/profile/device matrix (environment unavailable).
- [ ] Multi-hour browser heap/native/GPU/WebGL soak.
- [ ] Production active-mission failover across backend owners.
