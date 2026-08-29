// A configured aircraft's `properties.systemId` (fleetStore.js) is this
// app's own internal fleet-tracking identity — assigned once, kept stable
// across CONFIGURED/AWAITING_TELEMETRY/CONNECTED transitions (see
// engine/fleetReconciliation.js's own comment) — NOT a real MAVLink
// wire-protocol sysid. Confirmed by tracing the actual dispatch path (see
// hooks/useBackendTelemetryEngine.js#findFreeSystemId's own longer
// comment): the real per-mission wire sysid is a separate, always-small
// (<=N<=50), 1-based positional mapping the backend assigns and reports
// back independently, and client_aircraft_ids sent to the backend are
// opaque round-tripped tokens it never interprets as sysids either. Only
// the MOCK/gateway engine (useTelemetrySocket.js) talks to real MAVLink
// hardware and correctly keeps ITS OWN, separate 1-255 constraint — this
// value is unrelated to that one.
//
// Previously every one of the ~5 places in this codebase that assign or
// validate this id independently hardcoded a `255` ceiling (copied from
// real MAVLink's actual byte-width convention, applied to the wrong
// layer) — on a fleet larger than 255 aircraft, this surfaced as dispatch
// silently failing for "random" aircraft once the pool was exhausted,
// which was confusing precisely because nothing counted them as depleted
// until it happened. Centralized here so it can only drift by one number,
// not five.
export const MAX_FLEET_TRACKING_ID = 1_000_000;

export const DEFAULT_FLEET_SAFETY_RULES = Object.freeze({
  minAircraftSeparationMeters: 25,
  minGcsSeparationMeters: 100,
  minStartZoneSeparationMeters: 50,
  minRestrictedZoneClearanceMeters: 25,
  boundarySafetyMarginMeters: 10,
  requireVerifiedTerrain: true,
  requireFullGcsCoverage: true,
});

const DISTANCE_KEYS = [
  "minAircraftSeparationMeters",
  "minGcsSeparationMeters",
  "minStartZoneSeparationMeters",
  "minRestrictedZoneClearanceMeters",
  "boundarySafetyMarginMeters",
];

export function normalizeFleetSafetyRules(source = {}) {
  const normalized = { ...DEFAULT_FLEET_SAFETY_RULES };
  for (const key of DISTANCE_KEYS) {
    const value = Number(source[key]);
    if (Number.isFinite(value) && value >= 0) normalized[key] = value;
  }
  for (const key of ["requireVerifiedTerrain", "requireFullGcsCoverage"]) {
    if (typeof source[key] === "boolean") normalized[key] = source[key];
  }
  return normalized;
}

export function strictestDistance(...values) {
  return Math.max(0, ...values.map(Number).filter(value => Number.isFinite(value) && value >= 0));
}

// ── Separation/margin defaults that look similar but are DELIBERATELY kept
// distinct (not merged) ──────────────────────────────────────────────────
// Four different places in this codebase each hardcode "a default aircraft
// separation/margin in meters" for four DIFFERENT features:
//   1. DEFAULT_FLEET_SAFETY_RULES above — the general fleet-wide safety
//      rule defaults (minAircraftSeparationMeters: 25, boundarySafetyMarginMeters: 10).
//   2. GROUND_START_ZONE_DEFAULTS below — stamped onto a NEWLY DRAWN
//      Staging Zone's own properties (hooks/useZoneTool.js), numerically
//      equal to #1 today but a separate concept (per-zone property
//      defaults, not a fleet-wide rule) — kept as its own key rather than
//      reused so the two can diverge independently later.
//   3. ZONE_CAPACITY_FALLBACK_DEFAULTS below — the capacity-ESTIMATE
//      fallback used only when a zone has no explicit separation/margin
//      set yet (engine/zoneCapacity.js), currently 15/10 — different
//      numbers from #1/#2.
//   4. AIRCRAFT_IMPORT_DEFAULTS below — defaults applied to a bulk-imported
//      aircraft record missing these fields (engine/aircraftImport.js),
//      currently 15/25 — different again.
// Per the config-centralization task's explicit instruction, these are NOT
// silently unified into one number — each keeps its own key, with its
// current numeric behavior unchanged, so a human can compare them side by
// side and decide later whether any should converge.

// hooks/useZoneTool.js's onFinish: stamped onto a newly-drawn GROUND_START
// (Staging Zone) drawing's own properties at creation time.
export const GROUND_START_ZONE_DEFAULTS = Object.freeze({
  minAircraftSeparationMeters: 25,
  boundarySafetyMarginMeters: 10,
});

// engine/zoneCapacity.js's estimateZoneCapacity: fallback parameter values
// used only when a zone doesn't already specify its own separation/margin.
export const ZONE_CAPACITY_FALLBACK_DEFAULTS = Object.freeze({
  minSeparationMeters: 15,
  boundaryMarginMeters: 10,
});

// engine/zoneCapacity.js's assumed footprint (typical small tactical UAV
// wingspan) used for the same capacity-estimate grid-packing math above.
export const DEFAULT_AIRCRAFT_FOOTPRINT_METERS = 3.5;

// engine/aircraftImport.js's aircraftAddArgsFromImportRecord: defaults for a
// bulk-imported aircraft record that omits these fields.
export const AIRCRAFT_IMPORT_DEFAULTS = Object.freeze({
  safetyRadiusMeters: 15,
  minSeparationMeters: 25,
});
