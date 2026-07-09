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

// Week 2 (Issue #30): an alert is either an ALARM (an active, currently-true
// condition, e.g. low fuel) or a FAULT (something broken/unavailable, e.g.
// stale telemetry) — kept as two separate constants rather than folded into
// severity, since "type" and "severity" are independent axes (a FAULT can be
// WARNING or CRITICAL just like an ALARM can).
export const ALERT_TYPE = {
  ALARM: "ALARM",
  FAULT: "FAULT",
};

export const ALERT_SEVERITY = {
  INFO: "INFO",
  WARNING: "WARNING",
  CRITICAL: "CRITICAL",
};

// Week 2 (Issue #28): centralized formation catalogue so the offset math in
// engine/formations.js and the buttons in FormationPanel.jsx both read from
// one list instead of formation names being hardcoded in the UI.
export const FORMATION_TYPE = {
  LINE: "LINE",
  COLUMN: "COLUMN",
  WEDGE: "WEDGE",
  ECHELON_LEFT: "ECHELON_LEFT",
  ECHELON_RIGHT: "ECHELON_RIGHT",
};
