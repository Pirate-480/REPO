import * as Cesium from "cesium";

// HAFF-inspired precision dots use a restrained fill, a crisp outline, and a
// deliberate size hierarchy. Endpoints and active points stay readable while
// the larger edit states provide a forgiving, unambiguous mouse target.
const POINT_SIZES = {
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
