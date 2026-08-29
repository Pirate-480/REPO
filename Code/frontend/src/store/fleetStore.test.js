import { describe, expect, it, vi } from "vitest";
import { createFleetStore } from "./fleetStore.js";

describe("createFleetStore", () => {
  it("cleans dependent relationships when a GCS or swarm is deleted", () => {
    const store = createFleetStore([]);
    const gcsId = store.add("gcs", { name: "Primary" }, [39, 32]);
    const swarmId = store.add("swarm", { name: "Alpha" });
    const numericSwarmId = Number(swarmId.split("-").at(-1));
    const aircraftId = store.add("aircraft", {
      systemId: 7,
      assignedGcsId: gcsId,
      swarmId: numericSwarmId,
    }, [39.001, 32.001]);

    store.remove(gcsId);
    expect(store.getById(aircraftId).properties.assignedGcsId).toBeNull();
    store.remove(swarmId);
    expect(store.getById(aircraftId).properties.swarmId).toBeNull();
    expect(store.getHistory().some(event => event.action === "DELETED" && event.entityId === gcsId)).toBe(true);
  });

  it("exports and imports the versioned schema with audit history", () => {
    const source = createFleetStore([]);
    source.add("gcs", { callsign: "GCS-A" }, [39, 32]);
    source.add("aircraft", { systemId: 4, name: "UNIT-004" }, [39.01, 32.01]);
    const exported = source.toJSON();

    const destination = createFleetStore([]);
    const result = destination.loadJSON(exported);
    expect(result).toEqual({ importedCount: 2, version: 3 });
    expect(destination.getAll()).toHaveLength(2);
    expect(destination.getHistory().at(-1).action).toBe("IMPORTED");
  });

  it("rejects duplicate tracking ids before replacing current state", () => {
    const store = createFleetStore([]);
    store.add("aircraft", { systemId: 3 }, [39, 32]);
    const invalid = {
      version: 2,
      entities: [
        { id: "aircraft-1", type: "aircraft", position: [1, 1], properties: { systemId: 8 } },
        { id: "aircraft-2", type: "aircraft", position: [2, 2], properties: { systemId: 8 } },
      ],
    };
    expect(() => store.loadJSON(invalid)).toThrow(/tracking id 8 is duplicated/i);
    expect(store.getAll()).toHaveLength(1);
  });

  // Regression: this used to reject any systemId above 255 (the real
  // MAVLink wire sysid's byte range) — see config/fleetSafety.js#
  // MAX_FLEET_TRACKING_ID's own comment for why that's the wrong layer for
  // this constraint. A fleet larger than 255 aircraft must be able to load/
  // save/update tracking ids past that.
  it("accepts a tracking id well beyond the real MAVLink 1-255 wire sysid range", () => {
    const store = createFleetStore([]);
    expect(() => store.add("aircraft", { systemId: 100_000 }, [39, 32])).not.toThrow();
    expect(store.getAll()[0].properties.systemId).toBe(100_000);
  });

  it("rejects imported aircraft that reference a missing GCS", () => {
    const store = createFleetStore([]);
    expect(() => store.loadJSON({
      version: 2,
      entities: [{ id: "aircraft-1", type: "aircraft", position: [1, 1], properties: { assignedGcsId: "gcs-missing" } }],
    })).toThrow(/missing GCS/i);
  });

  it("updates a placement batch with one coherent result and audit entries", () => {
    const store = createFleetStore([]);
    const first = store.add("aircraft", { systemId: 1 });
    const second = store.add("aircraft", { systemId: 2 });

    const result = store.updateMany([
      { id: first, patch: { position: [39, 32], properties: { assignedStartZoneId: "zone-1" } } },
      { id: second, patch: { position: [39.001, 32.001], properties: { assignedStartZoneId: "zone-1" } } },
      { id: "aircraft-missing", patch: { position: [0, 0] } },
    ]);

    expect(result).toEqual({ updatedCount: 2, missingIds: ["aircraft-missing"] });
    expect(store.getById(first).position).toEqual([39, 32]);
    expect(store.getById(second).properties.assignedStartZoneId).toBe("zone-1");
    expect(store.getHistory().filter(event => event.batch)).toHaveLength(1);
    expect(store.getHistory().at(-1)).toMatchObject({
      action: "BULK_UPDATED",
      previousValue: { count: 2, ids: [first, second] },
    });
  });

  it("adds many aircraft atomically and notifies subscribers once", () => {
    const store = createFleetStore([]);
    const listener = vi.fn();
    store.subscribe(listener);

    const result = store.addMany([
      { type: "aircraft", properties: { systemId: 1 }, position: [39, 32] },
      { type: "aircraft", properties: { systemId: 2 }, position: [39.01, 32.01] },
    ]);

    expect(result.createdCount).toBe(2);
    expect(result.createdIds).toHaveLength(2);
    expect(store.getAll()).toHaveLength(2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getHistory().at(-1)).toMatchObject({ action: "BULK_CREATED", batch: true });
  });

  it("does not partially add or update a batch that violates MAVLink identity rules", () => {
    const store = createFleetStore([]);
    const first = store.add("aircraft", { systemId: 1 });
    const second = store.add("aircraft", { systemId: 2 });
    const before = store.getAll();

    expect(() => store.addMany([
      { type: "aircraft", properties: { systemId: 3 } },
      { type: "aircraft", properties: { systemId: 3 } },
    ])).toThrow(/duplicated/i);
    expect(() => store.updateMany([
      { id: first, patch: { properties: { systemId: 9 } } },
      { id: second, patch: { properties: { systemId: 9 } } },
    ])).toThrow(/duplicated/i);
    expect(store.getAll()).toEqual(before);
  });

  it("removes a mixed batch with one notification and cleans every dependent relationship", () => {
    const store = createFleetStore([]);
    const gcsId = store.add("gcs", { name: "Primary" });
    const swarmId = store.add("swarm", { memberIds: [7, 8], leaderId: 7, backupLeaderId: 8 });
    const numericSwarmId = Number(swarmId.split("-").at(-1));
    const firstAircraft = store.add("aircraft", {
      systemId: 7,
      assignedGcsId: gcsId,
      swarmId: numericSwarmId,
    });
    const secondAircraft = store.add("aircraft", {
      systemId: 8,
      assignedGcsId: gcsId,
      swarmId: numericSwarmId,
    });
    const listener = vi.fn();
    store.subscribe(listener);

    const result = store.removeMany([gcsId, firstAircraft, "aircraft-missing", firstAircraft]);

    expect(result).toEqual({
      removedCount: 2,
      removedIds: [gcsId, firstAircraft],
      missingIds: ["aircraft-missing"],
      relationshipUpdates: 2,
    });
    expect(store.getById(secondAircraft).properties.assignedGcsId).toBeNull();
    expect(store.getById(swarmId).properties).toMatchObject({
      memberIds: [8],
      leaderId: null,
      backupLeaderId: 8,
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("clears every swarm safely while retaining and unassigning aircraft", () => {
    const store = createFleetStore([]);
    const swarmId = store.add("swarm", { name: "Alpha" });
    const numericSwarmId = Number(swarmId.split("-").at(-1));
    const aircraftId = store.add("aircraft", { systemId: 7, swarmId: numericSwarmId });

    const result = store.clear("swarm");

    expect(result.removedCount).toBe(1);
    expect(store.getByType("swarm")).toEqual([]);
    expect(store.getById(aircraftId).properties.swarmId).toBeNull();
  });

  it("treats empty and entirely missing delete batches as no-ops", () => {
    const store = createFleetStore([]);
    const listener = vi.fn();
    store.subscribe(listener);

    expect(store.removeMany([])).toEqual({
      removedCount: 0,
      removedIds: [],
      missingIds: [],
      relationshipUpdates: 0,
    });
    expect(store.removeMany(["aircraft-missing"]).removedCount).toBe(0);
    expect(listener).not.toHaveBeenCalled();
  });

  it("persists safety settings through a versioned export and import", () => {
    const source = createFleetStore([]);
    source.updateSafetyRules({ minAircraftSeparationMeters: 80, requireFullGcsCoverage: false });

    const destination = createFleetStore([]);
    destination.loadJSON(source.toJSON());

    expect(destination.getSafetyRules()).toMatchObject({
      minAircraftSeparationMeters: 80,
      requireFullGcsCoverage: false,
    });
  });
});
