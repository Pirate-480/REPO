# Map Performance And Attribution Plan

## Goal

Make the Cesium map feel near-instant during initial load and zoom changes without reducing available map, terrain, coordinate-grid, or datum information.

The target user experience is:

- The first usable map appears immediately.
- Zooming in and out does not show long blank-tile phases.
- Returning to a previous zoom level reuses cached map data.
- WGS84 / EGM96 coordinate grid lines and labels update smoothly.
- Required attribution remains legally correct for whichever imagery or terrain source is active.

## Current Hotspots

### Imagery Loading

The main imagery source is selected in `src/engine/cesiumProviders.js`.

Current provider flow:

- Prefer local tiles from `public/assets/tiles/{z}/{x}/{y}.jpg`.
- Fall back to online satellite imagery from `src/services/config.js`.
- Fall back to bundled Cesium NaturalEarthII imagery when neither local nor online imagery is available.

The online satellite template currently points to Google:

```js
https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}
```

Live remote tiles will never feel fully instant when zooming across levels because every zoom level needs a separate tile pyramid.

### Terrain Loading

Terrain is selected in `src/engine/cesiumProviders.js`.

Current provider flow:

- Regional local quantized mesh from `assets/terrain`.
- Optional offline global quantized mesh from `assets/terrain-global`.
- Optional online global terrain.
- Ellipsoid fallback if real terrain is unavailable.

Terrain requests can also affect visual smoothness when camera motion, clamping, and grid labels depend on ground height.

### Coordinate Grid And Labels

`src/components/GraticuleLayer.jsx` currently:

- Rebuilds grid entities on camera `moveEnd`.
- Removes old Cesium entities.
- Adds new polyline entities.
- Adds label entities.
- Uses `clampToGround` / `CLAMP_TO_GROUND`.

This is correct but not optimal for fast zooming. It can cause visible rebuilds and does extra work at zoom-level transitions.

## Recommended Architecture

### 1. Make Local Imagery The Production Default

For near-instant performance without losing detail, the best path is a local/offline tile pyramid:

```text
public/assets/tiles/{z}/{x}/{y}.jpg
```

Requirements:

- Include every required zoom level for the operational area.
- Use JPEG for satellite/photo imagery.
- Keep tile size and compression consistent.
- Include a manifest describing bounds, min zoom, max zoom, attribution, and version.

This removes network latency from the critical path and makes browser/cache behavior predictable.

### 2. Add Tile Prewarming

When the camera settles around an estimated zoom level `z`, prefetch:

- Visible tiles at `z`.
- Adjacent detail tiles at `z + 1`.
- Parent/context tiles at `z - 1`.
- Nearby viewport margin tiles around the current rectangle.

This makes zoom in/out feel much faster because the next visible tiles are already requested before the user needs them.

Suggested implementation area:

- New helper in `src/engine/imageryPrefetch.js`.
- Hook from `useCesiumViewer.js` or a dedicated map-performance hook.

### 3. Increase Cesium Tile Cache Retention

Tune Cesium globe cache settings after viewer creation in `src/hooks/useCesiumViewer.js`.

Candidate settings to evaluate:

```js
viewer.scene.globe.tileCacheSize = 1000;
viewer.scene.globe.preloadAncestors = true;
viewer.scene.globe.preloadSiblings = true;
```

The exact cache size should be tested on the deployment hardware. Higher cache means smoother zoom-back behavior but more memory use.

### 4. Avoid Runtime Source Probing In The Fast Path

The existing local/online/offline probe chain is safe, but production should not wait on probes before choosing the expected source.

Recommended approach:

- Load a local imagery manifest first.
- If the manifest is valid, create the local provider immediately.
- Only run online probes when map mode explicitly allows fallback.
- Cache probe results for the session.

### 5. Rewrite GraticuleLayer To Persistent Collections

Replace remove/re-add entity rebuilding with persistent Cesium primitives:

- `Cesium.PolylineCollection` for grid lines.
- `Cesium.LabelCollection` for labels, or a screen-space DOM/canvas label overlay.
- Reuse line/label objects from pools.
- Hide unused objects instead of destroying them.

Update only when:

- The spacing bucket changes.
- The viewport crosses enough grid cells to require new labels.
- The coordinate-grid visibility toggles.
- Datum display mode changes, if grid labels eventually include datum-specific information.

### 6. Remove Ground-Clamping From Grid Overlays

For coordinate grid overlays, avoid expensive ground clamping where possible.

Recommended options:

- Render grid lines at a small fixed height above the ellipsoid/terrain.
- Render labels in screen space.
- Keep the coordinate values exact while making rendering independent from terrain tile readiness.

This preserves coordinate information while improving smoothness.

### 7. Add Hysteresis To Grid Spacing

Grid spacing should not change every tiny camera movement.

Use a spacing bucket with hysteresis:

- Keep current spacing until the viewport span crosses a threshold by a meaningful margin.
- Rebuild/reflow only after the camera settles or after a throttled interval.

This reduces visual popping during zoom.

## Attribution And Google Watermark

Do not remove the `@2026 Google` attribution while Google imagery is active.

That watermark/credit is required by the provider terms. The correct way to remove it from the visible map is to stop using Google imagery and switch to:

- Local/offline tiles with attribution terms that allow the desired display.
- A licensed imagery provider with acceptable attribution rules.
- A self-hosted imagery source.

The existing principle in `src/hooks/useCesiumViewer.js` is correct:

- Show credits when online/licensed sources are active.
- Hide credits only when fully local/offline sources are active and no displayed source requires external attribution.

## Suggested Work Packages

### Phase 1: Measure And Baseline

- Add simple timing markers for first imagery tile, terrain ready, grid render, and camera move-end rebuild.
- Measure zoom in/out with grid on and off.
- Measure online Google, local imagery, and bundled fallback separately.

### Phase 2: Local Imagery Fast Path

- Add an imagery manifest.
- Prefer manifest-backed local imagery immediately.
- Cache source selection for the session.
- Keep online fallback behind explicit mode or only after local failure.

### Phase 3: Tile Prewarming And Cache

- Add tile prefetch helper.
- Prefetch current, parent, child, and margin tiles.
- Tune Cesium globe cache settings.
- Test memory use during long sessions.

### Phase 4: Graticule Rewrite

- Replace entity rebuilds with persistent collections.
- Pool labels and polylines.
- Add spacing hysteresis.
- Render labels without terrain clamping.

### Phase 5: Attribution Cleanup

- Confirm active imagery source in map status.
- Hide Cesium credit container only for fully local/offline sources.
- Remove Google dependency from production mode if watermark-free operation is required.

## Acceptance Criteria

- Initial map is usable before high-detail tiles finish loading.
- Zooming one level in/out over the same region reuses cached or prewarmed tiles.
- Coordinate grid does not flicker or pause during ordinary zooming.
- Grid labels update after camera movement without full entity churn.
- No coordinate, datum, terrain, or imagery information is lost.
- Google attribution is not hidden unless Google imagery is no longer displayed.

