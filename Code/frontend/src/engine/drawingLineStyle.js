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

// Base (HUD CFG "Line Thickness" = Normal) values. CLOSED_EDGE_WIDTH/
// OPEN_EDGE_WIDTH/CLOSE_INDICATOR_WIDTH below are `let`, not `const` — they
// hold BASE_* × the operator's chosen scale, kept live by syncLineThickness
// (called from MapWindow.jsx whenever hudConfig.lineThickness changes). ES
// module imports are LIVE bindings, so every existing
// `import { CLOSED_EDGE_WIDTH } from ...` across ZoneDrawLayer/
// RouteDrawLayer/MeasureLayer keeps working unchanged — each read sees the
// CURRENT value, not a snapshot from import time. Consuming effects still
// need `lineThickness` in their own dependency arrays to actually REBUILD
// already-drawn entities when the value changes (mutating the number alone
// doesn't retrigger anything — same requirement as the color-palette work).
const BASE_CLOSED_EDGE_WIDTH = 2.2;
const BASE_OPEN_EDGE_WIDTH = 2.5;
const BASE_CLOSE_INDICATOR_WIDTH = 2.4;
export let CLOSED_EDGE_WIDTH = BASE_CLOSED_EDGE_WIDTH;
export let OPEN_EDGE_WIDTH = BASE_OPEN_EDGE_WIDTH;
export let CLOSE_INDICATOR_WIDTH = BASE_CLOSE_INDICATOR_WIDTH;

// Thin favors a cleaner, less obtrusive map at high zone/route density;
// Thick favors legibility on a projector/low-res display or for operators
// who find the default hard to track. Normal (1.0) reproduces the exact
// pre-existing pixel values, so it's a safe, zero-behavior-change default.
export const LINE_THICKNESS_SCALES = { thin: 0.7, normal: 1.0, thick: 1.4 };

export function lineThicknessScale(thicknessId) {
  return LINE_THICKNESS_SCALES[thicknessId] ?? LINE_THICKNESS_SCALES.normal;
}

export function syncLineThickness(thicknessId) {
  const scale = lineThicknessScale(thicknessId);
  CLOSED_EDGE_WIDTH = BASE_CLOSED_EDGE_WIDTH * scale;
  OPEN_EDGE_WIDTH = BASE_OPEN_EDGE_WIDTH * scale;
  CLOSE_INDICATOR_WIDTH = BASE_CLOSE_INDICATOR_WIDTH * scale;
}

export const DASH_LENGTH = 16;
// HAFF-inspired dash-dot-dot cadence: a precise, repeatable drafting pattern
// shared by live boundaries, routes, staging zones, and ruler paths.
export const HAFF_PRECISION_DASH_PATTERN = 0b1111000010001000;
export const CLOSE_INDICATOR_COLOR = Cesium.Color.fromCssColorString("#4ade80");

// Ground polygons and ground polylines drape terrain through DIFFERENT
// Cesium mechanisms — a GROUND-clamped POLYLINE (clampToGround: true) is a
// GroundPolylinePrimitive whose surface-distance-based tessellation and a
// ground-clamped POLYGON's (classificationType: BOTH) angular tessellation
// are two DIFFERENT algorithms. An earlier fix here fed both the same
// `granularity` value, on the theory that would keep them in sync — it
// helped, but the two algorithms still don't reliably place their
// subdivision points at the same spots, which only became visible at
// extreme close zoom. The actual fix now lives in
// engine/geometry.js#boundaryGeodesicSubdivided: pre-subdivide the boundary
// ourselves and hand BOTH the polygon hierarchy and the polyline positions
// the exact same dense point list, so there's no Cesium-internal
// subdivision left to disagree — see that function's own header for the
// full reasoning. Every fill/border pair in ZoneDrawLayer.jsx/
// MeasureLayer.jsx uses it instead of a granularity property now.
export const GROUND_DRAWING_ARC_TYPE = Cesium.ArcType.GEODESIC;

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
