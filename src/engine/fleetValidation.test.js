import { describe, expect, it } from "vitest";
import { validateFleetConfiguration } from "./fleetValidation.js";
import { ZONE_KIND } from "../config/zoneKinds.js";

function startZone(id = "zone-1", coordinates = [[0, 0], [0, 0.01], [0.01, 0.01], [0.01, 0]]) {
  return {
    id,
    type: "zone",
    coordinates,
    properties: {
      name: id,
      zoneKind: ZONE_KIND.GROUND_START,
      minAircraftSeparationMeters: 50,
      boundarySafetyMarginMeters: 0,
      maxAircraftCapacity: 4,
      maxSwarmCapacity: 2,
    },
  };
}

function aircraftEntity(id, systemId, position, properties = {}) {
  return { id, type: "aircraft", position, properties: { systemId, ...properties }, createdAt: 1, updatedAt: 1 };
}

function mergedAircraft(entity) {
  return {
    id: entity.properties.systemId ?? entity.id,
    fleetEntityId: entity.id,
    name: entity.id,
    currentCoords: entity.position,
    assignedGcsId: entity.properties.assignedGcsId ?? null,
    assignedStartZoneId: entity.properties.assignedStartZoneId ?? null,
    swarmId: entity.properties.swarmId ?? null,
    minSeparationMeters: entity.properties.minSeparationMeters ?? null,
  };
}

describe("validateFleetConfiguration", () => {
  it("accepts separated aircraft inside a valid start zone", () => {
    const zone = startZone();
    const gcs = { id: "gcs-1", type: "gcs", position: [0.005, 0.005], properties: { commRangeMeters: 2000 } };
    const first = aircraftEntity("aircraft-1", 1, [0.002, 0.002], { assignedGcsId: gcs.id, assignedStartZoneId: zone.id });
    const second = aircraftEntity("aircraft-2", 2, [0.008, 0.008], { assignedGcsId: gcs.id, assignedStartZoneId: zone.id });
    const result = validateFleetConfiguration({
      fleetEntities: [gcs, first, second],
      aircraft: [mergedAircraft(first), mergedAircraft(second)],
      zones: [zone],
    });
    expect(result.conflicts).toEqual([]);
  });

  it("reports duplicate system ids, outside placement, and configured GCS range", () => {
    const zone = startZone();
    const gcs = { id: "gcs-1", type: "gcs", position: [0, 0], properties: { commRangeMeters: 100 } };
    const first = aircraftEntity("aircraft-1", 7, [0.002, 0.002], { assignedGcsId: gcs.id, assignedStartZoneId: zone.id });
    const second = aircraftEntity("aircraft-2", 7, [0.02, 0.02], { assignedGcsId: gcs.id, assignedStartZoneId: zone.id });
    const result = validateFleetConfiguration({
      fleetEntities: [gcs, first, second],
      aircraft: [mergedAircraft(first), mergedAircraft(second)],
      zones: [zone],
    });
    const rules = result.conflicts.map(conflict => conflict.rule);
    expect(rules).toContain("DUPLICATE_SYSTEM_ID");
    expect(rules).toContain("OUTSIDE_START_ZONE");
    expect(rules).toContain("GCS_RANGE");
    expect(result.counts.critical).toBeGreaterThanOrEqual(3);
  });

  it("reports zone capacity and restricted-zone overlap", () => {
    const zone = startZone();
    zone.properties.maxAircraftCapacity = 1;
    const restricted = {
      id: "zone-2",
      type: "zone",
      coordinates: [[0.005, 0.005], [0.005, 0.02], [0.02, 0.02], [0.02, 0.005]],
      properties: { name: "Restricted" },
    };
    const first = aircraftEntity("aircraft-1", 1, [0.002, 0.002], { assignedStartZoneId: zone.id });
    const second = aircraftEntity("aircraft-2", 2, [0.008, 0.008], { assignedStartZoneId: zone.id });
    const result = validateFleetConfiguration({
      fleetEntities: [first, second],
      aircraft: [mergedAircraft(first), mergedAircraft(second)],
      zones: [zone, restricted],
    });
    const rules = result.conflicts.map(conflict => conflict.rule);
    expect(rules).toContain("ZONE_CAPACITY");
    expect(rules).toContain("START_ZONE_RESTRICTED");
  });

  it("reports invalid swarm leaders and assignment mismatches", () => {
    const firstZone = startZone("zone-1");
    const secondZone = startZone("zone-2", [[0.02, 0.02], [0.02, 0.03], [0.03, 0.03], [0.03, 0.02]]);
    const swarm = { id: "swarm-9", type: "swarm", position: null, properties: { leaderId: 99, assignedStartZoneId: secondZone.id } };
    const member = aircraftEntity("aircraft-1", 1, [0.002, 0.002], { swarmId: 9, assignedStartZoneId: firstZone.id });
    const result = validateFleetConfiguration({
      fleetEntities: [swarm, member],
      aircraft: [mergedAircraft(member)],
      zones: [firstZone, secondZone],
    });
    const rules = result.conflicts.map(conflict => conflict.rule);
    expect(rules).toContain("SWARM_LEADER_INVALID");
    expect(rules).toContain("SWARM_START_ZONE_MISMATCH");
  });

  it("applies swarm-level GCS and start-zone assignments to each member", () => {
    const zone = startZone();
    zone.properties.maxAircraftCapacity = 0;
    const gcs = { id: "gcs-1", type: "gcs", position: [0, 0], properties: { commRangeMeters: 100 } };
    const swarm = {
      id: "swarm-4",
      type: "swarm",
      position: null,
      properties: { leaderId: 1, assignedGcsId: gcs.id, assignedStartZoneId: zone.id },
    };
    const member = aircraftEntity("aircraft-1", 1, [0.008, 0.008], { swarmId: 4 });

    const result = validateFleetConfiguration({
      fleetEntities: [gcs, swarm, member],
      aircraft: [mergedAircraft(member)],
      zones: [zone],
    });
    const rules = result.conflicts.map(conflict => conflict.rule);

    expect(rules).toContain("ZONE_CAPACITY");
    expect(rules).toContain("GCS_RANGE");
  });

  it("enforces system-level GCS and start-zone clearance rules", () => {
    const firstZone = startZone("zone-1");
    const secondZone = startZone("zone-2", [[0, 0.0102], [0, 0.0202], [0.01, 0.0202], [0.01, 0.0102]]);
    const firstGcs = { id: "gcs-1", type: "gcs", position: [0, 0], properties: {} };
    const secondGcs = { id: "gcs-2", type: "gcs", position: [0, 0.0001], properties: {} };

    const result = validateFleetConfiguration({
      fleetEntities: [firstGcs, secondGcs],
      zones: [firstZone, secondZone],
      safetyRules: { minGcsSeparationMeters: 100, minStartZoneSeparationMeters: 100 },
    });

    expect(result.conflicts.map(conflict => conflict.rule)).toEqual(expect.arrayContaining([
      "GCS_SEPARATION",
      "START_ZONE_SEPARATION",
    ]));
  });
});
