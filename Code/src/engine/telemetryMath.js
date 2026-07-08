// Derived telemetry formulas (PRD Issue #29). Pure functions, no React/Cesium
// dependency — reuses engine/geometry.js's haversineMeters/destinationPoint
// rather than duplicating geospatial math.
import { haversineMeters, destinationPoint } from "./geometry.js";

const SECONDS_PER_HOUR = 3600;

// Week 2 spec convention: 25° below horizontal, projected along the UAV's
// current heading. Purely a simulated geometric projection — this codebase
// has no real terrain (flat EllipsoidTerrainProvider), so the resulting
// ground point is never a real impact/elevation prediction.
export const DIVE_ANGLE_DEG = 25;
const DIVE_SLANT_DISTANCE_M = 1200;

export function remainingFlightTimeHours(fuel) {
  if (!fuel || !(fuel.burnRatePerHourPct > 0)) return null;
  return fuel.remainingPct / fuel.burnRatePerHourPct;
}

export function estimatedRangeMeters(fuel, speedMps) {
  const hours = remainingFlightTimeHours(fuel);
  if (hours == null || !Number.isFinite(speedMps)) return null;
  return hours * speedMps * SECONDS_PER_HOUR;
}

export function distanceAndEta(from, to, speedMps) {
  if (!from || !to) return { distanceMeters: null, etaSeconds: null };
  const distanceMeters = haversineMeters(from, to);
  const etaSeconds = speedMps > 0 ? distanceMeters / speedMps : null;
  return { distanceMeters, etaSeconds };
}

export function diveProjectionPoint(ac, slantDistanceM = DIVE_SLANT_DISTANCE_M) {
  const angleRad = (DIVE_ANGLE_DEG * Math.PI) / 180;
  const groundDistanceM = slantDistanceM * Math.cos(angleRad);
  const verticalDropM = slantDistanceM * Math.sin(angleRad);
  const groundPoint = destinationPoint([ac.lat, ac.lon], ac.heading, groundDistanceM);
  const endAlt = Math.max(0, (ac.alt ?? 0) - verticalDropM);
  return { groundPoint, groundDistanceM, verticalDropM, endAlt };
}

export function formatEtaSeconds(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

export function formatDistanceMeters(meters) {
  if (meters == null || !Number.isFinite(meters)) return "—";
  return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`;
}
