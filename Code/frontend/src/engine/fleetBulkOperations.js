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
    .filter(systemId => Number.isInteger(systemId) && systemId >= 1 && systemId <= 255));
  const unassigned = aircraft.filter(entity => selectedIds.has(entity.id) && entity.properties?.systemId == null);
  const available = Array.from({ length: 255 }, (_, index) => index + 1)
    .filter(systemId => !usedSystemIds.has(systemId));
  const updates = unassigned.slice(0, available.length).map((entity, index) => ({
    id: entity.id,
    patch: { properties: { systemId: available[index] } },
  }));
  const result = fleetStore.updateMany(updates, { source });
  return { ...result, unavailableCount: unassigned.length - result.updatedCount };
}
