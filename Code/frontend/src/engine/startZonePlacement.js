import { drawingIsFillableBoundary, drawingPointInPolygon } from "./drawingGeometry.js";

const METERS_PER_DEGREE = 111_319.49079327357;

// Safety cap on the candidate grid the scan below walks (rows × columns,
// before any point-in-polygon filtering). separationMeters floors at 1m (see
// below) whenever a zone/aircraft has no separation configured yet — e.g. a
// just-drawn Staging Zone whose properties haven't been Saved yet, since
// MapWindow's "assign an aircraft" checkbox fires this planner immediately
// (see MapWindow.jsx's pendingStartZonePlacementId effect), before the
// operator ever opens the zone's own Capacity/Safety tab. At 1m separation, a
// real-world zone even a few hundred meters across produces a grid of
// hundreds of thousands to millions of cells — each needing its own
// point-in-polygon test — which locks up the tab for as long as it takes to
// walk that grid (reported: the browser tab freezing solid on a Staging Zone
// assignment). A well-formed operator input never legitimately needs a grid
// this large (see below the loop for what MAX_CANDIDATE_GRID_CELLS-many
// candidates does), so bailing out BEFORE walking it turns a multi-minute
// page freeze into an instant, honest "can't do this at that separation"
// result — same shape of failure the function already returns for
// INSUFFICIENT_USABLE_AREA.
const MAX_CANDIDATE_GRID_CELLS = 200_000;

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
  const pattern = ["GRID", "LINE", "COLUMN", "RING"].includes(options.pattern) ? options.pattern : "GRID";
  const aircraftPerRow = Math.max(1, Math.floor(Number(options.aircraftPerRow) || 1));
  const origin = centerOf(coordinates);
  const polygon = coordinates.map(point => project(point, origin));
  const xs = polygon.map(point => point[0]);
  const ys = polygon.map(point => point[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const rowStep = separationMeters * Math.sqrt(3) / 2;

  // See MAX_CANDIDATE_GRID_CELLS's own comment — estimate the grid size
  // BEFORE walking it (+1 row/col of headroom, matching the loops' own
  // `+ 0.001` inclusive-bound slack) so a too-fine separationMeters relative
  // to the zone's real-world size fails fast instead of freezing the tab.
  const estimatedCols = Math.floor((maxX - minX) / separationMeters) + 1;
  const estimatedRows = Math.floor((maxY - minY) / rowStep) + 1;
  if (estimatedCols * estimatedRows > MAX_CANDIDATE_GRID_CELLS) {
    return {
      ok: false,
      positions: [],
      reason: "SEPARATION_TOO_FINE_FOR_ZONE",
      requiredCount: count,
      candidateCount: 0,
      separationMeters,
      boundaryMarginMeters,
      pattern,
      aircraftPerRow: pattern === "LINE" ? aircraftPerRow : null,
    };
  }

  const candidates = [];

  let row = 0;
  for (let y = minY; y <= maxY + 0.001; y += rowStep, row += 1) {
    const offset = row % 2 ? separationMeters / 2 : 0;
    for (let x = minX + offset; x <= maxX + 0.001; x += separationMeters) {
      const coordinate = unproject([x, y], origin);
      if (!drawingPointInPolygon(coordinate, coordinates, geometryMode, enforceBoundaryRules)) continue;
      if (boundaryDistance([x, y], polygon) + 0.01 < boundaryMarginMeters) continue;
      candidates.push({ coordinate, x, y, row, distanceToCenter: Math.hypot(x, y) });
    }
  }

  const ringRadius = Math.max(separationMeters, separationMeters * count / (2 * Math.PI));
  candidates.sort((a, b) => {
    if (pattern === "LINE") return Math.abs(a.y) - Math.abs(b.y) || a.row - b.row || Math.abs(a.x) - Math.abs(b.x);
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
      aircraftPerRow: pattern === "LINE" ? aircraftPerRow : null,
    };
  }
  const selectedCandidates = pattern === "LINE"
    ? selectLineRows(candidates, count, aircraftPerRow)
    : candidates.slice(0, count);
  if (selectedCandidates.length < count) {
    return {
      ok: false,
      positions: selectedCandidates.map(candidate => candidate.coordinate),
      reason: "INSUFFICIENT_USABLE_AREA",
      requiredCount: count,
      candidateCount: selectedCandidates.length,
      separationMeters,
      boundaryMarginMeters,
      pattern,
      aircraftPerRow: pattern === "LINE" ? aircraftPerRow : null,
    };
  }
  return {
    ok: true,
    positions: selectedCandidates.map(candidate => candidate.coordinate),
    requiredCount: count,
    candidateCount: candidates.length,
    separationMeters,
    boundaryMarginMeters,
    pattern,
    aircraftPerRow: pattern === "LINE" ? aircraftPerRow : null,
  };
}

function selectLineRows(candidates, count, aircraftPerRow) {
  const rows = new Map();
  for (const candidate of candidates) {
    const row = rows.get(candidate.row) ?? [];
    row.push(candidate);
    rows.set(candidate.row, row);
  }
  return [...rows.values()]
    .flatMap(row => row.sort((a, b) => Math.abs(a.x) - Math.abs(b.x)).slice(0, aircraftPerRow))
    .slice(0, count);
}
