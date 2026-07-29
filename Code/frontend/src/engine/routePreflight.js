import { polylineLengthMeters } from "./geometry.js";
import { drawingSegmentIntersectsPolygon } from "./drawingGeometry.js";
import { sampleTerrainHeight } from "./terrainSampling.js";
import { ROUTE_PREFLIGHT_CONFIG } from "../config/index.js";

const MIN_CLEARANCE_M = ROUTE_PREFLIGHT_CONFIG.minClearanceMeters;

function routeAltitudes(route) {
  const altitudes = route?.properties?.altitudesM;
  return Array.isArray(altitudes) ? altitudes : [];
}

function warn(severity, label, detail) {
  return { severity, label, detail };
}

export function analyzeRoutePreflight(route, zones = [], terrainSamples = [], geometryMode, enforceBoundaryRules) {
  const coordinates = route?.coordinates ?? [];
  const altitudes = routeAltitudes(route);
  const totalDistanceMeters = polylineLengthMeters(coordinates);
  const warnings = [];

  const crossingZones = zones.filter(zone => {
    const zoneCoords = zone.coordinates ?? [];
    if (zoneCoords.length < 3 || coordinates.length < 2) return false;
    for (let i = 1; i < coordinates.length; i++) {
      if (drawingSegmentIntersectsPolygon(coordinates[i - 1], coordinates[i], zoneCoords, geometryMode, enforceBoundaryRules)) return true;
    }
    return false;
  });

  if (crossingZones.length > 0) {
    warnings.push(warn(
      "danger",
      "No-fly crossing",
      `${crossingZones.length} zone${crossingZones.length > 1 ? "s" : ""} intersect this route`,
    ));
  }

  const hasAltitudeProfile = coordinates.length > 0 &&
    coordinates.every((_, index) => Number.isFinite(Number(altitudes[index])));

  let minClearanceMeters = null;
  if (!hasAltitudeProfile) {
    warnings.push(warn("warning", "Missing altitude profile", "Add waypoint altitudes before dispatch"));
  } else if (terrainSamples.length > 0) {
    const clearanceSamples = coordinates
      .map((coord, index) => {
        const terrain = terrainSamples[index]?.orthometricHeightMeters;
        const altitude = Number(altitudes[index]);
        return Number.isFinite(terrain) ? altitude - terrain : null;
      })
      .filter(value => Number.isFinite(value));

    if (clearanceSamples.length > 0) {
      minClearanceMeters = Math.min(...clearanceSamples);
      if (minClearanceMeters < MIN_CLEARANCE_M) {
        warnings.push(warn(
          "danger",
          "Low terrain clearance",
          `Minimum sampled clearance is ${Math.round(minClearanceMeters)} m`,
        ));
      }
    } else {
      warnings.push(warn("warning", "Terrain pending", "Terrain tiles are not sampled for this route yet"));
    }
  }

  if (coordinates.length < 2) {
    warnings.push(warn("warning", "Incomplete route", "At least two waypoints are required"));
  }

  return {
    totalDistanceMeters,
    crossingZones,
    minClearanceMeters,
    warnings,
    ok: warnings.every(item => item.severity !== "danger"),
  };
}

export async function analyzeRoutePreflightWithTerrain(route, zones = [], viewer = null, geometryMode, enforceBoundaryRules) {
  const coordinates = route?.coordinates ?? [];
  const terrainSamples = viewer
    ? await Promise.all(coordinates.map(coordinate => sampleTerrainHeight(viewer, coordinate)))
    : [];
  return analyzeRoutePreflight(route, zones, terrainSamples, geometryMode, enforceBoundaryRules);
}
