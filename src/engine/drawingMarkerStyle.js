import * as Cesium from "cesium";

const POINT_SIZES = {
  vertex: 8,
  endpoint: 10,
  active: 11,
  hover: 10,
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
