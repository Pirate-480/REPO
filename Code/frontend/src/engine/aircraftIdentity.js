// A selected aircraft can be addressed by its persisted Fleet id or by its
// live MAVLink system id. Normalize both aliases to the Fleet id before a
// planner request so one physical aircraft cannot occupy two mission slots.
export function canonicalizeAircraftSelection(selectedIds, configuredAircraft) {
  const canonicalByAlias = new Map();
  for (const aircraft of configuredAircraft ?? []) {
    canonicalByAlias.set(String(aircraft.id), aircraft.id);
    const systemId = aircraft.properties?.systemId;
    if (systemId != null) canonicalByAlias.set(String(systemId), aircraft.id);
  }

  const uniqueByCanonicalId = new Map();
  for (const selectedId of selectedIds ?? []) {
    const canonicalId = canonicalByAlias.get(String(selectedId)) ?? selectedId;
    uniqueByCanonicalId.set(String(canonicalId), canonicalId);
  }
  return [...uniqueByCanonicalId.values()];
}
