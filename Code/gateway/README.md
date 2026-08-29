# MAVLink gateway

Bridges the frontend's real MAVLink command/telemetry channel (`Code/frontend/src/services/TelemetrySocket.js`, `mavlinkCommandClient.js`) to a real MAVLink vehicle — a SITL simulator, a telemetry radio, or a real autopilot over USB/serial. It's a **byte-level relay, not a MAVLink parser**: the frontend already fully encodes/decodes MAVLink v1/v2 (`mavlinkEncoder.js`/`mavlinkDecoder.js`), so this service never duplicates that — see `frame_scan.py`'s header comment for the two subtleties that shape the design (frame reassembly for stream transports, and why outbound routing is fan-out rather than per-message parsing).

## Run it

```
cd Code/gateway
python -m venv .venv
.venv/Scripts/pip install -r requirements-dev.txt   # includes pymavlink, for fake_vehicle.py + tests only
copy .env.example .env                                # adjust GATEWAY_VEHICLES if needed
.venv/Scripts/python main.py
```

(`python main.py` reads `GATEWAY_WS_HOST`/`GATEWAY_WS_PORT` from `.env` and binds to them directly. The bare `uvicorn main:app` CLI form does **not** read these — pass `--host`/`--port` explicitly if using it instead: `uvicorn main:app --host 127.0.0.1 --port 8765`.)

Defaults (`GATEWAY_WS_PORT=8765`, `GATEWAY_VEHICLES=udpin:127.0.0.1:14550`) line up with the frontend's own default (`ws://127.0.0.1:8765`) and `fake_vehicle.py`'s own default target — no configuration needed for a first run.

## Manual smoke test (no browser needed)

```
# terminal 1
.venv/Scripts/python main.py

# terminal 2
.venv/Scripts/python fake_vehicle.py

# terminal 3
curl http://127.0.0.1:8765/health   # NOTE: /health is served over HTTP on the same host:port as the WS
```

`GET /health` should report the vehicle `"status": "connected"` with a recent `last_rx_at` timestamp within a couple of seconds. To drive it from the real frontend instead of `curl`, set (in `Code/frontend/.env.local`):

```
VITE_MAVLINK_COMMANDS_ENABLED=true
```

(`VITE_TELEMETRY_WS_URL`/`VITE_GCS_SYSTEM_ID`/`VITE_GCS_COMPONENT_ID` already default to values that match this gateway's own defaults — see `Code/frontend/src/hooks/useTelemetrySocket.js`.)

## Connecting real hardware later

`GATEWAY_VEHICLES` is the only thing that changes — going from the SITL/fake-vehicle UDP target to real hardware is a one-line config edit, zero code changes (the `"udp"`/`"tcp"`/`"serial"` strings only ever appear inside `transports/__init__.py`'s dispatch function; nothing else in the codebase knows or cares which one is active):

| Scenario | `GATEWAY_VEHICLES` value |
|---|---|
| SITL / fake vehicle (default) | `udpin:127.0.0.1:14550` |
| ArduPilot SITL's own TCP server | `tcp:127.0.0.1:5760` |
| USB-connected real autopilot | `serial:COM5:57600` (Windows) or `serial:/dev/ttyACM0:921600` (Linux) |
| Networked telemetry radio acting as a UDP server | `udpout:10.0.0.5:14550` |
| Multiple vehicles (swarm) | `udpin:127.0.0.1:14550@rover1,udpin:127.0.0.1:14560@rover2` |

Multi-vehicle commands are **fanned out** to every configured vehicle unparsed — real MAVLink-compliant firmware already checks a command's `target_system` field itself and ignores anything not addressed to it, so this reproduces correct behavior without the gateway needing to decode message payloads. See `registry.py`'s header comment and `tests/test_multi_vehicle_routing.py` for the reasoning and a live test of it against two real fake vehicles.

## Tests

```
.venv/Scripts/pytest
```

All tests use a real MAVLink v2 UDP peer (`fake_vehicle.py`, built on `pymavlink`) and `starlette.testclient.TestClient` — no ArduPilot/PX4 SITL binary, no frontend, no browser required.
