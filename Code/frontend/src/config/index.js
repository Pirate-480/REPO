// config/index.js
// The ONE entry point for this app's centralized configuration. Re-exports
// every existing per-topic config module as-is (nothing in those files
// moved or changed), and adds newly-centralized sections for values that
// used to be hardcoded module constants scattered across hooks/engine/
// services/components/store — many of them duplicated verbatim in two or
// more places with real drift risk (see the section comments below for
// which ones were merged vs. deliberately kept distinct).
//
// Consumers may import from here (`import { X } from "../config/index.js"`)
// or, where it's more natural (e.g. a value that lives alongside a closely
// related existing helper), directly from the specific per-topic module —
// both are the "centralized" location; this file just guarantees there is
// always ONE obvious place to start looking.
//
// House style (see memoryLimits.js): every value below gets a comment with
// its unit and, where non-obvious, why that value — and NONE of these
// section additions change any current default/behavior. They only move a
// hardcoded literal from its old call site to here.

export * from "./drawingGeometry.js";
export * from "./fleetSafety.js";
export * from "./geodesy.js";
export * from "./hudConfig.js";
export * from "./memoryLimits.js";
export * from "./missionConstraints.js";
export * from "./navigation.js";
export * from "./regionBounds.js";
export * from "./zoneKinds.js";

// ---------------------------------------------------------------------------
// proxy — Code/proxy/backendAdapter/* values (see architecture note below)
// ---------------------------------------------------------------------------
// Code/proxy is NOT an independently-deployed service: Code/frontend/vite.config.js
// aliases `@proxy` straight to Code/proxy/backendAdapter and Vite bundles it
// directly into this app (it uses import.meta.env and the browser
// WebSocket global, not process.env/a Node ws server). Its own tunables
// live in Code/proxy/backendAdapter/proxyConfig.js — a small, dependency-free
// module — precisely so that module keeps working under BOTH this app's
// Vite build (via the `@proxy` alias) AND Code/proxy's own standalone
// `vitest run` (which has no `@proxy` alias and no Vite build step at all).
// This section re-exports (does not duplicate) those same values.
import {
  DEFAULT_API_BASE_URL as PROXY_API_BASE_URL,
  DEFAULT_WS_BASE_URL as PROXY_WS_BASE_URL,
  MAX_ROUTE_PACKET_BYTES,
  MAX_MISSION_TELEMETRY_MESSAGE_BYTES,
  STALE_TIMEOUT_MS as PROXY_STALE_TIMEOUT_MS,
  TRAIL_RESET_JUMP_METERS as PROXY_TRAIL_RESET_JUMP_METERS,
  MISSION_PLAN_POLL_INTERVAL_MS,
  TELEMETRY_PUBLISHER_FLUSH_INTERVAL_MS,
} from "@proxy/proxyConfig.js";

export const PROXY_CONFIG = Object.freeze({
  routePacket: {
    // MATH-DERIVED from the GPLN wire format's uint16 waypoint-count field
    // (7-byte header + up to 65,535 waypoints * 12 bytes) — NOT a free
    // tunable, see proxyConfig.js's own comment before changing this.
    maxBytes: MAX_ROUTE_PACKET_BYTES,
  },
  telemetry: {
    maxMessageBytes: MAX_MISSION_TELEMETRY_MESSAGE_BYTES, // bytes — safety valve against oversized/corrupt WS frames
    staleTimeoutMs: PROXY_STALE_TIMEOUT_MS, // ms — drop an aircraft/drone record after this long unseen
  },
  trail: {
    resetJumpMeters: PROXY_TRAIL_RESET_JUMP_METERS, // meters — distance jump treated as "new mission", resets the trail ring
  },
  missionPlan: {
    pollIntervalMs: MISSION_PLAN_POLL_INTERVAL_MS, // ms — waitForMissionReady's poll cadence
  },
  telemetryPublisher: {
    flushIntervalMs: TELEMETRY_PUBLISHER_FLUSH_INTERVAL_MS, // ms (~13Hz) — TelemetryPublisher's throttle interval
  },
});

// ---------------------------------------------------------------------------
// backend — kinematik REST/WS connection: base URLs, timeouts, poll
// intervals, max aircraft per mission
// ---------------------------------------------------------------------------
// apiBaseUrl/wsBaseUrl were previously hardcoded independently in BOTH
// services/operationalSyncClient.js and @proxy/backendMissionClient.js
// (identical "http://127.0.0.1:8000"/"ws://127.0.0.1:8000" fallbacks) —
// consolidated to the proxy's copy (re-exported above) since @proxy's
// module can't import from this app's src/config (see the proxy section's
// architecture note), so the direction of re-export has to run this way.
export const BACKEND_CONFIG = Object.freeze({
  apiBaseUrl: PROXY_API_BASE_URL, // VITE_BACKEND_API_URL override; default http://127.0.0.1:8000
  wsBaseUrl: PROXY_WS_BASE_URL, // VITE_BACKEND_WS_URL override; default ws://127.0.0.1:8000
  // kinematik's own request validation caps N similarly (see backend
  // validation.py) — keep these two in sync if either changes.
  maxAircraftPerMission: 50,
  alarmPollIntervalMs: 2000, // ms — per-mission alarm/telemetry-extra poll cadence; too low = request storm across many concurrent missions
  pollConcurrency: 4, // concurrent alarm/telemetry-extra fetches (hooks/useBackendTelemetryEngine.js)
  maxSeenAlarmKeys: 5000, // dedup-set bound for already-alerted alarm ids
  maxRetainedTerminalAircraft: 500, // terminal-mission aircraft cache bound
  // Deliberately 0 (AGL) rather than the route's own drawn/dispatch
  // altitude, so the backend's own terrain-based safe-altitude clamp always
  // applies — it raises an unsafe altitude but never lowers a safe one.
  missionRequestAltitudeM: 0,
  missionSwarmIdBase: 100_000, // offset for synthetic backend swarm ids (bookkeeping only — NOT the Fleet's real swarmId)
  holdRadiusMeters: 150, // "Hold Position" loiter radius — fixed-wing aircraft can't hover, so this is a small circle instead
});

// ---------------------------------------------------------------------------
// telemetry — WS reconnect backoff, stale timeouts, collision/risk
// thresholds, blackbox/alert caps
// ---------------------------------------------------------------------------

// Previously hardcoded VERBATIM (500/10_000/0.2) and independently in BOTH
// services/TelemetrySocket.js (MAVLink telemetry WS) and
// services/operationalSyncClient.js (operational-state WS) — same concept,
// same current values, consolidated to one shared constant per the
// config-centralization merge rule.
export const WS_RECONNECT_BACKOFF = Object.freeze({
  initialMs: 500,
  maxMs: 10_000,
  jitter: 0.2, // fraction of the current backoff, applied as +/-
});

// Previously hardcoded VERBATIM (100/20_000/20_000/1000) and independently
// in BOTH hooks/useTelemetrySocket.js (mock/MAVLink engine) and
// hooks/useBackendTelemetryEngine.js (backend engine) — same concept, same
// current values, consolidated per the same merge rule as the backoff above.
export const TELEMETRY_BLACKBOX_LIMITS = Object.freeze({
  alertLogMax: 100, // recent-alert UI list cap ("recent glance", not a full record)
  recordMax: 20_000, // flight-recorder position-sample cap
  // A high but bounded cap: the black box is a complete flight-recorder
  // export (see useBlackboxReport.js), so this bounds pathological
  // alarm-flapping (a condition repeatedly triggering/clearing near its
  // threshold for a mission's whole runtime) without truncating any
  // realistic number of genuinely distinct alerts.
  alertMax: 20_000,
  sampleIntervalMs: 1000, // per-aircraft blackbox sample throttle
});

export const TELEMETRY_CONFIG = Object.freeze({
  wsReconnectBackoff: WS_RECONNECT_BACKOFF,
  blackbox: TELEMETRY_BLACKBOX_LIMITS,
  mock: {
    alertCooldownMs: 8000, // min gap between repeat alerts of the same key (hooks/useTelemetrySocket.js)
    staleRefreshIntervalMs: 1000, // stale-telemetry refresh tick (hooks/useTelemetrySocket.js)
  },
  ws: {
    // services/TelemetrySocket.js — not duplicated elsewhere, MAVLink-telemetry-WS-specific.
    maxQueuedBuffers: 2048, // max buffered inbound MAVLink messages before forced flush/drop
    maxBuffersPerFrame: 8, // per-rAF decode batch size
    maxMessageBytes: 2 * 1024 * 1024, // single WS message size cap
    maxQueueBytes: 16 * 1024 * 1024, // queued-bytes cap before forced flush/drop
  },
  // services/telemetryReconciler.js — aircraft telemetry staleness/eviction
  // timeout for the mock/MAVLink engine. services/operationalState.js's
  // STALE_STATE_MS derives from this (min(5000, staleTimeoutMs - 1)) —
  // tightly coupled, kept as a derivation rather than a second literal.
  staleTimeoutMs: 15_000,
  trail: {
    minDistanceMeters: 1, // min movement to record a new mock-engine trail point
    stationaryPositionToleranceMeters: 3, // jitter tolerance while "stationary"
    stationaryAltitudeToleranceFeet: 10, // altitude jitter tolerance while stationary
    maxSampleGapMs: 5000, // max gap before a stationary point is re-recorded
  },
  // Live aircraft-proximity collision-alert thresholds actually used by
  // services/telemetryReconciler.js#applyOperationalDetection (the
  // mock/MAVLink engine's real alerting path).
  //
  // NOTE on services/TelemetryData.js's COLLISION_DIST_DEG: that file also
  // exports a COLLISION_DIST_DEG constant (~50m expressed in degrees) that
  // LOOKS like a second copy of this same concept. A full-repo search found
  // it is not imported/used anywhere (confirmed dead/legacy code, not a
  // live duplicate) — see that file's own comment. It is deliberately left
  // alone rather than consolidated here: centralizing dead code would
  // misleadingly imply it's still an active, reviewable operational value.
  collision: {
    horizontalMeters: 50,
    verticalMeters: 30,
  },
  thresholds: {
    rtbBatteryPercent: 15, // battery % that should trigger RTB guidance
    lowSignalRssi: 30,
    lowFuelPercent: 20,
    lowBatteryRiskPercent: 20, // deliberately separate from rtbBatteryPercent — feeds the risk SCORE, not RTB guidance
  },
  risk: {
    warningScore: 50,
    alarmScore: 80,
  },
});

// ---------------------------------------------------------------------------
// mavlink — real MAVLink command ack timeout/retry count
// ---------------------------------------------------------------------------
// services/mavlinkCommandClient.js — affects real hardware-command retries.
export const MAVLINK_CONFIG = Object.freeze({
  ackTimeoutMs: 1500,
  commandRetries: 2,
});

// ---------------------------------------------------------------------------
// history — mission-timeline retention (hooks/useMissionTimeline.js) and
// IndexedDB persistence caps (services/missionHistoryStorage.js).
//
// The four PURE in-memory sample/record budgets that were flagged as
// "belongs in memoryLimits.js" live there instead (see
// config/memoryLimits.js's MISSION_TIMELINE_MEMORY_LIMITS) — same file as
// every other memory-budget cache in the app. Everything else
// useMissionTimeline.js/missionHistoryStorage.js owned is here.
// ---------------------------------------------------------------------------
export const HISTORY_CONFIG = Object.freeze({
  sampleIntervalMs: 1000, // base per-aircraft snapshot cadence (scaled down further for large fleets)
  maxSnapshotsPerMission: 1800, // per-record snapshot cap
  maxEvents: 5000, // in-memory event ring cap (across all records)
  baseEventsPerRecord: 500, // per-record event budget base
  eventsPerAircraft: 50, // per-record event budget scaling (bulk dispatches to large swarms burst more events)
  maxEventsPerRecord: 20_000, // hard per-record event ceiling — tied to IndexedDB's structured-clone limit
  maxCommandsPerRecord: 200, // per-record command-history cap
  maxSeenKeys: 5000, // dedup-set bound for already-seen alert/operational-event keys
  maxStoredRecords: 50, // IndexedDB record cap
  maxPersistedHistoryBytes: 32 * 1024 * 1024, // total persisted history size cap
  maxPersistedRecordBytes: 8 * 1024 * 1024, // single-record persisted size cap
  saveDebounceMs: 750, // IndexedDB save debounce
});

// ---------------------------------------------------------------------------
// interaction — hit-test margins, drag/double-click thresholds
// ---------------------------------------------------------------------------
export const INTERACTION_CONFIG = Object.freeze({
  doubleClickMs: 350, // middle-click double-click window (hooks/usePointerActions.js)
  doubleClickPx: 12, // double-click pixel tolerance
  // Previously hardcoded independently (both at 4px) in BOTH
  // hooks/usePointerActions.js (pan-vs-click) and hooks/useLeftClickTool.js
  // (click-vs-box-select) — consolidated per the merge rule.
  dragThresholdPx: 4,
  targetHoverMarginPx: 12, // target/marker hover pick margin
  hoverPickThrottleMs: 50, // mouse-move hover-pick throttle (hot loop)
  aircraftHitMarginPx: 17, // aircraft billboard hit margin — tied to AircraftLayer.jsx's 34px icon width (half-width)
  pointHitMarginPx: 16, // target crosshair hit margin
  cursorReadoutThrottleMs: 200, // cursor lat/lng/elevation readout throttle (hooks/useMapInteractions.js)
  moveCommitThrottleMs: 32, // vertex-drag commit throttle (components/DrawingEditHandlesLayer.jsx)
  // Previously hardcoded independently (both at 16px / 120ms) in BOTH
  // components/MeasureLayer.jsx and components/ZoneDrawLayer.jsx —
  // consolidated per the merge rule.
  closeHitPx: 16, // "close ring" hit-test pixel radius
  fillPreviewThrottleMs: 120, // AREA/zone fill-preview update throttle
  snapThresholdPx: 14, // vertex snap pixel radius (engine/snapGeometry.js)
  mapOrientationHudThrottleMs: 200, // compass/zoom-level HUD readout throttle (components/MapOrientationHud.jsx)
});

// ---------------------------------------------------------------------------
// camera — tilt rate, zoom-range envelope, min zoom distance
// ---------------------------------------------------------------------------
export const CAMERA_CONFIG = Object.freeze({
  tiltRateDegPerSec: 60, // arrow-key camera tilt speed (hooks/useCameraTiltControl.js)
  minimumZoomDistanceMeters: 50, // camera min zoom-in distance to terrain (engine/cesiumProviders.js)
  // Columbus View's projected map plane has a FINITE extent (unlike the
  // globe in SCENE3D, which just keeps receding as you zoom out) — with no
  // ceiling, wheel-zooming out kept going past the plane's edge into empty
  // space, showing the map "floating" against a black void with all
  // operational context lost. This is NOT simply "the plane's total size" —
  // at the current fixed pitch/initial view, the void starts creeping in
  // well before the plane's true edge (verified live, real headless-browser
  // zoom-out screenshots at several candidate values): 18,000/25,000/45,000
  // km all showed a real void (worse at higher values), 17,000 km showed
  // just the first sliver of it in one corner, 16,000 km showed NONE. 16,000
  // km is that verified-safe ceiling — a real improvement over the previous
  // 15,000 km (now reaches "Continent" scale instead of stopping at
  // "Country"), without reintroducing the void. Pushing further needs an
  // actual geometry fix (re-centering the plane under the camera as it
  // recedes, or similar), not just a bigger number here.
  // NOTE 2026-08-07: was bumped to 24,000,000 by hand (untested) chasing a
  // "show the whole world" request — reverted back to the verified-safe
  // value above. 18,000,000+ was LIVE-CONFIRMED (headless-browser
  // screenshots, see the paragraph above) to show a real void, worse at
  // higher distances, so 24,000,000 almost certainly reintroduces exactly
  // the bug this ceiling exists to prevent. True whole-world-at-max-zoom
  // needs the pitch-flattening geometry fix mentioned above, not a bigger
  // number — see the same note in engine/cesiumProviders.js.
  maximumZoomDistanceMeters: 16_000_000,
  defaultCenterRangeMeters: 6000, // default camera "Center" zoom range (components/MapWindow.jsx)
  minCenterRangeMeters: 300, // camera-center zoom range floor
  maxCenterRangeMeters: 400_000, // camera-center zoom range ceiling
  // World pan bounds (engine/cesiumCamera.js#enforceWorldPanBounds) — keeps
  // the camera's ground target from panning off the edge of Columbus View's
  // finite, non-wrapping map plane. Longitude uses the full valid range;
  // latitude is held a few degrees inside the true poles (±90) — the
  // GeographicProjection (plate carrée) this app uses doesn't blow up
  // there the way Web Mercator would, but the polar rows are heavily
  // distorted/near-useless map area, and stopping short of them avoids an
  // exact-boundary edge case in the clamp (a target sitting AT precisely
  // ±90 has no well-defined "which way is equatorward").
  worldPanMinLongitudeDeg: -180,
  worldPanMaxLongitudeDeg: 180,
  worldPanMinLatitudeDeg: -85,
  worldPanMaxLatitudeDeg: 85,
});

// ---------------------------------------------------------------------------
// map — terrain/imagery probe timeouts, prewarm debounce, zoom-level tuning
// ---------------------------------------------------------------------------
export const MAP_CONFIG = Object.freeze({
  terrainProbeTimeoutMs: 3000, // terrain endpoint availability probe timeout (engine/cesiumProviders.js)
  imageryProbeTimeoutMs: 2500, // satellite-imagery reachability probe timeout
  imageryPrewarmDebounceMs: 180, // imagery-prewarm queue debounce (hooks/useCesiumViewer.js)
  localTilesFallbackMaxLevel: 20, // local imagery max zoom w/o a tile manifest
  onlineImageryMaxLevel: 20, // online satellite fallback max zoom
  minimumRegionalTerrainLevel: 4, // min zoom for regional/global terrain fallback split
  cameraWidthFallbackPx: 1024, // canvas-width fallback for zoom-level math (engine/imageryPrefetch.js)
  prewarmMarginTiles: 1, // prewarm tile margin around viewport
  // Must stay <= engine/regionFilteredProviders.js's own root-tile floor —
  // blocking root/near-root tiles produces a permanently-FAILED tile rather
  // than a graceful upsample fallback (see that module's own comment).
  minFilterableTerrainLevel: 2,
  terrainSampleCachePrecision: 5, // decimal places for terrain-sample cache key rounding — too coarse merges distinct points
});

// ---------------------------------------------------------------------------
// Feature-scoped groups below — still Tier-1 (operational and/or duplicated)
// but don't cleanly fit one of the named sections above.
// ---------------------------------------------------------------------------

export const UI_CONFIG = Object.freeze({
  confirmActionTimeoutMs: 3000, // two-click confirm re-arm window (hooks/useConfirmAction.js)
  noticeTimeoutMs: 6000, // toast auto-dismiss (hooks/useNotice.js)
  snapshotThrottleMs: 200, // engine->React snapshot throttle (hooks/useThrottledSnapshot.js)
  hudClockTickMs: 1000, // HUD clock tick (components/MapWindow.jsx)
  alertStripMaxItems: 6, // visible alert-strip count (components/SidePanel.jsx)
  alertStripPollIntervalMs: 500, // alert-strip poll cadence
  miniPreviewLimit: 5, // mini-list preview row cap
});

export const GCS_CONFIG = Object.freeze({
  defaultCoverageRadiusMeters: 5000, // new-GCS default coverage radius (hooks/useGcsTool.js)
});

export const AIRCRAFT_LAYER_CONFIG = Object.freeze({
  trailUpdateEveryNTicks: 6, // per-aircraft trail update stride (ticks)
  guidanceUpdateEveryNTicks: 3, // route-guidance overlay update stride
  clusterUpdateEveryNTicks: 5, // clustering recompute stride
  // Cluster cell size/min count are NOT here — they're an operator-adjustable
  // HUD CFG setting now (config/hudConfig.js#DEFAULT_CLUSTER_CONFIG), not a
  // fixed constant. clusterMinCountSticky (Schmitt-trigger hysteresis pair)
  // is derived in AircraftLayer.jsx as `clusterMinCount - 1` at read time.
});

// Previously hardcoded independently (both at 500 entries) in BOTH
// components/AircraftLayer.jsx and components/FleetTrailLayer.jsx — each
// keeps its OWN separate swarmId->Cesium.Color cache Map (no shared state),
// but the SIZE LIMIT is the same concept in both places, consolidated per
// the merge rule.
export const SWARM_COLOR_CACHE_MAX = 500;

// Bounds MapWindow.jsx's diveTrajectoriesByAircraft/holdCentersByAircraft —
// both are aircraftId-keyed Maps of a FROZEN post-command trace (dive
// trajectory rows / hold center+radius) that previously only ever grew via
// .set(), never evicted, across an entire session (confirmed real leak: both
// the JS heap AND the live Cesium entities DiveTrajectoryLayer.jsx/
// SwarmHoldLayer.jsx render from them, since neither layer's own cleanup can
// remove an id that's still present in a map that never shrinks). Lower than
// SWARM_COLOR_CACHE_MAX on purpose — each entry here holds an array of
// trajectory points (or a hold center+radius), not a single color string, so
// per-entry memory is much higher; this many aircraft plausibly having a
// still-relevant frozen dive/hold trace in one session is already generous.
export const COMMAND_TRACE_CACHE_MAX = 100;

export const FLEET_TRAIL_LAYER_CONFIG = Object.freeze({
  pushEveryNTicks: 60, // swarm-trail push stride (ticks)
  resetJumpMeters: 5000, // centroid-jump threshold treated as "new mission"
  lodNearMeters: 15_000, // near LOD camera-height band edge
  lodFarMeters: 60_000, // far LOD camera-height band edge
  // engine/fleetTrailBuffer.js's own two-tier buffer sizing (dense recent
  // ring + thinned archive, see that file's header comment) — grouped here
  // with the layer's own tuning since both exist purely to serve this one
  // feature (per-swarm whole-mission trail rendering).
  recentCapacity: 900, // dense ring capacity (points)
  archiveCap: 2000, // thinned archive cap (points) before halving
});

export const AIRPORTS_CONFIG = Object.freeze({
  tileRootUrlDefault: "assets/airports-tiles", // VITE_AIRPORT_TILE_URL override (engine/airportData.js)
  maxTileCache: 6000, // exceeds the pyramid's real total tile count (680) — in practice never evicts
  // Camera-height (meters) breakpoints mapped to the airport tile pyramid's
  // zoom 1..4 — see engine/airportData.js#airportTileZoomForCameraHeight.
  zoomHeightThresholdsMeters: Object.freeze([5_000_000, 750_000, 150_000]),
});

export const AIRPORT_LAYER_CONFIG = Object.freeze({
  labelHeightThresholdMeters: 60_000, // camera height below which airport labels turn on
  labelHeightHysteresisMeters: 8000, // flicker-guard band around the threshold above
  // Below labelHeightThresholdMeters but ABOVE this, a label shows the bare
  // ICAO/IATA code only; below this it adds " · Full Airport Name". Full
  // names routinely run 20-40+ characters — at anything wider than a close-
  // in view they collided with neighboring GCS/zone labels into unreadable
  // run-on text (e.g. "GCS: LTAE-GCSInternational Airport" reported as a
  // legibility bug). Deliberately much tighter than the 60,000m "labels on
  // at all" threshold, not the same value — code-only labels stay useful
  // (and short enough to rarely collide) across most of that band; only the
  // closest zoom tier can afford the full name's extra width.
  labelFullNameHeightThresholdMeters: 15_000,
  maxLabels: 150, // hard label cap regardless of zoom
  hoverThrottleMs: 60, // airport hover pick throttle
});

export const AIRSPACE_LAYER_CONFIG = Object.freeze({
  maxVisible: 350, // visible-airspace render cap
});

export const CAMERA_FEED_CONFIG = Object.freeze({
  satelliteZoomLevel: 17, // close-in "UAV camera" feel
  maxTileRetries: 2, // total 3 attempts (first + 2 retries) before the canvas fallback
  clockTickMs: 1000, // camera-feed HUD clock tick
});

export const EXPANDER_PANEL_CONFIG = Object.freeze({
  recordLimit: 8, // mission-history mini list cap
  eventLimit: 60, // event mini list cap
});

export const MEASURE_CONFIG = Object.freeze({
  minCircleRadiusMeters: 1, // min valid circle-measurement radius
});

export const TIMELINE_VIEW_CONFIG = Object.freeze({
  defaultCommandDurationMs: 5 * 60_000, // default timeline-bar duration for a command with no explicit one (5min)
  pollIntervalMs: 1000, // timeline task poll cadence
  initialWindowBeforeMs: 15 * 60_000, // initial/"jump to now" view window: minutes before "now"
  initialWindowAfterMs: 45 * 60_000, // ...minutes after "now"
  // MIN_VIEW_SPAN_MS / MAX_VIEW_SPAN_MS / TICK_INTERVALS_MS are deliberately
  // left as local constants in components/MissionTimelineView.jsx (Tier 3 —
  // pure UI-feel tuning, not duplicated, no operational significance).
});

export const ROUTE_PREFLIGHT_CONFIG = Object.freeze({
  minClearanceMeters: 60, // min terrain clearance before a "danger" warning (safety-adjacent)
});

export const FORMATION_CONFIG = Object.freeze({
  defaultSpacingDeg: 0.0009, // default formation spacing (services/TelemetryData.js#getFormationOffsets) — affects all formation flying if changed
});

export const AUDIT_CONFIG = Object.freeze({
  fleetMaxEvents: 500, // store/fleetStore.js's fleet audit-log cap
  drawingMaxEvents: 100, // store/drawingStore.js's drawing audit-log cap
});

export const DIVE_PREDICTION_CONFIG = Object.freeze({
  angleDeg: 25, // assumed dive angle for prediction — operational assumption, not physics
  minSpeedKmh: 5, // min speed for dive-prediction validity
});

// services/operationalState.js — the MAVLink-sourced operational EVENT
// STREAM's own caps (MISSION_STARTED/WAYPOINT_REACHED/etc.). Deliberately a
// SEPARATE key from HISTORY_CONFIG.maxEvents above even though both are
// currently 5000 — that one bounds the mission-TIMELINE's own derived UI
// event log (a different array, in a different file, fed partly BY this
// one), not this raw operational-state stream; coincidentally-equal values
// today are not reused per the config-centralization merge rule (only
// genuinely-the-same concept gets consolidated).
export const OPERATIONAL_STATE_CONFIG = Object.freeze({
  eventLimit: 5000, // operational-event ring cap
  maxCommandHistory: 2000, // command-history cap
});
