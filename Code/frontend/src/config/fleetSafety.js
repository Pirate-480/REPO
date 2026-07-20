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
