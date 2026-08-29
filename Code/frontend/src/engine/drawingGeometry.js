import { DRAWING_GEOMETRY_MODE, normalizeDrawingGeometryMode } from "../config/drawingGeometry.js";
import {
  centroid,
  filledPolygonCentroid,
  filledPolygonFaces,
  isSimplePolygon,
  pointInFaces,
  polygonAreaM2,
  segmentIntersectsFaces,
} from "./geometry.js";

const BOUNDARY_EPSILON = 1e-10;

function finiteBoundaryPoint(point) {
  return Array.isArray(point) && point.length >= 2 &&
    Number.isFinite(point[0]) && Number.isFinite(point[1]);
}

function pointsMatch(a, b) {
  return Math.abs(a[0] - b[0]) <= BOUNDARY_EPSILON &&
    Math.abs(a[1] - b[1]) <= BOUNDARY_EPSILON;
}

// A persisted drawing can still reach the client with incomplete geometry
// (old imports, interrupted sync, or a stricter boundary mode than the one it
// was created under). Validation must continue to reject that geometry for
// operational calculations, but the map still needs a safe visual trace for
// the sidebar record. This helper keeps only finite coordinates and removes
// adjacent/closing duplicates; callers use it for warning outlines and
// precision dots, never as a substitute for drawingAreaIsValid().
export function drawingVisiblePath(points) {
  if (!Array.isArray(points)) return [];
  const path = [];
  for (const point of points) {
    if (!finiteBoundaryPoint(point)) continue;
    const next = [point[0], point[1]];
    const previous = path[path.length - 1];
    if (!previous || !pointsMatch(previous, next)) path.push(next);
  }
  if (path.length > 1 && pointsMatch(path[0], path[path.length - 1])) path.pop();
  return path;
}

function renderableBoundary(points) {
  if (!Array.isArray(points)) return [];
  // Unlike drawingVisiblePath(), validation stays strict: one corrupt point
  // invalidates the record instead of silently changing its geometry.
  if (points.some(point => !finiteBoundaryPoint(point))) return [];
  const boundary = drawingVisiblePath(points);
  const distinct = new Set(boundary.map(([lat, lng]) =>
    `${Math.round(lat / BOUNDARY_EPSILON)}:${Math.round(lng / BOUNDARY_EPSILON)}`
  ));
  return distinct.size >= 3 ? boundary : [];
}

// Every function below normalizes `points` to `boundary` FIRST and then
// operates on that same array consistently — they used to mix raw `points`
// and the normalized `boundary` inconsistently across branches, which meant
// the same ring could be re-normalized redundantly (each landing in its own
// filledPolygonFaces() WeakMap cache slot) and, in one real case, get a
// different face decomposition depending on which function you asked
// (see drawingAreaAnchor's old Terrain+RulesOff branch, fixed below).
export function drawingAreaIsValid(points, geometryMode, enforceBoundaryRules = true) {
  const boundary = renderableBoundary(points);
  if (!boundary.length) return false;
  if (!enforceBoundaryRules) return true;
  const mode = normalizeDrawingGeometryMode(geometryMode);
  return mode === DRAWING_GEOMETRY_MODE.LEGACY
    ? isSimplePolygon(boundary)
    : filledPolygonFaces(boundary).length > 0;
}

export function drawingAreaFaces(points, geometryMode, enforceBoundaryRules = true) {
  const mode = normalizeDrawingGeometryMode(geometryMode);
  const boundary = renderableBoundary(points);
  if (!boundary.length) return [];

  if (!enforceBoundaryRules) {
    if (mode === DRAWING_GEOMETRY_MODE.TERRAIN) {
      const faces = filledPolygonFaces(boundary);
      return faces.length ? faces : [boundary];
    }
    return [boundary];
  }

  if (mode === DRAWING_GEOMETRY_MODE.LEGACY) return isSimplePolygon(boundary) ? [boundary] : [];
  return filledPolygonFaces(boundary);
}

export function drawingAreaMeters(points, geometryMode, enforceBoundaryRules = true) {
  const mode = normalizeDrawingGeometryMode(geometryMode);
  const faces = drawingAreaFaces(points, mode, enforceBoundaryRules);
  if (!faces.length) return 0;
  if (mode === DRAWING_GEOMETRY_MODE.LEGACY) return polygonAreaM2(faces[0]);
  return faces.reduce((total, face) => total + polygonAreaM2(face), 0);
}

// Legacy mode always renders a SINGLE undecomposed ring (drawingAreaFaces'
// Legacy branches both return `[boundary]` or `[]`, never a multi-face
// split), so the plain vertex-average centroid matches what's on screen.
// Terrain mode renders whatever filledPolygonFaces decomposes the ring into
// (one or more lobes) in BOTH Rules On and Rules Off — a self-intersecting
// shape's name label needs the area-weighted multi-face centroid to land
// inside one of the actually-filled lobes; filledPolygonCentroid already
// falls back to the plain centroid on its own when there's nothing to
// decompose, so this needs no separate Rules Off special-case.
// enforceBoundaryRules kept in the signature only for symmetry with
// drawingAreaIsValid/Faces/Meters above (same call shape everywhere it's
// used) — the anchor style is decided by mode alone, per the comment above.
export function drawingAreaAnchor(points, geometryMode, _enforceBoundaryRules = true) {
  const mode = normalizeDrawingGeometryMode(geometryMode);
  const boundary = renderableBoundary(points);
  if (!boundary.length) return [0, 0];
  if (mode === DRAWING_GEOMETRY_MODE.LEGACY) return centroid(boundary);
  return filledPolygonCentroid(boundary);
}

// ── Mode-aware polygon-relation tests ───────────────────────────────────
// Safety-critical consumers (fleetValidation.js, routePreflight.js,
// startZonePlacement.js, useRouteTool.js's route avoidance) used to import
// isFillableBoundary/pointInPolygon/segmentIntersectsPolygon straight from
// geometry.js — which always uses Terrain-style face decomposition,
// completely ignoring the operator's Geometry Mode/Boundary Rules HUD CFG
// setting. That let a zone the map hides (e.g. a self-intersecting boundary
// under Legacy+Rules On) keep silently blocking routes / triggering conflict
// checks as if it were still fully valid — a real map-vs-reality mismatch.
// These wrap the same geometry.js primitives around drawingAreaFaces so
// every consumer agrees with what's actually rendered/valid on the map.
export function drawingIsFillableBoundary(polygon, geometryMode, enforceBoundaryRules = true) {
  return drawingAreaFaces(polygon, geometryMode, enforceBoundaryRules).length > 0;
}

export function drawingPointInPolygon(point, polygon, geometryMode, enforceBoundaryRules = true) {
  return pointInFaces(point, drawingAreaFaces(polygon, geometryMode, enforceBoundaryRules));
}

export function drawingSegmentIntersectsPolygon(p1, p2, polygon, geometryMode, enforceBoundaryRules = true) {
  return segmentIntersectsFaces(p1, p2, drawingAreaFaces(polygon, geometryMode, enforceBoundaryRules));
}
