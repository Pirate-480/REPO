# How to Run

This repo is a UAV Ground Control Station: a React/Cesium frontend, a Python/FastAPI
mission-planning + flight-simulation backend, a thin JS "proxy" bridge module between
them, and an optional MAVLink gateway for talking to real hardware/SITL. This doc covers
everything needed to get it running locally on Windows, from a clean checkout to a
fully-wired live system.

If you only want the fast path, skip to **[Quick start](#4-quick-start)**.

---

## 1. Architecture at a glance

```
Code/
  frontend/   React + Vite + Cesium UI                    (npm, port 5173)
  proxy/      JS bridge: REST mission client, MAVLink v2   (consumed via Vite alias
              decode, telemetry reconciliation              "@proxy" -> proxy/backendAdapter,
                                                              no build step needed)
  backend/
    kinematik/  FastAPI: mission planning + 50Hz flight sim  (Python, port 8000)
    uav/        Vendored routing/planning engine (A*, terrain, no-fly zones)
    database/   skypath_data/<region>/ - active regional routing bundles
                graph_db.db             - legacy Turkey-only rollback store
  gateway/    FastAPI byte-relay: frontend <-> real MAVLink   (Python, port 8765,
              transport (UDP/TCP/serial)                      OPTIONAL, only for real
                                                                hardware/SITL)
```

The frontend can drive aircraft through one of two mutually-exclusive engines, chosen entirely
by `Code/frontend/.env.local` (see [§5](#5-telemetry-engine-which-drives-the-aircraft)):

| Mode | What moves the aircraft | Needs |
|---|---|---|
| **backend** | The kinematik backend's own real 50Hz physics simulation | `Code/backend/kinematik` running |
| **MAVLink gateway** (default when unset) | A real vehicle, SITL, or the `fake_vehicle.py` test peer | `Code/gateway` + a MAVLink peer |

For a normal development session you want **mode `backend`** — it's the one that makes
"Go to Target" / Route / Loiter / RTB commands actually move aircraft using the real
planning engine, with no extra hardware or gateway required.

---

## 2. Prerequisites

| Tool | Verified version | Check with |
|---|---|---|
| Python | 3.14.x (works down to 3.11+) | `python --version` |
| Node.js | 20+ (verified on 24.18.0) | `node --version` |
| npm | bundled with Node (verified on 11.16.0) | `npm --version` |
| PowerShell | Windows PowerShell 5.1 (built in) | — |

No external services or accounts are required. The git-ignored regional routing
artifacts described in [§7](#7-routing-database-regional-skypath-bundles) must be
installed locally before the backend can start in its default global profile.

---

## 3. First-time setup

Run these once per machine (or after a `git pull` that touches `requirements*.txt` /
`package.json`).

### 3.1 Backend (kinematik)

```bash
cd Code/backend
python -m venv .venv
.venv\Scripts\pip install -r kinematik\requirements.txt
```

For running the backend's own test suite too:

```bash
.venv\Scripts\pip install -r kinematik\requirements-dev.txt
```

No `.env` file is required when the regional dataset is installed at
`Code/backend/database/skypath_data`. See
[§7](#7-routing-database-regional-skypath-bundles) for its required layout and
the explicit Turkey-only rollback configuration.

### 3.2 Frontend

```bash
cd Code/frontend
npm install
```

### 3.3 Proxy (only if you want to run *its own* test suite)

The frontend consumes `Code/proxy/backendAdapter/*.js` directly via a Vite alias
(`@proxy`) — there is no build/install step required for the frontend to use it. You only
need to install it separately if you want to run its standalone Vitest suite:

```bash
cd Code/proxy
npm install
```

### 3.4 Gateway (optional — only for real MAVLink hardware/SITL)

Skip this entirely unless you're wiring up real hardware or a SITL simulator. See
[§9](#9-real-mavlink-gateway-optional) for the full picture.

```bash
cd Code/gateway
python -m venv .venv
.venv\Scripts\pip install -r requirements-dev.txt
```

---

## 4. Quick start

The repo includes `dev.ps1` at the root, which starts each service in its own visible
PowerShell window (closing a window / Ctrl+C stops just that service).

```bash
powershell -ExecutionPolicy Bypass -File .\dev.ps1
```

(The `-ExecutionPolicy Bypass` is only needed if your system blocks running local
scripts by default — it does not change any system-wide policy.)

This starts:
- **Backend** on `http://127.0.0.1:8000` (`uvicorn main:app`; reload is opt-in)
- **Frontend** on `http://localhost:5173` (`npm run dev`)

It preflight-checks that both venvs/`node_modules` exist first and fails fast with the
exact fix command if not.

To also start the real MAVLink gateway + a fake vehicle for testing it:

```bash
powershell -ExecutionPolicy Bypass -File .\dev.ps1 -Gateway -FakeVehicle
```

`-Gateway` alone starts just the gateway (you'd point it at real hardware/SITL yourself).
`-FakeVehicle` implies `-Gateway` and also starts `fake_vehicle.py`, a real MAVLink v2 UDP
peer standing in for hardware.

**Before your first run, make sure `Code/frontend/.env.local` has `VITE_TELEMETRY_ENGINE=backend`
set** (see [§5 below](#5-telemetry-engine-which-drives-the-aircraft)) — without it, aircraft
won't move when you send commands, even though everything else is running correctly.

Once both windows show ready:
1. Open `http://localhost:5173` in a browser.
2. Open `http://127.0.0.1:8000/debug/missions` in another tab to watch mission traffic live (see [§10](#10-inspecting-live-traffic)).

---

## 5. Telemetry engine (which drives the aircraft)

This is controlled by `Code/frontend/.env.local` — **create this file if it doesn't
exist** (it's gitignored, machine-specific, never committed). A fully-commented reference
of every variable lives in `Code/frontend/.env.example`; copy from there.

**You must restart `npm run dev` after editing this file** — a browser refresh alone does
not pick up env var changes (Vite bakes them in at startup).

### Mode: backend (recommended for normal dev work)

```env
VITE_TELEMETRY_ENGINE=backend
```

Every flight command becomes a real `POST /plan` to the kinematik backend, and aircraft
fly the backend's own simulated flight, streamed back over its mission WebSocket. Only
needs the kinematik backend running (§3.1/§4) — no gateway, no vehicle.

`VITE_BACKEND_API_URL` / `VITE_BACKEND_WS_URL` default to `http://127.0.0.1:8000` /
`ws://127.0.0.1:8000` — only set these if you're running the backend on a different
host/port.

### Mode: MAVLink gateway (default if `VITE_TELEMETRY_ENGINE` is unset)

```env
# VITE_TELEMETRY_ENGINE=backend   <- comment this OUT
VITE_MAVLINK_COMMANDS_ENABLED=true
VITE_TELEMETRY_WS_URL=ws://127.0.0.1:8765
```

This is not an in-browser simulation. `useTelemetrySocket.js` connects to the
configured MAVLink-over-WebSocket endpoint, and commands remain disabled until
`VITE_MAVLINK_COMMANDS_ENABLED` is exactly `true` and the transport is connected.
Run `Code/gateway` with a real vehicle, SITL, or `fake_vehicle.py` test peer. See
[§9](#9-real-mavlink-gateway-optional).

---

## 6. Running each service manually (without dev.ps1)

Useful if you want logs in your own terminal, or only need one service.

**Backend:**
```bash
cd Code/backend/kinematik
..\.venv\Scripts\python.exe -m uvicorn main:app --reload --port 8000
```

**Frontend:**
```bash
cd Code/frontend
npm run dev
```

**Gateway** (optional, real MAVLink only):
```bash
cd Code/gateway
.venv\Scripts\python.exe main.py
```

**Fake vehicle** (optional, pairs with the gateway for testing without real hardware):
```bash
cd Code/gateway
.venv\Scripts\python.exe fake_vehicle.py
```

---

## 7. Routing database: regional Skypath bundles

The default `UAV_PROFILE=global` discovers regional bundles under
`Code/backend/database/skypath_data`. Each `<region-id>/` directory is one
indivisible routing dataset containing `region.manifest.json`, `store_v2.db`,
resident graph binaries, canonical terrain, and ALT landmark data. Do not copy
or deploy a `store_v2.db` without its sidecars.

The current deployment contains seven regions: `balkans-01`, `eastmed-01`,
`europe-central-01`, `europe-west-01`, `middle-east-01`, `turkey-01`, and
`west-asia-lite-01`. These artifacts are git-ignored and total roughly 95 GiB,
so a clean Git checkout does not contain them. Restore or mount the complete
validated dataset at the path above before startup.

Global startup fails when it finds no usable region manifests, an invalid
manifest, or a region missing one of its expected runtime artifacts.
`GET /health` reports the selected profile, the regional catalog, and the
legacy store separately:

```json
{
  "route_core": {
    "planner_profile": "global",
    "artifact_dir": "...\\Code\\backend\\database\\skypath_data",
    "artifact_dir_exists": true,
    "store": "...\\Code\\backend\\database\\graph_db.db",
    "store_role": "legacy_fallback",
    "store_exists": true,
    "regional_catalog": {
      "enabled": true,
      "regions": 7,
      "load_errors": {},
      "missing_artifacts": {}
    }
  }
}
```

`graph_db.db` is retained as the old Turkey-only implementation. It is not
consulted by global routing. To roll back deliberately, set the following in
`Code/backend/kinematik/.env` and restart:

```env
UAV_PROFILE=turkey
UAV_STORE=C:\absolute\path\to\Code\backend\database\graph_db.db
```

Remove those overrides and restart to return to the regional catalog. Keep the
legacy store until the global deployment has completed its operational
acceptance period; it is a rollback asset, not a second source of truth.

---

## 8. Backend env vars (`kinematik/.env`)

Optional — copy `Code/backend/kinematik/.env.example` to
`Code/backend/kinematik/.env` only if you need to override something. **Nothing here is
required for normal use.** Restart `uvicorn main:app` after editing (a running process
doesn't pick up `.env` changes).

| Var | Default | Purpose |
|---|---|---|
| `UAV_ROOT` | repo's `Code/backend/` dir | Root the other paths below resolve relative to |
| `UAV_PROFILE` | `global` | `global` regional catalog; set `turkey` only for the legacy rollback |
| `UAV_ARTIFACT_DIR` | `<UAV_ROOT>/database/skypath_data` | Root containing the regional bundle directories |
| `UAV_REGION_POOL_MAX_OPEN` | `1` | Unpinned regional runtimes retained per planning worker |
| `UAV_STORE` | `database/graph_db.db` | Legacy single-region store, used only by `UAV_PROFILE=turkey` |
| `UAV_DEM_DIR` | `<UAV_ROOT>/COP90_hh_subset_34N_43N_24E_45E` | Copernicus DEM tiles used by legacy/lazy-building profiles |
| `UAV_RESIDENT_BINARY` / `_MANIFEST` / `_LOWER_BOUND` | `<UAV_ROOT>/artifacts/demo_erciyes_resident.*` | Only for `resident_demo` profile |
| `UAV_CANONICAL_TERRAIN_BINARY` / `_MANIFEST` | `<UAV_ROOT>/artifacts/turkey_canonical_terrain_v1.*` | Precomputed terrain mosaic (skips runtime DEM reprojection cost) |
| `UAV_TURKEY_RESIDENT_BINARY` / `_MANIFEST` / `_LOWER_BOUND` | `<UAV_ROOT>/artifacts/turkey_canonical_resident.*` | Optional mmap speed bridge for the `turkey` profile — absent by default, gracefully falls back to the SQLite+lazy-DEM path |
| `UAV_PRECOMPUTED_CSR_DIR` | unset | Precomputed (not lazy) tile directory, if you have one |
| `UAV_WARM_BBOX` | `40.5,28.0,41.4,29.9` (Marmara) | Region to pre-warm routing tiles for on startup |

---

## 9. Real MAVLink gateway (optional)

Only needed if you're connecting real hardware or a SITL simulator instead of using the
backend's own simulation (§5's "backend" mode is almost always what you want for regular
dev work).

Config lives in `Code/gateway/.env` (auto-created from `.env.example` by `dev.ps1 -Gateway`
if missing). Key vars:

```env
GATEWAY_WS_HOST=127.0.0.1
GATEWAY_WS_PORT=8765
GATEWAY_VEHICLES=udpin:127.0.0.1:14550
GATEWAY_LOG_LEVEL=INFO
```

`GATEWAY_VEHICLES` connection-string schemes:
- `udpin:<host>:<port>` — gateway listens, peer learned from first datagram (matches SITL's `--out=udp:...`, and most real-hardware setups)
- `udpout:<host>:<port>` — gateway connects out as the initiator
- `tcp:<host>:<port>` — gateway connects out as a TCP client (matches SITL's default `tcp:127.0.0.1:5760`)
- `serial:<device>:<baud>` — real hardware over USB/UART, e.g. `serial:COM5:57600`

Multiple vehicles: comma-separated, optional `@label` suffix, e.g.
`udpin:127.0.0.1:14550@rover1,udpin:127.0.0.1:14560@rover2`.

Going from the fake vehicle / SITL to real hardware is a **one-line config change, zero
code changes**.

Full protocol/architecture details: `Code/gateway/README.md`.

---

## 10. Inspecting live traffic

The backend ships a built-in, auto-refreshing debug dashboard — open it directly in a
browser tab while the backend is running:

**`http://127.0.0.1:8000/debug/missions`**

It shows every mission request (formation, waypoints, no-fly zones, byte sizes, planning
duration) plus a packet viewer with the raw MAVLink fields and processed telemetry for
every aircraft, per tick — the actual bytes sent over each mission's WebSocket. Same-origin
JSON equivalents (for scripting) are documented in the endpoint list below.

Other useful endpoints:

| Endpoint | Purpose |
|---|---|
| `GET /health` | Backend status, active store path, mission counts |
| `GET /debug/missions/data` | JSON version of the dashboard's mission list |
| `GET /debug/missions/{id}/packets` | Raw packet log for one mission, as JSON |
| `GET /alarms/{id}` | Active alarms for a mission |
| `GET /plan/telemetry-extra/{id}` | Risk score, battery/fuel ETA, mission progress |
| `GET /plan/path-bytes/{id}` | Planned route, raw bytes |
| `GET /plan/followed-path-bytes/{id}` | Predicted *actually-flown* route (real accel/turn-radius physics), raw bytes |

From the frontend's side, browser DevTools → Network tab shows every REST call and the
mission WebSocket connection directly.

---

## 11. Running the test suites

**Backend (kinematik + the vendored routing engine):**
```bash
cd Code/backend/kinematik
..\.venv\Scripts\python.exe -m pytest -q
```

**Frontend:**
```bash
cd Code/frontend
npm run test
```

**Proxy** (requires `npm install` in `Code/proxy` first, see §3.3):
```bash
cd Code/proxy
npm run test
```

**Gateway** (requires the gateway venv from §3.4):
```bash
cd Code/gateway
.venv\Scripts\python.exe -m pytest -q
```

---

## 12. Verifying everything works end-to-end

1. Start backend + frontend (§4/§6), with `VITE_TELEMETRY_ENGINE=backend` set.
2. Open `http://localhost:5173`, place/select an aircraft, issue a "Go to Target" or
   "Route" command.
3. Confirm the aircraft actually starts moving on the map.
4. Cross-check on `http://127.0.0.1:8000/debug/missions` — you should see the mission
   appear with status `READY` within a couple of seconds, with real waypoint/byte-size data.
5. Alternatively, from a terminal:
   ```bash
   curl http://127.0.0.1:8000/health
   curl -X POST http://127.0.0.1:8000/plan -H "Content-Type: application/json" -d "{\"start\":{\"lat\":40.98,\"lon\":29.02,\"alt\":300},\"goal\":{\"lat\":41.02,\"lon\":29.15,\"alt\":300},\"N\":3,\"formation\":\"V\"}"
   curl http://127.0.0.1:8000/plan/status/<mission_id_from_above>
   ```
   A `READY` status confirms the whole planning engine + database is wired correctly.

---

## 13. Troubleshooting

**Aircraft don't move when I send commands.**
`Code/frontend/.env.local` is missing or `VITE_TELEMETRY_ENGINE` isn't set to `backend`
(the default MAVLink engine has nothing listening on its WS target unless you've also
started the gateway and a MAVLink peer). Set it, then restart `npm run dev`; a browser
refresh alone does not reload Vite environment variables.

**PowerShell won't run `dev.ps1`.**
Execution policy is blocking local scripts. Use
`powershell -ExecutionPolicy Bypass -File .\dev.ps1` — this is a per-invocation bypass,
it does not change your system policy.

**"Backend venv not found" / "Frontend dependencies not installed" when running `dev.ps1`.**
Run the corresponding step from [§3](#3-first-time-setup) — `dev.ps1` preflight-checks
and tells you the exact fix command.

**Port already in use (5173 or 8000).**
Something else (maybe a previous session's still-running process) is bound to that port.
Check with `netstat -ano | findstr :8000` (or `:5173`), then close that window or
`taskkill /F /PID <pid>`.

**Backend process disappears with no error/traceback in its log.**
This has been observed as an external process being killed outside the app's own control
(not a crash) — `main.py` importing cleanly (`python -m py_compile main.py` / a fresh
`uvicorn main:app` run) rules out a code issue. Just restart it (§6).

**`dem_dir_exists: false` in `/health`.**
Expected on a fresh checkout — see [§7](#7-database-graph_dbdb). Not an error.

**Long-distance routes (300km+) are slow, or a full-country-spanning route seems to hang.**
Known, unresolved upstream limitation in the routing engine for very long corridors — see
`Code/backend/uav/`'s notes. Regional routes (≤~500km) are fast (single-digit seconds);
true edge-to-edge national routes can take minutes. Not something to debug locally.

---

## 14. Ports reference

| Service | Port | URL |
|---|---|---|
| Frontend (Vite) | 5173 | `http://localhost:5173` |
| Backend (kinematik) | 8000 | `http://127.0.0.1:8000` |
| Gateway (optional) | 8765 | `ws://127.0.0.1:8765` |
| Fake vehicle (optional) | 14550 (UDP) | — |
