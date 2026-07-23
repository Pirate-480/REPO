# Backend Mission-Planning Performance — Findings & Open Work

## Goal

Make `/plan` (mission dispatch → READY) feel instantaneous, and understand what it
would take to plan a large swarm (N=200) over the longest possible route across
the loaded Turkey map data.

## Summary

| Question | Answer |
|---|---|
| Is mission planning still globally serialized? | **No, fixed.** Was a single `threading.Lock` around all of `plan_mission_task` — every mission in the whole process queued behind it regardless of core count. Removed; the CPU-heavy search now runs in a 2-worker `ProcessPoolExecutor`. |
| Is telemetry cadence accurate? | **Yes, fixed.** WS loop drifted to ~58ms against a 50ms/20Hz target (no compensation for the tick's own work time). Now a fixed-rate scheduler; measured average is 50.00ms. |
| Does Numba help the A* search? | **No, tested at N=2, N=50, and N=200 (short routes).** Steady-state time is statistically identical with or without Numba at every N tried. Left uninstalled. |
| Is N=200 on a short/regional route fast? | **Yes.** ~0.27–0.36s steady-state regardless of N (2 through 200) once the worker pool's own caches are warm. |
| Is N=200 on the longest possible route fast? | **No — it doesn't even complete.** See below. |
| Can "more multiprocessing" close the gap to ~20ms for a long route? | **No.** The dominant cost is one sequential A* search per mission; process-pool parallelism speeds up *concurrent different missions*, not one mission's own internal search time. |

## What changed this session (already done, verified)

- **`state.py` / `mission_tasks.py` / `main.py`**: `state.planning_lock` no longer wraps
  mission planning. `uav_bridge.plan(...)` (the actual graph-build + A* search) now runs via
  `loop.run_in_executor(state.planning_process_pool, ...)`, a `ProcessPoolExecutor` created at
  startup (`state.PLANNING_POOL_WORKERS`, default `min(2, cpu_count())`). Workers start lean
  (no pre-warming — see "Numba / warm_region" below for why that was tried and reverted).
  Verified: 2 concurrent missions complete in ~2.5s total (was ~2x a single mission's time
  before); 3 concurrent missions in ~2.4s total (2-worker pool correctly queues the 3rd).
- **`routes.py`**: both WS telemetry loops (`websocket_telemetry`,
  `websocket_telemetry_json`) now use a fixed-rate scheduler (track the next tick's absolute
  timestamp, sleep the remainder, resync if more than one tick behind) instead of a flat
  `sleep(TICK)` after each send. Verified average frame interval: 50.00ms (was ~58.4ms).
- **`Code/backend/compression/`**: removed. It was a Python-3.12-era polyfill for a package
  Python 3.14 now ships for real (`compression.zstd`). Since every venv in this repo is
  actually on 3.14.6, the local folder was shadowing the real stdlib package whenever
  `Code/backend` ended up on `sys.path` — breaking `gzip` → `pandas` imports in the new worker
  processes (and latently, anything else on this machine relying on real `compression.zstd`,
  e.g. `httpx2`, pip's vendored `urllib3`). Verified the real stdlib module has the same
  `compress()`/`decompress()` API `uav/store.py` expects; all tests still pass.
- **`dev.ps1`**: `Stop-ProcessOnPort` switched from PowerShell's `Stop-Process -Force` to
  `taskkill /F /T`. Confirmed empirically that `Stop-Process` does **not** kill child
  processes — it was orphaning the 2 worker processes (each holding real memory) on every
  backend restart during dev. `taskkill /T` tree-kills correctly.
- **`validation.py`**: N cap raised from 50 → 200 (was blocking the N=200 test entirely; no
  other code depends on the old cap).
- **Numba / `warm_region`**: tried and reverted twice this session.
  - Round 1 (unfair test, N=2/N=3, different formations): looked like a large regression.
  - Round 2 (fair, controlled test — same exact route repeated, isolated per-worker JIT cost):
    - N=2: pure-Python steady-state 0.27s; Numba steady-state 0.27–0.28s (identical); Numba's
      one-time per-worker JIT cost was 2.5–3.2s.
    - N=50: pure-Python steady-state 0.34s; Numba steady-state 0.34–0.36s (identical); Numba
      cold cost 0.97–1.27s.
  - Conclusion: the A* kernel Numba compiles is not the bottleneck at these problem sizes —
    something else in the Python-level orchestration dominates, so JIT-compiling that one loop
    buys nothing while its compile cost is pure overhead.
  - Separately tried pre-warming each worker at startup via `uav_adapter.warm_region()`
    (compiles the JIT kernel + pre-loads the default region's corridor into a `ProcessPoolExecutor`
    `initializer`). Reverted: cost ~1.7–4GB of RAM *per worker* (measurements varied by how long
    the process had been running) for a corridor pre-load that produced **no measurable time
    difference** on an identical warm-vs-cold request (2.26s vs 2.33s, within noise, from the
    pre-refactor single-process baseline). Not worth the memory. Workers now start lean
    (~128MB) and warm naturally from real traffic.

## The long-route findings (not yet resolved — this is the open work)

Constructed the longest diagonal that stays inside the precomputed graph store's tile range
(`database/graph_db.db`, `tile_stats` reports `tx: -21..18, ty: -9..11` at 50km/tile — a 2-tile
margin was used to avoid the corridor's half-width padding reaching outside that range):

- Start: `lat=35.111, lon=24.844`
- Goal: `lat=42.372, lon=45.019`
- ~1920km great-circle distance, N=200, formation V

Reproduced directly against `uav_bridge.plan(...)` (bypassing the API) to get full tracebacks:

### Finding 1 — the A* search alone takes 83.4 seconds

```
[UAV-FAZ] test123-leg0: timings={'cold_load_s': 0.0, 'attach_s': 0.0125, 'astar_s': 83.358,
'gate_s': 0.1239, 'shortcut_s': 0.7198, 'fillet_s': 0.0, 'final_validation_s': 0.0007}
load={'reused_superset': True, 'tiles': 94}
```

`astar_s` dwarfs every other phase combined. This is the leader-route search only — it runs
once regardless of N (formation offsets are applied after). It is a single, sequential
graph search over a 94-tile corridor; there is no way to parallelize *this one search* across
workers without redesigning the search itself (the process-pool work this session
parallelizes *independent* missions, not the internal steps of one mission's own search).

Closing an 83s → 20ms gap (~4,000x) is not achievable by adding more processes/threads to the
current algorithm. It would require a different approach for long-haul routes specifically —
e.g. a coarser/hierarchical first pass (contraction hierarchies, landmark-based pruning
already partially present per `uav/landmark_alt.py`, or a multi-resolution grid) that only
refines to full resolution near the actual path — a real algorithmic project, not a config
change.

### Finding 2 — it then crashes with an out-of-memory error

After the (slow) leader path is found, formation-slot validation runs and crashes outright:

```
File "uav/validate.py", line 96, in segments_ok
    tz = self.terrain.sample(xs.ravel(), ys.ravel()).reshape(xs.shape)
File "uav/terrain.py", line 55, in sample
    tx = fx - ix
numpy._core._exceptions._ArrayMemoryError: Unable to allocate 4.16 GiB for an array with
shape (558018000,) and data type float64
```

This is `_validate_formation_sweep` → `segments_ok` → `terrain.sample`, called from
`kinematik/uav_adapter.py:1346`. For a long route (many segments) combined with N=200 (many
formation offsets), something in this chain builds one dense array sized as (roughly)
segments × offsets × sampling-resolution instead of chunking/streaming the terrain sampling.
**This means N=200 on a route this long does not currently complete at all** — independent of
speed, it's a hard crash. Shorter regional routes at N=200 do not hit this (confirmed working,
~0.34s), so the bug is specifically triggered by the long-route × high-N combination.

Note: `uav/terrain.py`, `uav/validate.py`, and `uav_adapter.py` are the vendored/upstream `uav`
package this session has been careful not to modify directly (repo-specific adaptation is
meant to live in `uav_bridge.py` per `mission_tasks.py`'s own comments) — this bug lives in
that vendored code, so fixing it is a decision to make deliberately, not a side effect of
other work.

## Options for future work (user has not yet chosen one — pick this up here)

1. **Fix the crash first.** Make `uav/terrain.py#sample` (or its caller in
   `uav/validate.py#segments_ok`) chunk/batch its array construction instead of allocating
   everything at once, so N=200 + long routes at least *complete* (likely still tens of
   seconds, not milliseconds — this fixes correctness, not the 83s search time).
2. **Drop the sub-second target for continent-scale routes.** Keep "instantaneous" scoped to
   realistic regional missions, where it's already achieved (~0.27–0.36s steady-state,
   independent of N). Long-haul missions are inherently a different cost class.
3. **Investigate a faster long-route search algorithm.** Hierarchical/coarse-to-fine search or
   precomputed shortcuts for long-haul corridors specifically. Real R&D effort, no guaranteed
   timeline, would need its own scoping session.
4. Some combination — e.g. fix the crash now (so large/long missions are at least usable) and
   defer the algorithmic speedup question.

## Reproduction recipe (for whoever picks this up)

```python
# from Code/backend/kinematik, with the venv active and UAV_STORE set:
import uav_bridge
from models import MissionPayload
from formation import formation_envelope

payload = MissionPayload(
    start={"lat": 35.111, "lon": 24.844, "alt": 3000},
    goal={"lat": 42.372, "lon": 45.019, "alt": 3000},
    N=200, formation="V",
)
envelope = formation_envelope(payload.formation, payload.N, 15.0)
meta, packet = uav_bridge.plan("test123", payload, "/tmp/test_path.csv", envelope)
```

This reproduces both findings directly (skips the API/process-pool layer, so tracebacks are
immediate and unambiguous — the earlier `/plan` dispatch just reports
`FAILED: <str(exception)>` with no traceback, which is why this repro path was necessary the
first time).
