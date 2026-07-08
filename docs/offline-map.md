# Offline Map Capability — Current State & Limitations

_Written as part of the eksikler.md #7 review ("Harita offline çalışabilir mi veya çalışmalı mı kontrol edilmeli")._

## What the PRD says

- `Project-UAV-PRD-v1.0-EN.md` §4.2 ("Out of Scope") explicitly lists **"Offline or disconnected operation modes"** as out of scope.
- Neither `Project-UAV_Original_Notes_Edited_EN.pdf` nor `Project-UAV_Expanded_Requirements_EN.pdf` mention offline capability at all (no requirement, no explicit exclusion) — the PRD's exclusion is the only documented position on this topic.
- **Conclusion**: full offline operation is not a contractual requirement. What follows is a resilience improvement made *in addition to* the documented scope, not a scope commitment.

## What already worked before this pass

`src/engine/cesiumProviders.js` was already architected offline-first:
- `createImageryProvider()` probes for a local XYZ tile set at `public/assets/tiles/{z}/{x}/{y}.png` and uses it if present.
- `createLocalTerrainProvider()` probes for a local quantized-mesh terrain set at `public/assets/terrain/` and uses it if present.
- Neither path uses Cesium Ion or requires an access token.

The gap: if neither local data set exists (true of this repo today — nothing under `public/assets/`), imagery fell back straight to an **online** Google satellite tile URL. With no internet access *and* no local tiles, the map would render blank.

## What this pass added

`createImageryProvider()` now has a third fallback tier:

1. **Local tiles** (`public/assets/tiles`) — best quality, fully offline, if present.
2. **Online satellite** (Google tiles) — used only if a live network-reachability probe succeeds (same content-type-verified probe pattern as the local-tile check, with a 2.5s timeout so an offline network doesn't hang the map load).
3. **Bundled `NaturalEarthII`** — Cesium's own low-resolution world imagery, shipped inside the `cesium` npm package already installed (`Assets/Textures/NaturalEarthII`, served via the existing `/cesium/` static copy + `window.CESIUM_BASE_URL` in `main.jsx`). Zero network, zero new data files. This guarantees the map **never renders blank**, even fully air-gapped with no local tile set.

Terrain still has two tiers (local quantized-mesh → flat `EllipsoidTerrainProvider`) — no bundled offline terrain fallback exists in the `cesium` package the way `NaturalEarthII` exists for imagery, so on a fully offline machine with no local terrain set, the map falls back to a flat ellipsoid (no elevation). The cursor elevation readout (bottom bar `ALT:`) already degrades gracefully to `—` in that case (see `groundElevationMeters()` in `src/engine/cesiumInteraction.js`).

## What full offline fidelity would still require

Nothing in the code needs to change — both provider factories already probe these exact paths:

- `public/assets/tiles/{z}/{x}/{y}.png` — a real XYZ/slippy-map raster tile set for the operational area(s), at the zoom levels needed.
- `public/assets/terrain/` — a real quantized-mesh terrain data set (with a `layer.json`) for real elevation/DTED data.

Either can be added later by simply placing the files at those paths — `localTilesAvailable()`/`createLocalTerrainProvider()` will pick them up automatically on next load, no further code changes required.
