import { GEODESY_CONFIG } from "../config/geodesy.js";

export const BAROMETER_MODE = Object.freeze({
  AUTO_QNH: "AUTO_QNH",
  MANUAL_QNH: "MANUAL_QNH",
  STANDARD: "STANDARD",
});

const FEET_PER_HPA = 27;

export function normalizeQnhHpa(value) {
  const qnh = Number(value);
  if (!Number.isFinite(qnh)) return GEODESY_CONFIG.pressure.standardHpa;
  return Math.min(GEODESY_CONFIG.pressure.maxQnhHpa, Math.max(GEODESY_CONFIG.pressure.minQnhHpa, qnh));
}

export function barometerReading(altitudeMslFt, settings = {}) {
  const mode = settings.mode || BAROMETER_MODE.AUTO_QNH;
  const autoQnhHpa = normalizeQnhHpa(settings.autoQnhHpa);
  const selectedQnhHpa = mode === BAROMETER_MODE.STANDARD
    ? GEODESY_CONFIG.pressure.standardHpa
    : mode === BAROMETER_MODE.MANUAL_QNH
      ? normalizeQnhHpa(settings.qnhHpa)
      : autoQnhHpa;
  const indicatedAltitudeFt = altitudeMslFt + (selectedQnhHpa - autoQnhHpa) * FEET_PER_HPA;
  return {
    mode,
    qnhHpa: selectedQnhHpa,
    indicatedAltitudeFt,
    pressureAltitudeFt: altitudeMslFt + (GEODESY_CONFIG.pressure.standardHpa - autoQnhHpa) * FEET_PER_HPA,
  };
}

