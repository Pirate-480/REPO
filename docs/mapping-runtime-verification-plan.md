# Mapping Runtime Verification Plan — NOT EXECUTED

Audit root: `C:\Users\PC_9667\Desktop\suru_cc`  
Companion report: [mapping-system-architecture-audit.md](mapping-system-architecture-audit.md)  
Columbus transition: [COLUMBUS_VIEW_2_5D_TRANSITION_PLAN.md](COLUMBUS_VIEW_2_5D_TRANSITION_PLAN.md)
Plan status: **NOT EXECUTED**  
Execution authorization: **not granted by the audit request**

This is a standalone verification plan. It deliberately does not claim that any application, browser, backend, test suite, endpoint, map tile, or UAV workflow was run.

## 1. Objectives

The runtime campaign should establish:

1. actual source selection in `auto`, `offline`, and `online`;
2. true whole-application network behavior, not only the main viewer;
3. visual and numerical correctness of imagery, terrain, datum, entities, airspace, facilities, and trails;
4. camera/pointer behavior with real mouse input;
5. large-fleet CPU, heap, private-memory, GPU, frame-time, and network behavior;
6. cleanup across viewer/provider/mode/panel/mission lifecycle;
7. authentication, CORS, token, telemetry, and debug exposure in a safe staging environment;
8. attribution and data-provenance presentation;
9. Chrome/Edge and workstation/mobile-layout compatibility.

## 2. Preconditions and safety controls

Before execution:

- create a clean, dedicated worktree or record the exact dirty-state exclusions;
- preserve the current user-owned stash and runtime artifacts;
- copy no external data until its license is approved;
- use synthetic/non-sensitive UAV and location data;
- isolate security tests to loopback or an authorized staging VLAN;
- never send commands to real aircraft;
- keep the gateway connected only to SITL/fake vehicles;
- capture exact Git commit, browser versions, OS build, GPU/driver, CPU/RAM, display scale, and environment keys with secrets redacted;
- define pass/fail tolerances before inspecting results.

Recommended profiles:

| Profile | Hardware/browser | Purpose |
|---|---|---|
| W16 baseline | 16 GiB workstation, integrated or representative GPU, Chrome and Edge | target memory envelope |
| W32 reference | 32+ GiB discrete-GPU workstation | distinguish architectural from capacity bottlenecks |
| constrained layout | browser responsive viewport, touch emulation only for layout | narrow/mobile UI behavior; not a substitute for device WebGL testing |
| offline host | network disabled or egress-denied at OS/proxy level | prove zero external requests |

## 3. Configuration matrix

Run each applicable case with a fresh browser profile and cleared browser cache/storage:

| Case | Main map mode | Local imagery | Regional terrain | Global offline terrain | Network | CameraFeed | Replay |
|---|---|---|---|---|---|---|---|
| A1 | auto | present | present | absent | online | closed | closed |
| A2 | offline | present | present | absent | blocked | open | open |
| A3 | online | present | present | absent | online | open | open |
| A4 | auto | deliberately unavailable in disposable build | present | absent | online | closed | open |
| A5 | auto | unavailable | unavailable | absent | blocked | open | open |
| A6 | offline | present | present | licensed global mirror present | blocked | closed | open |
| A7 | each | present | present | as applicable | online | external airspace configured | open |

Do not delete or rename source assets in the user’s working tree. Use a disposable build/output or controlled server routing to simulate absence.

## 4. Instrumentation

Collect:

- Chrome/Edge DevTools Network HAR with cache disabled and enabled variants;
- Performance trace with screenshots, main-thread tasks, WebSocket frames, and rendering;
- Memory heap snapshots at stable checkpoints;
- `performance.memory` where available;
- browser process private working set/commit size;
- GPU process memory and WebGL context count;
- WebGL renderer/capabilities and context-loss events;
- Cesium FPS/frame-time counters or an equivalent external sampler;
- backend RSS per parent/worker, CPU, file descriptors/handles, SQLite sizes, and queue/cache health;
- WebSocket bytes/messages per second and reconnect counts;
- screenshots/video for visual and interaction evidence;
- exact source badges, provider credits, and console warnings.

Checkpoints:

`T0 cold` → `T1 map ready` → `T2 all layers` → `T3 50 aircraft` → `T4 250` → `T5 500` → `T6 60-minute soak` → `T7 missions cleared` → `T8 replay opened/closed 25 times` → `T9 mode switched 30 times` → `T10 browser idle recovery`.

## 5. Startup and provider verification

For every matrix case:

1. record all requests from navigation start;
2. confirm `/cesium` assets and workers resolve without 404/SPA fallback;
3. record imagery and terrain source badges;
4. map each request hostname/path to the expected provider;
5. verify `offline` emits no Google, Re:Earth, Cesium Ion, OpenAIP, or other external request;
6. open CameraFeed and replay while still recording;
7. confirm mode changes do not reset camera/entities;
8. confirm obsolete providers stop requesting and are collected/destroyed;
9. verify fallback warnings distinguish local, online, bundled, and unavailable terrain;
10. test missing/malformed manifest and image-content-type cases.

Pass criteria:

- source badge matches actual requests;
- whole-app offline case has zero external requests;
- no silent source substitution;
- no provider continues requests after replacement/unmount;
- no unhandled promise rejection.

Current static code predicts A2 will fail whole-app offline when CameraFeed is open; the test must record the result without modifying the code during the evidence phase.

## 6. Attribution and licensing verification

For local EOX, Google, NaturalEarthII, regional terrain, remote terrain, Cesium World Terrain, and replay:

1. inspect computed styles for `.cesium-viewer-bottom` and credit elements;
2. capture full-screen and narrow-layout screenshots;
3. verify credits are visible, readable, non-overlapped, and source-correct;
4. verify CameraFeed carries required provider attribution;
5. verify source/provenance is shown in offline/degraded states;
6. verify no credit is shown for a provider not actually used;
7. have a human licensing owner approve source terms and intended defense/commercial/offline use.

Pass criteria:

- every displayed licensed source has visible attribution;
- source, version/date, coverage, and degraded status are operator-accessible;
- legal approval is documented outside the code review.

## 7. Coordinate, datum, and terrain accuracy

Prepare authoritative control points with known WGS84 ellipsoid height, EGM96 orthometric height, EGM2008 orthometric height, and acceptable tolerances:

- Turkey lowland, mountain, coast, and terrain-cell seam;
- Mount Ararat and another Terrarium-gap candidate;
- Everest or another high global point when real global terrain is configured;
- Dead Sea/below-sea-level point;
- sea-level/coastal point;
- antimeridian-adjacent and high-latitude points.

For each:

1. compare raw geoid-grid interpolation to authoritative values;
2. compare terrain provider height, cursor height, point editor, aircraft display, replay, route waypoint, and popup values;
3. switch WGS84/EGM96/Combined display modes;
4. compare frontend visual terrain and backend planner terrain;
5. test MSL and AGL command payloads;
6. test missing terrain/datum assets and filtered regions;
7. inspect seams at Copernicus/Terrarium boundaries;
8. verify valid negative elevations remain negative.

Pass criteria:

- errors are within pre-agreed horizontal/vertical tolerances;
- missing data is explicitly unavailable, never silently zero;
- source/datum accompanies every displayed/exported altitude;
- frontend and backend differences are explained by declared sources, not hidden assumptions.

## 8. Layer and facility verification

Test every layer alone and in combinations:

- zones: simple, concave, self-crossing, tiny, large, antimeridian, hole/multipolygon expectations;
- routes: saved/draft/planned/followed/entrance, hit line, edit vertices;
- targets, markers, GCS/coverage, measurements;
- airports at zoom thresholds and label hysteresis;
- airspace Polygon/MultiPolygon, malformed data, large feature counts, altitude limits;
- conflicts, graticule, edit handles;
- aircraft, clusters, trails, centroids, dive prediction, ping;
- replay tracks at 1, 150, 151, 500 aircraft.

Verify:

- layer visibility and labels;
- selection priority and context menus;
- ground/terrain alignment under tilt;
- depth/occlusion/order;
- high-DPI anchors;
- camera filter and zoom-ceiling request suppression;
- persistence and cross-browser synchronization;
- explicit no-data/loading/error states.

## 9. Real-mouse interaction acceptance

Use a physical mouse in Chrome and Edge:

1. middle single-click versus double-click timing;
2. middle drag in every direction, near poles, at high tilt, and over mountains;
3. wheel zoom with discrete mouse notches;
4. right-click target/measurement/empty map/edit handle;
5. left-drag pan/box selection in each mode;
6. draw and close route/zone/measurement;
7. drag a vertex, cancel with right-click/Escape, and commit;
8. hover target/marker/airport under tilt and altitude;
9. follow aircraft while manually zooming;
10. open/close context menus at viewport edges and narrow layouts.

Record video plus event logs. Synthetic browser events are supplementary only.

Pass criteria:

- no stuck pan/draw/edit state;
- no gesture triggers two owners;
- no camera jump/loss;
- cursor and picked feature match visible position;
- repeated interactions do not add handlers or grow memory.

## 10. Telemetry, route, and trail verification

Use backend simulation and separately fake/SITL gateway:

- 1, 50, 250, and 500 aircraft;
- redirects, reform, RTB, loiter, hold, route editing;
- WebSocket disconnect/reconnect and stale-aircraft cleanup;
- cross-browser operational sync;
- non-default workspace ID;
- mission completion and orphan cleanup.

Measure:

- physics/network/render cadence;
- dropped/late/out-of-order frames;
- aircraft identity stability;
- trail sample counts and age/distance bounds;
- visual discontinuity after jumps/reconnect;
- shared 1 Hz trail versus local live trail;
- whole-mission trail thinning;
- replay fidelity and retention.

Pass criteria:

- no zombie mission/socket/entity;
- command affects only intended aircraft;
- non-default workspaces receive immediate live events;
- every trail obeys its bound and is labelled by source/cadence;
- completion clears only intended live state and retains approved history.

## 11. Performance and memory campaign

### Workloads

1. idle map, local imagery, Turkey terrain;
2. aggressive pan/zoom/tilt for 10 minutes;
3. all default layers;
4. 500 live aircraft with trails/guidance/clusters;
5. fleet whole-mission trails enabled;
6. repeated route/zone editing;
7. replay open concurrently;
8. mode switching and panel resize;
9. 60-minute mission soak;
10. mission clear and idle recovery.

### Metrics

- median/p95/p99 frame time;
- long tasks >50 ms;
- JS heap and detached DOM nodes;
- browser and GPU private memory;
- Cesium tile counts and request rate;
- WebGL contexts/resources/context loss;
- backend parent/worker RSS and worker recycle;
- WS bandwidth and parser queue depth;
- IndexedDB/localStorage sizes;
- cache hit/miss/eviction where exposed.

Proposed acceptance thresholds must be agreed before execution. At minimum:

- no monotonic memory growth after repeated lifecycle cycles;
- memory returns near a stable post-warm baseline after mission clear/replay close;
- no context loss or OOM;
- operator interactions remain responsive at the required fleet size;
- backend stays within deployment memory/process limits;
- no unbounded queue/cache/list.

Compare conservative source defaults against the current maximum `.env.local` overrides. Do not change the accepted baseline midway through the run.

## 12. Security verification

Only on authorized local/staging systems:

1. enumerate bound interfaces and reverse-proxy/TLS behavior;
2. attempt unauthenticated `/plan`, debug, telemetry WS, operational API, and gateway WS access;
3. test allowed/disallowed origins and credentialed CORS;
4. inspect browser bundle/source maps for provider/operational tokens;
5. inspect WS URLs, proxy logs, access logs, HAR, browser history, and crash reports for query tokens;
6. test workspace/mission authorization boundaries;
7. verify rate/body/entity limits;
8. confirm a telemetry observer cannot start flight merely by connecting;
9. verify debug endpoints are disabled or authorized in production.

Do not exploit, fuzz, or load-test outside the explicit authorized scope.

## 13. Cleanup and lifecycle stress

Repeat at least 25-50 times:

- mount/unmount replay before and after imagery provider resolution;
- open/close CameraFeed;
- switch map mode rapidly;
- enable/disable every layer;
- create/delete aircraft, drawings, and missions;
- connect/disconnect backend and gateway;
- resize main/mini map;
- enter/leave follow mode.

Check:

- handler/listener counts;
- timers/RAF/ResizeObserver cleanup;
- imagery/terrain provider destruction;
- Cesium primitive/entity/data-source counts;
- WebSocket closure;
- pending image/fetch cleanup;
- heap retaining paths;
- WebGL context/resource release.

## 14. Automated test expansion after evidence

Only after the no-edit evidence phase:

- viewer lifecycle integration test with a WebGL-capable browser runner;
- main/replay shared provider-policy tests;
- offline zero-egress test with request interception;
- computed-style/visual attribution regression;
- EGM/control-point and negative-elevation tests;
- mixed-source terrain seam fixtures;
- airspace altitude-volume tests;
- non-default operational workspace WebSocket test;
- CameraFeed mode-policy test;
- provider late-resolution destruction test;
- screenshot matrix for layers/tilt/DPI;
- real-browser interaction automation plus retained manual mouse acceptance;
- 500-aircraft bounded-memory performance gate.

## 15. Evidence package and exit criteria

Deliver:

- environment/config manifest with secrets redacted;
- Git/asset/provider manifests and hashes;
- HARs and hostname summaries;
- screenshots/video;
- performance/memory/GPU traces;
- backend metrics/logs;
- numerical datum/terrain comparison workbook;
- security findings with authorized scope;
- pass/fail matrix;
- defects mapped to source owners;
- rerun instructions.

Release/production approval requires:

- attribution and licensing approval;
- authenticated/TLS-protected network surfaces;
- whole-app offline behavior matching product claims;
- global/declared terrain coverage or an explicit regional support boundary;
- datum/terrain tolerances passing;
- no critical interaction defect;
- required fleet-size performance and soak pass;
- no monotonic lifecycle leak;
- cross-browser and non-default workspace pass.

## Final plan status

**NOT EXECUTED.** This document is a proposed runtime verification campaign only.
