import * as Cesium from "cesium";
import { lineThicknessScale } from "./drawingLineStyle.js";

// HAFF-inspired precision dots use a restrained fill, a crisp outline, and a
// deliberate size hierarchy. Endpoints and active points stay readable while
// the larger edit states provide a forgiving, unambiguous mouse target.
// Values are mutated IN PLACE (not reassigned) by syncPointSizes below, so
// this object reference stays stable for anything that might hold onto it —
// scaled by the same HUD CFG "Line Thickness" setting as drawingLineStyle.js
// (see that module's syncLineThickness, called alongside this one from
// MapWindow.jsx). Base values below are the Normal (1.0×) scale.
const BASE_POINT_SIZES = {
  vertex: 9,
  endpoint: 11,
  active: 11,
  hover: 10,
  close: 14,
  handle: 13,
  dragging: 17,
  pinpoint: 19,
  pulse: 15,
};
const POINT_SIZES = { ...BASE_POINT_SIZES };

export function syncPointSizes(thicknessId) {
  const scale = lineThicknessScale(thicknessId);
  for (const key of Object.keys(BASE_POINT_SIZES)) {
    POINT_SIZES[key] = BASE_POINT_SIZES[key] * scale;
  }
}

export function drawingPointStyle({
  color,
  fillColor = color,
  outlineColor = Cesium.Color.WHITE.withAlpha(0.9),
  size = "vertex",
  outlineWidth = 2,
}) {
  return {
    pixelSize: POINT_SIZES[size] ?? POINT_SIZES.vertex,
    color: fillColor,
    outlineColor,
    outlineWidth,
    // The caller supplies an explicit terrain-height position. NONE keeps
    // Columbus markers as stable point primitives instead of converting them
    // to continuously ground-clamped billboards.
    heightReference: Cesium.HeightReference.NONE,
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
  };
}
