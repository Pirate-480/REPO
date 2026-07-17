import * as Cesium from "cesium";

// "endpoint"/"active"/"hover" used to render 25-40% bigger than a plain
// "vertex" (10-11px vs 8px) — a real, consistently-reproducible size
// difference between a shape's first/last/hovering point and its other
// points, with no zoom or state change involved. Fill color already
// communicates the same information (white = hover/newest point, colored =
// placed) without needing a size difference too, so every placed/hovering
// draw-time point is now one uniform size. "close"/"pulse"/"dragging"/
// "pinpoint" stay distinct — they mark a transient INTERACTION state (about
// to merge, actively grabbed, pinpoint-armed), not "which point is this".
const POINT_SIZES = {
  vertex: 8,
  endpoint: 8,
  active: 8,
  hover: 8,
  close: 12,
  handle: 9,
  dragging: 11,
  pinpoint: 12,
  pulse: 12,
};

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
    heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
  };
}
