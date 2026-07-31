// engine/drawingLineStyle.js
// Single source of truth for every "edge" line (zone/area/circle boundaries,
// route/linear paths) across ZoneDrawLayer/RouteDrawLayer/MeasureLayer, live
// preview AND finished/permanent rendering alike. Before this, each layer
// picked its own width/dash values independently — widths scattered across
// 1.25/1.4/2/2.2/2.4/2.5/4px and dash lengths across 6/8/10/12/18px with no
// shared reasoning, so the SAME conceptual thing (a boundary) looked
// different depending on which tool drew it, and some shapes' own line
// visibly changed width the instant you finished drawing them (LINEAR
// measurement: 2.2px while drafting -> 4px once saved). Two deliberate
// categories now, used consistently everywhere:
//   - CLOSED shapes (zone, area/circle ruler) — a boundary you don't cross.
//     Dashed while still being drafted (nothing is committed yet), solid
//     once finished — EXCEPT Staging Zones, which stay dashed permanently
//     as a deliberate kind-differentiator (see ZoneDrawLayer.jsx).
//   - OPEN paths (route, linear ruler) — a line you travel along. Dashed in
//     both states; there's no "closed vs open" transition to signal.
import * as Cesium from "cesium";
import { boundaryDiagonalMeters } from "./geometry.js";

export const CLOSED_EDGE_WIDTH = 2.2;
export const OPEN_EDGE_WIDTH = 2.5;
export const DASH_LENGTH = 16;
// HAFF-inspired dash-dot-dot cadence: a precise, repeatable drafting pattern
// shared by live boundaries, routes, staging zones, and ruler paths.
export const HAFF_PRECISION_DASH_PATTERN = 0b1111000010001000;
export const CLOSE_INDICATOR_WIDTH = 2.4;
export const CLOSE_INDICATOR_COLOR = Cesium.Color.fromCssColorString("#4ade80");

// Ground polygons and ground polylines drape terrain through DIFFERENT
// Cesium mechanisms with DIFFERENT granularity units — get them out of sync
// and a fill's edge visibly disagrees with its own border line ("filling
// problem not being consistent through different zooming levels"):
//   - A ground-clamped POLYLINE (clampToGround: true, every border/underlay/
//     hit-line here) is a GroundPolylinePrimitive built from a
//     GroundPolylineGeometry, which DOES read `granularity` (confirmed by
//     reading PolylineGeometryUpdater's own
//     `_groundGeometryOptions.granularity = Property.getValueOrDefault
//     (polyline._granularity, time, 9999)` in Cesium's source — contrary to
//     an earlier read of a DIFFERENT class's doc comment) as a METRES
//     surface-distance step along the true geodesic; leaving it unset
//     silently falls back to Cesium's own 9999m (~10km) default, which a
//     small zone never notices but a theater-scale one (hundreds of km)
//     visibly does.
//   - A ground-clamped POLYGON (classificationType: BOTH, every fill here)
//     tessellates its boundary using `granularity` too, but as RADIANS
//     (angular), not metres.
// Both need to trace the SAME resolution for the fill and its own border to
// agree at every zoom level, and it can't be one fixed number either way:
// coarse enough to stay cheap for a huge zone leaves a visible seam on a
// small one; fine enough for a small zone would over-tessellate a huge one.
// groundSegmentMeters below scales the segment length to each shape's OWN
// size once; groundPolygonGranularity and groundPolylineGranularityMeters
// just convert that same number into whichever unit their own Cesium
// primitive expects, so fill and border can never drift apart from each
// other again purely from picking two different defaults.
export const GROUND_DRAWING_ARC_TYPE = Cesium.ArcType.GEODESIC;
const MIN_GROUND_SEGMENT_METERS = 25;
const MAX_GROUND_SEGMENT_METERS = 10_000;
const TARGET_SEGMENTS_ACROSS_BOUNDARY = 200;

function groundSegmentMeters(boundary) {
  const diagonalMeters = boundaryDiagonalMeters(boundary);
  return diagonalMeters > 0
    ? Math.min(MAX_GROUND_SEGMENT_METERS, Math.max(MIN_GROUND_SEGMENT_METERS, diagonalMeters / TARGET_SEGMENTS_ACROSS_BOUNDARY))
    : MAX_GROUND_SEGMENT_METERS;
}

export function groundPolygonGranularity(boundary) {
  return groundSegmentMeters(boundary) / Cesium.Ellipsoid.WGS84.maximumRadius;
}

export function groundPolylineGranularityMeters(boundary) {
  return groundSegmentMeters(boundary);
}

// Cesium batches all constant ground geometry by zIndex. An explicit drawing
// stack prevents a later-created zone fill from covering an earlier border,
// route, or ruler measurement when records overlap in Columbus View.
export const DRAWING_Z_INDEX = Object.freeze({
  zoneFill: 10,
  zoneBorderUnderlay: 19,
  zoneBorder: 20,
  measurementFill: 30,
  measurementBorderUnderlay: 39,
  measurementLine: 40,
  routeUnderlay: 49,
  routeLine: 50,
  hitTarget: 51,
  liveFill: 60,
  liveLine: 70,
});

export function solidLineMaterial(color, alpha = 0.92) {
  return color.withAlpha(alpha);
}

export function dashedLineMaterial(color, alpha = 0.9, dashLength = DASH_LENGTH) {
  return new Cesium.PolylineDashMaterialProperty({
    color: color.withAlpha(alpha),
    dashLength,
    dashPattern: HAFF_PRECISION_DASH_PATTERN,
  });
}
