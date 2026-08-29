# Backend Configuration Reference

This documents every key reachable from the single backend configuration entry
point, **`Code/backend/config.py`** — `get_backend_config()` (cached singleton)
or `load_backend_config(env)` (fresh load from an explicit mapping, e.g. in
tests). It composes two already-correct, pre-existing config modules by import
rather than duplicating them (`uav/config.py`'s `PlannerConfig`, `kinematik/alarms/config.py`'s
alarm thresholds) — both are documented here too, since they're part of what
`get_backend_config()` returns, but their *own* files remain the place to
actually edit them.

**How to read the Min/Mid/Max columns:** "Mid" is the shipped default unless
noted otherwise. "Min"/"Max" are safe operating bounds for a Tier-1 *operational*
value. For values that are physical/vehicle characteristics, protocol-derived
constants, or pure domain rules, Min/Mid/Max doesn't meaningfully apply — those
rows say **N/A** and explain why (changing them changes what the simulated
vehicle *is*, not how the system is *tuned*).

**Restart requirement:** every field is read once at process startup
(`get_backend_config()` caches after first call). Changing any env var requires
**restarting the backend process** — there is no hot-reload. A few
cross-field invariants are enforced by `BackendConfig.validate()` at load time
(noted below); an invalid combination fails the process at startup with a clear
message rather than misbehaving at runtime.

**Validation note:** every numeric field is parsed via `_parse_int`/`_parse_float`
with a `min_value` floor (raises `ValueError` naming the bad env var if
violated) — except the handful called out below as still using bare parsing.
An **independent audit of this centralization work** (see
`.claude/config_centralization_AUDIT.md`) found two validation-related issues
worth knowing before you rely on these bounds operationally:
- `PLANNING_POOL_WORKERS` / `PLANNING_MAX_TASKS_PER_CHILD` now **reject** (rather
  than silently clamp to 1, the pre-refactor behavior) a value of `0` or
  negative. This is arguably better ("fail clearly"), but if you depended on
  the old silently-clamped behavior, be aware it changed.
- Everywhere else in this file, an invalid value fails loudly at startup — this
  is the intended behavior.

---

## 1. `ServerConfig` — `kinematik/main.py` bootstrap + `Dockerfile`

| Key | Env var | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `port` | `PORT` | int | `8000` | `1` | `8000` | `65,535` | **Not actually read by `main.py` itself** — there's no `if __name__=="__main__": uvicorn.run(...)` block; the process is always launched externally (`uvicorn main:app --port $PORT`, or the Dockerfile's `CMD`). This field exists so the documented default is reviewable next to everything else; the Dockerfile's own `ENV PORT=8000` is the actual runtime authority in a container. |
| `max_request_body_bytes` | `MAX_REQUEST_BODY_BYTES` | bytes | `2,097,152` (2 MiB) | `1,024` (hard floor, enforced via an outer `max(1024, ...)` clamp — cannot be set below this) | `2 MiB` | `50 MiB` | Rejects oversized HTTP request bodies with a 413 before FastAPI even parses them. Raise if you expect legitimately large mission payloads (e.g. very dense restricted-area polygons); keep well below your reverse proxy's own body-size limit if one exists in front of this. |

## 2. `SecurityConfig` — CORS + operational API auth

**⚠️ Two fields here preserve pre-existing, not-yet-hardened defaults exactly as
they were before centralization — they are visible/reviewable now, not fixed.**

| Key | Env var | Type/Unit | Default | Min | Mid (recommended for anything beyond local dev) | Max | Notes |
|---|---|---|---|---|---|---|---|
| `cors_allow_origins` | `CORS_ALLOW_ORIGINS` | comma-separated list | `("*",)` | N/A | **an explicit comma-separated allow-list of your real frontend origin(s)**, e.g. `https://gcs.example.com` | N/A | **Risk, preserved as-is.** Wildcard + `allow_credentials=True` (below) is a known-bad CORS combination — it effectively trusts any origin that asks. Lock this down for anything beyond local development. |
| `cors_allow_credentials` | `CORS_ALLOW_CREDENTIALS` | bool | `True` | N/A | `True` only if you've also locked down `cors_allow_origins` above | N/A | Same risk pairing as above. |
| `cors_allow_methods` | `CORS_ALLOW_METHODS` | comma-separated list | `("*",)` | N/A | `"*"` is fine here (methods are low-risk compared to origins) | N/A | |
| `cors_allow_headers` | `CORS_ALLOW_HEADERS` | comma-separated list | `("*",)` | N/A | `"*"` is fine, or an explicit list if you want to be strict | N/A | |
| `operational_api_token` | `OPERATIONAL_API_TOKEN` | secret string | `None` (**auth-open** if unset) | N/A | **set a real, high-entropy token** for anything beyond local development | N/A | **Risk, preserved as-is.** Every `/operational/*` HTTP+WS endpoint is completely unauthenticated when this is unset. This is the single highest-priority item to configure before exposing this backend beyond localhost. Never commit a real value to source control — set it via your deployment's secret-management mechanism, not a checked-in `.env` file. |

## 3. `PlanningPoolConfig` — mission-planning worker pools (`kinematik/state.py`, `worker_lifecycle.py`)

| Key | Env var | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `max_workers` | `PLANNING_POOL_WORKERS` | int (workers) | derived (see note) | `1` | `4`–`7` | `12` | **~0.5-0.7 GB RAM per warmed worker** (measured 2026-08-07 against the real regional catalog — a stale prior comment claimed ~1.7GB, which this measurement disproved). Default is no longer a flat `min(2, cpu_count)` or a flat "50% of total RAM" split — `config.py#_default_planning_pool_workers` derives it from `cpu_count` and `(total_RAM_GB - RESERVED_FOR_OTHER_APPS_GB) // PER_WORKER_MEMORY_BUDGET_GB` (reserve defaults to 8GB for OS/browser/IDE/frontend dev server, budget 1GB/worker — safely above the measured 0.5-0.7GB range), floor `2`, ceiling `12`, capped by `cpu_count`. On the reference dev machine (i5-14500, 14C/20T, 15.7GB RAM) this now derives **7** workers. Set this env var directly to override the derived value either way. Note: currently rejects `0` or negative rather than clamping (see the header note above). |
| `max_tasks_per_child` | `PLANNING_MAX_TASKS_PER_CHILD` | int (tasks) | `8` | `1` | `8` | `100` | Recycles a worker after this many tasks as a leak mitigation. Lower = more frequent (costly) worker respawns but tighter leak containment; higher = fewer respawns but a slow leak has more room to grow before being cleared. |
| `prefetch_max_pending` | — (derived, always = `max_workers`) | int | = `max_workers` | N/A | — | N/A | Not independently configurable — exists as its own field only because other modules import it under this name. |
| `followed_route_max_workers` | `FOLLOWED_ROUTE_POOL_WORKERS` | int (workers) | `2` | `1` | `2` | `8` | Separate, smaller `ThreadPoolExecutor` for followed-route preview computation (lighter-weight than full mission planning). |
| `followed_route_max_pending` | `FOLLOWED_ROUTE_MAX_PENDING` | int (jobs) | `8` | `1` | `8` | `64` | Cap on pending followed-route preview jobs. |
| `worker_parent_poll_seconds` | `PLANNING_WORKER_PARENT_POLL_SECONDS` | float (s) | `0.5` | `0.05` | `0.5` | `5.0` | POSIX parent-death watchdog poll interval inside each spawned planning worker (Windows uses a blocking wait instead, ignoring this). Lower = faster orphan-worker cleanup, marginally more CPU wakeups; higher = slower cleanup. Also read directly by `worker_lifecycle.py` (deliberately, without importing `config.py` — see that file's own comment on why) using the same env var name/default, so keep them in sync if you ever change this. |

## 4. `OperationalConfig` — authoritative operational-state subsystem

**Cross-field invariant enforced at startup:** `runtime_owner_lease_seconds` must
be strictly greater than `runtime_publish_interval_seconds` — violating this
raises a clear `ValueError` before the app starts (an active runtime owner's
entries could otherwise expire between publishes).

| Key | Env var | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `store_path` | `OPERATIONAL_STORE_PATH` | file path | `<repo>/kinematik/runtime/operational_state.db` | N/A | — | N/A | SQLite file location. Point this at a persistent volume in any containerized/multi-instance deployment (see `docker-compose.yml`'s `operational-state` volume for the reference pattern). |
| `event_retention` | `OPERATIONAL_EVENT_RETENTION` | int (events) | `512` | `50` | `512` | `5,000` | Events retained per workspace after trim. |
| `command_retention` | `OPERATIONAL_COMMAND_RETENTION` | int (rows) | `10,000` | `500` | `10,000` | `100,000` | Idempotency command-result rows kept. |
| `max_replay_events` | `OPERATIONAL_MAX_REPLAY_EVENTS` | int (events) | `256` | `10` | `256` | `2,000` | Max events replayed on reconnect before falling back to a full snapshot. |
| `max_snapshot_bytes` | `OPERATIONAL_MAX_SNAPSHOT_BYTES` | bytes | `2,097,152` (2 MiB) | `262,144` (256 KiB) | `2 MiB` | `32 MiB` | Hard cap on serialized snapshot size. Too low rejects legitimately large fleets — raise if you operate with many hundreds of aircraft/drawings simultaneously. |
| `max_event_state_bytes` | `OPERATIONAL_MAX_EVENT_STATE_BYTES` | bytes | `524,288` (512 KiB) | `65,536` | `512 KiB` | `4 MiB` | Threshold above which an event's inline state is omitted (forces a full snapshot instead). |
| `max_fleet_entities` | `OPERATIONAL_MAX_FLEET_ENTITIES` | int | `5,000` | `100` | `5,000` | `50,000` | Payload array-size cap for fleet-replace mutations. |
| `max_drawings` | `OPERATIONAL_MAX_DRAWINGS` | int | `5,000` | `100` | `5,000` | `50,000` | Payload array-size cap for drawing-replace mutations. |
| `max_runtime_entities` | `OPERATIONAL_MAX_RUNTIME_ENTITIES` | int | `5,000` | `100` | `5,000` | `50,000` | Payload array-size cap for runtime-replace mutations. |
| `max_commands` | `OPERATIONAL_MAX_COMMANDS` | int | `2,000` | `100` | `2,000` | `20,000` | Shared by the operational store's own retention AND the runtime snapshot's `commands[-N:]` slice — one field, two consumers (deliberately consolidated). |
| `max_trail_points` | `OPERATIONAL_MAX_TRAIL_POINTS` | int (points) | `100,000` | `5,000` | `100,000` | `1,000,000` | Total trail points cap across all aircraft. |
| `runtime_owner_lease_seconds` | `OPERATIONAL_RUNTIME_OWNER_LEASE_SECONDS` | float (s) | `5.0` | just above `runtime_publish_interval_seconds` (enforced) | `5.0` | `60.0` | TTL for stale multi-instance runtime-owner entries. |
| `hub_max_client_queue` | `OPERATIONAL_HUB_MAX_CLIENT_QUEUE` | int (events) | `256` | `16` | `256` | `2,000` | Per-subscriber WS queue size before a forced resync. |
| `runtime_publish_interval_seconds` | `OPERATIONAL_RUNTIME_PUBLISH_INTERVAL_SECONDS` | float (s) | `1.0` | `0.1` | `1.0` | `10.0` | Cadence publishing the live runtime snapshot into the store. Must stay below `runtime_owner_lease_seconds` (enforced). |
| `runtime_trail_points_per_aircraft` | `OPERATIONAL_RUNTIME_TRAIL_POINTS_PER_AIRCRAFT` | int (points) | `40` | `5` | `40` | `500` | Per-aircraft trail deque length in the runtime snapshot. |
| `runtime_route_points_per_mission` | `OPERATIONAL_RUNTIME_ROUTE_POINTS_PER_MISSION` | int (points) | `500` | `50` | `500` | `5,000` | Per-mission route waypoint cap in the runtime snapshot. |
| `runtime_planned_route_points_total` | `OPERATIONAL_RUNTIME_PLANNED_ROUTE_POINTS_TOTAL` | int (points) | `3,750` | `500` | `3,750` | `20,000` | Shared point budget across active missions (planned route). |
| `runtime_followed_route_points_total` | `OPERATIONAL_RUNTIME_FOLLOWED_ROUTE_POINTS_TOTAL` | int (points) | `1,250` | `200` | `1,250` | `10,000` | Shared point budget across active missions (followed route). |
| `runtime_instance_id` | `OPERATIONAL_INSTANCE_ID` | string | `<hostname>:<pid>` | N/A | — | N/A | Multi-instance runtime ownership identity. Set explicitly (e.g. `backend-a`/`backend-b`) in any multi-instance deployment — see `docker-compose.yml`. |
| `workspace_id` | `OPERATIONAL_WORKSPACE_ID` | string | `"default"` | N/A | — | N/A | Workspace the runtime loop publishes into. **Note:** `kinematik/operational_contract.py`'s `OperationalMutation.workspace_id` Pydantic field independently hardcodes the same `"default"` literal — the two aren't wired together, so if you ever change this env var's default in code, update that file too (flagged in the independent audit, `.claude/config_centralization_AUDIT.md`). |
| `watch_poll_interval_seconds` | `OPERATIONAL_WATCH_POLL_INTERVAL_SECONDS` | float (s) | `0.25` | `0.05` | `0.25` | `2.0` | Cross-process operational DB revision poll interval (how fast one instance notices another instance's writes). |

## 5. `TimelineConfig` — durable operator task ledger (`timeline_store.py`)

**Cross-field invariant enforced at startup:**
`min_duration_seconds ≤ default_duration_seconds ≤ max_duration_seconds`.

| Key | Env var | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `store_path` | `TIMELINE_STORE_PATH` | file path | `<repo>/kinematik/missions/timeline_tasks.json` | N/A | — | N/A | Point at a persistent volume in production. |
| `max_tasks` | `TIMELINE_MAX_TASKS` | int | `1,000` | `50` | `1,000` | `10,000` | Active timeline task capacity. |
| `max_task_value_bytes` | `TIMELINE_MAX_TASK_VALUE_BYTES` | bytes | `262,144` (256 KiB) | `16 KiB` | `256 KiB` | `2 MiB` | Per-field (params/result) JSON size cap. |
| `max_store_bytes` | `TIMELINE_MAX_STORE_BYTES` | bytes | `33,554,432` (32 MiB) | `1 MiB` | `32 MiB` | `256 MiB` | Aggregate on-disk store budget — triggers pruning above this. |
| `max_error_chars` | `TIMELINE_MAX_ERROR_CHARS` | chars | `4,096` | `256` | `4,096` | `32,768` | Truncates stored error strings. |
| `claim_lease_seconds` | `TIMELINE_CLAIM_LEASE_SECONDS` | float (s) | `300.0` (5 min) | `30.0` | `300.0` | `3,600.0` | Dispatcher claim TTL before a claimed task reverts to READY. Must comfortably exceed realistic dispatch time. |
| `default_duration_seconds` | `TIMELINE_DEFAULT_DURATION_SECONDS` | float (s) | `300.0` | = `min_duration_seconds` floor | `300.0` | = `max_duration_seconds` ceiling | Default task duration when none is specified. |
| `min_duration_seconds` | `TIMELINE_MIN_DURATION_SECONDS` | float (s) | `1.0` | `0.1` | `1.0` | — | |
| `max_duration_seconds` | `TIMELINE_MAX_DURATION_SECONDS` | float (s) | `86,400.0` (24h) | — | `86,400.0` | `604,800.0` (1 week) | |
| `persist_retry_attempts` | `TIMELINE_PERSIST_RETRY_ATTEMPTS` | int | `30` | `5` | `30` | `100` | **Windows/OneDrive-specific workaround** for a transient file-lock during atomic `os.replace()` — see project memory on OneDrive file-lock flakiness. If this deployment's working tree is *not* under a OneDrive-synced folder, you can safely lower this. |
| `persist_retry_delay_seconds` | `TIMELINE_PERSIST_RETRY_DELAY_SECONDS` | float (s) | `0.1` | `0.01` | `0.1` | `1.0` | Delay between the retries above. |

## 6. `TelemetryConfig` — WS telemetry broadcast

| Key | Env var | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `route_packet_max_display_points` | `TELEMETRY_ROUTE_PACKET_MAX_DISPLAY_POINTS` | points | `60,000` | `1,000` | `60,000` | `200,000` | Downsample cap for route-display packet encoding (GPLN wire format). |
| `tick_seconds` | `TELEMETRY_TICK_SECONDS` | float (s) | `0.05` (20Hz) | `0.02` (50Hz) | `0.05` (20Hz) | `0.2` (5Hz) | WS telemetry broadcast cadence. **Deliberately decoupled** from `SimulationConfig.tick_seconds` (physics runs at 50Hz regardless of wire cadence) — lower this for smoother-looking movement at the cost of more bandwidth/CPU; do not "fix" it to match the simulation tick, that decoupling is intentional. |
| `slow_field_every_n_ticks` | — (derived: `round(1/tick_seconds)`) | ticks | derived (`20` at default) | N/A | — | N/A | Throttles "slow" telemetry fields (battery/fuel/wind) to ~1Hz regardless of `tick_seconds`. Not independently settable. |

## 7. `SimulationConfig` — 50Hz physics loop + sim-clock/debug bookkeeping

| Key | Env var | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `tick_seconds` | `SIM_TICK_SECONDS` | float (s) | `0.02` (50Hz) | `0.01` (100Hz) | `0.02` (50Hz) | `0.1` (10Hz) | Simulation loop wake period. Deliberately decoupled from `TelemetryConfig.tick_seconds` — see that entry. |
| `max_substep_seconds` | `SIM_MAX_SUBSTEP_SECONDS` | float (s) | `0.05` | `0.01` | `0.05` | `0.2` | Integration substep cap at high time-scale, for controller stability. |
| `time_scale_min` | `SIM_TIME_SCALE_MIN` | multiplier | `0.1` | `0.01` | `0.1` | `1.0` | Lower bound for `POST /sim/time`'s speed multiplier (slow-motion). Must stay strictly below `time_scale_max` (enforced). |
| `time_scale_max` | `SIM_TIME_SCALE_MAX` | multiplier | `50.0` | `1.0` | `50.0` | `200.0` | Upper bound (fast-forward). |
| `debug_packet_capture_enabled` | `DEBUG_PACKET_CAPTURE` | bool (quirky!) | `False` (i.e. unset or literal `"0"`) | N/A | `False` in production | N/A | **Preserved quirk, not a real boolean parser:** *any* value other than the literal string `"0"` enables capture — including `"false"`. Setting `DEBUG_PACKET_CAPTURE=false` actually **turns it on**. Use `"0"` to disable, anything else (including `"1"` or `"true"`) to enable. Enabling costs ~34% extra per-tick CPU (measured) — leave off in production, use only for active debugging. |
| `mission_orphan_grace_seconds` | `MISSION_ORPHAN_GRACE_SECONDS` | float (s) | `60.0` | `5.0` | `60.0` | `600.0` | Grace period before an orphaned mission (client disconnected mid-dispatch) is cleaned up. |
| `mission_packet_log_max_entries` | `MISSION_PACKET_LOG_MAX` | entries | `200` | `20` | `200` | `2,000` | Bounded packet-capture debug ring buffer per mission (only relevant when `debug_packet_capture_enabled` is on). |
| `mission_request_log_max_entries` | `MISSION_REQUEST_LOG_MAX` | entries | `200` | `20` | `200` | `2,000` | Bounded `/debug/missions` request-history dict. |
| `command_log_max_per_mission` | `COMMAND_LOG_MAX_PER_MISSION` | entries | `50` | `10` | `50` | `500` | Bounded per-mission command-history deque (feeds the Timeline swim-lane view). |

## 8. `UavPathsConfig` — routing engine artifact locations & profile selection

| Key | Env var | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `uav_root` | `UAV_ROOT` | dir path | `<repo>/Code/backend` | N/A | — | N/A | Root for all artifact-relative paths below. |
| `store_path` | `UAV_STORE` | file path | `<repo>/database/graph_db.db` | N/A | — | N/A | Legacy single-region store used only when `UAV_PROFILE=turkey`; global mode selects each region's `store_v2.db` from `artifact_dir`. |
| `dem_dir` | `UAV_DEM_DIR` | dir path | `<uav_root>/COP90_hh_subset_34N_43N_24E_45E` | N/A | — | N/A | Copernicus GLO-90 DEM tile directory. |
| `profile` | `UAV_PROFILE` | enum string | `"global"` | N/A | — | N/A | `"global"` selects the regional catalog by request. `"turkey"` is the explicit legacy single-region rollback; `"resident_demo"` and custom region ids remain supported. |
| `region_bbox` | `UAV_REGION_BBOX` | `"west,south,east,north"` | `""` | N/A | — | N/A | Required only for custom single-region profiles; unused by `global`, `turkey`, and `resident_demo`. |
| `artifact_dir` | `UAV_ARTIFACT_DIR` | dir path | `<uav_root>/database/skypath_data` | N/A | — | N/A | Authoritative regional bundle root. Global startup fails if it contains no usable manifests or an incomplete bundle. |
| `region_pool_max_open` | `UAV_REGION_POOL_MAX_OPEN` | int (regions) | `1` | `1` | `4` | `20` | Unpinned regional runtimes retained by the global-mode LRU pool. Active cross-region legs may temporarily exceed this count. Raise only with measured memory headroom. |
| `resident_binary`/`resident_manifest`/`resident_lower_bound` | `UAV_RESIDENT_BINARY`/`UAV_RESIDENT_MANIFEST`/`UAV_RESIDENT_LOWER_BOUND` | file paths | `artifacts/demo_erciyes_resident.*` | N/A | — | N/A | `resident_demo` profile artifact paths. |
| `canonical_terrain_binary`/`canonical_terrain_manifest` | `UAV_CANONICAL_TERRAIN_BINARY`/`UAV_CANONICAL_TERRAIN_MANIFEST` | file paths | `artifacts/turkey_canonical_terrain_v1.*` | N/A | — | N/A | Canonical terrain mosaic (avoids runtime GeoTIFF/reprojection cost when present). |
| `turkey_resident_binary`/`turkey_resident_manifest`/`turkey_resident_lower_bound` | `UAV_TURKEY_RESIDENT_BINARY`/`UAV_TURKEY_RESIDENT_MANIFEST`/`UAV_TURKEY_RESIDENT_LOWER_BOUND` | file paths | `artifacts/turkey_canonical_resident.*` | N/A | — | N/A | Turkey resident-mmap bridge artifact paths (fast-path corridor merging). |
| `precomputed_csr_dir` | `UAV_PRECOMPUTED_CSR_DIR` | dir path | `""` (disabled) | N/A | — | N/A | Enable by pointing at a precomputed CSR tile directory to skip lazy on-demand tile building. |
| `precomputed_csr_max_open_artifacts` | `UAV_PRECOMPUTED_CSR_MAX_OPEN_ARTIFACTS` | count | `4` | `1` | `4` | `32` | LRU cap on mmap'd precomputed CSR artifacts. |
| `warm_bbox` | `UAV_WARM_BBOX` | `"latmin,lonmin,latmax,lonmax"` | `40.5,28.0,41.4,29.9` (Istanbul/Marmara) | N/A | — | N/A | Region proactively cache-warmed at startup. Set to your deployment's primary area of operations. |
| `route_cache_max_bytes` | `UAV_ROUTE_CACHE_MAX_BYTES` | bytes | `134,217,728` (128 MiB) | `16 MiB` | `128 MiB` | `1 GiB` | LRU cache for repeated `/plan` results. |
| `route_cache_max_items` | `UAV_ROUTE_CACHE_MAX_ITEMS` | count | `32` | `4` | `32` | `256` | Item-count companion cap to the byte budget above. |
| `prefetch_max_area_m2` | `UAV_PREFETCH_MAX_AREA_M2` | m² | `2,500,000,000` (2,500 km²) | `100,000,000` | `2.5e9` | `1e10` | Background prefetch (zone/route) upper area budget. Shared by two consumers that used to be two separate identical literals. |
| `takeoff_line_switch_m` | `UAV_TAKEOFF_LINE_SWITCH_M` | m | `1,000.0` | `100` | `1,000` | `5,000` | Formation phase-transition distance, takeoff side. |
| `terminal_line_switch_m` | `UAV_TERMINAL_LINE_SWITCH_M` | m | `3,000.0` | `500` | `3,000` | `10,000` | Formation phase-transition distance, landing side. |
| *(not centralized — see audit)* `UAV_ALT_TABLE` / `UAV_ALT_MANIFEST` | env, read directly by `uav/alt_disk.py` | file paths | unset (uses caller-supplied default) | N/A | — | N/A | One-line rollback key for the ALT landmark artifact — set to roll forward to a new table, unset to roll back. Not yet mirrored in this dataclass (flagged in the independent audit); functions correctly today, just not reviewable from `config.py` itself. |

## 9. `GlobalRoutingConfig` — active cross-region coordinator (`UAV_PROFILE=global`)

| Key | Env var | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `max_portal_candidates` | `GLOBAL_ROUTING_MAX_PORTAL_CANDIDATES` | count | `5` | `1` | `5` | `20` | Candidate cross-region portal points evaluated per hop. |
| `portal_capture_radius_m` | `GLOBAL_ROUTING_PORTAL_CAPTURE_RADIUS_M` | m | `3,000.0` | `500` | `3,000` | `10,000` | Capture radius around a chosen portal waypoint. |
| `max_hops` | `GLOBAL_ROUTING_MAX_HOPS` | count | `5` | `1` | `5` | `20` | Max region-to-region hops in a cross-region search. |
| `terrain_sample_pad_m` | `GLOBAL_ROUTING_TERRAIN_SAMPLE_PAD_M` | m | `2,000.0` | `500` | `2,000` | `10,000` | Padding around terrain sampling at a region-portal boundary. |

## 10. `ValidationLimitsConfig` — mission payload validation

| Key | Env var | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `max_restricted_area_vertices` | `MISSION_MAX_RESTRICTED_AREA_VERTICES` | vertices | `5,000` | `100` | `5,000` | `50,000` | Cap on total NFZ coordinate vertices per mission. |
| `max_fleet_size` | `MISSION_MAX_FLEET_SIZE` | aircraft | `200` | `1` | `200` | `1,000` | **Explicitly a "prototype backend" limit** per the code's own error message — likely the first thing to raise for a larger-scale deployment. Coordinate with the frontend's `BACKEND_CONFIG.maxAircraftPerMission` (see frontend reference) if you change this. |
| `max_restricted_areas_per_request` | `MISSION_MAX_RESTRICTED_AREAS_PER_REQUEST` | count | `100` | `10` | `100` | `1,000` | Pydantic `Field(max_length=...)` cap. |
| `max_waypoints_per_request` | `MISSION_MAX_WAYPOINTS_PER_REQUEST` | count | `500` | `10` | `500` | `5,000` | " |
| `max_client_aircraft_ids` | `MISSION_MAX_CLIENT_AIRCRAFT_IDS` | count | `200` | `1` | `200` | `1,000` | Should track `max_fleet_size` above. |
| `default_checkpoint_capture_radius_m` | `MISSION_DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M` | m | `25.0` | `1` | `25` | `5,000` | Default when a request omits `checkpoint_capture_radius_m`. Lowered 2026-08-07 from 250m (too loose — let a UAV "capture" a checkpoint from most of a leg away). Keep in sync with the frontend's `missionConstraints.js` `DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M` (same value today, not shared code). |
| `formation_default_slot_spacing_m` | `FORMATION_DEFAULT_SLOT_SPACING_M` | m | `15.0` | must stay comfortably above `AlarmThresholdsRef.separation_min_m` (currently `8.0`, see §13) | `15.0` | `100.0` | Default inter-aircraft formation slot spacing. Too close to the alarm threshold produces false `SEPARATION_BREACH` alarms during entirely normal formation flight. |

## 11. `UavEngineConfig` — routing/terrain engine internals (`uav/` package)

Most fields here are **mirrors**: the `uav/` package deliberately stays
self-contained (no reverse dependency on this kinematik-level `config.py`), so
the *authoritative* env-var read still lives inside the relevant `uav/*.py`
file itself — this dataclass exists purely so a reviewer sees the current value
side-by-side with everything else in one place. A few fields are genuinely wired
through (marked below).

| Key | Env var | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `resident_derived_cache_budget_bytes` | `UAV_RESIDENT_DERIVED_CACHE_BYTES` | bytes | `536,870,912` (512 MiB) | `16 MiB` (`resident_derived_cache_budget_min_bytes`, enforced via `max()`) | `512 MiB` | `4 GiB` | Per-worker LRU byte budget for derived tile arrays in `uav/resident.py`. Multiplies by `PlanningPoolConfig.max_workers` for total memory impact. |
| `resident_derived_cache_budget_min_bytes` | — (no env override, hardcoded floor) | bytes | `16,777,216` (16 MiB) | N/A | — | N/A | Floor applied via `max()` to the field above. |
| `resident_zone_edge_mask_cache_max_entries` | `UAV_RESIDENT_ZONE_EDGE_MASK_CACHE_MAX_ENTRIES` | entries | `48` | `8` | `48` | `500` | Per-tile LRU cap for the zone edge-block mask cache. Wired through (this one is genuinely read by `uav/resident.py`, not just mirrored). |
| `resident_zone_soft_penalty_cache_max_entries` | `UAV_RESIDENT_ZONE_SOFT_PENALTY_CACHE_MAX_ENTRIES` | entries | `192` | `16` | `192` | `2,000` | Per-tile LRU cap for the soft-NFZ penalty cache. Also genuinely wired through. |
| `resident_endpoint_index_max_cached_tiles` | — (mirror only, no env override) | tiles | `64` | N/A | — | N/A | LRU cap on cached per-tile cKDTree endpoint indices — single internal use in `uav/resident.py`, no existing call-site parameter to thread a config value through without a constructor signature change. Edit the literal directly if needed. |
| `terrain_chunk_cells` | — (mirror only, **do not make this env-configurable**) | cells | `1,024` | N/A | — | N/A | DEM chunk tiling granularity (1024 cells × 90m = 92.16km chunks). Changing this **breaks cache-key alignment** with any already-cached terrain chunks on disk — a hardcoded constant by design, not an oversight. |
| `terrain_chunk_cache_max_entries` | `UAV_TERRAIN_CHUNK_CACHE_MAX_ENTRIES` | chunks | `64` (~256 MiB/worker) | `8` | `64` | `500` | Resident terrain-chunk LRU cap. Genuinely wired through. |
| `terrain_dem_source_cache_max` | `UAV_TERRAIN_DEM_SOURCE_CACHE_MAX` | handles | `32` | `4` | `32` | `256` | Open GeoTIFF source-handle LRU cap. Genuinely wired through. |
| `tileprovider_cache_budget_bytes` / `tileprovider_graph_cache_budget_bytes` | — (mirror only, **flagged dead/legacy**) | bytes | `2 GiB` / `1 GiB` | N/A | — | N/A | `SQLiteTileProvider`'s own constructor defaults — **never actually reached** in the wired code path (the real runtime values always come from `PlannerConfig.tile_cache_budget_bytes`/`graph_cache_budget_bytes`, 512/256 MiB — see §12). Mirrored here only so this discrepancy is visible; don't tune these expecting an effect. |
| `service_union_tile_budget` | `UAV_SERVICE_UNION_TILE_BUDGET` | tiles | `40` (~2.4 GB, ~60MB/tile) | `10` | `40` | `100` | Max tiles resident in a cold-loaded union region — a direct, large memory lever. Genuinely wired through (`uav/service.py`'s `PlannerService` class attribute). |
| `search_mode` | `UAV_SEARCH_MODE` | enum (`"merged"`/`"tile_native"`) | `"merged"` | N/A | `"merged"` | N/A | Selects the merged-graph vs. tile-native A* search engine. Mirror only — read directly by `uav/service.py`. |

## 12. `PlannerConfig` (composed from `uav/config.py` — edit that file, not `config.py`)

This dataclass holds the simulated vehicle's **physical/kinematic characteristics
and safety-buffer policy** — not env-var-driven at all today (constructed with
hardcoded defaults everywhere it's used). Many rows below are genuinely
**domain constants describing what airframe this is**, not free operational
tunables; those are marked N/A. A few are legitimate deployment-tuning knobs
(memory/grid-density trade-offs) and get real Min/Mid/Max guidance.

| Key | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|---|
| `max_gamma_deg` | deg | `20.0` | N/A | — | N/A | Max climb/descent angle — an airframe characteristic. |
| `max_bank_deg` | deg | `30.0` | N/A | — | N/A | Max bank angle — airframe characteristic; also drives `r_min_m` (min turn radius). |
| `ceiling_m` | m MSL | `3,048.0` (10,000 ft) | N/A | — | N/A | Service ceiling for the demo fixed-wing profile — matches `missionConstraints.js`'s `MAX_MISSION_CEILING_MSL_M` on the frontend. |
| `v_cruise_mps` | m/s | `36.011` (70 KTAS) | N/A | — | N/A | Airframe characteristic. |
| `v_min_mps` | m/s | `20.0` | N/A | — | N/A | Engineering assumption pending a verified flight envelope — see the file's own comment; not "frozen" in the sense of being validated flight-test data, but not a deployment tunable either. |
| `vehicle_radius_m` | m | `3.0` | domain (airframe size) | — | — | Part of the horizontal safety-buffer formula below. |
| `horizontal_safety_distance_m` | m | `30.0` | `10` | `30` | `100` | Operational safety margin — a genuine tuning knob if your ops doctrine wants a different separation standard. |
| `position_uncertainty_m` | m | `15.0` | `5` | `15` | `50` | Assumed GPS/nav position uncertainty — tune to your actual positioning system's accuracy. |
| `zone_extra_safety_margin_m` | m | `20.0` | `0` | `20` | `100` | Extra margin around restricted zones. |
| `formation_radius_m` | m | `0.0` | `0` | `0` | `50` | Additional formation-flight radius term. |
| `vertical_clearance_m` | m | `100.0` | `20` | `100` | `500` | Vertical clearance added above terrain. |
| `nfz_soft_guard_m` | m | `10,000.0` | `1,000` | `10,000` | `50,000` | Runtime-only soft search guard ring outside NFZ boundaries (doesn't affect the hard mask). |
| `nfz_soft_cost_multiplier` | ratio | `6.0` | `1` | `6` | `20` | Cost penalty multiplier inside the soft guard ring. |
| `mass_kg` | kg | `800.0` | N/A (calibrate to your actual mission mass) | — | N/A | Airframe/payload mass for the energy model. |
| `wing_area_m2` / `aspect_ratio` / `oswald_e` / `c_d0` | various | `1.2` / `10.0` / `0.8` / `0.03` | N/A | — | N/A | Aerodynamic characteristics — airframe-specific, not deployment tuning. |
| `descent_credit_eta` | ratio | `0.2` | N/A (0 to ~0.3 range per the model) | — | N/A | Energy-model descent credit. |
| `grid_spacing_m` | m | `500.0` | `100` | `500` | `2,000` | Planning grid density — a genuine performance/fidelity trade-off: finer grid = better route quality, much higher build/planning cost. |
| `alt_layers_m` | tuple (m) | `(1500, 2000, 2500, 3000)` | N/A | — | N/A | Fixed altitude layers matching the 8,000ft-operational/10,000ft-ceiling profile. |
| `los_sample_step_m` | m | `100.0` | `25` | `100` | `250` | Line-of-sight sampling step — smaller is more precise but costlier. |
| `tile_size_m` | m | `50,000.0` | N/A (structural — changing requires rebuilding the CSR store) | — | N/A | CSR store tile size. |
| `load_margin_m` | m | `20,000.0` | `5,000` | `20,000` | `50,000` | Padding added around a mission's bbox when loading tiles. |
| `attach_k` | count | `12` | `4` | `12` | `30` | Endpoint-attachment candidate count. |
| `attach_min_edges` | count | `3` | `1` | `3` | `10` | Minimum connectivity for early-exit during attach. |
| `attach_heading_penalty_m` | m (cost units) | `1,000.0` | `100` | `1,000` | `5,000` | Heading-mismatch cost penalty during attachment. |
| `corridor_half_width_m` | m | `25,000.0` | `5,000` | `25,000` | `60,000` | Search-corridor half-width — the primary performance/coverage trade-off for long-route planning. Lowering speeds up planning but risks missing a valid route in a constrained area (auto-widens up to `corridor_max_expansions` times if needed). |
| `corridor_max_expansions` | count | `3` | `1` | `3` | `6` | How many times the corridor auto-widens (2×, 4×, 8×...) if no route is found. |
| `tile_cache_budget_bytes` | bytes | `536,870,912` (512 MiB) | `128 MiB` | `512 MiB` | `2 GiB` | **Per-worker** tile cache — multiplies by `PlanningPoolConfig.max_workers`. |
| `graph_cache_budget_bytes` | bytes | `268,435,456` (256 MiB) | `64 MiB` | `256 MiB` | `1 GiB` | **Per-worker** assembled-graph cache — same multiplication caveat. |
| `metric_crs` | PROJ string | Turkey Lambert Conformal Conic | N/A | — | N/A | Derived automatically for non-Turkey profiles via `PlannerConfig.for_bbox_wgs84()` — not something to hand-edit. |

## 13. `AlarmThresholdsRef` (mirrored from `kinematik/alarms/config.py` — edit that file, not `config.py`)

| Key | Type/Unit | Default | Min | Mid | Max | Notes |
|---|---|---|---|---|---|---|
| `low_battery_threshold_pct` | % | `20.0` | `10` | `20` | `40` | |
| `critical_battery_threshold_pct` | % | `10.0` | `5` | `10` | `20` (must stay below `low_battery_threshold_pct`) | |
| `connection_lost_timeout_s` | s | `3.0` | `1.0` | `3.0` | `15.0` | Time since last telemetry before `CONNECTION_LOST`. |
| `default_max_altitude_m` | m | `3,000.0` | `500` | `3,000` | `10,000` | Default altitude-limit alarm rule; missions can override per-aircraft. |
| `default_max_speed_mps` | m/s | `45.0` | must stay comfortably above real cruise speed × the formation-catch-up multiplier (~1.35×, ≈33.75 m/s at default cruise) to avoid false alarms during normal formation-join maneuvers | `45.0` | `100.0` | |
| `separation_min_m` | m | `8.0` | must stay comfortably below `formation_default_slot_spacing_m` (§10, default `15.0`) | `8.0` | `20.0` | Distance below which `SEPARATION_BREACH` fires. This and the formation slot spacing (§10) are a matched pair — don't tune one without checking the other. |

---

## Selecting this backend from the frontend

The frontend selects its telemetry/command engine at Vite build time. These
`VITE_*` values are **frontend settings**, not fields consumed by
`Code/backend/config.py`; put them in `Code/frontend/.env.local`, not
`Code/backend/kinematik/.env`.

For a local frontend connected to the kinematik planner and its backend-owned
flight simulation:

```dotenv
VITE_TELEMETRY_ENGINE=backend
VITE_BACKEND_API_URL=http://127.0.0.1:8000
VITE_BACKEND_WS_URL=ws://127.0.0.1:8000
```

Only `VITE_TELEMETRY_ENGINE=backend` is required when the backend uses its
default local address. The URL overrides are shown to make the connection
explicit and should be changed only when the backend runs elsewhere. The mode
comparison is exact and case-sensitive. Restart the Vite process after changing
`.env.local`; refreshing the browser does not reload `import.meta.env`.

Do **not** set `VITE_MAVLINK_COMMANDS_ENABLED` to enable backend mode. That flag
is read only by the separate MAVLink WebSocket/gateway engine
(`useTelemetrySocket.js`). The backend engine
(`useBackendTelemetryEngine.js`) sends mission actions through `POST /plan` and
the backend mission WebSocket, and exposes route, RTB, hold, and loiter without
that MAVLink authorization gate.

The backend mode uses the real kinematik planning service and its backend-owned
physics simulation; it is not a physical-aircraft command channel. To control
real hardware or SITL, leave `VITE_TELEMETRY_ENGINE` unset, run `Code/gateway`,
point `VITE_TELEMETRY_WS_URL` at that gateway, and explicitly set
`VITE_MAVLINK_COMMANDS_ENABLED=true`.

Operational fleet/drawing synchronization normally reuses
`VITE_BACKEND_API_URL` and `VITE_BACKEND_WS_URL`. Set
`VITE_OPERATIONAL_API_URL` or `VITE_OPERATIONAL_WS_URL` only when operational
state is served from a different host. If the backend has
`OPERATIONAL_API_TOKEN` configured, the matching frontend value is
`VITE_OPERATIONAL_API_TOKEN`.

---

*This file documents the configuration surface as of the centralization pass
completed in this session. If you add a new configurable value anywhere in
`Code/backend` (kinematik or uav), add it here too — that's the whole point of
having one entry point. See `.claude/config_centralization_AUDIT.md` for the
independent audit that found the two open items noted inline above
(`UAV_ALT_TABLE`/`UAV_ALT_MANIFEST` not yet mirrored, and the gateway's separate
validation gap, which doesn't apply to this file but is worth knowing about if
you're reviewing the whole system).*
