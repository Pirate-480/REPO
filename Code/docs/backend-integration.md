# Backend integration

## Architecture

- The React/Cesium frontend runs on `http://127.0.0.1:5180` from `Code/frontend`.
- The FastAPI SkyPath backend runs on `http://127.0.0.1:8000` from `Code/backend/kinematik/main.py`.
- `Code/proxy/backendAdapter/backendMissionClient.js` is the browser-to-backend boundary. It creates missions, polls their status, fetches route packets, and opens the mission WebSocket.
- `Code/frontend/src/hooks/useBackendTelemetryEngine.js` owns the frontend mission lifecycle and turns decoded telemetry into map-aircraft state.
- `Code/backend/run_backend.ps1` sets the SkyPath database/profile variables and starts Uvicorn. It uses `Code/skypath_turkey_canonical_v2.db`.

## Starting the services

```powershell
# terminal 1
cd Code/backend
.\run_backend.ps1

# terminal 2
cd Code/frontend
npm run dev -- --port 5180 --host 127.0.0.1 --strictPort
```

The frontend connection is enabled by `Code/frontend/.env.local`:

```dotenv
VITE_TELEMETRY_ENGINE=backend
VITE_BACKEND_API_URL=http://127.0.0.1:8000
VITE_BACKEND_WS_URL=ws://127.0.0.1:8000
```

`backendMissionClient.js` is imported through the `@proxy` Vite alias. The defaults are also port 8000, so an absent env file does not silently target the removed port-8010 backend.

## REST protocol

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Service, planner, database, and warmup status. |
| `POST` | `/plan` | Create a mission and return immediately. |
| `GET` | `/plan/status/{mission_id}` | Poll `ACCEPTED`, planning states, `READY`, or a failure/rejection. |
| `GET` | `/plan/path-bytes/{mission_id}` | Planned `GPLN v1` binary route for map rendering. |
| `GET` | `/plan/followed-path-bytes/{mission_id}` | Predicted follower route packet. |
| `GET` | `/plan/telemetry-extra/{mission_id}` | Derived risk, battery/fuel, progress, and ETA. |
| `GET` | `/alarms/{mission_id}` | Active backend-generated alarms. |
| `POST` | `/plan/reform/{mission_id}` | Reform remaining aircraft after a split. |
| `POST` | `/plan/prefetch-zones` | Best-effort no-fly-zone prewarm. |
| `GET`/`POST` | `/sim/time` | Read or set simulation scale/pause. |

Example Go to Target / Route request:

```json
{
  "start": { "lat": 41.0082, "lon": 28.9784, "alt": 1200 },
  "goal": { "lat": 41.012, "lon": 28.99, "alt": 1200 },
  "formation": "V",
  "N": 1,
  "restricted_areas": null,
  "waypoints": [],
  "checkpoint_mode": "PASS_THROUGH",
  "checkpoint_capture_radius_m": 250
}
```

Response:

```json
{ "mission_id": "4690f7dc", "status": "ACCEPTED" }
```

A status response is shaped as:

```json
{ "mission_id": "4690f7dc", "status": "READY" }
```

For a waypoint Route command, populate `waypoints` with `{lat, lon, alt}` points between `start` and `goal`. For Loiter, additionally send `orbit_center: {lat, lon, alt}` and a positive `orbit_radius_m`. A reform command sends:

```json
{ "aircraft_ids": [1, 2], "formation": "LINE" }
```

No-fly-zone prewarm sends:

```json
{ "restricted_areas": [/* GeoJSON-like restricted-area features */] }
```

## Incoming telemetry

The frontend production stream is `ws://127.0.0.1:8000/ws/telemetry/{mission_id}`. It emits 10 Hz binary MAVLink v2 batches; the backend simulation itself continues at 50 Hz. Each aircraft contributes `GLOBAL_POSITION_INT`, `SYS_STATUS`, and `BATTERY_STATUS`; the adapter decodes these before the map uses them.

Important `GLOBAL_POSITION_INT` fields are `sysid` (aircraft identity), `lat` and `lon` (degrees after dividing raw integers by `1e7`), `alt` (MSL millimetres), `vx`/`vy` (cm/s), and `hdg` (centidegrees). `SYS_STATUS.battery_remaining` is the battery percentage; `BATTERY_STATUS.battery_remaining` carries the simulation fuel percentage.

The optional inspection stream `ws://127.0.0.1:8000/ws/telemetry-json/{mission_id}` emits 20 Hz JSON row arrays:

```json
[[1, "LINE", 41.011959, 28.989875, 1200.0, 70.359066, 0.0]]
```

The row fields are `[aircraft_id, formation, latitude, longitude, altitude_msl, heading_deg, speed_mps]`.

Derived mission data from `/plan/telemetry-extra/{mission_id}` contains per-aircraft `riskScore`, `batteryMinutesRemaining`, and `fuelRangeKm`, plus mission `progress`, `etaSeconds`, and `status`.

## Compatibility and limitations

- SkyPath 1.1 does not expose the removed `/plan/prefetch` or `/plan/prefetch-route` endpoints. The corresponding adapter methods are successful no-ops; real mission dispatch is unaffected. Zone prefetch remains active.
- The distributed dataset contains the Turkey SQLite graph but not the optional canonical terrain/resident artifacts. The backend uses the canonical SQLite graph; without the optional terrain/resident artifacts, cold planning is therefore slower. The health response reports `dem_exists: false` when no DEM directory has been supplied.
- A mission begins advancing when a mission telemetry WebSocket client is connected. Keeping the frontend open supplies that client.
- Planner warmup is best-effort. On this machine it can fail while allocating a 1.23 GiB array; the health endpoint remains available and normal mission planning falls back to on-demand loading.
- Python 3.12 is the available local runtime. The source notes Python 3.14, but the installed environment and the verified FastAPI/SkyPath workflow run under 3.12.
## Runtime performance diagnostics

`GET /debug/performance` is a read-only, in-memory diagnostic endpoint. It exposes rolling timing summaries for the 50 Hz simulation loop and 10 Hz MAVLink UI stream. It is intended for local profiling and contains no mission payload or persistent telemetry history.

Key fields: `sim_tick_wall_ms`, `sim_tick_lag_ms`, `sim_update_ms`, `telemetry_encode_ms`, `telemetry_send_ms`, `telemetry_cycle_ms`, `telemetry_interval_ms`, and `telemetry_frame_bytes`.
## Planner warmup and queue timing

`GET /health` exposes both `global_planner.warm` (main process) and `global_planner.worker_warm` (the single planner worker). Treat `READY` in both objects as the fully warmed state.

`GET /plan/status/{mission_id}` additionally returns `timing`: `queue_wait_ms`, `lock_wait_ms`, `planner_worker_ms`, `planning_compute_ms`, and `total_elapsed_ms`. These additive fields are diagnostic and do not alter the existing frontend contract.