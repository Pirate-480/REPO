# Tactical Swarm GCS

A React 19 and CesiumJS ground-control interface for live MAVLink aircraft telemetry, tactical map planning, drawing tools, multi-popup inspection, and mission history. The map uses WGS84 Earth-centered coordinates with a 2.5D terrain view.

## Start

```bash
npm install
npm run dev
```

Recommended local kinematik-backend configuration:

```dotenv
VITE_TELEMETRY_ENGINE=backend
VITE_BACKEND_API_URL=http://127.0.0.1:8000
VITE_BACKEND_WS_URL=ws://127.0.0.1:8000
```

Place these values in `.env.local` and restart the Vite process. The URL overrides can be omitted when the backend runs on its default local address.

When `VITE_TELEMETRY_ENGINE` is unset, the frontend instead uses its MAVLink WebSocket engine. In that mode `VITE_TELEMETRY_WS_URL` must point to `Code/gateway` or another MAVLink-over-WebSocket bridge, and `VITE_MAVLINK_COMMANDS_ENABLED=true` explicitly authorizes acknowledged commands. The telemetry endpoint must carry complete MAVLink byte frames. MAVLink 2 is preferred and MAVLink 1 is accepted as a fallback. The decoder validates frame CRCs and supports the minimal, common, and ArduPilotMega dialects included with `mavlink-mappings`.

In MAVLink gateway mode, command controls remain visible when no acknowledged command transport is configured. In that state they are disabled with an explicit reason and never mutate aircraft locally. Backend mode uses the planning API and mission WebSocket instead, so it does not use the MAVLink command-authorization flag.

## Geodesy

- Horizontal and Cartesian reference: WGS84 / ECEF.
- Internal Cesium height: WGS84 ellipsoid height.
- Operator MSL height: EGM96 orthometric height.
- Terrain source conversion: EGM2008 to WGS84 ellipsoid height.
- Display modes: WGS84, EGM96, and Combined.
- Geoid coverage: global 5-minute EGM96 and EGM2008 grids under `public/assets/geoid/`.

Unavailable terrain or geoid data is reported as unavailable; the UI does not substitute a zero altitude.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start the Vite development server |
| `npm run build` | Create the production build |
| `npm test` | Run the Vitest suite once |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run lint` | Run Oxlint |

## Architecture

- `src/engine/`: geodesy, geometry, detection, clustering, Cesium helpers, and other framework-independent domain logic.
- `src/services/`: MAVLink decoding, WebSocket transport, telemetry reconciliation, airport data, and persistence adapters.
- `src/store/`: drawing and UI state stores.
- `src/hooks/`: React integration for telemetry, selection, map tools, viewer lifecycle, and mission history.
- `src/components/`: the complete operational UI, map layers, popups, sidebars, tools, and detail panels.
- `src/test/`: shared real-protocol test fixtures.

The Training Engine, generated fleet, mock WebSocket server, pseudo-MAVLink wire format, and duplicate training frontend have been removed. The application does not create replacement aircraft when the live feed is unavailable.

## Verification

```bash
npm test
npm run lint
npm run build
```

Cesium rendering and pointer interactions also require in-browser verification against the development server.
