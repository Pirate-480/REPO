import { MAX_FLEET_TRACKING_ID } from "../config/fleetSafety.js";

function currentFleetEntities(fleetStore) {
  return fleetStore.entitiesRef?.current ?? fleetStore.getAll();
}

export function updateFleetRecords({
  entityType, ids, properties, fleetStore, drawingStore, source,
}) {
  const updates = ids.map(id => ({ id, patch: { properties } }));
  return entityType === "START_ZONES"
    ? drawingStore.updateMany(updates, { source })
    : fleetStore.updateMany(updates, { source });
}

export function deleteFleetRecords({
  entityType, ids, fleetStore, drawingStore, source,
}) {
  if (entityType !== "START_ZONES") return fleetStore.removeMany(ids, { source });

  const deletedZoneIds = new Set(ids);
  const assignmentUpdates = currentFleetEntities(fleetStore)
    .filter(entity => deletedZoneIds.has(entity.properties?.assignedStartZoneId))
    .map(entity => ({ id: entity.id, patch: { properties: { assignedStartZoneId: null } } }));
  if (assignmentUpdates.length > 0) fleetStore.updateMany(assignmentUpdates, { source });
  const result = drawingStore.removeMany(ids, { source });
  return { ...result, relationshipUpdates: assignmentUpdates.length };
}

export function allocateMissingAircraftSystemIds({ ids, fleetStore, source }) {
  const selectedIds = new Set(ids);
  const aircraft = currentFleetEntities(fleetStore).filter(entity => entity.type === "aircraft");
  const usedSystemIds = new Set(aircraft
    .map(entity => Number(entity.properties?.systemId))
    .filter(systemId => Number.isInteger(systemId) && systemId >= 1 && systemId <= MAX_FLEET_TRACKING_ID));
  const unassigned = aircraft.filter(entity => selectedIds.has(entity.id) && entity.properties?.systemId == null);
  // Walks the id space lazily (not a MAX_FLEET_TRACKING_ID-length array up
  // front) — this pool is now large enough that materializing it eagerly
  // for every bulk-assign call would be wasteful, unlike when it was
  // genuinely bounded at 255.
  const updates = [];
  let candidateId = 1;
  for (const entity of unassigned) {
    while (usedSystemIds.has(candidateId)) candidateId += 1;
    if (candidateId > MAX_FLEET_TRACKING_ID) break;
    updates.push({ id: entity.id, patch: { properties: { systemId: candidateId } } });
    usedSystemIds.add(candidateId);
  }
  const result = fleetStore.updateMany(updates, { source });
  return { ...result, unavailableCount: unassigned.length - result.updatedCount };
}
