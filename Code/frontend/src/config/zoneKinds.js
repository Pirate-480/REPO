// config/zoneKinds.js
// Zone "kind" is a new field on drawingStore "zone" records
// (properties.zoneKind) — before this, every zone was structurally
// identical (only properties.color/icon/hatch differed by convention, no
// enforced type). This is the single source of truth for kind-specific
// defaults/labels so useZoneTool.js (creation), ZoneDrawLayer.jsx
// (rendering), ZoneDetailsPanel.jsx (editing), and SidePanel.jsx (the Draw
// flyout's sub-buttons) all agree — reusing the existing zone geometry/
// editing/drawing engine as-is (it operates purely on `coordinates`, never
// on `properties`, so it needs no changes for a new kind).
export const ZONE_KIND = Object.freeze({
  RESTRICTED: "RESTRICTED",
  GROUND_START: "GROUND_START",
});

// `icon` is a components/icons/Icon.jsx name (see paths.js's "Zone type
// palette" section) — was a raw platform emoji glyph before
// (docs/IMPLEMENTATION_PROGRESS_AUDIT.md #29's flagged inconsistency).
export const ZONE_KIND_DEFAULTS = Object.freeze({
  [ZONE_KIND.RESTRICTED]: Object.freeze({ color: "#ff3b55", icon: "zone-restricted", hatch: false }),
  [ZONE_KIND.GROUND_START]: Object.freeze({ color: "#3b9eff", icon: "zone-staging", hatch: true }),
});

// Display label only — the internal key stays GROUND_START (touching that
// would ripple through drawingStore records, fleetStore assignedStartZoneId
// fields, and every file listed above). "Staging Zone" better reflects what
// this actually is: a rest/parking area aircraft occupy before takeoff and
// after landing, not just a launch point.
export const ZONE_KIND_LABELS = Object.freeze({
  [ZONE_KIND.RESTRICTED]: "No-Fly Zone",
  [ZONE_KIND.GROUND_START]: "Staging Zone",
});

export function zoneKindOf(zone) {
  return zone?.properties?.zoneKind === ZONE_KIND.GROUND_START ? ZONE_KIND.GROUND_START : ZONE_KIND.RESTRICTED;
}
