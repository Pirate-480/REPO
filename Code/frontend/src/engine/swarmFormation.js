// engine/swarmFormation.js
// The store-mutation core shared by every path that can create a Fleet
// swarm: the explicit "Create Swarm" UI (hooks/useFleetAwareEngine.js#formSwarm)
// and dispatching a mission to multiple currently-unassigned aircraft at once
// (hooks/useBackendTelemetryEngine.js#dispatchToBackend) — one function, so a
// swarm formed either way gets identical fleetStore shape (and therefore
// identical color/roster/timeline treatment everywhere downstream).
// Defined here (not in hooks/useFleetAwareEngine.js, which re-exports it for
// its existing importers) so this module has no dependency on that hook —
// hooks/useBackendTelemetryEngine.js#dispatchToBackend needs it too, and it
// sits "below" useFleetAwareEngine.js in the dependency graph (useFleetAwareEngine
// wraps useBackendTelemetryEngine's hook), so importing the other way around
// would be circular.
export function parseFleetNumericId(fleetEntityId) {
  const n = parseInt(String(fleetEntityId).split("-").pop(), 10);
  return Number.isFinite(n) ? n : null;
}

/**
 * @param {object} fleetStore
 * @param {string[]} memberClientIds  fleetStore "aircraft" entity ids (already
 *   resolved — this function does not create missing configured-aircraft
 *   records; callers ensure every member already has a real entity first).
 * @param {string|undefined} name  swarm name, or undefined to fall back to
 *   the same "SWARM-{id}" label everywhere else already falls back to
 *   (engine/swarmGroups.js) when left unnamed.
 */
export function createSwarmOnStore(fleetStore, memberClientIds, name) {
  const swarmEntityId = fleetStore.add("swarm", {
    name: name?.trim() || undefined,
    leaderId: null,
    backupLeaderId: null,
    formationType: "FREE",
    memberIds: [...memberClientIds],
  });
  const swarmId = parseFleetNumericId(swarmEntityId);
  fleetStore.updateMany(memberClientIds.map(id => ({ id, patch: { properties: { swarmId } } })));
  return { swarmId, swarmEntityId };
}
