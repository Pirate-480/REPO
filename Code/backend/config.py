# Code/backend/config.py
#
# ONE authoritative, env-driven configuration entry point for the whole
# backend service (kinematik/ FastAPI app + the uav/ routing engine it
# wraps). Before this file existed, ~95 operational values (timeouts,
# retry/backoff, cache/memory budgets, pool sizes, feature flags, paths,
# security-relevant defaults) were scattered as hardcoded literals and/or
# ad-hoc `os.environ.get(...)` calls across ~20 files — reviewing "what can
# an operator actually tune, and what does it default to" meant reading all
# of them. This file is the fix: every Tier-1 value gets a named, typed,
# commented field here. Defaults preserve established behavior except where
# an intentional deployment migration is documented at the field itself
# (the regional Skypath rollout is the current example).
#
# Style mirrors the two configs that already existed and already got this
# right (per the config-centralization review — they are NOT duplicated
# here, just composed in):
#   - Code/backend/uav/config.py          (PlannerConfig — frozen dataclass)
#   - Code/gateway/config.py               (GatewayConfig + load_gateway_config())
#
# Usage:
#   from config import get_backend_config
#   config = get_backend_config()          # cached singleton, reads os.environ once
#   config.planning_pool.max_workers       # -> int
#
# Or, to build one from a specific mapping (e.g. in a test):
#   from config import load_backend_config
#   config = load_backend_config({"PLANNING_POOL_WORKERS": "4"})
#
# Sub-dataclasses are grouped by subsystem, roughly matching the file each
# subsystem's values came from (see the per-field comments for the exact
# original file/line this used to live at). Two already-centralized configs
# are COMPOSED IN by import, not duplicated:
#   - `BackendConfig.planner`          -> uav/config.py's PlannerConfig
#   - `BackendConfig.alarm_thresholds` -> kinematik/alarms/config.py's module
#     constants, snapshotted read-only into AlarmThresholdsRef purely for
#     side-by-side review. alarms/config.py remains the actual place to
#     change these — nothing here re-exports them as env-overridable.
from __future__ import annotations

import os
import socket
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping, Optional

# --- sys.path bootstrap -----------------------------------------------------
# This file lives at Code/backend/config.py, a sibling of both kinematik/ and
# uav/. It needs to import uav.config (a real package, `uav/__init__.py`
# exists) and the bare top-level `alarms` package (kinematik/alarms/, which
# every other kinematik/*.py module already imports as bare `alarms`/`.config`
# because kinematik/ itself is added directly to sys.path, not as a package —
# see kinematik/tests/conftest.py's own comment on why kinematik/ has no
# __init__.py). main.py and conftest.py both already add these two
# directories before importing anything that needs them; this file does the
# same defensively so `import config` works no matter what imports it first
# (main.py's own bootstrap, a test, or uav_adapter.py).
_BACKEND_ROOT = Path(__file__).resolve().parent
_KINEMATIK_ROOT = _BACKEND_ROOT / "kinematik"
for _path in (_BACKEND_ROOT, _KINEMATIK_ROOT):
    _path_str = str(_path)
    if _path_str not in sys.path:
        sys.path.insert(0, _path_str)

from uav.config import PlannerConfig  # noqa: E402 - already-centralized; composed in below, not duplicated
import alarms  # noqa: E402 - already-centralized; composed in below, not duplicated

PROJECT_ROOT = _BACKEND_ROOT  # Code/backend — matches main.py's/uav_adapter.py's own parents[1]/parents[1]


# --- parsing helpers ---------------------------------------------------------
# Every helper raises ValueError with an actionable message (env var name +
# the bad raw value) rather than letting a bare `int("garbage")` traceback
# reach the operator. None of the *default* values below can ever fail these
# checks — that's the "must still boot identically with no env vars set"
# requirement.

def _parse_int(env: Mapping[str, str], key: str, default: int, *, min_value: Optional[int] = None) -> int:
    raw = env.get(key)
    if raw is None or raw == "":
        value = default
    else:
        try:
            value = int(raw)
        except ValueError as exc:
            raise ValueError(f"{key}={raw!r} is not a valid integer.") from exc
    if min_value is not None and value < min_value:
        raise ValueError(f"{key}={value} must be >= {min_value}.")
    return value


def _parse_float(env: Mapping[str, str], key: str, default: float, *, min_value: Optional[float] = None) -> float:
    raw = env.get(key)
    if raw is None or raw == "":
        value = default
    else:
        try:
            value = float(raw)
        except ValueError as exc:
            raise ValueError(f"{key}={raw!r} is not a valid number.") from exc
    if min_value is not None and value < min_value:
        raise ValueError(f"{key}={value} must be >= {min_value}.")
    return value


def _parse_bool(env: Mapping[str, str], key: str, default: bool) -> bool:
    """Real boolean parsing (true/false/1/0/yes/no/on/off, case-insensitive)
    for NEW flags introduced by this file. Do NOT use this for a flag that
    already had ad-hoc env parsing before this file existed (see
    `debug_packet_capture_enabled` below) — that would silently change what
    values that flag accepts."""
    raw = env.get(key)
    if raw is None or raw == "":
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _parse_str_list(env: Mapping[str, str], key: str, default: tuple[str, ...]) -> tuple[str, ...]:
    raw = env.get(key)
    if raw is None or raw == "":
        return tuple(default)
    items = tuple(item.strip() for item in raw.split(",") if item.strip())
    return items or tuple(default)


# --- ServerConfig ------------------------------------------------------------
# kinematik/main.py (app bootstrap) + Code/backend/Dockerfile.

@dataclass(frozen=True)
class ServerConfig:
    # uvicorn listen port. NOT actually read by main.py itself (there is no
    # `if __name__ == "__main__": uvicorn.run(...)` block — the process is
    # always launched externally, e.g. `uvicorn main:app --port $PORT` or the
    # Dockerfile's `CMD ["sh", "-c", "... --port ${PORT}"]`). This field
    # exists so the documented default (8000, see Dockerfile's `ENV
    # PORT=8000`) is reviewable next to every other backend setting; the
    # Dockerfile's own ENV line remains the actual runtime authority for the
    # containerized deployment.
    port: int
    # Reject HTTP request bodies larger than this (413), before FastAPI even
    # tries to parse them. kinematik/main.py:82-85 originally.
    max_request_body_bytes: int


def _load_server_config(env: Mapping[str, str]) -> ServerConfig:
    return ServerConfig(
        port=_parse_int(env, "PORT", 8000, min_value=1),
        # max(1024, ...) floor preserved exactly as main.py's own clamp did.
        max_request_body_bytes=max(
            1024,
            _parse_int(env, "MAX_REQUEST_BODY_BYTES", 2 * 1024 * 1024, min_value=1),
        ),
    )


# --- SecurityConfig -----------------------------------------------------------
# kinematik/main.py's CORS middleware + kinematik/operational_routes.py's
# bearer/query token. Both entries here are PRESERVED PRE-EXISTING RISKS,
# not fixed — see each field's comment. Centralizing must not silently
# change behavior; these defaults are exactly what the app does today.

@dataclass(frozen=True)
class SecurityConfig:
    # RISK, PRESERVED AS-IS: wildcard origin. kinematik/main.py:107 hardcoded
    # `allow_origins=["*"]` with no env var at all before this file existed.
    # Combined with allow_credentials=True below, this is a known-bad CORS
    # combo (a wildcard origin + credentials effectively trusts any origin
    # that asks) — flagged here for a human to consciously decide to lock
    # down later via CORS_ALLOW_ORIGINS, NOT silently changed by this
    # refactor. Comma-separated list; "*" is the literal wildcard sentinel
    # FastAPI's CORSMiddleware already understands.
    cors_allow_origins: tuple[str, ...]
    # RISK, PRESERVED AS-IS: kinematik/main.py:108 hardcoded `True` with no
    # env var. See cors_allow_origins comment above — this is the other half
    # of the same known-bad combo.
    cors_allow_credentials: bool
    cors_allow_methods: tuple[str, ...]
    cors_allow_headers: tuple[str, ...]
    # RISK, PRESERVED AS-IS: kinematik/operational_routes.py:17 —
    # `os.environ.get("OPERATIONAL_API_TOKEN")` with NO fallback, so every
    # `/operational/*` HTTP+WS endpoint is AUTH-OPEN (no token required) when
    # this is unset. That default-open behavior is kept exactly as it is;
    # this field only makes the risk visible in one place, it does not
    # require a token or add a default value.
    operational_api_token: Optional[str]


def _load_security_config(env: Mapping[str, str]) -> SecurityConfig:
    return SecurityConfig(
        cors_allow_origins=_parse_str_list(env, "CORS_ALLOW_ORIGINS", ("*",)),
        cors_allow_credentials=_parse_bool(env, "CORS_ALLOW_CREDENTIALS", True),
        cors_allow_methods=_parse_str_list(env, "CORS_ALLOW_METHODS", ("*",)),
        cors_allow_headers=_parse_str_list(env, "CORS_ALLOW_HEADERS", ("*",)),
        operational_api_token=env.get("OPERATIONAL_API_TOKEN") or None,
    )


# --- PlanningPoolConfig -------------------------------------------------------
# kinematik/state.py (mission-planning ProcessPoolExecutor + followed-route
# ThreadPoolExecutor) + kinematik/worker_lifecycle.py.

@dataclass(frozen=True)
class PlanningPoolConfig:
    # ProcessPoolExecutor size for /plan's graph/A* search. Each warmed
    # worker holds ~1.7GB RAM (measured — see state.py's own long-form
    # comment), so the default is derived from BOTH cpu_count and actual
    # system RAM (see _default_planning_pool_workers below) rather than a
    # flat min(2, cpu_count) — a hardcoded 2 meant every dispatch beyond 2
    # simultaneous missions queued behind just 2 workers no matter how many
    # cores/how much RAM the machine actually had ("frontend sends 10
    # mission dispatches, backend visibly falls behind"). Raise/lower via
    # this env var directly if the derived default is wrong for a given
    # deployment.
    max_workers: int
    # Recycle a worker after this many tasks (leak mitigation).
    max_tasks_per_child: int
    # Cap on concurrent background prefetch submits — always equal to
    # max_workers today (not independently configurable; it exists as its
    # own field only because state.py already exposed it as a separate name
    # that other modules import).
    prefetch_max_pending: int
    # ThreadPoolExecutor size for followed-route preview computation.
    followed_route_max_workers: int
    # Cap on pending followed-route preview jobs.
    followed_route_max_pending: int
    # POSIX parent-death watchdog poll interval inside each planning worker
    # (Windows uses a blocking WaitForSingleObject instead, no poll).
    worker_parent_poll_seconds: float



# Per-worker memory budget and the fixed OS/other-apps reserve below were
# both RE-MEASURED against the real regional-catalog dataset (2026-08-07, on
# the actual reference dev machine: i5-14500, 14C/20T, 15.7GB RAM) rather
# than trusted from the old comment's figure, which turned out to be stale:
#
#   cold worker (spawned, never planned)  ~157 MB RSS
#   warmed, 1 region resident             ~526 MB RSS
#   warmed, 2 regions resident            ~697 MB RSS  (~+170MB/extra region,
#                                          matching each region's own
#                                          resident.bin/store_v2.db size)
#
# i.e. NOT "~1.7GB per worker" — a single-region working session costs
# ~0.5GB/worker, and even a heavy multi-region session (several of this
# catalog's 7 regions touched by one worker's LRU cache) stays well under
# 1.7GB. PER_WORKER_MEMORY_BUDGET_GB below is set to ~1GB specifically to
# stay safely above the measured 0.5-0.7GB range (room for a worker that
# ends up caching 2-3 regions) without reverting to the old, disproven 1.7GB
# assumption that made this pool needlessly small.
#
# RESERVED_FOR_OTHER_APPS_GB replaces the old "budget = 50% of total RAM"
# rule with a FIXED reserve — a flat percentage scales wrong across machine
# sizes (50% of 16GB is uncomfortably little once the frontend dev server +
# a Cesium-heavy Chrome tab + an IDE are also running; 50% of 64GB wastes
# obvious headroom on a bigger box). 8GB was chosen from this machine's own
# measured idle baseline (~8.5GB already in use by Windows + background
# processes with NOTHING dev-related open yet — verified via
# Get-CimInstance Win32_OperatingSystem), leaving room for Chrome/Cesium +
# the frontend dev server + an IDE on top of that baseline.
#
# Also bounded by cpu_count (no point spawning more CPU-bound workers than
# cores) and by an absolute ceiling of 12 (mission planning's real-world
# fan-out — e.g. a Taxi/Takeoff dispatch across a selected group — rarely
# benefits from more concurrent workers than that). Never below 2 so a
# single slow mission can't stall every other concurrent one.
PER_WORKER_MEMORY_BUDGET_GB = 1.0
RESERVED_FOR_OTHER_APPS_GB = 8.0


def _default_planning_pool_workers() -> int:
    cpu_workers = os.cpu_count() or 2
    try:
        import psutil
        total_gb = psutil.virtual_memory().total / (1024 ** 3)
        budget_gb = max(0.0, total_gb - RESERVED_FOR_OTHER_APPS_GB)
        memory_workers = max(1, int(budget_gb // PER_WORKER_MEMORY_BUDGET_GB))
    except Exception:
        memory_workers = 2
    return max(2, min(cpu_workers, memory_workers, 12))


def _load_planning_pool_config(env: Mapping[str, str]) -> PlanningPoolConfig:
    max_workers = _parse_int(
        env, "PLANNING_POOL_WORKERS", _default_planning_pool_workers(), min_value=1,
    )
    return PlanningPoolConfig(
        max_workers=max_workers,
        max_tasks_per_child=_parse_int(env, "PLANNING_MAX_TASKS_PER_CHILD", 8, min_value=1),
        prefetch_max_pending=max_workers,
        followed_route_max_workers=_parse_int(env, "FOLLOWED_ROUTE_POOL_WORKERS", 2, min_value=1),
        followed_route_max_pending=_parse_int(env, "FOLLOWED_ROUTE_MAX_PENDING", 8, min_value=1),
        worker_parent_poll_seconds=_parse_float(env, "PLANNING_WORKER_PARENT_POLL_SECONDS", 0.5, min_value=0.01),
    )


# --- OperationalConfig ---------------------------------------------------------
# kinematik/operational_store.py, operational_hub.py, operational_runtime.py,
# operational_watch.py — the authoritative-operational-state subsystem
# (SQLite store + revisioned replay + WS fan-out).

@dataclass(frozen=True)
class OperationalConfig:
    store_path: str
    event_retention: int          # events retained/workspace after trim
    command_retention: int        # idempotency command-result rows kept
    max_replay_events: int        # max events for reconnect replay before full snapshot
    max_snapshot_bytes: int       # hard cap on serialized snapshot
    max_event_state_bytes: int    # threshold to omit inline event state (forces snapshot)
    max_fleet_entities: int
    max_drawings: int
    max_runtime_entities: int
    # Shared by operational_store.py's own MAX_COMMANDS AND
    # operational_runtime.py's `commands[-N:]` slice — those were two
    # literals with the same value (2,000) in two files; consolidated to
    # this one field per the "same concept, same value" merge rule.
    max_commands: int
    max_trail_points: int         # total trail points cap across all aircraft
    # TTL for stale multi-instance runtime-owner entries. MUST stay >
    # runtime_publish_interval_seconds with margin (cross-file coupling
    # enforced in BackendConfig.validate() below) — a lease shorter than the
    # publish cadence would let an active owner's entries expire between
    # publishes.
    runtime_owner_lease_seconds: float
    hub_max_client_queue: int              # per-subscriber queue size before forced resync
    runtime_publish_interval_seconds: float  # cadence publishing live snapshot into store
    runtime_trail_points_per_aircraft: int   # per-aircraft trail deque length
    runtime_route_points_per_mission: int    # per-mission route waypoint cap
    runtime_planned_route_points_total: int    # shared point budget across active missions (planned route)
    runtime_followed_route_points_total: int   # shared point budget across active missions (followed route)
    runtime_instance_id: str        # multi-instance runtime ownership id
    workspace_id: str               # workspace the runtime loop publishes into
    watch_poll_interval_seconds: float  # cross-process operational DB revision poll interval


def _load_operational_config(env: Mapping[str, str]) -> OperationalConfig:
    default_store_path = PROJECT_ROOT / "kinematik" / "runtime" / "operational_state.db"
    return OperationalConfig(
        store_path=env.get("OPERATIONAL_STORE_PATH") or str(default_store_path),
        event_retention=_parse_int(env, "OPERATIONAL_EVENT_RETENTION", 512, min_value=1),
        command_retention=_parse_int(env, "OPERATIONAL_COMMAND_RETENTION", 10_000, min_value=1),
        max_replay_events=_parse_int(env, "OPERATIONAL_MAX_REPLAY_EVENTS", 256, min_value=1),
        max_snapshot_bytes=_parse_int(env, "OPERATIONAL_MAX_SNAPSHOT_BYTES", 2 * 1024 * 1024, min_value=1),
        max_event_state_bytes=_parse_int(env, "OPERATIONAL_MAX_EVENT_STATE_BYTES", 512 * 1024, min_value=1),
        max_fleet_entities=_parse_int(env, "OPERATIONAL_MAX_FLEET_ENTITIES", 5_000, min_value=1),
        max_drawings=_parse_int(env, "OPERATIONAL_MAX_DRAWINGS", 5_000, min_value=1),
        max_runtime_entities=_parse_int(env, "OPERATIONAL_MAX_RUNTIME_ENTITIES", 5_000, min_value=1),
        max_commands=_parse_int(env, "OPERATIONAL_MAX_COMMANDS", 2_000, min_value=1),
        max_trail_points=_parse_int(env, "OPERATIONAL_MAX_TRAIL_POINTS", 100_000, min_value=1),
        runtime_owner_lease_seconds=_parse_float(env, "OPERATIONAL_RUNTIME_OWNER_LEASE_SECONDS", 5.0, min_value=0.01),
        hub_max_client_queue=_parse_int(env, "OPERATIONAL_HUB_MAX_CLIENT_QUEUE", 256, min_value=1),
        runtime_publish_interval_seconds=_parse_float(
            env, "OPERATIONAL_RUNTIME_PUBLISH_INTERVAL_SECONDS", 1.0, min_value=0.01,
        ),
        runtime_trail_points_per_aircraft=_parse_int(env, "OPERATIONAL_RUNTIME_TRAIL_POINTS_PER_AIRCRAFT", 40, min_value=1),
        runtime_route_points_per_mission=_parse_int(env, "OPERATIONAL_RUNTIME_ROUTE_POINTS_PER_MISSION", 500, min_value=1),
        runtime_planned_route_points_total=_parse_int(
            env, "OPERATIONAL_RUNTIME_PLANNED_ROUTE_POINTS_TOTAL", 3_750, min_value=1,
        ),
        runtime_followed_route_points_total=_parse_int(
            env, "OPERATIONAL_RUNTIME_FOLLOWED_ROUTE_POINTS_TOTAL", 1_250, min_value=1,
        ),
        runtime_instance_id=env.get("OPERATIONAL_INSTANCE_ID") or f"{socket.gethostname()}:{os.getpid()}",
        workspace_id=env.get("OPERATIONAL_WORKSPACE_ID", "default"),
        watch_poll_interval_seconds=_parse_float(env, "OPERATIONAL_WATCH_POLL_INTERVAL_SECONDS", 0.25, min_value=0.01),
    )


# --- TimelineConfig -------------------------------------------------------------
# kinematik/timeline_store.py — durable operator task ledger for the Mission
# Timeline swim-lane view.

@dataclass(frozen=True)
class TimelineConfig:
    store_path: str
    max_tasks: int                     # active timeline task capacity
    max_task_value_bytes: int          # per-field (params/result) JSON size cap
    max_store_bytes: int               # aggregate on-disk store budget (triggers pruning)
    max_error_chars: int               # truncate stored error string
    claim_lease_seconds: float         # dispatcher claim TTL before revert to READY
    default_duration_seconds: float
    min_duration_seconds: float
    max_duration_seconds: float
    # Windows/OneDrive `os.replace` retry policy — this deployment's working
    # tree lives under a OneDrive-synced Desktop folder, and OneDrive's sync
    # engine can transiently hold a lock on a just-written file (see
    # timeline_store.py's own long-form comment). Not a general-purpose
    # retry knob; specific workaround, see project memory
    # "OneDrive file-lock flakiness".
    persist_retry_attempts: int
    persist_retry_delay_seconds: float


def _load_timeline_config(env: Mapping[str, str]) -> TimelineConfig:
    default_store_path = PROJECT_ROOT / "kinematik" / "missions" / "timeline_tasks.json"
    return TimelineConfig(
        store_path=env.get("TIMELINE_STORE_PATH") or str(default_store_path),
        max_tasks=_parse_int(env, "TIMELINE_MAX_TASKS", 1_000, min_value=1),
        max_task_value_bytes=_parse_int(env, "TIMELINE_MAX_TASK_VALUE_BYTES", 256 * 1024, min_value=1),
        max_store_bytes=_parse_int(env, "TIMELINE_MAX_STORE_BYTES", 32 * 1024 * 1024, min_value=1),
        max_error_chars=_parse_int(env, "TIMELINE_MAX_ERROR_CHARS", 4_096, min_value=1),
        claim_lease_seconds=_parse_float(env, "TIMELINE_CLAIM_LEASE_SECONDS", 5 * 60.0, min_value=0.01),
        default_duration_seconds=_parse_float(env, "TIMELINE_DEFAULT_DURATION_SECONDS", 300.0, min_value=0.01),
        min_duration_seconds=_parse_float(env, "TIMELINE_MIN_DURATION_SECONDS", 1.0, min_value=0.01),
        max_duration_seconds=_parse_float(env, "TIMELINE_MAX_DURATION_SECONDS", 24 * 60 * 60.0, min_value=0.01),
        persist_retry_attempts=_parse_int(env, "TIMELINE_PERSIST_RETRY_ATTEMPTS", 30, min_value=1),
        persist_retry_delay_seconds=_parse_float(env, "TIMELINE_PERSIST_RETRY_DELAY_SECONDS", 0.1, min_value=0.0),
    )


# --- TelemetryConfig -------------------------------------------------------------
# kinematik/mavlink_codec.py + kinematik/routes.py's WS telemetry broadcast.

@dataclass(frozen=True)
class TelemetryConfig:
    route_packet_max_display_points: int  # downsample cap for route display encoding (GPLN packet)
    # WS telemetry broadcast cadence. Deliberately DECOUPLED from
    # SimulationConfig.tick_seconds (50Hz physics vs 20Hz wire) — see
    # SimulationConfig.tick_seconds' comment. Do not re-couple these.
    tick_seconds: float
    # Derived, not independently configurable: how many telemetry ticks
    # between "slow field" (battery/fuel/wind) sends, so they land at ~1Hz
    # regardless of tick_seconds.
    slow_field_every_n_ticks: int


def _load_telemetry_config(env: Mapping[str, str]) -> TelemetryConfig:
    tick_seconds = _parse_float(env, "TELEMETRY_TICK_SECONDS", 0.05, min_value=0.001)
    return TelemetryConfig(
        route_packet_max_display_points=_parse_int(env, "TELEMETRY_ROUTE_PACKET_MAX_DISPLAY_POINTS", 60_000, min_value=2),
        tick_seconds=tick_seconds,
        slow_field_every_n_ticks=max(1, round(1.0 / tick_seconds)),
    )


# --- SimulationConfig -------------------------------------------------------------
# kinematik/simulation.py (50Hz physics loop) + kinematik/state.py's
# simulation-clock/debug/mission-lifecycle bookkeeping.

@dataclass(frozen=True)
class SimulationConfig:
    # Simulation loop wake period (50Hz). Deliberately DECOUPLED from
    # TelemetryConfig.tick_seconds (20Hz WS broadcast) — physics stays fine-
    # grained even though the wire cadence is coarser. Do not re-couple.
    tick_seconds: float
    max_substep_seconds: float  # integration substep cap at high time-scale, for controller stability
    time_scale_min: float       # bounds for POST /sim/time's speed multiplier
    time_scale_max: float
    # PRESERVED QUIRK, not a general bool parser: the original code was
    # `os.environ.get("DEBUG_PACKET_CAPTURE", "0") != "0"` — i.e. ANY value
    # other than the literal string "0" enables capture, including e.g.
    # "false". Kept byte-for-byte so an operator's existing env value keeps
    # meaning exactly what it already means.
    debug_packet_capture_enabled: bool
    mission_orphan_grace_seconds: float      # grace period before orphaned mission cleanup
    mission_packet_log_max_entries: int      # bounded packet-capture debug ring buffer, per mission
    mission_request_log_max_entries: int     # bounded /debug/missions request-history dict
    command_log_max_per_mission: int         # bounded per-mission command-history deque (Timeline view)


def _load_simulation_config(env: Mapping[str, str]) -> SimulationConfig:
    return SimulationConfig(
        tick_seconds=_parse_float(env, "SIM_TICK_SECONDS", 0.02, min_value=0.001),
        max_substep_seconds=_parse_float(env, "SIM_MAX_SUBSTEP_SECONDS", 0.05, min_value=0.001),
        time_scale_min=_parse_float(env, "SIM_TIME_SCALE_MIN", 0.1, min_value=0.001),
        time_scale_max=_parse_float(env, "SIM_TIME_SCALE_MAX", 50.0, min_value=0.001),
        debug_packet_capture_enabled=env.get("DEBUG_PACKET_CAPTURE", "0") != "0",
        mission_orphan_grace_seconds=_parse_float(env, "MISSION_ORPHAN_GRACE_SECONDS", 60.0, min_value=0.0),
        mission_packet_log_max_entries=_parse_int(env, "MISSION_PACKET_LOG_MAX", 200, min_value=1),
        mission_request_log_max_entries=_parse_int(env, "MISSION_REQUEST_LOG_MAX", 200, min_value=1),
        command_log_max_per_mission=_parse_int(env, "COMMAND_LOG_MAX_PER_MISSION", 50, min_value=1),
    )


# --- UavPathsConfig -------------------------------------------------------------
# kinematik/uav_adapter.py's module-level env-var reads (see that file's own
# header docstring for the original "Ortam degiskenleri" list) plus its
# hardcoded internal caches/budgets that had no env override at all before
# this file existed.

@dataclass(frozen=True)
class UavPathsConfig:
    uav_root: str
    # Legacy single-region store retained for an explicit UAV_PROFILE=turkey
    # rollback. Global mode reads each region's store_v2.db from artifact_dir.
    store_path: str
    dem_dir: str
    profile: str
    region_bbox: str                 # "west,south,east,north" WGS84, or "" (only required for custom-region profiles)
    artifact_dir: str
    region_pool_max_open: int        # max open regional runtimes kept by global mode's LRU pool
    resident_binary: str
    resident_manifest: str
    resident_lower_bound: str
    canonical_terrain_binary: str
    canonical_terrain_manifest: str
    turkey_resident_binary: str
    turkey_resident_manifest: str
    turkey_resident_lower_bound: str
    precomputed_csr_dir: str         # "" = disabled (lazy on-demand tile building instead)
    precomputed_csr_max_open_artifacts: int  # LRU cap on mmap'd precomputed CSR artifacts — had ZERO env override before this file
    warm_bbox: str                   # startup cache-warm region ("latmin,lonmin,latmax,lonmax")
    route_cache_max_bytes: int       # LRU cache for repeated /plan results (bytes)
    route_cache_max_items: int       # LRU cache for repeated /plan results (item count)
    # Shared by uav_adapter.py's `_ZONE_PREFETCH_MAX_AREA_M2` AND
    # `_ROUTE_PREFETCH_MAX_AREA_M2` — both were the same literal
    # (2,500,000,000 m^2, "arka plan icin ust butce"/background work upper
    # budget) in the same file; consolidated to one field per the "same
    # concept, same value" merge rule.
    prefetch_max_area_m2: float
    takeoff_line_switch_m: float     # formation phase transition distance, takeoff side
    terminal_line_switch_m: float    # formation phase transition distance, terminal/landing side


def _load_uav_paths_config(env: Mapping[str, str]) -> UavPathsConfig:
    # --- UAV_STORE: retained single-region rollback path -------------------
    # Before this file existed, TWO different files independently computed a
    # fallback for the SAME env var:
    #   - kinematik/main.py:64   os.environ.setdefault("UAV_STORE",
    #                            str(PROJECT_ROOT / "database" / "graph_db.db"))
    #   - kinematik/uav_adapter.py:68  os.environ.get("UAV_STORE",
    #                            UAV_ROOT / "uav_turkey_lazy.db")
    # Only ONE of these ever actually wins at runtime, because main.py's
    # setdefault() executes (as part of `from routes import router`'s import
    # chain being preceded by it — see main.py's own header comment) BEFORE
    # uav_adapter.py's module-level `os.environ.get(...)` line ever runs.
    # setdefault() means: if UAV_STORE is already set (by main.py, or by a
    # real env var/.env value), leave it; otherwise set it to main.py's
    # default. Either way, by the time uav_adapter.py reads UAV_STORE, it is
    # ALWAYS already set — so uav_adapter.py's own
    # `UAV_ROOT / "uav_turkey_lazy.db"` fallback has never actually been
    # reachable in a normal app boot. main.py's default (the real,
    # precomputed, validated store at database/graph_db.db) is the one that
    # won before the regional-dataset rollout. It remains the explicit
    # UAV_PROFILE=turkey rollback store, but is no longer the normal routing
    # source: global mode selects store_v2.db from each regional bundle.
    # uav_adapter.py's dormant `uav_turkey_lazy.db` fallback is DEAD/
    # SUPERSEDED, not a second valid option — it is deliberately NOT used
    # here.
    uav_root = env.get("UAV_ROOT") or str(PROJECT_ROOT)
    uav_root_path = Path(uav_root)
    store_path_default = PROJECT_ROOT / "database" / "graph_db.db"
    artifact_dir_default = uav_root_path / "database" / "skypath_data"
    return UavPathsConfig(
        uav_root=uav_root,
        store_path=env.get("UAV_STORE") or str(store_path_default),
        dem_dir=env.get("UAV_DEM_DIR") or str(uav_root_path / "COP90_hh_subset_34N_43N_24E_45E"),
        profile=env.get("UAV_PROFILE", "global").strip().lower(),
        region_bbox=env.get("UAV_REGION_BBOX", "").strip(),
        artifact_dir=env.get("UAV_ARTIFACT_DIR") or str(artifact_dir_default),
        region_pool_max_open=_parse_int(env, "UAV_REGION_POOL_MAX_OPEN", 1, min_value=1),
        resident_binary=env.get("UAV_RESIDENT_BINARY") or str(uav_root_path / "artifacts" / "demo_erciyes_resident.bin"),
        resident_manifest=env.get("UAV_RESIDENT_MANIFEST") or str(
            uav_root_path / "artifacts" / "demo_erciyes_resident.manifest.json"
        ),
        resident_lower_bound=env.get("UAV_RESIDENT_LOWER_BOUND") or str(
            uav_root_path / "artifacts" / "demo_erciyes_resident_c_shaped.json"
        ),
        canonical_terrain_binary=env.get("UAV_CANONICAL_TERRAIN_BINARY") or str(
            uav_root_path / "artifacts" / "turkey_canonical_terrain_v1.bin"
        ),
        canonical_terrain_manifest=env.get("UAV_CANONICAL_TERRAIN_MANIFEST") or str(
            uav_root_path / "artifacts" / "turkey_canonical_terrain_v1.manifest.json"
        ),
        turkey_resident_binary=env.get("UAV_TURKEY_RESIDENT_BINARY") or str(
            uav_root_path / "artifacts" / "turkey_canonical_resident.bin"
        ),
        turkey_resident_manifest=env.get("UAV_TURKEY_RESIDENT_MANIFEST") or str(
            uav_root_path / "artifacts" / "turkey_canonical_resident.manifest.json"
        ),
        turkey_resident_lower_bound=env.get("UAV_TURKEY_RESIDENT_LOWER_BOUND") or str(
            uav_root_path / "artifacts" / "turkey_canonical_resident_c_shaped.json"
        ),
        precomputed_csr_dir=env.get("UAV_PRECOMPUTED_CSR_DIR", "").strip(),
        precomputed_csr_max_open_artifacts=_parse_int(
            env, "UAV_PRECOMPUTED_CSR_MAX_OPEN_ARTIFACTS", 4, min_value=1,
        ),
        warm_bbox=env.get("UAV_WARM_BBOX", "40.5,28.0,41.4,29.9"),
        route_cache_max_bytes=_parse_int(env, "UAV_ROUTE_CACHE_MAX_BYTES", 128 * 1024 * 1024, min_value=1),
        route_cache_max_items=_parse_int(env, "UAV_ROUTE_CACHE_MAX_ITEMS", 32, min_value=1),
        prefetch_max_area_m2=_parse_float(env, "UAV_PREFETCH_MAX_AREA_M2", 2_500_000_000.0, min_value=0.0),
        takeoff_line_switch_m=_parse_float(env, "UAV_TAKEOFF_LINE_SWITCH_M", 1_000.0, min_value=0.0),
        terminal_line_switch_m=_parse_float(env, "UAV_TERMINAL_LINE_SWITCH_M", 3_000.0, min_value=0.0),
    )


# --- GlobalRoutingConfig -------------------------------------------------------
# kinematik/global_route.py — active cross-region coordinator for UAV_PROFILE=global.

@dataclass(frozen=True)
class GlobalRoutingConfig:
    max_portal_candidates: int      # candidate cross-region portal points per hop
    portal_capture_radius_m: float  # capture radius around chosen portal waypoint
    max_hops: int                   # max region-to-region hops in cross-region search
    terrain_sample_pad_m: float     # padding around terrain sampling at region-portal boundary


def _load_global_routing_config(env: Mapping[str, str]) -> GlobalRoutingConfig:
    return GlobalRoutingConfig(
        max_portal_candidates=_parse_int(env, "GLOBAL_ROUTING_MAX_PORTAL_CANDIDATES", 5, min_value=1),
        portal_capture_radius_m=_parse_float(env, "GLOBAL_ROUTING_PORTAL_CAPTURE_RADIUS_M", 3_000.0, min_value=0.0),
        max_hops=_parse_int(env, "GLOBAL_ROUTING_MAX_HOPS", 5, min_value=1),
        terrain_sample_pad_m=_parse_float(env, "GLOBAL_ROUTING_TERRAIN_SAMPLE_PAD_M", 2_000.0, min_value=0.0),
    )


# --- ValidationLimitsConfig -------------------------------------------------------
# kinematik/validation.py, kinematik/models.py's Field(max_length=...) caps,
# and two "same concept, same value, 2 files" duplications consolidated per
# the merge rule.

@dataclass(frozen=True)
class ValidationLimitsConfig:
    max_restricted_area_vertices: int      # cap on total NFZ coordinate vertices per mission
    # Explicitly a "prototype backend" limit per validation.py's own error
    # message ("Prototip backend icin N en fazla 200 olmali") — preserved
    # as-is, not raised, just made visible/reviewable.
    max_fleet_size: int
    max_restricted_areas_per_request: int  # MissionPayload.restricted_areas Field(max_length=...)
    max_waypoints_per_request: int         # MissionPayload.waypoints Field(max_length=...)
    max_client_aircraft_ids: int           # MissionPayload.client_aircraft_ids Field(max_length=...)
    # Consolidated: uav_adapter.py:1199 and routes.py:218 both hardcoded
    # 250.0 for "checkpoint_capture_radius_m default when the client omits
    # it" — same concept, same value, two files; now one field referenced
    # from both.
    default_checkpoint_capture_radius_m: float
    # Consolidated: mission_tasks.py's plan_mission_task() hardcoded d=15.0
    # TWICE in the same function (once building the formation envelope, once
    # constructing SwarmEngine) — same concept, same value, one file; now
    # one field referenced from both call sites. Coupled with
    # alarm_thresholds.separation_min_m (8.0m, see kinematik/alarms/
    # config.py) — this value must stay comfortably ABOVE that alarm
    # threshold, or normal formation-flight spacing would trip a false
    # SEPARATION_BREACH alarm.
    formation_default_slot_spacing_m: float


def _load_validation_limits_config(env: Mapping[str, str]) -> ValidationLimitsConfig:
    return ValidationLimitsConfig(
        max_restricted_area_vertices=_parse_int(env, "MISSION_MAX_RESTRICTED_AREA_VERTICES", 5_000, min_value=1),
        max_fleet_size=_parse_int(env, "MISSION_MAX_FLEET_SIZE", 200, min_value=1),
        max_restricted_areas_per_request=_parse_int(env, "MISSION_MAX_RESTRICTED_AREAS_PER_REQUEST", 100, min_value=1),
        max_waypoints_per_request=_parse_int(env, "MISSION_MAX_WAYPOINTS_PER_REQUEST", 500, min_value=1),
        max_client_aircraft_ids=_parse_int(env, "MISSION_MAX_CLIENT_AIRCRAFT_IDS", 200, min_value=1),
        default_checkpoint_capture_radius_m=_parse_float(
            env, "MISSION_DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M", 250.0, min_value=0.0,
        ),
        formation_default_slot_spacing_m=_parse_float(env, "FORMATION_DEFAULT_SLOT_SPACING_M", 15.0, min_value=0.0),
    )


# --- UavEngineConfig -------------------------------------------------------------
# uav/ package internals (resident.py, terrain.py, tileprovider.py,
# service.py). uav/ is intentionally a fairly self-contained routing engine
# (uav/config.py's PlannerConfig is ITS OWN established centralization
# point — see that file), so most fields below are READ-ONLY MIRRORS: the
# authoritative env-var read stays inside the uav/ file itself (self-
# contained, no reverse dependency on this kinematik-level config module),
# and this dataclass exists purely so a human reviewing BackendConfig sees
# the current value side-by-side with everything else. Each field's comment
# says which file actually owns the read. A few fields (marked "wired via
# uav_adapter.py") ARE the live value, because uav_adapter.py — an in-scope
# kinematik-level file — is the one that constructs the object and already
# passes the value in explicitly (same pattern as the existing
# UAV_REGION_POOL_MAX_OPEN wiring).

@dataclass(frozen=True)
class UavEngineConfig:
    # Mirror only — uav/resident.py's ResidentTileProvider.__init__ reads
    # UAV_RESIDENT_DERIVED_CACHE_BYTES itself (already had env support before
    # this file existed).
    resident_derived_cache_budget_bytes: int
    # Mirror only — floor uav/resident.py applies via max(), no env var.
    resident_derived_cache_budget_min_bytes: int
    # Mirror + this file's default is now ALSO what uav/resident.py reads:
    # UAV_RESIDENT_ZONE_EDGE_MASK_CACHE_MAX_ENTRIES was added (as part of
    # this centralization pass) to replace an inlined-3x literal "48" in
    # that file with one named constant.
    resident_zone_edge_mask_cache_max_entries: int
    # Mirror + newly env-driven for the same reason as above (single
    # occurrence, but consistent treatment).
    resident_zone_soft_penalty_cache_max_entries: int
    # Mirror only, NOT wired — single internal use in uav/resident.py
    # (TileEndpointIndex), no existing call site parameter to thread a
    # config value through without changing that class's constructor.
    resident_endpoint_index_max_cached_tiles: int
    # Mirror only, deliberately NOT env-configurable — uav/terrain.py's own
    # comment warns that changing this breaks cache-key alignment with
    # already-cached chunks (90m DEM, 1024 cells = 92.16km chunks, sized so
    # store tiles align exactly).
    terrain_chunk_cells: int
    # Mirror + newly env-driven in uav/terrain.py (safe to change — pure LRU
    # eviction ceiling, no key-alignment implication).
    terrain_chunk_cache_max_entries: int
    terrain_dem_source_cache_max: int
    # Mirror only, FLAGGED DEAD/LEGACY — uav/tileprovider.py's
    # SQLiteTileProvider constructor defaults are never actually reached in
    # the wired path: uav_adapter.py's LazyDEMTileProvider always passes
    # PlannerConfig.tile_cache_budget_bytes/graph_cache_budget_bytes (512/256
    # MiB) explicitly. Mirrored here so the discrepancy (2GiB/1GiB class
    # defaults vs 512/256MiB actual runtime values) is visible to a reviewer.
    tileprovider_cache_budget_bytes: int
    tileprovider_graph_cache_budget_bytes: int
    # Mirror + newly env-driven in uav/service.py's PlannerService class
    # attribute (~2.4GB direct memory lever at the default of 40 tiles).
    service_union_tile_budget: int
    # Mirror only — uav/service.py's PlannerService.__init__ reads
    # UAV_SEARCH_MODE itself (already had env support before this file
    # existed).
    search_mode: str


def _load_uav_engine_config(env: Mapping[str, str]) -> UavEngineConfig:
    return UavEngineConfig(
        resident_derived_cache_budget_bytes=_parse_int(
            env, "UAV_RESIDENT_DERIVED_CACHE_BYTES", 512 * 1024 * 1024, min_value=1,
        ),
        resident_derived_cache_budget_min_bytes=16 * 1024 * 1024,
        resident_zone_edge_mask_cache_max_entries=_parse_int(
            env, "UAV_RESIDENT_ZONE_EDGE_MASK_CACHE_MAX_ENTRIES", 48, min_value=1,
        ),
        resident_zone_soft_penalty_cache_max_entries=_parse_int(
            env, "UAV_RESIDENT_ZONE_SOFT_PENALTY_CACHE_MAX_ENTRIES", 192, min_value=1,
        ),
        resident_endpoint_index_max_cached_tiles=64,
        terrain_chunk_cells=1024,
        terrain_chunk_cache_max_entries=_parse_int(env, "UAV_TERRAIN_CHUNK_CACHE_MAX_ENTRIES", 64, min_value=1),
        terrain_dem_source_cache_max=_parse_int(env, "UAV_TERRAIN_DEM_SOURCE_CACHE_MAX", 32, min_value=1),
        tileprovider_cache_budget_bytes=2 * 1024**3,
        tileprovider_graph_cache_budget_bytes=1 * 1024**3,
        service_union_tile_budget=_parse_int(env, "UAV_SERVICE_UNION_TILE_BUDGET", 40, min_value=1),
        search_mode=env.get("UAV_SEARCH_MODE", "merged").strip().lower(),
    )


# --- Read-only mirror of kinematik/alarms/config.py --------------------------

@dataclass(frozen=True)
class AlarmThresholdsRef:
    """Snapshot of kinematik/alarms/config.py's module constants, composed
    in BY IMPORT (not duplicated) — alarms/config.py is ALREADY the correct
    single-source-of-truth pattern for these values (frozen, single file, no
    ad-hoc env reads elsewhere) per the config-centralization review. Change
    alarms/config.py itself to change these; nothing here is env-overridable
    through BackendConfig."""
    low_battery_threshold_pct: float
    critical_battery_threshold_pct: float
    connection_lost_timeout_s: float
    default_max_altitude_m: float
    default_max_speed_mps: float
    separation_min_m: float


def _load_alarm_thresholds_ref() -> AlarmThresholdsRef:
    return AlarmThresholdsRef(
        low_battery_threshold_pct=alarms.LOW_BATTERY_THRESHOLD_PCT,
        critical_battery_threshold_pct=alarms.CRITICAL_BATTERY_THRESHOLD_PCT,
        connection_lost_timeout_s=alarms.CONNECTION_LOST_TIMEOUT_S,
        default_max_altitude_m=alarms.DEFAULT_MAX_ALTITUDE_M,
        default_max_speed_mps=alarms.DEFAULT_MAX_SPEED_MPS,
        separation_min_m=alarms.SEPARATION_MIN_M,
    )


# --- ObservabilityConfig ------------------------------------------------------
# kinematik/resource_monitor.py — periodic CPU/RAM/thread/disk logging for
# this process (+ its planning-pool workers) and the system as a whole,
# printed to the console and persisted to logs/backend/session-*/resources.log
# same as every other subsystem (see console_logging.py). Distinct from
# routes.py's /health `process_memory` field — that's a point-in-time snapshot
# returned only when something polls /health; this runs unconditionally on a
# fixed interval so resource trends show up in the logs even if nothing ever
# calls /health.

@dataclass(frozen=True)
class ObservabilityConfig:
    resource_log_enabled: bool
    resource_log_interval_seconds: float


def _load_observability_config(env: Mapping[str, str]) -> ObservabilityConfig:
    return ObservabilityConfig(
        resource_log_enabled=_parse_bool(env, "RESOURCE_LOG_ENABLED", True),
        resource_log_interval_seconds=_parse_float(
            env, "RESOURCE_LOG_INTERVAL_SECONDS", 30.0, min_value=1.0,
        ),
    )


# --- Root ------------------------------------------------------------------

@dataclass(frozen=True)
class BackendConfig:
    server: ServerConfig
    security: SecurityConfig
    planning_pool: PlanningPoolConfig
    operational: OperationalConfig
    timeline: TimelineConfig
    telemetry: TelemetryConfig
    simulation: SimulationConfig
    uav_paths: UavPathsConfig
    global_routing: GlobalRoutingConfig
    validation_limits: ValidationLimitsConfig
    uav_engine: UavEngineConfig
    observability: ObservabilityConfig
    # Composed in by import, not duplicated (see class docstrings above).
    planner: PlannerConfig
    alarm_thresholds: AlarmThresholdsRef

    def validate(self) -> None:
        """Cross-field checks that individual field parsing can't express.
        Per-field range/type checks already happened during parsing (each
        raises ValueError immediately with the bad env var name+value) — this
        only covers relationships BETWEEN fields. None of these checks can
        fail against this file's own defaults; they exist to catch an
        operator's env override that breaks an invariant another part of the
        code silently depends on."""
        if self.operational.runtime_owner_lease_seconds <= self.operational.runtime_publish_interval_seconds:
            raise ValueError(
                "OPERATIONAL_RUNTIME_OWNER_LEASE_SECONDS "
                f"({self.operational.runtime_owner_lease_seconds}) must be greater than "
                "OPERATIONAL_RUNTIME_PUBLISH_INTERVAL_SECONDS "
                f"({self.operational.runtime_publish_interval_seconds}) — otherwise an active "
                "runtime owner's entries can expire between publishes."
            )
        if not (
            self.timeline.min_duration_seconds
            <= self.timeline.default_duration_seconds
            <= self.timeline.max_duration_seconds
        ):
            raise ValueError(
                "TIMELINE_MIN_DURATION_SECONDS <= TIMELINE_DEFAULT_DURATION_SECONDS <= "
                "TIMELINE_MAX_DURATION_SECONDS must hold "
                f"({self.timeline.min_duration_seconds} <= {self.timeline.default_duration_seconds} <= "
                f"{self.timeline.max_duration_seconds} does not)."
            )
        if self.simulation.time_scale_min >= self.simulation.time_scale_max:
            raise ValueError(
                "SIM_TIME_SCALE_MIN must be < SIM_TIME_SCALE_MAX "
                f"({self.simulation.time_scale_min} >= {self.simulation.time_scale_max})."
            )
        if not self.security.cors_allow_origins:
            raise ValueError("CORS_ALLOW_ORIGINS resolved to an empty list; set at least one origin or \"*\".")


def load_backend_config(env: Mapping[str, str] = os.environ) -> BackendConfig:
    """Build a fresh BackendConfig from the given environment mapping (or the
    real process environment by default) and validate it. Raises ValueError
    with an actionable message if anything can't be parsed as its expected
    type/range. Most callers should use get_backend_config() instead (a
    cached singleton) — this function is for tests that want to build a
    config from a custom mapping without touching real process env vars."""
    config = BackendConfig(
        server=_load_server_config(env),
        security=_load_security_config(env),
        planning_pool=_load_planning_pool_config(env),
        operational=_load_operational_config(env),
        timeline=_load_timeline_config(env),
        telemetry=_load_telemetry_config(env),
        simulation=_load_simulation_config(env),
        uav_paths=_load_uav_paths_config(env),
        global_routing=_load_global_routing_config(env),
        validation_limits=_load_validation_limits_config(env),
        uav_engine=_load_uav_engine_config(env),
        observability=_load_observability_config(env),
        planner=PlannerConfig(),
        alarm_thresholds=_load_alarm_thresholds_ref(),
    )
    config.validate()
    return config


_cached_config: Optional[BackendConfig] = None


def get_backend_config() -> BackendConfig:
    """Process-wide cached BackendConfig, built from the real environment on
    first call and reused after that — this is the "loaded once" entry point
    every other backend module should import. Every module that needs a
    config value calls this at its own module-import time; since the result
    is cached here, they all end up sharing the exact same BackendConfig
    instance regardless of import order."""
    global _cached_config
    if _cached_config is None:
        _cached_config = load_backend_config(os.environ)
    return _cached_config


def reset_backend_config_cache_for_tests() -> None:
    """Test-only escape hatch: clears the cached singleton so a test that
    mutates os.environ (via monkeypatch.setenv) and wants get_backend_config()
    to pick up the change can force a fresh load. Not used by application
    code."""
    global _cached_config
    _cached_config = None
