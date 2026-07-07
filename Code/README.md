# Project-UAV — Week 1

Swarm Operations C2 interface (see the PRD in `Docs/`). Week 1 scope: the 2.5D map workspace, the Select/Ruler/Target/Draw/Expander toolset, a sample two-swarm/five-UAV mock fleet, and the map-style registry. Live WebSocket telemetry, the full mission-command set, and the full UAV summary panel are later weeks — see `Docs/week01/prd-compliance-audit.md` for exactly what's in vs. deferred.

## Requirements

- Node.js 18+ and npm.

## Install

```bash
npm install
```

This also runs `scripts/copy-cesium-assets.js` automatically (via `postinstall`), which copies CesiumJS's static runtime assets (`Assets/`, `ThirdParty/`, `Widgets/`, `Workers/`) into `public/cesium/`. That folder is gitignored and regenerated on every install/dev/build — never edit it directly.

## Dev server

```bash
npm run dev
```

Opens on `http://localhost:5173`. No backend/WebSocket server is required yet — UAV telemetry is a local mock generator (`src/engine/mockTelemetry.js`) ticking at ~30Hz, standing in for the real simulator integration that lands in Week 3.

## Production build

```bash
npm run build   # outputs to dist/
npm run preview # serves the dist/ build locally, for a quick sanity check
```

## Optional: high-resolution satellite imagery

The app runs correctly with zero API keys configured — the default map style (`GSAT`, EOX Sentinel-2) needs none. If you want the sharper `GSAT_HIRES` MapTiler-backed style:

1. Copy `.env.example` to `.env` (already gitignored).
2. Get a free key at [maptiler.com](https://www.maptiler.com) and set `VITE_MAPTILER_KEY` in `.env`.
3. Set `ACTIVE_MAP_STYLE` to `MAP_STYLE_ID.GSAT_HIRES` in `src/config/mapStyle.config.js`.

Without a key, `GSAT_HIRES` safely falls back to `GSAT` rather than sending a doomed keyless request — see `src/config/mapStyles.js` for the full style registry and the reasoning behind each provider choice.

## Project structure

```
src/
  components/   UI components and per-tool map layers (one file per tool/layer)
  hooks/        Shared interaction hooks (click handling, selection, pan/cancel, ...)
  engine/       Framework-agnostic logic: geometry, clustering, mock telemetry, constants
  store/        drawingStore — the single source of truth for targets/routes/areas/markers/measurements
  config/       Map-style registry and the one file that selects the active style
  services/     applyMapStyle — turns a style registry entry into real Cesium imagery layers
```

## WebSocket / simulator integration

Not yet applicable — this arrives in Week 3 per the PRD's delivery plan. When it lands, the endpoint configuration will be documented here.
