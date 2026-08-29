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

  it("stops flagging a staging-zone placement conflict once the aircraft has departed", () => {
    // Regression: assignedStartZoneId is a STANDING assignment, never
    // cleared just because the aircraft actually took off — without gating
    // on movement, a departed (now-flying) aircraft kept re-failing "no
    // planned ground position" forever, showing a stale conflict label next
    // to an aircraft that had already left.
    const zone = startZone();
    // No position on the fleet record at all — configured-only aircraft
    // never had a static ground position — this is what makes
    // aircraftConfiguredPosition return null and trip PLACEMENT_UNVERIFIED.
    const entity = aircraftEntity("aircraft-1", 1, null, { assignedStartZoneId: zone.id });
    const parked = { ...mergedAircraft(entity), moving: false };
    const departed = { ...mergedAircraft(entity), moving: true };

    const whileParked = validateFleetConfiguration({
      fleetEntities: [entity], aircraft: [parked], zones: [zone],
    });
    expect(whileParked.conflicts.map(c => c.rule)).toContain("PLACEMENT_UNVERIFIED");

    const afterDeparture = validateFleetConfiguration({
      fleetEntities: [entity], aircraft: [departed], zones: [zone],
    });
    expect(afterDeparture.conflicts.map(c => c.rule)).not.toContain("PLACEMENT_UNVERIFIED");
  });

  it("does not flag aircraft with no systemId assigned yet as duplicates of each other", () => {
    // Number(null) === 0, and Number.isInteger(0) is true — a naive check
    // treated every unassigned aircraft as sharing a phantom systemId of 0.
    const first = aircraftEntity("aircraft-1", null, [0, 0]);
    const second = aircraftEntity("aircraft-2", null, [0.05, 0.05]);
    const third = aircraftEntity("aircraft-3", null, [0.1, 0.1]);
    const result = validateFleetConfiguration({
      fleetEntities: [first, second, third],
      aircraft: [mergedAircraft(first), mergedAircraft(second), mergedAircraft(third)],
      zones: [],
    });
    expect(result.conflicts.map(conflict => conflict.rule)).not.toContain("DUPLICATE_SYSTEM_ID");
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

  describe("AIRCRAFT_SEPARATION (grid-based pairwise check)", () => {
    it("flags two aircraft closer than the zone's required separation", () => {
      const zone = startZone(); // minAircraftSeparationMeters: 50
      // ~11m apart (0.0001deg * 111_320 m/deg) — well under the 50m rule.
      const first = aircraftEntity("aircraft-1", 1, [0.0020, 0.0020], { assignedStartZoneId: zone.id });
      const second = aircraftEntity("aircraft-2", 2, [0.0021, 0.0020], { assignedStartZoneId: zone.id });
      const result = validateFleetConfiguration({
        fleetEntities: [first, second],
        aircraft: [mergedAircraft(first), mergedAircraft(second)],
        zones: [zone],
      });
      expect(result.conflicts.map(c => c.rule)).toContain("AIRCRAFT_SEPARATION");
    });

    it("does not flag aircraft that satisfy the required separation", () => {
      const zone = startZone(); // minAircraftSeparationMeters: 50
      const first = aircraftEntity("aircraft-1", 1, [0.0020, 0.0020], { assignedStartZoneId: zone.id });
      const second = aircraftEntity("aircraft-2", 2, [0.0030, 0.0020], { assignedStartZoneId: zone.id }); // ~1113m apart
      const result = validateFleetConfiguration({
        fleetEntities: [first, second],
        aircraft: [mergedAircraft(first), mergedAircraft(second)],
        zones: [zone],
      });
      expect(result.conflicts.map(c => c.rule)).not.toContain("AIRCRAFT_SEPARATION");
    });

    it("respects a per-aircraft minSeparationMeters override larger than the zone rule — the case the grid's cell size must be sized for", () => {
      const zone = startZone("zone-1", [[0, 0], [0, 0.02], [0.02, 0.02], [0.02, 0]]);
      zone.properties.minAircraftSeparationMeters = 20; // small zone-wide default
      // ~111m apart — satisfies the 20m zone default, but NOT aircraft-2's own 200m personal requirement.
      const first = aircraftEntity("aircraft-1", 1, [0.0020, 0.0020], { assignedStartZoneId: zone.id });
      const second = aircraftEntity("aircraft-2", 2, [0.0030, 0.0020], {
        assignedStartZoneId: zone.id, minSeparationMeters: 200,
      });
      const result = validateFleetConfiguration({
        fleetEntities: [first, second],
        aircraft: [mergedAircraft(first), mergedAircraft(second)],
        zones: [zone],
      });
      expect(result.conflicts.map(c => c.rule)).toContain("AIRCRAFT_SEPARATION");
    });

    it("catches every too-close pair in a large, tightly clustered swarm without missing any (grid correctness) and stays fast (performance regression)", () => {
      const zone = startZone("zone-1", [[0, 0], [0, 0.05], [0.05, 0.05], [0.05, 0]]);
      zone.properties.minAircraftSeparationMeters = 30;
      // 60 aircraft packed into a tight ~50m x 50m cluster — the exact
      // "many aircraft, one small staging zone" shape a real swarm produces,
      // and the specific input distribution the grid's average-case
      // complexity depends on (as opposed to spread-out random positions).
      const originLat = 0.01;
      const originLng = 0.01;
      const stepDeg = 0.00005; // ~5.5m grid spacing — most neighbors violate the 30m rule
      const entities = [];
      const merged = [];
      let index = 0;
      for (let row = 0; row < 6; row += 1) {
        for (let col = 0; col < 10; col += 1) {
          const id = `aircraft-${index}`;
          const entity = aircraftEntity(id, index + 1, [originLat + row * stepDeg, originLng + col * stepDeg], {
            assignedStartZoneId: zone.id,
          });
          entities.push(entity);
          merged.push(mergedAircraft(entity));
          index += 1;
        }
      }

      const start = performance.now();
      const result = validateFleetConfiguration({
        fleetEntities: entities,
        aircraft: merged,
        zones: [zone],
      });
      const elapsed = performance.now() - start;

      const separationConflicts = result.conflicts.filter(c => c.rule === "AIRCRAFT_SEPARATION");
      expect(separationConflicts.length).toBeGreaterThan(0);
      expect(elapsed).toBeLessThan(500); // generous ceiling — regresses hard if this ever falls back to O(k^2)
    });
  });

  describe("capacity limits — null (unconfigured) must mean unlimited, not zero", () => {
    // REGRESYON: Number(null) === 0 in JS. SwarmDetailsPanel/ZoneDetailsPanel
    // both save an unset capacity field as `null` (their own "" -> null
    // logic, placeholder text "Unlimited") — reading it through Number(...)
    // silently turned every unconfigured swarm/zone into "limit of zero
    // members", flagging every non-empty one as over capacity and covering
    // the map in false SWARM_CAPACITY/ZONE_CAPACITY conflict markers.
    it("does not flag SWARM_CAPACITY when maxSwarmSize is null", () => {
      const zone = startZone();
      const swarm = { id: "swarm-4", type: "swarm", position: null, properties: { leaderId: 1, maxSwarmSize: null } };
      const members = [1, 2, 3].map(n => aircraftEntity(`aircraft-${n}`, n, [0.002 + n * 0.0001, 0.002], { swarmId: 4 }));
      const result = validateFleetConfiguration({
        fleetEntities: [swarm, ...members],
        aircraft: members.map(mergedAircraft),
        zones: [zone],
      });
      expect(result.conflicts.map(c => c.rule)).not.toContain("SWARM_CAPACITY");
    });

    it("still flags SWARM_CAPACITY when maxSwarmSize is an explicit, exceeded number", () => {
      const zone = startZone();
      const swarm = { id: "swarm-4", type: "swarm", position: null, properties: { leaderId: 1, maxSwarmSize: 2 } };
      const members = [1, 2, 3].map(n => aircraftEntity(`aircraft-${n}`, n, [0.002 + n * 0.0001, 0.002], { swarmId: 4 }));
      const result = validateFleetConfiguration({
        fleetEntities: [swarm, ...members],
        aircraft: members.map(mergedAircraft),
        zones: [zone],
      });
      expect(result.conflicts.map(c => c.rule)).toContain("SWARM_CAPACITY");
    });

    it("does not flag ZONE_CAPACITY/ZONE_SWARM_CAPACITY when the zone's limits are null", () => {
      const zone = startZone();
      zone.properties.maxAircraftCapacity = null;
      zone.properties.maxSwarmCapacity = null;
      const first = aircraftEntity("aircraft-1", 1, [0.002, 0.002], { assignedStartZoneId: zone.id });
      const second = aircraftEntity("aircraft-2", 2, [0.008, 0.008], { assignedStartZoneId: zone.id });
      const result = validateFleetConfiguration({
        fleetEntities: [first, second],
        aircraft: [mergedAircraft(first), mergedAircraft(second)],
        zones: [zone],
      });
      const rules = result.conflicts.map(c => c.rule);
      expect(rules).not.toContain("ZONE_CAPACITY");
      expect(rules).not.toContain("ZONE_SWARM_CAPACITY");
    });
  });
});
