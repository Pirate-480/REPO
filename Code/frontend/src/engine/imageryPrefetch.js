import * as Cesium from "cesium";
import { FRONTEND_MEMORY_LIMITS } from "../config/memoryLimits.js";
import { MAP_CONFIG } from "../config/index.js";

const WEB_MERCATOR_MAX_LATITUDE = 85.05112878;
const TILE_SIZE_PX = 256;
const DEFAULT_MARGIN_TILES = MAP_CONFIG.prewarmMarginTiles;
// Prefetch is plain CPU-heap bookkeeping (a Set of already-requested URLs
// plus in-flight Image() decode requests) — not VRAM-bound like Cesium's own
// tileCacheSize, so there's real room to prefetch more aggressively for
// smoother panning before these tiles are actually needed on-screen. Pushed
// further on operator request — a remembered URL is a short string (tens of
// bytes), so even 9600 of them is a rounding error in RAM terms; the actual
// limiting factor at this level is prefetch request concurrency, not memory.
export const DEFAULT_MAX_TILES_PER_LEVEL = FRONTEND_MEMORY_LIMITS.imageryTilesPerLevel;
export const DEFAULT_MAX_TOTAL_TILES = FRONTEND_MEMORY_LIMITS.imageryTotalTiles;
export const MAX_REMEMBERED_PREWARM_URLS = FRONTEND_MEMORY_LIMITS.imageryRememberedUrls;
export const MAX_PENDING_PREWARM_IMAGES = FRONTEND_MEMORY_LIMITS.imageryPendingImages;
const CAMERA_WIDTH_FALLBACK = MAP_CONFIG.cameraWidthFallbackPx;

const prewarmedUrls = new Map();
const pendingImages = new Set();

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function clampInteger(value, minimum, maximum) {
  return Math.round(clamp(value, minimum, maximum));
}

function longitudeSpanDegrees(west, east) {
  const span = east - west;
  return span >= 0 ? span : 360 + span;
}

export function rectangleToDegrees(rectangle) {
  return {
    west: Cesium.Math.toDegrees(rectangle.west),
    east: Cesium.Math.toDegrees(rectangle.east),
    south: Cesium.Math.toDegrees(rectangle.south),
    north: Cesium.Math.toDegrees(rectangle.north),
  };
}

function longitudeSegments(west, east) {
  return east >= west ? [[west, east]] : [[west, 180], [-180, east]];
}

function longitudeToTileX(longitude, zoom) {
  const scale = 2 ** zoom;
  const normalizedLongitude = clamp(longitude, -180, 180 - 1e-9);
  return clampInteger(Math.floor(((normalizedLongitude + 180) / 360) * scale), 0, scale - 1);
}

function latitudeToTileY(latitude, zoom) {
  const scale = 2 ** zoom;
  const clampedLatitude = clamp(latitude, -WEB_MERCATOR_MAX_LATITUDE, WEB_MERCATOR_MAX_LATITUDE);
  const latitudeRadians = clampedLatitude * Math.PI / 180;
  const mercator = Math.log(Math.tan(latitudeRadians) + (1 / Math.cos(latitudeRadians)));
  return clampInteger(Math.floor(((1 - mercator / Math.PI) / 2) * scale), 0, scale - 1);
}

function latitudeToMercatorWorldFraction(latitude) {
  const clampedLatitude = clamp(latitude, -WEB_MERCATOR_MAX_LATITUDE, WEB_MERCATOR_MAX_LATITUDE);
  const latitudeRadians = clampedLatitude * Math.PI / 180;
  const mercator = Math.log(Math.tan(latitudeRadians) + (1 / Math.cos(latitudeRadians)));
  return (1 - mercator / Math.PI) / 2;
}

function zoomForWorldFraction(spanFraction, viewportPixels) {
  if (!Number.isFinite(spanFraction) || spanFraction <= 0 || !Number.isFinite(viewportPixels) || viewportPixels <= 0) {
    return null;
  }
  return Math.log2(viewportPixels / (spanFraction * TILE_SIZE_PX));
}

function tileUrl(urlTemplate, { z, x, y }) {
  return urlTemplate
    .replaceAll("{z}", String(z))
    .replaceAll("{x}", String(x))
    .replaceAll("{y}", String(y));
}

function rememberPrewarmUrl(url) {
  if (prewarmedUrls.has(url)) {
    prewarmedUrls.delete(url);
    prewarmedUrls.set(url, true);
    return false;
  }
  prewarmedUrls.set(url, true);
  while (prewarmedUrls.size > MAX_REMEMBERED_PREWARM_URLS) {
    prewarmedUrls.delete(prewarmedUrls.keys().next().value);
  }
  return true;
}

function requestTile(url) {
  if (typeof Image !== "undefined") {
    if (pendingImages.size >= MAX_PENDING_PREWARM_IMAGES) return false;
    const image = new Image();
    image.decoding = "async";
    image.loading = "eager";
    const release = () => {
      pendingImages.delete(image);
      image.onload = null;
      image.onerror = null;
    };
    image.onload = release;
    image.onerror = release;
    pendingImages.add(image);
    image.src = url;
    return true;
  }
  if (typeof fetch === "function") {
    fetch(url, { cache: "force-cache", mode: "no-cors" }).catch(() => undefined);
    return true;
  }
  return false;
}

export function zoomLevelForBounds(bounds, canvasWidthPx, minimumLevel = 0, maximumLevel = 20, canvasHeightPx = 0) {
  const longitudeSpan = longitudeSpanDegrees(bounds.west, bounds.east);
  const horizontalZoom = zoomForWorldFraction(longitudeSpan / 360, canvasWidthPx);
  const south = Math.min(bounds.south, bounds.north);
  const north = Math.max(bounds.south, bounds.north);
  const verticalSpan = Math.abs(latitudeToMercatorWorldFraction(south) - latitudeToMercatorWorldFraction(north));
  const verticalZoom = zoomForWorldFraction(verticalSpan, canvasHeightPx);
  const rawZoom = Math.max(...[horizontalZoom, verticalZoom].filter(Number.isFinite));
  if (!Number.isFinite(rawZoom)) return minimumLevel;
  return clampInteger(rawZoom, minimumLevel, maximumLevel);
}

// Rough "what does this zoom level actually show" translation — approximate
// by design (ground coverage per tile varies with latitude), a UI aid rather
// than a geodetic claim. Shared by the Zoom Ceiling slider (SidePanel.jsx)
// and the map's live zoom-level HUD readout (MapOrientationHud.jsx) so both
// describe the same level with the same word.
const ZOOM_LEVEL_SCALE = [
  { level: 2, label: "Continent" },
  { level: 4, label: "Country" },
  { level: 6, label: "Region" },
  { level: 8, label: "Metro Area" },
  { level: 10, label: "City" },
  { level: 12, label: "District" },
  { level: 14, label: "Neighborhood" },
  { level: 16, label: "Street" },
  { level: 18, label: "Building" },
  { level: 20, label: "Object" },
];

export function zoomLevelScaleLabel(level) {
  let best = ZOOM_LEVEL_SCALE[0].label;
  for (const entry of ZOOM_LEVEL_SCALE) {
    if (entry.level <= level) best = entry.label;
  }
  return best;
}

export function imageryTileKeysForBounds(bounds, zoom, options = {}) {
  const marginTiles = options.marginTiles ?? DEFAULT_MARGIN_TILES;
  const maxTiles = options.maxTiles ?? DEFAULT_MAX_TILES_PER_LEVEL;
  const scale = 2 ** zoom;
  const south = clamp(Math.min(bounds.south, bounds.north), -WEB_MERCATOR_MAX_LATITUDE, WEB_MERCATOR_MAX_LATITUDE);
  const north = clamp(Math.max(bounds.south, bounds.north), -WEB_MERCATOR_MAX_LATITUDE, WEB_MERCATOR_MAX_LATITUDE);
  const firstY = clampInteger(latitudeToTileY(north, zoom) - marginTiles, 0, scale - 1);
  const lastY = clampInteger(latitudeToTileY(south, zoom) + marginTiles, 0, scale - 1);
  const candidates = [];

  for (const [segmentWest, segmentEast] of longitudeSegments(bounds.west, bounds.east)) {
    const firstX = clampInteger(longitudeToTileX(segmentWest, zoom) - marginTiles, 0, scale - 1);
    const lastX = clampInteger(longitudeToTileX(segmentEast, zoom) + marginTiles, 0, scale - 1);
    const centerX = (firstX + lastX) / 2;
    const centerY = (firstY + lastY) / 2;
    for (let x = firstX; x <= lastX; x += 1) {
      for (let y = firstY; y <= lastY; y += 1) {
        candidates.push({
          z: zoom,
          x,
          y,
          distance: Math.abs(x - centerX) + Math.abs(y - centerY),
        });
      }
    }
  }

  return candidates
    .sort((a, b) => a.distance - b.distance)
    .slice(0, maxTiles)
    .map(({ z, x, y }) => ({ z, x, y }));
}

export function prewarmImageryTilesForCamera(viewer, prewarmConfig, options = {}) {
  if (!viewer || !prewarmConfig?.urlTemplate) return 0;
  const rectangle = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
  if (!rectangle) return 0;

  const bounds = rectangleToDegrees(rectangle);
  const canvasWidth = viewer.scene.canvas?.clientWidth
    || viewer.canvas?.clientWidth
    || CAMERA_WIDTH_FALLBACK;
  const canvasHeight = viewer.scene.canvas?.clientHeight
    || viewer.canvas?.clientHeight
    || 0;
  const minimumLevel = prewarmConfig.minimumLevel ?? 0;
  const maximumLevel = prewarmConfig.maximumLevel ?? 20;
  const centerZoom = zoomLevelForBounds(bounds, canvasWidth, minimumLevel, maximumLevel, canvasHeight);
  // Dropped the +1 (next-finer) level — was warming 3 zoom levels at once on
  // every camera move (confirmed by a real network trace: 84 imagery
  // requests across zoom 1-3 on a single cold load). Keeping centerZoom-1
  // (the coarser ancestor) still smooths zoom-OUT, which is the cheaper,
  // already-available direction; zooming further IN still fetches on demand,
  // just without the proactive warm.
  const zoomLevels = [centerZoom, centerZoom - 1]
    .filter((zoom, index, levels) => zoom >= minimumLevel && zoom <= maximumLevel && levels.indexOf(zoom) === index);
  const maxTotalTiles = options.maxTotalTiles ?? DEFAULT_MAX_TOTAL_TILES;
  const maxTilesPerLevel = options.maxTilesPerLevel ?? DEFAULT_MAX_TILES_PER_LEVEL;
  let requested = 0;

  for (const zoom of zoomLevels) {
    const tileKeys = imageryTileKeysForBounds(bounds, zoom, {
      marginTiles: options.marginTiles ?? DEFAULT_MARGIN_TILES,
      maxTiles: maxTilesPerLevel,
    });
    for (const tileKey of tileKeys) {
      if (requested >= maxTotalTiles) return requested;
      const url = tileUrl(prewarmConfig.urlTemplate, tileKey);
      if (!rememberPrewarmUrl(url)) continue;
      if (!requestTile(url)) {
        prewarmedUrls.delete(url);
        return requested;
      }
      requested += 1;
    }
  }

  return requested;
}

export function clearImageryPrewarmCache() {
  prewarmedUrls.clear();
  for (const image of pendingImages) {
    image.onload = null;
    image.onerror = null;
    image.src = "";
  }
  pendingImages.clear();
}

export function getImageryPrewarmStats() {
  return {
    rememberedUrls: prewarmedUrls.size,
    pendingImages: pendingImages.size,
    rememberedUrlBytesEstimate: prewarmedUrls.size * 160,
    pendingImageBytesUpperBound: pendingImages.size * TILE_SIZE_PX * TILE_SIZE_PX * 4,
  };
}