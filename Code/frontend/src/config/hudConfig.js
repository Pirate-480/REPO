import { BAROMETER_MODE, normalizeQnhHpa } from "../engine/barometer.js";
import { DRAWING_GEOMETRY_MODE, normalizeDrawingGeometryMode } from "./drawingGeometry.js";
import { DATUM_DISPLAY_MODE } from "./geodesy.js";

const STORAGE_KEY = "gcs.hud-config.v1";
const DENSITIES = new Set(["compact", "comfortable"]);
const ACCENTS = new Set(["cyan", "amber", "green"]);
const DATUM_MODES = new Set(Object.values(DATUM_DISPLAY_MODE));
const BAROMETER_MODES = new Set(Object.values(BAROMETER_MODE));
const HUD_CONFIG_VERSION = 7;

export const PINPOINT_CAMERA_MODE = Object.freeze({
  CONTEXT: "context",
  FOCUS: "focus",
});
const PINPOINT_CAMERA_MODES = new Set(Object.values(PINPOINT_CAMERA_MODE));

// Which coordinate system GraticuleLayer.jsx's grid/labels use — independent
// of whether the grid is shown at all (that's layerVisibility.coordinateGrid).
// MGRS is a projection-derived grid (see engine/mgrs.js) rather than a
// straight lat/long overlay, so it needs its own explicit mode rather than
// just relabeling the same lines.
export const COORDINATE_GRID_MODE = Object.freeze({
  LATLONG: "latlong",
  MGRS: "mgrs",
});
const COORDINATE_GRID_MODES = new Set(Object.values(COORDINATE_GRID_MODE));

// "auto" keeps the existing probe-based selection (local tiles -> online
// satellite -> bundled offline; same for terrain). "online"/"offline" let the
// operator force a source: offline never touches the network (no Google
// fetch, no external terrain endpoint) which is also the only mode where
// hiding map attribution is legitimate, since nothing externally licensed is
// being displayed. See engine/cesiumProviders.js.
export const MAP_MODE = Object.freeze({
  AUTO: "auto",
  ONLINE: "online",
  OFFLINE: "offline",
});
const MAP_MODES = new Set(Object.values(MAP_MODE));

export const DEFAULT_LAYER_VISIBILITY = {
  zones: true,
  routes: true,
  targets: true,
  measurements: true,
  markers: true,
  gcs: true,
  gcsCoverage: true,
  airports: true,
  airspaces: false,
  coordinateGrid: false,
  coordinateGridLabels: true,
  labels: true,
  trails: true,
  routeGuidance: true,
  aircraftClusters: true,
  fleetConflicts: true,
  swarmCentroids: true,
  // Default OFF, unlike every other layer above — new, memory-sensitive,
  // always-growing-until-explicitly-reset state (see FleetTrailLayer.jsx's
  // header comment) in the same general area as a real OOM fixed earlier
  // this session. Flip to true only after a manual soak test at full
  // aircraft/swarm scale over a long-running session confirms no memory
  // growth — see FleetTrailLayer.jsx/engine/fleetTrailBuffer.js.
  fleetTrails: false,
};

// Hard region filter, opt-in (enabled:false by default — no behavior change
// until the operator turns it on): once enabled, terrain/imagery/airport
// data is only fetched inside the selected preset regions (config/
// regionBounds.js) and/or operator-drawn custom areas (customAreaIds
// reference existing drawingStore zone ids). See engine/regionFilter.js.
export const DEFAULT_REGION_FILTER = Object.freeze({ enabled: false, presetIds: [], customAreaIds: [] });

// A hard cap on terrain/imagery detail level, independent of the region
// filter above — "never fetch tiles finer than this, anywhere," rather than
// "never fetch outside these areas." Disabled by default (no behavior
// change); MIN_ZOOM_CEILING_LEVEL matches
// engine/regionFilteredProviders.js's MIN_FILTERABLE_TERRAIN_LEVEL floor so
// the UI can never configure a ceiling that would block terrain's root
// tiles (see that module's comment for why that's unsafe).
export const MIN_ZOOM_CEILING_LEVEL = 2;
export const MAX_ZOOM_CEILING_LEVEL = 20;
export const DEFAULT_ZOOM_CEILING = Object.freeze({ enabled: false, maxLevel: 14 });

export const DEFAULT_HUD_CONFIG = {
  configVersion: HUD_CONFIG_VERSION,
  density: "compact",
  accent: "cyan",
  showSwarmSummary: true,
  showCommandHint: true,
  showBottomHint: true,
  editReviewMode: false,
  rememberPopupPositions: false,
  showPointElevation: true,
  alertFilter: { info: true, warning: true, danger: true },
  layerVisibility: DEFAULT_LAYER_VISIBILITY,
  snapToGeometry: false,
  drawingGeometryMode: DRAWING_GEOMETRY_MODE.TERRAIN,
  enforceDrawingBoundaryRules: true,
  pinpointCameraMode: PINPOINT_CAMERA_MODE.CONTEXT,
  coordinateGridMode: COORDINATE_GRID_MODE.LATLONG,
  datumMode: DATUM_DISPLAY_MODE.COMBINED,
  mapMode: MAP_MODE.AUTO,
  preferRegionalTerrain: true,
  terrainRegionFilter: DEFAULT_REGION_FILTER,
  airportRegionFilter: DEFAULT_REGION_FILTER,
  zoomCeiling: DEFAULT_ZOOM_CEILING,
  barometer: {
    mode: BAROMETER_MODE.AUTO_QNH,
    qnhHpa: 1013.25,
    autoQnhHpa: 1013.25,
  },
};

function storedBoolean(source, key, fallback) {
  return typeof source?.[key] === "boolean" ? source[key] : fallback;
}

function storedStringArray(value, fallback) {
  return Array.isArray(value) ? value.filter(item => typeof item === "string") : fallback;
}

function normalizedRegionFilter(source) {
  return {
    enabled: storedBoolean(source, "enabled", DEFAULT_REGION_FILTER.enabled),
    presetIds: storedStringArray(source?.presetIds, DEFAULT_REGION_FILTER.presetIds),
    customAreaIds: storedStringArray(source?.customAreaIds, DEFAULT_REGION_FILTER.customAreaIds),
  };
}

export function clampZoomCeilingLevel(value) {
  const rawLevel = Number(value);
  return Number.isFinite(rawLevel)
    ? Math.max(MIN_ZOOM_CEILING_LEVEL, Math.min(MAX_ZOOM_CEILING_LEVEL, Math.round(rawLevel)))
    : DEFAULT_ZOOM_CEILING.maxLevel;
}

function normalizedZoomCeiling(source) {
  return {
    enabled: storedBoolean(source, "enabled", DEFAULT_ZOOM_CEILING.enabled),
    maxLevel: clampZoomCeilingLevel(source?.maxLevel),
  };
}

function normalizedHudConfig(source = {}) {
  const defaults = DEFAULT_HUD_CONFIG;
  const storedConfigVersion = Number(source.configVersion) || 1;
  const isLegacyConfig = storedConfigVersion < HUD_CONFIG_VERSION;
  return {
    ...defaults,
    configVersion: HUD_CONFIG_VERSION,
    density: DENSITIES.has(source.density) ? source.density : defaults.density,
    accent: ACCENTS.has(source.accent) ? source.accent : defaults.accent,
    showSwarmSummary: storedBoolean(source, "showSwarmSummary", defaults.showSwarmSummary),
    showCommandHint: storedBoolean(source, "showCommandHint", defaults.showCommandHint),
    showBottomHint: storedBoolean(source, "showBottomHint", defaults.showBottomHint),
    editReviewMode: storedBoolean(source, "editReviewMode", defaults.editReviewMode),
    rememberPopupPositions: storedBoolean(source, "rememberPopupPositions", defaults.rememberPopupPositions),
    showPointElevation: storedBoolean(source, "showPointElevation", defaults.showPointElevation),
    snapToGeometry: storedBoolean(source, "snapToGeometry", defaults.snapToGeometry),
    drawingGeometryMode: normalizeDrawingGeometryMode(source.drawingGeometryMode),
    enforceDrawingBoundaryRules: storedBoolean(source, "enforceDrawingBoundaryRules", defaults.enforceDrawingBoundaryRules),
    pinpointCameraMode: PINPOINT_CAMERA_MODES.has(source.pinpointCameraMode) ? source.pinpointCameraMode : defaults.pinpointCameraMode,
    coordinateGridMode: COORDINATE_GRID_MODES.has(source.coordinateGridMode) ? source.coordinateGridMode : defaults.coordinateGridMode,
    datumMode: DATUM_MODES.has(source.datumMode) ? source.datumMode : defaults.datumMode,
    mapMode: MAP_MODES.has(source.mapMode) ? source.mapMode : defaults.mapMode,
    preferRegionalTerrain: storedBoolean(source, "preferRegionalTerrain", defaults.preferRegionalTerrain),
    terrainRegionFilter: normalizedRegionFilter(source.terrainRegionFilter),
    airportRegionFilter: normalizedRegionFilter(source.airportRegionFilter),
    zoomCeiling: normalizedZoomCeiling(source.zoomCeiling),
    alertFilter: {
      info: storedBoolean(source.alertFilter, "info", true),
      warning: storedBoolean(source.alertFilter, "warning", true),
      danger: storedBoolean(source.alertFilter, "danger", true),
    },
    layerVisibility: {
      ...DEFAULT_LAYER_VISIBILITY,
      ...source.layerVisibility,
      ...(isLegacyConfig ? { aircraftClusters: true } : {}),
    },
    barometer: {
      ...defaults.barometer,
      mode: BAROMETER_MODES.has(source.barometer?.mode) ? source.barometer.mode : defaults.barometer.mode,
      qnhHpa: normalizeQnhHpa(source.barometer?.qnhHpa ?? defaults.barometer.qnhHpa),
    },
  };
}

export function loadHudConfig() {
  if (typeof window === "undefined") return DEFAULT_HUD_CONFIG;
  try {
    return normalizedHudConfig(JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "{}"));
  } catch {
    // A damaged or inaccessible preference store must not block the console.
    return DEFAULT_HUD_CONFIG;
  }
}

export function saveHudConfig(config) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizedHudConfig(config)));
  } catch {
    // Storage may be unavailable in restricted/private browser contexts.
  }
}
