// engine/zoneCapacity.js
// Staging Zone capacity estimate: how many aircraft a zone's polygon can
// actually hold, derived from its real area rather than a freehand number —
// see ZoneDetailsPanel.jsx's "Auto-calculate" action. Deliberately a square-
// grid packing estimate (not circle/hex packing) to match the GRID placement
// pattern startZonePlacement.js already uses elsewhere for this same zone
// kind, so the number this predicts and the number startZonePlacement.js can
// actually seat stay consistent with each other.
import { polylineLengthMeters } from "./geometry.js";
import { drawingAreaMeters } from "./drawingGeometry.js";
import { DEFAULT_AIRCRAFT_FOOTPRINT_METERS, ZONE_CAPACITY_FALLBACK_DEFAULTS } from "../config/fleetSafety.js";

export { DEFAULT_AIRCRAFT_FOOTPRINT_METERS };

// Single source of truth for "how big is one aircraft's grid cell" — used
// here, by the Square Grid auto-placement patterns (startZonePlacement.js),
// and by the visible grid overlay (ZoneDrawLayer.jsx/engine/zoneGrid.js) —
// all three MUST agree, or the drawn grid, the capacity estimate, and where
// "Auto Arrange" actually seats aircraft would each tell a different story.
export function computeCellSideMeters(aircraftFootprintMeters = DEFAULT_AIRCRAFT_FOOTPRINT_METERS, minSeparationMeters = 0) {
  return Math.max(0.5, (Number(aircraftFootprintMeters) || DEFAULT_AIRCRAFT_FOOTPRINT_METERS) + Math.max(0, Number(minSeparationMeters) || 0));
}

// perimeter*marginM is a linear boundary erosion — it slightly overcounts
// area lost at corners (double-subtracted there), which only makes this
// estimate more conservative, never optimistic.
export function estimateZoneCapacity({
  areaM2,
  perimeterM,
  minSeparationMeters = ZONE_CAPACITY_FALLBACK_DEFAULTS.minSeparationMeters,
  boundaryMarginMeters = ZONE_CAPACITY_FALLBACK_DEFAULTS.boundaryMarginMeters,
  aircraftFootprintMeters = DEFAULT_AIRCRAFT_FOOTPRINT_METERS,
}) {
  if (!Number.isFinite(areaM2) || areaM2 <= 0) {
    return { capacity: 0, usableAreaM2: 0, cellAreaM2: 0, cellSideM: 0 };
  }
  const marginLoss = Number.isFinite(perimeterM) ? perimeterM * Math.max(0, boundaryMarginMeters) : 0;
  const usableAreaM2 = Math.max(0, areaM2 - marginLoss);
  const cellSideM = computeCellSideMeters(aircraftFootprintMeters, minSeparationMeters);
  const cellAreaM2 = cellSideM * cellSideM;
  const capacity = Math.max(0, Math.floor(usableAreaM2 / cellAreaM2));
  return { capacity, usableAreaM2, cellAreaM2, cellSideM };
}

// Convenience wrapper straight from a zone's stored geometry/properties.
// geometryMode/enforceBoundaryRules should be the operator's current HUD CFG
// setting (see ZoneDetailsPanel.jsx's own area readout, drawingAreaMeters) —
// otherwise this can predict a capacity the map itself wouldn't agree the
// zone's area supports.
export function estimateZoneCapacityFromZone(zone, aircraftFootprintMeters, geometryMode, enforceBoundaryRules) {
  if (!zone?.coordinates || zone.coordinates.length < 3) {
    return { capacity: 0, usableAreaM2: 0, cellAreaM2: 0, cellSideM: 0 };
  }
  const areaM2 = drawingAreaMeters(zone.coordinates, geometryMode, enforceBoundaryRules);
  const perimeterM = polylineLengthMeters([...zone.coordinates, zone.coordinates[0]]);
  return estimateZoneCapacity({
    areaM2,
    perimeterM,
    minSeparationMeters: zone.properties?.minAircraftSeparationMeters,
    boundaryMarginMeters: zone.properties?.boundarySafetyMarginMeters,
    aircraftFootprintMeters,
  });
}
