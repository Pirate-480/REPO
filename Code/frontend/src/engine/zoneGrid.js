// engine/zoneGrid.js
// Square-grid tessellation for a staging zone polygon — single source of
// truth for BOTH the visible grid overlay (ZoneDrawLayer.jsx) and the
// "Square Grid" auto-placement patterns (startZonePlacement.js), so the
// grid an operator sees on the map is EXACTLY where "Auto Arrange Safe
// Ground Positions" will place aircraft, not just a similar-looking
// decoration computed by a second, independently-tuned algorithm.
//
// Distinct from planStartZonePlacement's own hex-lattice candidate
// generation (the existing GRID/LINE/COLUMN/RING patterns) — nearest-to-
// center selection over a triangular-packed lattice has no rectilinear
// structure to draw as a grid. This is a LITERAL axis-aligned square grid;
// cell side = aircraftFootprintMeters + minAircraftSeparationMeters, the
// SAME formula engine/zoneCapacity.js already uses for its own capacity
// ESTIMATE — reusing it means the visible grid's cell count actually
// matches that estimate instead of two numbers that could silently drift
// apart.
import { drawingPointInPolygon } from "./drawingGeometry.js";

const METERS_PER_DEGREE = 111_319.49079327357;

// A staging zone is operator-drawn and small by construction; this is a
// defensive bound only (see this repo's recurring "audit for unbounded
// growth" lesson) — a degenerate cellSideM/huge zone combination must not
// hang the UI computing thousands of cells.
const MAX_GRID_CELLS = 4000;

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

// Shared corner points get deduped by rounded projected coordinate — two
// adjacent active cells legitimately share an edge/corner, and each should
// only ever produce ONE intersection candidate for it, not two coincident
// points a few millimeters apart from floating-point projection noise.
const CORNER_KEY_PRECISION_M = 0.01;
function cornerKey(x, y) {
  return `${Math.round(x / CORNER_KEY_PRECISION_M)},${Math.round(y / CORNER_KEY_PRECISION_M)}`;
}

// Returns null if the zone/cellSideM combination can't produce a usable
// grid (degenerate boundary, non-positive cell size, or a combination that
// would exceed MAX_GRID_CELLS) — callers should treat that as "nothing to
// draw/place", not throw.
export function computeZoneGrid(coordinates, cellSideM, boundaryMarginMeters = 0, geometryMode, enforceBoundaryRules) {
  if (!Array.isArray(coordinates) || coordinates.length < 3) return null;
  const side = Number(cellSideM);
  if (!Number.isFinite(side) || side <= 0) return null;
  const margin = Math.max(0, Number(boundaryMarginMeters) || 0);

  const origin = centerOf(coordinates);
  const polygon = coordinates.map(point => project(point, origin));
  const xs = polygon.map(p => p[0]);
  const ys = polygon.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);

  // Grid lines are anchored through the zone's own centroid (projection
  // origin) rather than an arbitrary corner, so the pattern reads as
  // "belonging to" the shape. One extra cell of padding on every side
  // keeps a cell whose center sits right at the bounding-box edge from
  // being clipped.
  const startCol = Math.floor(minX / side) - 1;
  const endCol = Math.ceil(maxX / side) + 1;
  const startRow = Math.floor(minY / side) - 1;
  const endRow = Math.ceil(maxY / side) + 1;
  if ((endCol - startCol + 1) * (endRow - startRow + 1) > MAX_GRID_CELLS) return null;

  const insidePolygon = (x, y) => {
    const coordinate = unproject([x, y], origin);
    if (!drawingPointInPolygon(coordinate, coordinates, geometryMode, enforceBoundaryRules)) return false;
    return margin <= 0 || boundaryDistance([x, y], polygon) + 0.01 >= margin;
  };

  const cells = [];
  const cornerMap = new Map();

  for (let row = startRow; row <= endRow; row++) {
    for (let col = startCol; col <= endCol; col++) {
      const cx = (col + 0.5) * side;
      const cy = (row + 0.5) * side;
      if (!insidePolygon(cx, cy)) continue;
      const corners = [
        [col * side, row * side],
        [(col + 1) * side, row * side],
        [(col + 1) * side, (row + 1) * side],
        [col * side, (row + 1) * side],
      ];
      for (const [x, y] of corners) {
        const key = cornerKey(x, y);
        if (!cornerMap.has(key)) cornerMap.set(key, { x, y });
      }
      cells.push({
        center: unproject([cx, cy], origin),
        corners: corners.map(([x, y]) => unproject([x, y], origin)),
      });
    }
  }

  // A cell's CENTER can be inside the polygon while one of its corners
  // isn't (near a concave notch in the boundary) — intersection candidates
  // are filtered individually, not just inherited from their parent cell(s).
  const intersections = [...cornerMap.values()]
    .filter(corner => insidePolygon(corner.x, corner.y))
    .map(corner => unproject([corner.x, corner.y], origin));

  return { cellSideM: side, cells, intersections };
}
