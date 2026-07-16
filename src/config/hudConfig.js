import { BAROMETER_MODE, normalizeQnhHpa } from "../engine/barometer.js";
import { DATUM_DISPLAY_MODE } from "./geodesy.js";

const STORAGE_KEY = "gcs.hud-config.v1";
const DENSITIES = new Set(["compact", "comfortable"]);
const ACCENTS = new Set(["cyan", "amber", "green"]);
const DATUM_MODES = new Set(Object.values(DATUM_DISPLAY_MODE));
const BAROMETER_MODES = new Set(Object.values(BAROMETER_MODE));
const HUD_CONFIG_VERSION = 3;

export const DEFAULT_LAYER_VISIBILITY = {
  zones: true,
  routes: true,
  targets: true,
  measurements: true,
  markers: true,
  airports: true,
  airspaces: false,
  coordinateGrid: false,
  coordinateGridLabels: true,
  labels: true,
  trails: true,
  routeGuidance: true,
  aircraftClusters: true,
};

export const DEFAULT_HUD_CONFIG = {
  configVersion: HUD_CONFIG_VERSION,
  density: "compact",
  accent: "cyan",
  showSwarmSummary: true,
  showCommandHint: true,
  showBottomHint: true,
  editReviewMode: false,
  alertFilter: { info: true, warning: true, danger: true },
  layerVisibility: DEFAULT_LAYER_VISIBILITY,
  snapToGeometry: false,
  datumMode: DATUM_DISPLAY_MODE.COMBINED,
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
    snapToGeometry: storedBoolean(source, "snapToGeometry", defaults.snapToGeometry),
    datumMode: DATUM_MODES.has(source.datumMode) ? source.datumMode : defaults.datumMode,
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
