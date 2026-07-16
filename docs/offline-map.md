# Offline Map Capability — Current State & Limitations

_Written as part of the eksikler.md #7 review ("Harita offline çalışabilir mi veya çalışmalı mı kontrol edilmeli")._

## What the PRD says

- `Project-UAV-PRD-v1.0-EN.md` §4.2 ("Out of Scope") explicitly lists **"Offline or disconnected operation modes"** as out of scope.
- Neither `Project-UAV_Original_Notes_Edited_EN.pdf` nor `Project-UAV_Expanded_Requirements_EN.pdf` mention offline capability at all (no requirement, no explicit exclusion) — the PRD's exclusion is the only documented position on this topic.
- **Conclusion**: full offline operation is not a contractual requirement. What follows is a resilience improvement made *in addition to* the documented scope, not a scope commitment.

## What already worked before this pass

`src/engine/cesiumProviders.js` was already architected offline-first:
- `createImageryProvider()` probes for a local XYZ tile set at `public/assets/tiles/{z}/{x}/{y}.jpg` and uses it if present.
- `createLocalTerrainProvider()` probes for a local quantized-mesh terrain set at `public/assets/terrain/` and uses it if present.
- Neither path uses Cesium Ion or requires an access token.
- The operator can force the choice via the HUD **MAP MODE** control (bottom bar; persisted in `hudConfig.mapMode`) instead of relying purely on automatic probing — `offline` never touches the network at all, `online` requires it, `auto` keeps the probe chain below.

The original gap this doc was written about: neither local data set existed in this repo at the time, so imagery fell back straight to an **online** Google satellite tile URL, and with no internet access *and* no local tiles the map would render blank. That gap is now closed for terrain (real Turkey regional quantized-mesh under `public/assets/terrain`, real EGM96/EGM2008 geoid grids under `public/assets/geoid`) and partially closed for imagery (a real Sentinel-2 cloudless sample now exists under `public/assets/tiles`, zoom 0-5 — see "What full offline fidelity would still require" below for extending it).

## What this pass added

`createImageryProvider()` now has a third fallback tier:

1. **Local tiles** (`public/assets/tiles`) — best quality, fully offline, if present.
2. **Online satellite** (Google tiles) — used only if a live network-reachability probe succeeds (same content-type-verified probe pattern as the local-tile check, with a 2.5s timeout so an offline network doesn't hang the map load).
3. **Bundled `NaturalEarthII`** — Cesium's own low-resolution world imagery, shipped inside the `cesium` npm package already installed (`Assets/Textures/NaturalEarthII`, served via the existing `/cesium/` static copy + `window.CESIUM_BASE_URL` in `main.jsx`). Zero network, zero new data files. This guarantees the map **never renders blank**, even fully air-gapped with no local tile set.

Terrain still has two tiers (local quantized-mesh → flat `EllipsoidTerrainProvider`) — no bundled offline terrain fallback exists in the `cesium` package the way `NaturalEarthII` exists for imagery, so on a fully offline machine with no local terrain set, the map falls back to a flat ellipsoid (no elevation). The cursor elevation readout (bottom bar `ALT:`) already degrades gracefully to `—` in that case (see `groundElevationMeters()` in `src/engine/cesiumInteraction.js`).

## What full offline fidelity would still require

The code and acquisition tooling both already exist — extending coverage is a data-acquisition/storage question, not a code change:

- `public/assets/tiles/{z}/{x}/{y}.jpg` — extend via `npm run imagery:mirror-global` (`scripts/mirror_global_imagery.mjs`, real Sentinel-2 cloudless from EOX). Currently mirrored through zoom 5 only (~1,365 tiles, a proof-of-concept scale); see `docs/terrain-data.md`'s "Global Imagery Mirror" section for the license caveats (commercial/defense use is not clearly covered by EOX's published terms — confirm with them before a production-scale pull) and realistic zoom-target/storage guidance before requesting deeper coverage.
- `public/assets/terrain/` — Turkey regional coverage is already real and complete (zoom 0-10, Copernicus GLO-30). `public/assets/terrain-global` extends this worldwide via `npm run terrain:mirror-global`; currently mirrored through zoom 6-7, well short of the source's real zoom-14 ceiling.

Either can be extended further by re-running the respective mirror script with a higher `--max-zoom` — both are resumable and skip tiles already on disk, so no work is repeated.
