// engine/regionFilteredProviders.js
// Decorates a composed terrain/imagery provider chain (DatumTerrainProvider,
// FallbackTerrainProvider, UrlTemplateImageryProvider, ...) so detail tiles outside
// an operator-configured region filter (config/regionBounds.js +
// engine/regionFilter.js) and/or above an operator-configured zoom ceiling
// are never fetched from the real source at all — "no fetching of data
// unless configured and filtered."
// Region bounding boxes are applied only when the requested tile footprint is
// fine enough for that bounding box to be meaningful; very coarse overview
// tiles are allowed.
//
// `getFilter` is a () => { filterConfig, customAreasById, zoomCeiling }
// callback rather than a snapshot, so the SAME provider instance can react
// live to HUD CFG changes (see hooks/useCesiumViewer.js) without recreating
// the provider chain or re-running its local/online/offline probe sequence.

import {
  isRegionFilterEnabled,
  rectangleAllowedByFilter,
  rectangleLongSpanDegrees,
  regionFilterResolutionSpanDegrees,
} from "./regionFilter.js";
import { MAP_CONFIG } from "../config/index.js";

const RADIANS_TO_DEGREES = 180 / Math.PI;

function tileRectangleDegrees(tilingScheme, x, y, level) {
  const rectangle = tilingScheme.tileXYToRectangle(x, y, level);
  return {
    west: rectangle.west * RADIANS_TO_DEGREES,
    south: rectangle.south * RADIANS_TO_DEGREES,
    east: rectangle.east * RADIANS_TO_DEGREES,
    north: rectangle.north * RADIANS_TO_DEGREES,
  };
}

// The zoom ceiling is an independent, orthogonal gate from the region
// filter — "never fetch finer than level N, anywhere" rather than "never
// fetch outside these areas." Both must pass for a tile to be allowed.
function zoomCeilingAllows(level, zoomCeiling) {
  if (!zoomCeiling?.enabled) return true;
  return level <= zoomCeiling.maxLevel;
}

function tileAllowed(tilingScheme, x, y, level, getFilter) {
  const { filterConfig, customAreasById, zoomCeiling } = getFilter();
  if (!zoomCeilingAllows(level, zoomCeiling)) return false;
  if (!isRegionFilterEnabled(filterConfig)) return true;
  const tileRectangle = tileRectangleDegrees(tilingScheme, x, y, level);
  const filterResolutionSpan = regionFilterResolutionSpanDegrees(filterConfig, { customAreasById });
  if (filterResolutionSpan != null && rectangleLongSpanDegrees(tileRectangle) > filterResolutionSpan) {
    return true;
  }
  return rectangleAllowedByFilter(
    tileRectangle,
    filterConfig,
    { customAreasById },
  );
}

// Root/near-root tiles (level 0-1 in a standard 2x1 geographic tiling
// scheme — ~10 tiles globally) must never be blocked: a filtered-out tile
// reports getTileDataAvailable()===false, which makes Cesium upsample its
// mesh from the parent tile instead of requesting it — but a tile with no
// parent that fails simply never renders (Cesium's upsample() marks it
// permanently FAILED), a real hole in the globe rather than a graceful
// fallback. Gating from level 2 up still captures effectively all of the
// request-volume reduction (tile count grows ~4x per level from there) while
// guaranteeing every blocked tile always has a loaded ancestor to upsample
// from.
const MIN_FILTERABLE_TERRAIN_LEVEL = MAP_CONFIG.minFilterableTerrainLevel;
const TERRAIN_TILE_BLOCKED_ERROR = "TERRAIN_TILE_BLOCKED_BY_FETCH_FILTER";

// Wraps any TerrainProvider so tiles outside the filter, or above the zoom
// ceiling, are reported as unavailable — the same public
// getTileDataAvailable contract FallbackTerrainProvider already uses for its
// regional/global coverage routing — rather than actually requested.
// hasRealElevationAt/provenanceAt are gated on the region filter only (no
// level floor needed there: they only affect the engine/terrainSampling.js
// height-clamping utility, which already degrades to its existing
// TERRAIN_SAMPLE_STATUS.UNAVAILABLE path, not the rendered globe mesh) —
// requestTileGeometry repeats the same gate because Cesium.sampleTerrain()
// and this app's retained-tile sampler call requestTileGeometry() directly.
export class RegionFilteredTerrainProvider {
  constructor(source, getFilter) {
    this.source = source;
    this.getFilter = getFilter;
  }

  get errorEvent() { return this.source.errorEvent; }
  get credit() { return this.source.credit; }
  get tilingScheme() { return this.source.tilingScheme; }
  get hasWaterMask() { return this.source.hasWaterMask; }
  get hasVertexNormals() { return this.source.hasVertexNormals; }
  get hasMetadata() { return this.source.hasMetadata; }
  get requestVertexNormals() { return this.source.requestVertexNormals; }
  get requestWaterMask() { return this.source.requestWaterMask; }
  get requestMetadata() { return this.source.requestMetadata; }
  get availability() { return this.source.availability; }
  get isRealTerrain() { return this.source.isRealTerrain; }
  get terrainSource() { return this.source.terrainSource; }
  get sampleFallbackLevels() { return this.source.sampleFallbackLevels; }

  getLevelMaximumGeometricError(level) {
    return this.source.getLevelMaximumGeometricError(level);
  }

  getTileDataAvailable(x, y, level) {
    if (level >= MIN_FILTERABLE_TERRAIN_LEVEL && !tileAllowed(this.tilingScheme, x, y, level, this.getFilter)) {
      return false;
    }
    return this.source.getTileDataAvailable(x, y, level);
  }

  loadTileDataAvailability(x, y, level) {
    return this.source.loadTileDataAvailability(x, y, level);
  }

  destroy() {
    if (typeof this.source.destroy === "function" && !this.source.isDestroyed?.()) {
      this.source.destroy();
    }
  }

  isDestroyed() {
    return this.source.isDestroyed?.() ?? false;
  }

  hasRealElevationAt(latitude, longitude) {
    const { filterConfig, customAreasById } = this.getFilter();
    if (isRegionFilterEnabled(filterConfig)) {
      const allowed = rectangleAllowedByFilter(
        { west: longitude, south: latitude, east: longitude, north: latitude },
        filterConfig,
        { customAreasById },
      );
      if (!allowed) return false;
    }
    if (typeof this.source.hasRealElevationAt === "function") {
      return this.source.hasRealElevationAt(latitude, longitude);
    }
    return this.source.isRealTerrain === true;
  }

  provenanceAt(latitude, longitude) {
    if (typeof this.source.provenanceAt === "function") {
      return this.source.provenanceAt(latitude, longitude);
    }
    return this.source.terrainSource ?? null;
  }

  requestTileGeometry(x, y, level, request) {
    if (level >= MIN_FILTERABLE_TERRAIN_LEVEL && !tileAllowed(this.tilingScheme, x, y, level, this.getFilter)) {
      return Promise.reject(new Error(TERRAIN_TILE_BLOCKED_ERROR));
    }
    return this.source.requestTileGeometry(x, y, level, request);
  }
}

// A single resolved, fully-transparent 1x1 tile, reused for every blocked
// imagery request — cheap (built once, lazily, on first block) and always a
// valid resolved value so Cesium never enters its "undefined = too many
// requests, retry" throttle path or its rejected-promise error/retry path
// for a tile this filter is deliberately excluding.
let blankImagePromise = null;
function blankImage() {
  if (!blankImagePromise) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    blankImagePromise = Promise.resolve(canvas);
  }
  return blankImagePromise;
}

// Wraps any ImageryProvider so tiles outside the filter, or above the zoom
// ceiling, resolve to a blank tile instead of being requested from `source`.
// Unlike terrain, this needs no minimum-level floor: substituting the
// resolved image content (rather than vetoing tile availability in Cesium's
// quadtree machinery) can never produce a permanently-FAILED tile — a
// blocked tile just renders as transparent at whatever level it's
// requested, and Cesium refines to child tiles on zoom exactly as it would
// for real content, independently re-checking the filter each time.
export class RegionFilteredImageryProvider {
  constructor(source, getFilter) {
    this.source = source;
    this.getFilter = getFilter;
  }

  get errorEvent() { return this.source.errorEvent; }
  get credit() { return this.source.credit; }
  get tilingScheme() { return this.source.tilingScheme; }
  get tileWidth() { return this.source.tileWidth; }
  get tileHeight() { return this.source.tileHeight; }
  get maximumLevel() { return this.source.maximumLevel; }
  get minimumLevel() { return this.source.minimumLevel; }
  get rectangle() { return this.source.rectangle; }
  get tileDiscardPolicy() { return this.source.tileDiscardPolicy; }
  get ready() { return this.source.ready ?? true; }
  get hasAlphaChannel() { return true; }
  get defaultNightAlpha() { return this.source.defaultNightAlpha; }
  get defaultDayAlpha() { return this.source.defaultDayAlpha; }
  get defaultAlpha() { return this.source.defaultAlpha; }
  get defaultBrightness() { return this.source.defaultBrightness; }
  get defaultContrast() { return this.source.defaultContrast; }
  get defaultHue() { return this.source.defaultHue; }
  get defaultSaturation() { return this.source.defaultSaturation; }
  get defaultGamma() { return this.source.defaultGamma; }
  get defaultMinificationFilter() { return this.source.defaultMinificationFilter; }
  get defaultMagnificationFilter() { return this.source.defaultMagnificationFilter; }

  getTileCredits(x, y, level) {
    return this.source.getTileCredits?.(x, y, level) ?? [];
  }

  pickFeatures(x, y, level, longitude, latitude) {
    return this.source.pickFeatures?.(x, y, level, longitude, latitude);
  }

  destroy() {
    if (typeof this.source.destroy === "function" && !this.source.isDestroyed?.()) {
      this.source.destroy();
    }
  }

  isDestroyed() {
    return this.source.isDestroyed?.() ?? false;
  }

  requestImage(x, y, level, request) {
    if (!tileAllowed(this.tilingScheme, x, y, level, this.getFilter)) {
      return blankImage();
    }
    return this.source.requestImage(x, y, level, request);
  }
}

export function wrapTerrainProviderWithRegionFilter(provider, getFilter) {
  return new RegionFilteredTerrainProvider(provider, getFilter);
}

export function wrapImageryProviderWithRegionFilter(provider, getFilter) {
  return new RegionFilteredImageryProvider(provider, getFilter);
}
