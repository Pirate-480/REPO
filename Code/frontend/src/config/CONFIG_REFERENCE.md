# Frontend Configuration Reference

This documents every key reachable from the single frontend configuration entry
point, **`Code/frontend/src/config/index.js`**. That file re-exports nine
pre-existing per-topic modules (Part A) plus ~20 new sections it defines directly
(Part B), and also re-exports `Code/proxy/backendAdapter/proxyConfig.js` (part of
Part B, since `Code/proxy` is client-side bridge code bundled into this app, not a
separate service — see that file's own header comment).

**How to read the Min/Mid/Max columns:** "Mid" is the shipped default unless noted
otherwise — in most cases it already reflects a deliberate, documented trade-off,
not an arbitrary placeholder. "Min"/"Max" are *safe operating bounds* — values
outside them are either meaningless, break an invariant with another key, or push
the app into a regime nobody has tested. For enums, booleans, and reference/domain
data (protocol constants, geographic bounding boxes, physical unit conversions),
Min/Mid/Max doesn't apply — those rows say **N/A** and explain why instead.

**Restart requirement:** *every* value below is read via `import.meta.env` (Vite
build-time substitution) or is a plain module constant. Changing any of them,
whether by editing the file directly or via a `VITE_*` env var, requires
**stopping and restarting `npm run dev`** (or a fresh `npm run build`) — a browser
refresh alone will not pick up the change.

---

## Part A — Pre-existing per-topic modules

### A1. `drawingGeometry.js` — drawing/terrain-projection mode

| Key | Type | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `DRAWING_GEOMETRY_MODE.TERRAIN` / `.LEGACY` | enum | `TERRAIN` | N/A | `TERRAIN` | N/A | Two-value mode switch, not a range. `TERRAIN` drapes drawn shapes onto sampled terrain height; `LEGACY` is the older flat-plane behavior kept only for backward compatibility with old saved drawings. Don't change the default unless you're intentionally reverting terrain-aware drawing. |

### A2. `geodesy.js` — coordinate systems, datums, initial camera, barometer bounds

| Key | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `GEODESY_CONFIG.horizontalDatum` | string | `"WGS84"` | N/A | `"WGS84"` | N/A | Fixed reference frame — this is what GPS/MAVLink already speak. Do not change. |
| `GEODESY_CONFIG.cartesianFrame` | string | `"WGS84_ECEF"` | N/A | — | N/A | Cesium's internal Cartesian3 frame. Fixed. |
| `GEODESY_CONFIG.cesiumHeightDatum` | enum (`HEIGHT_DATUM`) | `WGS84_ELLIPSOID` | N/A | — | N/A | What Cesium's own `height` values mean. Fixed by Cesium itself. |
| `GEODESY_CONFIG.operatorHeightDatum` | enum | `EGM96_MSL` | N/A | — | N/A | Vertical datum shown to the operator (mean sea level, matches how altitude is briefed in most real ops). Change only if your ops doctrine uses ellipsoid heights directly. |
| `GEODESY_CONFIG.telemetryHeightDatum` | enum | `EGM96_MSL` | N/A | — | N/A | Datum assumed for incoming MAVLink/backend altitude fields. Must match what the vehicle/backend actually sends — changing this without a matching source-side change silently shifts every displayed altitude by the local geoid undulation (tens of meters). |
| `GEODESY_CONFIG.terrainSourceHeightDatum` | enum | `EGM2008_MSL` | N/A | — | N/A | Datum of the *global* terrain mesh fallback source. Must match `VITE_GLOBAL_TERRAIN_HEIGHT_DATUM` (see A9/env table) if you swap terrain providers. |
| `GEODESY_CONFIG.geoidCoverage` | bbox (deg) | whole globe | N/A | — | N/A | Fixed — describes the geoid model's own coverage, not a tunable. |
| `GEODESY_CONFIG.initialView.latitude/longitude` | deg | `39.0 / 35.0` (central Turkey) | any valid lat/lon | — | — | Where the camera starts on a fresh session with no saved view. Pure UX preference — set to your deployment's usual area of operations. |
| `GEODESY_CONFIG.initialView.rangeMeters` | m | `650,000` | `50,000` | `650,000` | `5,000,000` | Initial camera altitude. Below ~50km the globe looks too zoomed-in on first load; above ~5,000km you're basically looking at the whole planet. |
| `GEODESY_CONFIG.pressure.standardHpa` | hPa | `1013.25` | N/A | — | N/A | ISA standard sea-level pressure — a physical constant, not configurable. |
| `GEODESY_CONFIG.pressure.minQnhHpa` | hPa | `870` | N/A | `870` | N/A | Lower bound of a physically plausible QNH (below this is deep-cyclone/theoretical territory). Only raise if you want to *reject* more operator input as invalid; don't lower — it's already below any recorded sea-level pressure. |
| `GEODESY_CONFIG.pressure.maxQnhHpa` | hPa | `1085` | N/A | `1085` | N/A | Upper bound of plausible QNH (above the highest ever recorded sea-level pressure). Same reasoning as min — leave alone. |

### A3. `hudConfig.js` — persisted UI/HUD preferences (localStorage key `gcs.hud-config.v1`)

Most of this file is UI *preference* state (booleans/enums), not performance- or
safety-relevant tuning — Min/Mid/Max mostly doesn't apply. The two numeric
exceptions are called out.

| Key | Type | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `MIN_ZOOM_CEILING_LEVEL` | Cesium tile level | `2` | — | `2` | — | Floor for the optional "never fetch finer than level N" ceiling. Matches `regionFilteredProviders.js`'s own root-tile floor (§B: `MAP_CONFIG.minFilterableTerrainLevel`) — **do not lower below 2**, it would let the UI configure a ceiling that blocks terrain's root tiles entirely (silent black-globe bug). |
| `MAX_ZOOM_CEILING_LEVEL` | Cesium tile level | `20` | — | — | `20` | Practical max detail level Cesium/most tile sources support. No reason to raise. |
| `DEFAULT_ZOOM_CEILING.maxLevel` | Cesium tile level | `14` (feature disabled by default) | `2` | `14` | `20` | Only takes effect if an operator explicitly enables the zoom-ceiling feature. 14 is "city-block" detail; raise toward 20 for a higher-fidelity/higher-bandwidth deployment, lower toward the floor to save bandwidth on constrained links. |
| `HUD_CONFIG_VERSION` (internal) | int | `7` | N/A | — | N/A | Storage-schema version stamp, bump only when you change the shape of `DEFAULT_HUD_CONFIG` (triggers the legacy-migration path in `normalizedHudConfig`). Not an operational tunable. |
| `DEFAULT_LAYER_VISIBILITY.fleetTrails` | bool | `false` | N/A | `false` | N/A | Deliberately OFF unlike every sibling layer — unbounded-growth-sensitive feature (see `FleetTrailLayer.jsx`). Only flip default to `true` after a manual long-session soak test at full fleet scale confirms no memory growth. |
| All other `DEFAULT_LAYER_VISIBILITY.*` | bool | mostly `true` | N/A | — | N/A | Pure UX defaults — toggle freely, no operational risk either way. |
| `DEFAULT_HUD_CONFIG.density` | enum (`compact`/`comfortable`) | `compact` | N/A | — | N/A | UX preference. |
| `DEFAULT_HUD_CONFIG.accent` | enum (`cyan`/`amber`/`green`) | `cyan` | N/A | — | N/A | UX preference. |
| `DEFAULT_HUD_CONFIG.pinpointCameraMode` | enum | `context` | N/A | — | N/A | UX preference. |
| `DEFAULT_HUD_CONFIG.mapMode` | enum (`auto`/`online`/`offline`) | `auto` | N/A | `auto` | N/A | `offline` is the only mode legitimate for a fully air-gapped deployment (never touches the network for imagery/terrain); use it if that's a hard requirement. |
| `DEFAULT_HUD_CONFIG.barometer.qnhHpa`/`autoQnhHpa` | hPa | `1013.25` | `870` | `1013.25` | `1085` | Same physical bounds as A2's pressure config. |

### A4. `missionConstraints.js` — checkpoint capture radius & mission ceiling

| Key | Env var | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|---|
| `DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M` | — | meters | `250` | `1` (`MIN_CHECKPOINT_CAPTURE_RADIUS_M`) | `250` | `5,000` (`MAX_CHECKPOINT_CAPTURE_RADIUS_M`) | How close a UAV must get to a waypoint checkpoint to count as "reached." Must match the backend's own `MISSION_DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M` (see backend reference, §10) — the two are currently the same value (250m) by convention, not by shared code, so keep them in sync manually if you change either. Too small (<10m) risks a checkpoint never triggering under normal GPS/track noise; too large (>1,000m) makes "reached" nearly meaningless for close-spaced waypoints. |
| `MAX_MISSION_CEILING_MSL_M` | — | meters MSL | `3,048` (10,000 ft) | N/A | — | N/A | The simulated aircraft's physical service ceiling (see backend `PlannerConfig.ceiling_m`, §12) — a **domain constant**, not a UI tunable. A mission ceiling above this is physically meaningless for this airframe profile; the UI correctly rejects it. |

### A5. `navigation.js` — route-deviation alert thresholds (env-driven, self-clamping)

All four values are read via `import.meta.env.VITE_*`, parsed as numbers, and
clamped into a hard-coded `[minimum, maximum]` band — an out-of-range or malformed
env var falls back to a computed default rather than erroring.

| Key | Env var | Unit | Default | Min (hard floor) | Mid (recommended) | Max (hard ceiling) | Notes |
|---|---|---|---|---|---|---|---|
| `routeDeviationWarningMeters` | `VITE_ROUTE_DEVIATION_WARNING_METERS` | m | `100` | `5` | `100` | `100,000` | Lateral deviation from the planned route that raises a "drifting off course" warning. |
| `routeDeviationCriticalMeters` | `VITE_ROUTE_DEVIATION_CRITICAL_METERS` | m | `250` | `warningMeters + 1` (enforced in code — always strictly greater than the warning threshold) | `250` | `200,000` | Deviation that escalates to a critical alert. |
| `routeDeviationRecoveryMeters` | `VITE_ROUTE_DEVIATION_RECOVERY_METERS` | m | `warningMeters * 0.7` (≈`70`) | `1` | `≈70` | `warningMeters` (capped, can't exceed the warning threshold itself) | Deviation must fall back below this before a warning clears — intentionally below the warning threshold to avoid alert flicker (hysteresis). |
| `defaultWaypointAcceptanceRadiusMeters` | `VITE_WAYPOINT_ACCEPTANCE_RADIUS_METERS` | m | `35` | `1` | `35` | `10,000` | Distance from a waypoint that counts as "arrived" for basic navigation waypoints (distinct from `DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M` in A4, which is checkpoint-specific). |

### A6. `regionBounds.js` — data-fetch region-filter catalog

Not a tunable-value config in the Min/Mid/Max sense — this is a **reference data
catalog** of ~30 preset bounding boxes (7 continents, 8 named regions, ~20
countries) used only by the optional "restrict terrain/imagery/airport fetching to
these areas" filter. Add or edit entries as your deployment's area of operations
changes; there's no "recommended value," just "does this region exist yet."

| Field | Notes |
|---|---|
| `PRESET_REGIONS[].bounds` | `{west, south, east, north}` in degrees. A region crossing the antimeridian (`west > east`, e.g. Russia's box) is valid — `rectanglesIntersect()` handles it. |
| `REGION_KIND` | `CONTINENT` / `REGION` / `COUNTRY` — classification only, doesn't affect behavior. |

### A7. `zoneKinds.js` — zone type vocabulary

Pure domain vocabulary (2 zone kinds: `RESTRICTED`, `GROUND_START`) plus their
default color/icon/hatch styling and display labels. No numeric tuning applies —
N/A across the board. Add a third `ZONE_KIND` entry here (plus its
`ZONE_KIND_DEFAULTS`/`ZONE_KIND_LABELS`) if the product ever needs a new zone
type; the drawing/editing engine itself needs no changes (it only reads
`coordinates`, never `properties`).

### A8. `fleetSafety.js` — separation/margin safety defaults

**Important:** four of these look similar but are *deliberately* different
values for four different features — see the file's own extensive comment. Do
not "fix" them into one number; that would be a silent behavior change for at
least one feature.

| Key | Feature | Unit | Default | Min (safety floor — do not go below) | Mid (recommended) | Max | Notes |
|---|---|---|---|---|---|---|---|
| `DEFAULT_FLEET_SAFETY_RULES.minAircraftSeparationMeters` | General fleet-wide safety rule | m | `25` | `8` (must stay above backend's `SEPARATION_MIN_M` alarm threshold — see backend §13) | `25` | `100` | Below ~8m you'll get false `SEPARATION_BREACH` alarms during normal formation flight; above ~100m the rule stops being a meaningful safety check for tactical UAV spacing. |
| `DEFAULT_FLEET_SAFETY_RULES.minGcsSeparationMeters` | GCS placement rule | m | `100` | `10` | `100` | `1,000` | Minimum distance between ground control stations. |
| `DEFAULT_FLEET_SAFETY_RULES.minStartZoneSeparationMeters` | Staging-zone placement rule | m | `50` | `10` | `50` | `1,000` | |
| `DEFAULT_FLEET_SAFETY_RULES.minRestrictedZoneClearanceMeters` | NFZ clearance rule | m | `25` | `10` | `25` | `1,000` | |
| `DEFAULT_FLEET_SAFETY_RULES.boundarySafetyMarginMeters` | General boundary margin | m | `10` | `1` | `10` | `100` | |
| `GROUND_START_ZONE_DEFAULTS.minAircraftSeparationMeters` | New Staging Zone's own stamped default | m | `25` | `8` | `25` | `100` | Same reasoning as the fleet-wide rule above; kept as its own key on purpose. |
| `GROUND_START_ZONE_DEFAULTS.boundarySafetyMarginMeters` | " | m | `10` | `1` | `10` | `100` | |
| `ZONE_CAPACITY_FALLBACK_DEFAULTS.minSeparationMeters` | Capacity-estimate fallback | m | `15` | `8` | `15` | `100` | Only used when a zone doesn't already specify its own separation/margin. |
| `ZONE_CAPACITY_FALLBACK_DEFAULTS.boundaryMarginMeters` | " | m | `10` | `1` | `10` | `100` | |
| `DEFAULT_AIRCRAFT_FOOTPRINT_METERS` | Capacity-estimate grid-packing assumption | m | `3.5` | `0.5` (micro-UAV) | `3.5` | `15` (small manned aircraft) | Assumed wingspan for zone-capacity math. Set to your actual airframe's wingspan for accurate capacity estimates. |
| `AIRCRAFT_IMPORT_DEFAULTS.safetyRadiusMeters` | Bulk-import fallback | m | `15` | `1` | `15` | `100` | Applied only when an imported aircraft record omits the field. |
| `AIRCRAFT_IMPORT_DEFAULTS.minSeparationMeters` | " | m | `25` | `8` | `25` | `100` | |
| `requireVerifiedTerrain` / `requireFullGcsCoverage` (part of `DEFAULT_FLEET_SAFETY_RULES`) | bool | `true` | N/A | `true` | N/A | Setting either to `false` disables a real pre-flight safety gate — do this only for a deliberately reduced-rigor test/demo profile, never for a live-adjacent deployment. |

### A9. `memoryLimits.js` — memory budget envelope (16 GiB workstation profile)

Every entry in `FRONTEND_MEMORY_LIMITS` is env-driven and self-clamping: a
malformed, zero, negative, or excessive `VITE_*` value silently falls back to the
nearest bound rather than erroring or re-enabling an unbounded cache (see the
file's own `configuredInteger()` helper). **One caveat worth knowing:** an
*empty-string* env var currently clamps to the **minimum**, not the default (a
pre-existing quirk, not something this reference recommends relying on) —
if you want the default, omit the variable entirely rather than setting it empty.

| Key | Env var | Unit | Default | Min | Mid (recommended) | Max | Notes |
|---|---|---|---|---|---|---|---|
| `globeTileCache` | `VITE_GLOBE_TILE_CACHE_SIZE` | tiles | `800` | `100` | `800` | `2,000` | Cesium globe imagery/terrain tile cache size. Raise toward 2,000 on a machine with >16GB RAM and a fast connection for smoother panning over large areas; lower toward 100 on constrained hardware. |
| `calibratedTerrainTiles` | `VITE_CALIBRATED_TERRAIN_CACHE_TILES` | tiles | `4,000` | `100` | `4,000` | `8,000` | Locally-mirrored/calibrated terrain tile cache. |
| `terrainSampleEntries` | `VITE_TERRAIN_SAMPLE_CACHE_ENTRIES` | entries | `5,000` | `100` | `5,000` | `10,000` | Cache for point-sampled terrain elevation lookups (used by the coordinate list, dive prediction, etc.). |
| `terrainSampleInFlight` | `VITE_TERRAIN_SAMPLE_MAX_IN_FLIGHT` | requests | `64` | `4` | `64` | `128` | Concurrent in-flight terrain-sample requests. Raising this increases burst network/CPU load; lowering it slows down bulk terrain sampling (e.g. importing a large route). |
| `imageryTilesPerLevel` | `VITE_IMAGERY_PREWARM_TILES_PER_LEVEL` | tiles | `320` | `16` | `320` | `640` | Imagery-prewarm budget per zoom level. |
| `imageryTotalTiles` | `VITE_IMAGERY_PREWARM_TOTAL_TILES` | tiles | `640` | `32` | `640` | `1,280` | Total imagery-prewarm budget across all levels. |
| `imageryRememberedUrls` | `VITE_IMAGERY_PREWARM_REMEMBERED_URLS` | URLs | `9,600` | `128` | `9,600` | `19,200` | How many already-fetched imagery tile URLs are remembered to avoid re-requesting. |
| `imageryPendingImages` | `VITE_IMAGERY_PREWARM_PENDING_IMAGES` | images | `32` | `4` | `32` | `64` | Concurrent in-flight imagery prewarm image loads. |
| `MISSION_TIMELINE_MEMORY_LIMITS.maxAircraftSamplesPerRecord` | — (no env override) | samples | `50,000` | `5,000` | `50,000` | `200,000` | Per-mission-record aircraft-position-sample budget for the history/timeline feature. No env var exists yet — edit the literal if you need to tune it. |
| `MISSION_TIMELINE_MEMORY_LIMITS.maxTotalAircraftSamples` | — | samples | `500,000` | `50,000` | `500,000` | `2,000,000` | Global budget across every in-memory mission record. |
| `MISSION_TIMELINE_MEMORY_LIMITS.maxTotalRecordEvents` | — | events | `100,000` | `10,000` | `100,000` | `500,000` | Global event budget across every in-memory record. |
| `MISSION_TIMELINE_MEMORY_LIMITS.maxInMemoryRecords` | — | records | `50` | `5` | `50` | `200` | How many mission/trip records are kept in memory at once (older ones are evicted, not deleted from persisted storage — see `missionHistoryStorage.js`, §B14). |

---

## Part B — Sections defined directly in `config/index.js`

### B1. `PROXY_CONFIG` — `Code/proxy` bridge-code tunables (re-exported from `proxyConfig.js`)

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `routePacket.maxBytes` | bytes | `786,427` (`7 + 65,535*12`) | N/A | — | N/A | **Do not treat as a tunable.** Mathematically derived from the GPLN wire format's uint16 waypoint-count field — changing it without changing the wire format on both ends (here and the backend's `encode_route_packet`) either rejects valid packets or accepts corrupt ones. |
| `telemetry.maxMessageBytes` | bytes | `4,194,304` (4 MiB) | `262,144` (256 KiB) | `4 MiB` | `16 MiB` | Safety valve rejecting oversized/corrupt WS telemetry frames. Raise only if you have unusually large fleets pushing bigger frames; lowering too far risks rejecting legitimate large-fleet telemetry. |
| `telemetry.staleTimeoutMs` | ms | `5,000` | `1,000` | `5,000` | `30,000` | Drop an aircraft/drone record after this long unseen. Too low causes aircraft to flicker in/out during normal packet jitter; too high leaves stale/disconnected aircraft visible long after they've actually dropped off. |
| `trail.resetJumpMeters` | m | `3,000` | `500` | `3,000` | `20,000` | Distance jump between fixes that's treated as "new mission" rather than continuous flight, resetting the trail ring. Should stay comfortably above realistic per-tick movement at your telemetry rate and comfortably below a real teleport/redispatch distance. |
| `missionPlan.pollIntervalMs` | ms | `1,200` | `250` | `1,200` | `10,000` | Poll cadence while waiting for a submitted plan to reach READY. Lower = snappier UI feedback but more backend load; higher = less load but slower perceived responsiveness. |
| `telemetryPublisher.flushIntervalMs` | ms | `75` (~13Hz) | `20` (50Hz) | `75` | `250` (4Hz) | Currently not wired into any live call chain (standby code) — safe to leave at default. |

### B2. `BACKEND_CONFIG` — kinematik REST/WS connection

| Key | Env var | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `apiBaseUrl` | `VITE_BACKEND_API_URL` | URL | `http://127.0.0.1:8000` | N/A | — | N/A | Point at your kinematik backend's real host/port in any non-local deployment. |
| `wsBaseUrl` | `VITE_BACKEND_WS_URL` | URL | `ws://127.0.0.1:8000` | N/A | — | N/A | Same backend, WS scheme. Use `wss://` behind TLS. |
| `maxAircraftPerMission` | — | count | `50` | `1` | `50` | `200` (must not exceed backend's `MISSION_MAX_FLEET_SIZE`, currently 200 — see backend §10) | Keep in sync with the backend's own fleet-size cap; raising this beyond the backend's limit just produces rejected requests. |
| `alarmPollIntervalMs` | — | ms | `2,000` | `500` | `2,000` | `10,000` | Per-mission alarm/telemetry-extra poll cadence. Too low across many concurrent missions causes a request storm on the backend. |
| `pollConcurrency` | — | count | `4` | `1` | `4` | `16` | Concurrent alarm/telemetry-extra fetches. Directly trades backend load against UI freshness. |
| `maxSeenAlarmKeys` | — | count | `5,000` | `500` | `5,000` | `50,000` | Dedup-set bound for already-alerted alarm ids. |
| `maxRetainedTerminalAircraft` | — | count | `500` | `50` | `500` | `5,000` | How many terminated-mission aircraft are kept cached client-side. |
| `missionRequestAltitudeM` | — | m AGL | `0` | N/A | `0` | N/A | Deliberately 0 so the backend's own terrain-based safe-altitude clamp always applies — do not change without also reviewing that clamp logic. |
| `missionSwarmIdBase` | — | id offset | `100,000` | N/A | — | N/A | Bookkeeping-only synthetic id offset; not a real operational lever. |
| `holdRadiusMeters` | — | m | `150` | `20` | `150` | `1,000` | "Hold Position" loiter circle radius (fixed-wing aircraft can't hover). |

### B3. `TELEMETRY_CONFIG` — WS reconnect, blackbox recorder, collision/risk thresholds

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `wsReconnectBackoff.initialMs` | ms | `500` | `100` | `500` | `5,000` | Shared by both the MAVLink telemetry WS and the operational-sync WS. |
| `wsReconnectBackoff.maxMs` | ms | `10,000` | `2,000` | `10,000` | `60,000` | Ceiling on exponential reconnect backoff. |
| `wsReconnectBackoff.jitter` | ratio | `0.2` | `0` | `0.2` | `0.5` | Randomization fraction to avoid thundering-herd reconnects. |
| `blackbox.alertLogMax` | count | `100` | `20` | `100` | `1,000` | Recent-alert UI list cap (a "glance" list, not the full flight recorder). |
| `blackbox.recordMax` | samples | `20,000` | `1,000` | `20,000` | `100,000` | Flight-recorder position-sample cap per mission. |
| `blackbox.alertMax` | count | `20,000` | `1,000` | `20,000` | `100,000` | Flight-recorder alert cap. |
| `blackbox.sampleIntervalMs` | ms | `1,000` | `250` | `1,000` | `10,000` | Per-aircraft blackbox sample throttle. |
| `mock.alertCooldownMs` | ms | `8,000` | `1,000` | `8,000` | `60,000` | Minimum gap between repeat alerts of the same key (mock/MAVLink engine only). |
| `mock.staleRefreshIntervalMs` | ms | `1,000` | `250` | `1,000` | `5,000` | UI stale-telemetry refresh tick (mock engine only). |
| `ws.maxQueuedBuffers` | count | `2,048` | `256` | `2,048` | `8,192` | Max buffered inbound MAVLink messages before forced flush/drop — hot path, affects memory under a burst. |
| `ws.maxBuffersPerFrame` | count | `8` | `1` | `8` | `64` | Per-animation-frame decode batch size. Raising this trades smoother catch-up-after-burst for a larger single-frame CPU spike. |
| `ws.maxMessageBytes` | bytes | `2,097,152` (2 MiB) | `65,536` | `2 MiB` | `16 MiB` | Single WS message size cap. |
| `ws.maxQueueBytes` | bytes | `16,777,216` (16 MiB) | `1 MiB` | `16 MiB` | `64 MiB` | Queued-bytes cap before forced flush/drop. |
| `staleTimeoutMs` | ms | `15,000` | `3,000` | `15,000` | `60,000` | Aircraft telemetry staleness/eviction timeout (mock/MAVLink engine). `services/operationalState.js`'s own `STALE_STATE_MS` derives from this (`min(5000, staleTimeoutMs - 1)`) — changing this also shifts that derived value. |
| `trail.minDistanceMeters` | m | `1` | `0.1` | `1` | `10` | Minimum movement to record a new trail point. |
| `trail.stationaryPositionToleranceMeters` | m | `3` | `0.5` | `3` | `20` | Jitter tolerance while "stationary." |
| `trail.stationaryAltitudeToleranceFeet` | ft | `10` | `2` | `10` | `50` | Altitude jitter tolerance while stationary. |
| `trail.maxSampleGapMs` | ms | `5,000` | `1,000` | `5,000` | `30,000` | Max gap before a stationary point is re-recorded. |
| `collision.horizontalMeters` | m | `50` | `10` (never below your real minimum separation standard) | `50` | `500` | Safety-adjacent — this drives a real proximity alert. Coordinate any change with `fleetSafety.js`'s separation values and the backend's `SEPARATION_MIN_M`. |
| `collision.verticalMeters` | m | `30` | `5` | `30` | `300` | Same caution as above. |
| `thresholds.rtbBatteryPercent` | % | `15` | `5` | `15` | `40` | Battery % that should trigger RTB guidance. Operationally significant — too low risks a battery-out landing, too high triggers RTB prematurely. |
| `thresholds.lowSignalRssi` | RSSI | `30` | `10` | `30` | `70` | |
| `thresholds.lowFuelPercent` | % | `20` | `5` | `20` | `40` | |
| `thresholds.lowBatteryRiskPercent` | % | `20` | `5` | `20` | `40` | Feeds the risk *score*, deliberately separate from `rtbBatteryPercent` even though both are "battery-related" — don't merge them. |
| `risk.warningScore` | score | `50` | `20` | `50` | `80` | Composite risk score → "warning" level. |
| `risk.alarmScore` | score | `80` | `50` | `80` | `95` | Composite risk score → "critical" level. Must stay above `warningScore`. |

### B4. `MAVLINK_CONFIG` — real hardware command channel

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `ackTimeoutMs` | ms | `1,500` | `500` | `1,500` | `10,000` | MAVLink command ACK timeout — affects real hardware command retries. Too short on a lossy/high-latency link (e.g. long-range radio) causes spurious retries of commands the vehicle already received. |
| `commandRetries` | count | `2` | `0` | `2` | `5` | Retry count before giving up on a command. |

### B5. `HISTORY_CONFIG` — mission-timeline retention & IndexedDB persistence

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `sampleIntervalMs` | ms | `1,000` | `250` | `1,000` | `10,000` | Base per-aircraft snapshot cadence (auto-scaled down further for large fleets). |
| `maxSnapshotsPerMission` | count | `1,800` | `100` | `1,800` | `10,000` | Per-record snapshot cap. |
| `maxEvents` | count | `5,000` | `500` | `5,000` | `50,000` | In-memory event ring cap across all records. |
| `baseEventsPerRecord` | count | `500` | `50` | `500` | `5,000` | Per-record event budget base. |
| `eventsPerAircraft` | count | `50` | `5` | `50` | `500` | Per-aircraft event budget scaling (bulk dispatches to large swarms burst more events). |
| `maxEventsPerRecord` | count | `20,000` | `1,000` | `20,000` | `50,000` (IndexedDB structured-clone practical ceiling) | Hard per-record event ceiling. |
| `maxCommandsPerRecord` | count | `200` | `20` | `200` | `2,000` | Per-record command-history cap. |
| `maxSeenKeys` | count | `5,000` | `500` | `5,000` | `50,000` | Dedup-set bound for already-seen alert/operational-event keys. |
| `maxStoredRecords` | records | `50` | `5` | `50` | `500` | IndexedDB persisted record cap. |
| `maxPersistedHistoryBytes` | bytes | `33,554,432` (32 MiB) | `4 MiB` | `32 MiB` | `256 MiB` | Total persisted history size cap. |
| `maxPersistedRecordBytes` | bytes | `8,388,608` (8 MiB) | `1 MiB` | `8 MiB` | `64 MiB` | Single-record persisted size cap. |
| `saveDebounceMs` | ms | `750` | `100` | `750` | `5,000` | IndexedDB save debounce. |

### B6. `INTERACTION_CONFIG` — pointer/click/drag/snap tuning

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `doubleClickMs` | ms | `350` | `150` | `350` | `800` | Middle-click double-click window. |
| `doubleClickPx` | px | `12` | `2` | `12` | `40` | Double-click pixel tolerance. |
| `dragThresholdPx` | px | `4` | `1` | `4` | `20` | Pan-vs-click / click-vs-box-select threshold (shared by two consumers). |
| `targetHoverMarginPx` | px | `12` | `2` | `12` | `40` | Target/marker hover pick margin. |
| `hoverPickThrottleMs` | ms | `50` | `16` (~60Hz) | `50` | `200` | Mouse-move hover-pick throttle — hot loop, raising it too far makes hover feedback feel laggy. |
| `aircraftHitMarginPx` | px | `17` | `5` | `17` | `40` | Aircraft billboard hit margin — tied to `AircraftLayer.jsx`'s 34px icon width (half-width); if you change the icon size, update this too. |
| `pointHitMarginPx` | px | `16` | `5` | `16` | `40` | Target crosshair hit margin. |
| `cursorReadoutThrottleMs` | ms | `200` | `50` | `200` | `1,000` | Cursor lat/lng/elevation readout throttle. |
| `moveCommitThrottleMs` | ms | `32` (~30Hz) | `16` | `32` | `100` | Vertex-drag commit throttle — hot drag loop. |
| `closeHitPx` | px | `16` | `4` | `16` | `40` | "Close ring" hit-test pixel radius (measure tool + zone-draw tool, shared). |
| `fillPreviewThrottleMs` | ms | `120` | `30` | `120` | `500` | Area/zone fill-preview update throttle. |
| `snapThresholdPx` | px | `14` | `2` | `14` | `40` | Vertex snap pixel radius while drawing. |

### B7. `CAMERA_CONFIG` — camera tilt/zoom

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `tiltRateDegPerSec` | deg/s | `60` | `10` | `60` | `180` | Arrow-key camera tilt speed. |
| `minimumZoomDistanceMeters` | m | `50` | `5` | `50` | `500` | Camera min zoom-in distance to terrain — too low risks clipping through terrain geometry. |
| `defaultCenterRangeMeters` | m | `6,000` | `500` | `6,000` | `50,000` | Default camera "Center"/"Follow" zoom range. |
| `minCenterRangeMeters` | m | `300` | `50` | `300` | `2,000` | Floor for the zoom-adaptive Center/Follow range. |
| `maxCenterRangeMeters` | m | `400,000` | `50,000` | `400,000` | `2,000,000` | Ceiling for the same. |

### B8. `MAP_CONFIG` — terrain/imagery probing & LOD

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `terrainProbeTimeoutMs` | ms | `3,000` | `1,000` | `3,000` | `15,000` | Terrain endpoint availability probe timeout. |
| `imageryProbeTimeoutMs` | ms | `2,500` | `1,000` | `2,500` | `15,000` | Satellite imagery reachability probe timeout. |
| `imageryPrewarmDebounceMs` | ms | `180` | `50` | `180` | `1,000` | Imagery-prewarm queue debounce while the camera is moving. |
| `localTilesFallbackMaxLevel` | tile level | `20` | `10` | `20` | `20` | Local imagery max zoom without a manifest. |
| `onlineImageryMaxLevel` | tile level | `20` | `10` | `20` | `20` | Online satellite fallback max zoom. |
| `minimumRegionalTerrainLevel` | tile level | `4` | `0` | `4` | `10` | Min zoom for the regional/global terrain fallback split. |
| `cameraWidthFallbackPx` | px | `1,024` | `320` | `1,024` | `4,096` | Canvas-width fallback for zoom-level math when the real canvas size isn't yet known. |
| `prewarmMarginTiles` | tiles | `1` | `0` | `1` | `4` | Prewarm tile margin around the viewport. Raising this trades bandwidth for smoother panning. |
| `minFilterableTerrainLevel` | tile level | `2` | `2` (must stay ≤ terrain provider's own root-tile floor — do not lower without checking that) | `2` | `6` | Zoom floor below which the region filter never blocks tiles. |
| `terrainSampleCachePrecision` | decimal places | `5` | `3` | `5` | `7` | Cache-key rounding for terrain-sample lookups. Too coarse (below ~3) merges genuinely distinct points; too fine has diminishing cache-hit value. |

### B9. `UI_CONFIG` — misc UI timing

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `confirmActionTimeoutMs` | ms | `3,000` | `1,000` | `3,000` | `10,000` | Two-click confirm re-arm window. |
| `noticeTimeoutMs` | ms | `6,000` | `2,000` | `6,000` | `20,000` | Toast auto-dismiss. |
| `snapshotThrottleMs` | ms | `200` | `50` | `200` | `1,000` | Engine→React snapshot throttle — hot loop, don't set too low. |
| `hudClockTickMs` | ms | `1,000` | `250` | `1,000` | `5,000` | HUD clock display tick. |
| `alertStripMaxItems` | count | `6` | `2` | `6` | `20` | Visible alert-strip row count. |
| `alertStripPollIntervalMs` | ms | `500` | `100` | `500` | `2,000` | Alert-strip poll cadence. |
| `miniPreviewLimit` | count | `5` | `1` | `5` | `20` | Mini-list preview row cap (used in a couple of summary panels). |

### B10. `GCS_CONFIG`

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `defaultCoverageRadiusMeters` | m | `5,000` | `500` | `5,000` | `50,000` | New ground-control-station default coverage radius. |

### B11. `AIRCRAFT_LAYER_CONFIG` + `SWARM_COLOR_CACHE_MAX` — aircraft rendering

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `trailUpdateEveryNTicks` | ticks | `6` | `1` | `6` | `30` | Per-aircraft trail update stride — hot render loop. |
| `guidanceUpdateEveryNTicks` | ticks | `3` | `1` | `3` | `20` | Route-guidance overlay update stride. |
| `clusterUpdateEveryNTicks` | ticks | `5` | `1` | `5` | `20` | Clustering recompute stride. |
| `clusterCellPx` | px | `38` | `10` | `38` | `100` | Screen-space cluster cell size (real pixel-distance clustering, see engine/clustering.js) — close to the 34px billboard icon width, so a moving formation stays individually visible longer while a coincident/stacked group (e.g. parked Staging Zone aircraft) still merges reliably regardless of this value. |
| `clusterMinCount` | count | `3` | `2` | `3` | `20` | Minimum group size to cluster. `clusterMinCountSticky` (hysteresis) is always derived as `clusterMinCount - 1`, not independently configurable. |
| `SWARM_COLOR_CACHE_MAX` | entries | `500` | `50` | `500` | `5,000` | Shared cache-size cap for two independent Cesium `Color` object caches (`AircraftLayer.jsx`, `FleetTrailLayer.jsx`). |

### B12. `FLEET_TRAIL_LAYER_CONFIG` — swarm-level trail rendering

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `pushEveryNTicks` | ticks | `60` | `10` | `60` | `300` | Swarm-trail push stride. |
| `resetJumpMeters` | m | `5,000` | `1,000` | `5,000` | `50,000` | Centroid-jump threshold treated as "new mission." |
| `lodNearMeters` | m (camera height) | `15,000` | `1,000` | `15,000` | `100,000` | Near LOD band edge. |
| `lodFarMeters` | m (camera height) | `60,000` | `10,000` | `60,000` | `500,000` | Far LOD band edge — must stay above `lodNearMeters`. |
| `recentCapacity` | points | `900` | `100` | `900` | `5,000` | Dense recent-trail ring capacity per swarm. |
| `archiveCap` | points | `2,000` | `200` | `2,000` | `10,000` | Thinned archive cap before halving. |

### B13. `AIRPORTS_CONFIG` / `AIRPORT_LAYER_CONFIG` / `AIRSPACE_LAYER_CONFIG`

| Key | Env var | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `AIRPORTS_CONFIG.tileRootUrlDefault` | `VITE_AIRPORT_TILE_URL` | path/URL | `assets/airports-tiles` | N/A | — | N/A | Airport tile pyramid root. |
| `AIRPORTS_CONFIG.maxTileCache` | — | tiles | `6,000` | `1,000` | `6,000` | `20,000` | Exceeds the real pyramid's ~680-tile total — in practice never evicts. |
| `AIRPORTS_CONFIG.zoomHeightThresholdsMeters` | — | m (3-tier array) | `[5,000,000; 750,000; 150,000]` | N/A | — | N/A | Camera-height breakpoints mapping to zoom tiers 1-4; structural, edit as an array not a scalar. |
| `AIRPORT_LAYER_CONFIG.labelHeightThresholdMeters` | — | m | `60,000` | `10,000` | `60,000` | `500,000` | Camera height below which airport labels turn on. |
| `AIRPORT_LAYER_CONFIG.labelHeightHysteresisMeters` | — | m | `8,000` | `1,000` | `8,000` | `50,000` | Flicker-guard band around the threshold above. |
| `AIRPORT_LAYER_CONFIG.maxLabels` | — | count | `150` | `20` | `150` | `1,000` | Hard label cap regardless of zoom. |
| `AIRPORT_LAYER_CONFIG.hoverThrottleMs` | — | ms | `60` | `16` | `60` | `250` | Airport hover-pick throttle. |
| `AIRSPACE_LAYER_CONFIG.maxVisible` | — | count | `350` | `50` | `350` | `2,000` | Visible-airspace render cap. |

### B14. `CAMERA_FEED_CONFIG` / `EXPANDER_PANEL_CONFIG` / `MEASURE_CONFIG`

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `CAMERA_FEED_CONFIG.satelliteZoomLevel` | tile level | `17` | `10` | `17` | `20` | Close-in "UAV camera" zoom feel. |
| `CAMERA_FEED_CONFIG.maxTileRetries` | count | `2` | `0` | `2` | `5` | Tile-load retry count before the canvas fallback (total attempts = retries+1). |
| `CAMERA_FEED_CONFIG.clockTickMs` | ms | `1,000` | `250` | `1,000` | `5,000` | Camera-feed HUD clock tick. |
| `EXPANDER_PANEL_CONFIG.recordLimit` | count | `8` | `2` | `8` | `50` | Mission-history mini-list cap. |
| `EXPANDER_PANEL_CONFIG.eventLimit` | count | `60` | `10` | `60` | `500` | Event mini-list cap. |
| `MEASURE_CONFIG.minCircleRadiusMeters` | m | `1` | `0.1` | `1` | `10` | Min valid circle-measurement radius. |

### B15. `TIMELINE_VIEW_CONFIG` — mission timeline swim-lane view

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `defaultCommandDurationMs` | ms | `300,000` (5 min) | `30,000` | `300,000` | `3,600,000` | Default timeline-bar duration for a command with no explicit duration. |
| `pollIntervalMs` | ms | `1,000` | `250` | `1,000` | `5,000` | Timeline task poll cadence. |
| `initialWindowBeforeMs` | ms | `900,000` (15 min) | `60,000` | `900,000` | `3,600,000` | How far "before now" the initial/"jump to now" view window starts. |
| `initialWindowAfterMs` | ms | `2,700,000` (45 min) | `300,000` | `2,700,000` | `21,600,000` | How far "after now" it extends. |
| *(Tier-3, intentionally NOT in index.js — local to `MissionTimelineView.jsx`)* `MIN_VIEW_SPAN_MS`/`MAX_VIEW_SPAN_MS`/`TICK_INTERVALS_MS` | — | 2min / 24h / array | N/A | — | N/A | Pure UI-feel zoom-scale tuning, deliberately kept local — edit directly in the component if ever needed. |

### B16. `ROUTE_PREFLIGHT_CONFIG` / `ROUTE_PLANNING_CONFIG` / `FORMATION_CONFIG`

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `ROUTE_PREFLIGHT_CONFIG.minClearanceMeters` | m | `60` | `20` (safety floor — do not go lower without a real operational reason) | `60` | `500` | Minimum terrain clearance before a "danger" warning. Safety-adjacent. |
| `ROUTE_PLANNING_CONFIG.backendTimeoutMs` | ms | `90,000` | `30,000` | `90,000` | `300,000` | Route-planning abort timeout. Raised once already from 15s after real routes were observed taking 139–647s to plan — see the code's own history comment before lowering this again. Too low silently falls back to inferior client-side avoidance and risks duplicate backend missions. |
| `ROUTE_PLANNING_CONFIG.maxWaypointsResend` | count | `24` | `5` | `24` | `100` | Downsample cap before re-dispatching a backend-planned route as waypoints. Too low loses route fidelity; too high can break turn-radius planning on re-dispatch. |
| `FORMATION_CONFIG.defaultSpacingDeg` | deg | `0.0009` (~100m at the equator) | `0.0001` | `0.0009` | `0.01` | Default formation spacing — affects all formation flying if changed. |

### B17. `AUDIT_CONFIG` / `DIVE_PREDICTION_CONFIG` / `OPERATIONAL_STATE_CONFIG`

| Key | Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `AUDIT_CONFIG.fleetMaxEvents` | events | `500` | `50` | `500` | `5,000` | Fleet audit-log cap. |
| `AUDIT_CONFIG.drawingMaxEvents` | events | `100` | `20` | `100` | `1,000` | Drawing audit-log cap. |
| `DIVE_PREDICTION_CONFIG.angleDeg` | deg | `25` | `10` | `25` | `60` | Assumed dive angle for prediction — an operational assumption, not a physics constant. |
| `DIVE_PREDICTION_CONFIG.minSpeedKmh` | km/h | `5` | `1` | `5` | `30` | Minimum speed for dive-prediction validity. |
| `OPERATIONAL_STATE_CONFIG.eventLimit` | events | `5,000` | `500` | `5,000` | `50,000` | Raw operational-event stream ring cap — a *different* concern from `HISTORY_CONFIG.maxEvents` even though both happen to default to 5,000 today; kept as separate keys deliberately. |
| `OPERATIONAL_STATE_CONFIG.maxCommandHistory` | commands | `2,000` | `200` | `2,000` | `20,000` | Command-history cap for the operational sync client. |

---

## Env vars not read through `config/index.js` at all (documented only in `.env.example`)

These are read directly by their consuming module via `import.meta.env` and have
no numeric Min/Mid/Max — they're identity/URL/secret/feature-flag values. Full
explanation of each lives in `Code/frontend/.env.example`.

| Env var | Purpose |
|---|---|
| `VITE_TELEMETRY_ENGINE` | `mock` (default) vs `backend` — the single most important switch in the app. |
| `VITE_TELEMETRY_WS_URL` | Mock-engine gateway WS target. |
| `VITE_MAVLINK_COMMANDS_ENABLED` | Safety gate for real flight commands — disabled unless explicitly set `true`. |
| `VITE_GCS_SYSTEM_ID` / `VITE_GCS_COMPONENT_ID` | This app's own MAVLink system/component identity. |
| `VITE_GLOBAL_TERRAIN_URL` / `VITE_CESIUM_ION_TOKEN` / `VITE_GLOBAL_TERRAIN_HEIGHT_DATUM` / `VITE_TERRAIN_SAMPLE_LEVEL` | Terrain source configuration. |
| `VITE_AIRSPACE_GEOJSON_URL` / `VITE_OPENAIP_API_KEY` | Airspace overlay data source. |
| `VITE_OPERATIONAL_API_URL` / `VITE_OPERATIONAL_WS_URL` / `VITE_OPERATIONAL_API_TOKEN` / `VITE_OPERATIONAL_WORKSPACE_ID` | Operational-sync client — falls back to `VITE_BACKEND_API_URL`/`VITE_BACKEND_WS_URL` when unset. |
| `VITE_TRAIL_POINT_LIMIT` | Mock-engine per-aircraft trail point cap (clamped 20–5,000, default 600). |

---

*This file documents the configuration surface as of the centralization pass
completed in this session. If you add a new configurable value anywhere in the
frontend or `Code/proxy`, add it here too — that's the whole point of having one
entry point.*
