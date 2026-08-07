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
//     once finished. Zone borders (all kinds) additionally sit on a
//     HAIRLINE-only black underlay (+0.8px, 0.5 alpha — see
//     ZoneDrawLayer.jsx) for contrast against similarly-colored terrain,
//     deliberately much thinner/fainter than a normal underlay so it
//     doesn't dominate the color border at distance the way a full-strength
//     one previously did.
//   - OPEN paths (route, linear ruler) — a line you travel along. Dashed in
//     both states; there's no "closed vs open" transition to signal.
import * as Cesium from "cesium";

// Widened +1px from the original 2.2/2.5 — a thin GEODESIC/clampToGround
// edge (GroundPolylinePrimitive) anti-aliases down to looking faint/half-
// transparent once it's covering only a sliver of screen space at moderate-
// to-far zoom (reported: "the edge looks see-through past a certain
// distance"), even though its material alpha (0.92-0.98) never actually
// changes — it's a rendering-coverage illusion, not a real alpha drop. A
// STATIC width increase (same value at every zoom level, baked in once at
// entity creation) fixes that without touching per-tick/camera-driven width
// mutation — that was tried and reverted (see MeasureLayer.jsx git history):
// live-reassigning a ground-clamped entity's polyline.width on every
// camera.changed event visibly broke GroundPolylinePrimitive's tessellation
// into a "beaded" line instead. A fixed width has none of that risk.
export const CLOSED_EDGE_WIDTH = 4.5;
export const OPEN_EDGE_WIDTH = 4.5;
export const DASH_LENGTH = 16;
// HAFF-inspired dash-dot-dot cadence: a precise, repeatable drafting pattern
// shared by live boundaries, routes, staging zones, and ruler paths.
export const HAFF_PRECISION_DASH_PATTERN = 0b1111111111110000;
export const CLOSE_INDICATOR_WIDTH = 2.4;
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
