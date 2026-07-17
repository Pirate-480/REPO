import { DRAWING_GEOMETRY_MODE, normalizeDrawingGeometryMode } from "../config/drawingGeometry.js";
import {
  centroid,
  filledPolygonCentroid,
  filledPolygonFaces,
  isFillableBoundary,
  isSimplePolygon,
  polygonAreaM2,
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

function renderableBoundary(points) {
  if (!Array.isArray(points)) return [];
  const boundary = [];
  for (const point of points) {
    if (!finiteBoundaryPoint(point)) return [];
    const next = [point[0], point[1]];
    const previous = boundary[boundary.length - 1];
    if (!previous || !pointsMatch(previous, next)) boundary.push(next);
  }
  if (boundary.length > 1 && pointsMatch(boundary[0], boundary[boundary.length - 1])) boundary.pop();
  const distinct = new Set(boundary.map(([lat, lng]) =>
    `${Math.round(lat / BOUNDARY_EPSILON)}:${Math.round(lng / BOUNDARY_EPSILON)}`
  ));
  return distinct.size >= 3 ? boundary : [];
}

export function drawingAreaIsValid(points, geometryMode, enforceBoundaryRules = true) {
  if (!enforceBoundaryRules) return renderableBoundary(points).length >= 3;
  const mode = normalizeDrawingGeometryMode(geometryMode);
  return mode === DRAWING_GEOMETRY_MODE.LEGACY
    ? isSimplePolygon(points)
    : isFillableBoundary(points);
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
  return filledPolygonFaces(points);
}

export function drawingAreaMeters(points, geometryMode, enforceBoundaryRules = true) {
  const mode = normalizeDrawingGeometryMode(geometryMode);
  const faces = drawingAreaFaces(points, mode, enforceBoundaryRules);
  if (!faces.length) return 0;
  if (mode === DRAWING_GEOMETRY_MODE.LEGACY) return polygonAreaM2(faces[0]);
  return faces.reduce((total, face) => total + polygonAreaM2(face), 0);
}

export function drawingAreaAnchor(points, geometryMode, enforceBoundaryRules = true) {
  const mode = normalizeDrawingGeometryMode(geometryMode);
  const boundary = renderableBoundary(points);
  if (!boundary.length) return [0, 0];
  if (!enforceBoundaryRules || mode === DRAWING_GEOMETRY_MODE.LEGACY) return centroid(boundary);
  return filledPolygonCentroid(boundary);
}
