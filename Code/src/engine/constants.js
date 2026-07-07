// Single source of truth for the drawing-type strings used as both the
// drawingStore's `type` field and (via ENTITY_PREFIX) the Cesium entity-id
// prefix each layer uses for hit-testing (MapLasso's right-click/left-click
// object detection, and every layer's own persisted-entity `id`). Previously
// these were typed out as literal strings in 6+ files — a typo in any one
// of them would silently break hit-testing with no compile-time warning.
export const DRAWING_TYPE = {
  TARGET: "target",
  ROUTE: "route",
  AREA: "area",
  MEASUREMENT: "measurement",
  MARKER: "marker",
};

// Derived, not duplicated: ENTITY_PREFIX.TARGET is always exactly
// `${DRAWING_TYPE.TARGET}-`, so the two can never drift apart.
export const ENTITY_PREFIX = Object.fromEntries(
  Object.entries(DRAWING_TYPE).map(([key, value]) => [key, `${value}-`])
);
