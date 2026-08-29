import { drawingIsFillableBoundary, drawingPointInPolygon } from "./drawingGeometry.js";
import { computeZoneGrid } from "./zoneGrid.js";
import { computeCellSideMeters } from "./zoneCapacity.js";

const METERS_PER_DEGREE = 111_319.49079327357;

function centerOf(points) {
  return [
    points.reduce((sum, point) => sum + point[0], 0) / points.length,
    points.reduce((sum, point) => sum + point[1], 0) / points.length,
  ];
}

function project([lat, lng], [originLat, originLng]) {
  return [
    (lng - originLng) * METERS_PER_DEGREE * Math.cos(originLat * Math.PI / 180),
    (lat - originLat) * METERS_PER_DEGREE,
  ];
}

function unproject([x, y], [originLat, originLng]) {
  return [
    originLat + y / METERS_PER_DEGREE,
    originLng + x / (METERS_PER_DEGREE * Math.cos(originLat * Math.PI / 180)),
  ];
}

function pointToSegmentDistance(point, start, end) {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lengthSquared));
  return Math.hypot(point[0] - (start[0] + t * dx), point[1] - (start[1] + t * dy));
}

function boundaryDistance(point, polygon) {
  let closest = Number.POSITIVE_INFINITY;
  for (let index = 0; index < polygon.length; index += 1) {
    closest = Math.min(closest, pointToSegmentDistance(point, polygon[index], polygon[(index + 1) % polygon.length]));
  }
  return closest;
}

export function planStartZonePlacement(coordinates, count, options = {}) {
  const { geometryMode, enforceBoundaryRules } = options;
  if (!drawingIsFillableBoundary(coordinates, geometryMode, enforceBoundaryRules)) {
    return { ok: false, positions: [], reason: "INVALID_ZONE_GEOMETRY" };
  }
  if (!Number.isInteger(count) || count < 0) {
    return { ok: false, positions: [], reason: "INVALID_AIRCRAFT_COUNT" };
  }
  if (count === 0) return { ok: true, positions: [], requiredCount: 0, candidateCount: 0 };

  const separationMeters = Math.max(1, Number(options.separationMeters) || 25);
  const boundaryMarginMeters = Math.max(0, Number(options.boundaryMarginMeters) || 0);
  const VALID_PATTERNS = ["GRID", "LINE", "COLUMN", "RING", "SQUARE_GRID_POINTS", "SQUARE_GRID_CELLS"];
  const pattern = VALID_PATTERNS.includes(options.pattern) ? options.pattern : "GRID";
  const origin = centerOf(coordinates);
  const polygon = coordinates.map(point => project(point, origin));
  const xs = polygon.map(point => point[0]);
  const ys = polygon.map(point => point[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const candidates = [];

  if (pattern === "SQUARE_GRID_POINTS" || pattern === "SQUARE_GRID_CELLS") {
    // Literal axis-aligned square grid — see zoneGrid.js's header comment
    // for why this is a SEPARATE candidate source from the hex-lattice
    // below rather than a sort variant over it: this is the SAME
    // tessellation ZoneDrawLayer.jsx draws as a visible grid overlay, so
    // "Square Grid" placement always lands aircraft exactly on the grid
    // the operator can see, either at line intersections or centered
    // inside a cell. cellSideM matches zoneCapacity.js's own capacity-
    // estimate formula (footprint + separation) so the visible grid's cell
    // count also matches that estimate.
    const cellSideM = computeCellSideMeters(options.aircraftFootprintMeters, separationMeters);
    const grid = computeZoneGrid(coordinates, cellSideM, boundaryMarginMeters, geometryMode, enforceBoundaryRules);
    const rawCandidates = grid
      ? (pattern === "SQUARE_GRID_POINTS" ? grid.intersections : grid.cells.map(cell => cell.center))
      : [];
    for (const coordinate of rawCandidates) {
      const [x, y] = project(coordinate, origin);
      candidates.push({ coordinate, x, y, distanceToCenter: Math.hypot(x, y) });
    }
  } else {
    const rowStep = separationMeters * Math.sqrt(3) / 2;
    let row = 0;
    for (let y = minY; y <= maxY + 0.001; y += rowStep, row += 1) {
      const offset = row % 2 ? separationMeters / 2 : 0;
      for (let x = minX + offset; x <= maxX + 0.001; x += separationMeters) {
        const coordinate = unproject([x, y], origin);
        if (!drawingPointInPolygon(coordinate, coordinates, geometryMode, enforceBoundaryRules)) continue;
        if (boundaryDistance([x, y], polygon) + 0.01 < boundaryMarginMeters) continue;
        candidates.push({ coordinate, x, y, distanceToCenter: Math.hypot(x, y) });
      }
    }
  }

  const ringRadius = Math.max(separationMeters, separationMeters * count / (2 * Math.PI));
  candidates.sort((a, b) => {
    if (pattern === "LINE") return Math.abs(a.y) - Math.abs(b.y) || Math.abs(a.x) - Math.abs(b.x);
    if (pattern === "COLUMN") return Math.abs(a.x) - Math.abs(b.x) || Math.abs(a.y) - Math.abs(b.y);
    if (pattern === "RING") return Math.abs(a.distanceToCenter - ringRadius) - Math.abs(b.distanceToCenter - ringRadius);
    return a.distanceToCenter - b.distanceToCenter;
  });
  if (candidates.length < count) {
    return {
      ok: false,
      positions: candidates.map(candidate => candidate.coordinate),
      reason: "INSUFFICIENT_USABLE_AREA",
      requiredCount: count,
      candidateCount: candidates.length,
      separationMeters,
      boundaryMarginMeters,
      pattern,
    };
  }

  const pool = candidates.slice(0, count);

  // options.anchors: one entry per SLOT (index-aligned with the caller's
  // own aircraft array, length === count), each either an aircraft's
  // assigned GCS position ([lat,lng]) or null/undefined (no GCS assigned —
  // falls back to the plain pattern-ranked slot below). Without this, an
  // aircraft's origin inside a Staging Zone was tied ONLY to the zone's own
  // geometry (nearest-to-zone-CENTER, with no regard for which GCS actually
  // controls it) — a zone spanning multiple GCS coverage areas could place
  // an aircraft on the side of the zone farthest from its own GCS. Greedy
  // nearest-available assignment: each anchored slot claims whichever
  // still-unclaimed position IN THE SAME safely-separated, in-boundary pool
  // selected above is closest to its own GCS, so the result stays anchored
  // to the zone (every candidate already satisfies boundary/separation) AND
  // to the aircraft's GCS (whichever of those candidates is nearest it).
  const anchors = Array.isArray(options.anchors) ? options.anchors : null;
  if (!anchors) {
    return {
      ok: true,
      positions: pool.map(candidate => candidate.coordinate),
      requiredCount: count,
      candidateCount: candidates.length,
      separationMeters,
      boundaryMarginMeters,
      pattern,
    };
  }

  const claimed = Array.from({ length: pool.length }, () => false);
  const positions = Array.from({ length: count }, () => null);
  anchors
    .map((anchor, index) => ({ anchor, index }))
    .filter(entry => Array.isArray(entry.anchor)
      && Number.isFinite(Number(entry.anchor[0])) && Number.isFinite(Number(entry.anchor[1])))
    .forEach(({ anchor, index }) => {
      const [ax, ay] = project(anchor, origin);
      let bestSlot = -1;
      let bestDistance = Infinity;
      for (let slot = 0; slot < pool.length; slot += 1) {
        if (claimed[slot]) continue;
        const distance = Math.hypot(pool[slot].x - ax, pool[slot].y - ay);
        if (distance < bestDistance) { bestDistance = distance; bestSlot = slot; }
      }
      if (bestSlot >= 0) {
        claimed[bestSlot] = true;
        positions[index] = pool[bestSlot].coordinate;
      }
    });
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    if (positions[index]) continue;
    while (cursor < pool.length && claimed[cursor]) cursor += 1;
    if (cursor < pool.length) {
      claimed[cursor] = true;
      positions[index] = pool[cursor].coordinate;
      cursor += 1;
    }
  }

  return {
    ok: true,
    positions,
    requiredCount: count,
    candidateCount: candidates.length,
    separationMeters,
    boundaryMarginMeters,
    pattern,
  };
}
