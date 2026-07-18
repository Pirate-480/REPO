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
};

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
  datumMode: DATUM_DISPLAY_MODE.COMBINED,
  mapMode: MAP_MODE.AUTO,
  barometer: {
    mode: BAROMETER_MODE.AUTO_QNH,
    qnhHpa: 1013.25,
    autoQnhHpa: 1013.25,
  },
};

function storedBoolean(source, key, fallback) {
  return typeof source?.[key] === "boolean" ? source[key] : fallback;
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
    datumMode: DATUM_MODES.has(source.datumMode) ? source.datumMode : defaults.datumMode,
    mapMode: MAP_MODES.has(source.mapMode) ? source.mapMode : defaults.mapMode,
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
