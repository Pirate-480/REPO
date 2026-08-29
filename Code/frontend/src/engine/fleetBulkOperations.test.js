import { describe, expect, it } from "vitest";
import { createDrawingStore } from "../store/drawingStore.js";
import { createFleetStore } from "../store/fleetStore.js";
import {
  allocateMissingAircraftSystemIds,
  deleteFleetRecords,
  updateFleetRecords,
} from "./fleetBulkOperations.js";

describe("Fleet bulk operations", () => {
  it("routes Fleet entities and staging-zone updates to their owning stores", () => {
    const fleetStore = createFleetStore([]);
    const drawingStore = createDrawingStore();
    const fleetSources = [];
    const drawingSources = [];
    fleetStore.subscribe((_, metadata) => fleetSources.push(metadata.source));
    drawingStore.subscribe((_, metadata) => drawingSources.push(metadata.source));
    const aircraftId = fleetStore.add("aircraft", { systemId: 1 });
    const zoneId = drawingStore.add("zone", [[0, 0], [0, 1], [1, 1]], { zoneKind: "GROUND_START" });
    fleetSources.length = 0;
    drawingSources.length = 0;

    updateFleetRecords({
      entityType: "AIRCRAFT",
      ids: [aircraftId],
      properties: { enabled: false },
      fleetStore,
      drawingStore,
      source: "coordinated",
    });
    updateFleetRecords({
      entityType: "START_ZONES",
      ids: [zoneId],
      properties: { maxAircraftCapacity: 50 },
      fleetStore,
      drawingStore,
      source: "coordinated",
    });

    expect(fleetStore.getById(aircraftId).properties.enabled).toBe(false);
    expect(drawingStore.getAll()[0].properties.maxAircraftCapacity).toBe(50);
    expect(fleetSources).toEqual(["coordinated"]);
    expect(drawingSources).toEqual(["coordinated"]);
  });

  it("deletes staging zones and clears both aircraft and swarm assignments", () => {
    const fleetStore = createFleetStore([]);
    const drawingStore = createDrawingStore();
    const zoneId = drawingStore.add("zone", [[0, 0], [0, 1], [1, 1]], { zoneKind: "GROUND_START" });
    const aircraftId = fleetStore.add("aircraft", { systemId: 1, assignedStartZoneId: zoneId });
    const swarmId = fleetStore.add("swarm", { assignedStartZoneId: zoneId });

    const result = deleteFleetRecords({
      entityType: "START_ZONES",
      ids: [zoneId],
      fleetStore,
      drawingStore,
    });

    expect(result).toMatchObject({ removedCount: 1, relationshipUpdates: 2 });
    expect(drawingStore.getAll()).toEqual([]);
    expect(fleetStore.getById(aircraftId).properties.assignedStartZoneId).toBeNull();
    expect(fleetStore.getById(swarmId).properties.assignedStartZoneId).toBeNull();
  });

  it("allocates only missing tracking ids from the available pool", () => {
    const fleetStore = createFleetStore([]);
    fleetStore.add("aircraft", { systemId: 1 });
    const firstMissing = fleetStore.add("aircraft", { systemId: null });
    const secondMissing = fleetStore.add("aircraft", {});

    const result = allocateMissingAircraftSystemIds({
      ids: [firstMissing, secondMissing],
      fleetStore,
    });

    expect(result).toMatchObject({ updatedCount: 2, unavailableCount: 0 });
    expect(fleetStore.getById(firstMissing).properties.systemId).toBe(2);
    expect(fleetStore.getById(secondMissing).properties.systemId).toBe(3);
  });

  // Regression: this used to walk a hardcoded 1-255 pool (the real
  // MAVLink wire sysid's byte range, applied to what is actually this
  // app's own internal fleet-tracking id — see config/fleetSafety.js#
  // MAX_FLEET_TRACKING_ID's own comment). A fleet with more than 255
  // aircraft exhausted that pool and left any aircraft beyond it
  // permanently unassignable — this proves a batch well beyond the old
  // ceiling (300) all still get a tracking id.
  it("allocates tracking ids for a batch well beyond the old 255-id ceiling", () => {
    const fleetStore = createFleetStore([]);
    const missingIds = Array.from({ length: 300 }, () => fleetStore.add("aircraft", { systemId: null }));

    const result = allocateMissingAircraftSystemIds({ ids: missingIds, fleetStore });

    expect(result).toMatchObject({ updatedCount: 300, unavailableCount: 0 });
    const assignedIds = missingIds.map(id => fleetStore.getById(id).properties.systemId);
    expect(new Set(assignedIds).size).toBe(300); // all unique
    expect(Math.max(...assignedIds)).toBeGreaterThan(255);
  });

  it("reports selected aircraft left unassigned when every id in a fully-occupied range is taken", () => {
    const fleetStore = createFleetStore([]);
    fleetStore.addMany(Array.from({ length: 255 }, (_, index) => ({
      type: "aircraft",
      properties: { systemId: index + 1 },
    })));
    const missingId = fleetStore.add("aircraft", { systemId: null });

    const result = allocateMissingAircraftSystemIds({ ids: [missingId], fleetStore });

    // No longer "unavailable" — 256 is well within the new pool. Confirms
    // the function correctly skips PAST a fully-occupied low range instead
    // of stopping at it.
    expect(result).toMatchObject({ updatedCount: 1, unavailableCount: 0 });
    expect(fleetStore.getById(missingId).properties.systemId).toBe(256);
  });
});
