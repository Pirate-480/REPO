# Terrain and Imagery Data Operations

## Runtime Priority

The map requests terrain tiles on demand for the visible camera area and level of detail. It does not load the global catalogue into browser memory.

1. `public/assets/terrain` is the Turkey regional override (`25E..45E`, `35N..43N`, zoom 0-10).
2. `public/assets/terrain-global` is the preferred offline worldwide base when it contains a valid global `layer.json`.
3. `VITE_GLOBAL_TERRAIN_URL` selects an online or separately hosted quantized-mesh base.
4. `VITE_CESIUM_ION_TOKEN` selects Cesium World Terrain when no offline/global URL source is available.
5. The ellipsoid is a rendering-only degraded fallback. The application reports terrain as unavailable and does not treat zero as measured elevation.

All providers expose provenance and vertical-datum metadata. Regional terrain is configured as EGM2008 MSL and converted to WGS84 ellipsoid heights before Cesium renders it. A configured global URL defaults to WGS84 ellipsoid heights; set `VITE_GLOBAL_TERRAIN_HEIGHT_DATUM` to `EGM96` or `EGM2008` when the source documents another datum.

## Offline Global Mirror

The offline base uses the same `quantized-mesh-1.0`, TMS, EPSG:4326 layout as the regional tiles. Mirror only a source whose license permits offline redistribution.

```powershell
$env:TERRAIN_SOURCE_URL = "https://licensed.example/terrain"
$env:TERRAIN_ACCEPT_LICENSE = "true"
$env:TERRAIN_MAX_BYTES = "500000000000"
$env:TERRAIN_CONCURRENCY = "8"
npm.cmd run terrain:mirror-global
```

The command is resumable, skips existing tiles, uses `.part` files for atomic writes, and does not publish `layer.json` until the requested catalogue is complete. `TERRAIN_MAX_ZOOM` can cap the offline level of detail. A complete EPSG:4326 globe through zoom 10 contains about 2.8 million tiles, so storage must be planned before acquisition.

The application can use a mounted dataset outside Git by serving it at `assets/terrain-global`, or by setting `VITE_GLOBAL_TERRAIN_URL` to a dedicated terrain service. Do not commit the full global tile tree to the source repository.

## Source Records

- Regional input: Copernicus GLO-30 files processed by `scripts/generate_turkey_terrain.py`.
- Online global option: a configured Cesium quantized-mesh service or Cesium World Terrain. The bundled default (`https://terrain.reearth.land/cesium-mesh/ellipsoid`) is a real worldwide Mapterhorn DEM blended with EGM2008 (verified against known control points, including Mount Everest); its own documentation states "best-effort uptime, no SLA... not a guaranteed dataset for safety-critical work" and it may rate-limit a client without notice — do not treat it as a sole production source without a written arrangement with the operator.
- Offline global option: a licensed quantized-mesh mirror with its original source URL, version, bounds, zoom range, and attribution retained in `layer.json`.

Attribution remains enabled in every Cesium viewer whenever an online or otherwise externally-licensed source is actually in use (see `hooks/useCesiumViewer.js`'s credit-visibility effect and the HUD `MAP MODE` control) and is hidden only when nothing external is being displayed.

## Global Imagery Mirror

`public/assets/tiles/{z}/{x}/{y}.jpg` is the local raster imagery pyramid `engine/cesiumProviders.js`'s `createImageryProvider()` probes for (standard WebMercator/XYZ, matching Cesium's default `UrlTemplateImageryProvider`). `scripts/mirror_global_imagery.mjs` mirrors real Sentinel-2 cloudless satellite imagery from EOX (https://s2maps.eu) into this layout:

```powershell
$env:IMAGERY_MAX_ZOOM = "6"
$env:IMAGERY_ACCEPT_LICENSE = "true"
npm.cmd run imagery:mirror-global
```

Same resumable/`.part`-atomic-write/byte-limit shape as the terrain mirror. **The license gate is intentionally not pre-accepted in `package.json`** (unlike `terrain:download-global-base`): EOX's published terms require attribution, gate commercial use behind a separate Attribution-RestrictedUse agreement, and do not address defense/restricted-network deployment — confirm directly with EOX (https://cloudless.eox.at/documentation/license) before a production rollout, especially for a non-civilian deployment. Native source resolution is 10m; EOX's own product ceiling is zoom 13-14, so requesting beyond that returns nothing new. A full `{z}/{x}/{y}` WebMercator pyramid through zoom 14 is on the order of 3.6×10^8 tiles — see the chat report for realistic storage/zoom-target guidance.
