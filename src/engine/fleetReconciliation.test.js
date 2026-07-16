import { describe, it, expect } from "vitest";
import { mergeFleetAircraft } from "./fleetReconciliation.js";

function makeConfigured(id, properties = {}, position = [39, 32], updatedAt = 1) {
  return { id, type: "aircraft", position, properties, createdAt: 1, updatedAt };
}
function makeLive(sysid, overrides = {}) {
  return {
    id: sysid, systemId: sysid, componentIds: [1], swarmId: null,
    name: `AIRCRAFT-${sysid}`, tailNumber: `TAIL-${sysid}`,
    currentCoords: [10, 20], speed: 5, battery: 80, selected: false,
    trail: [], ...overrides,
  };
}

describe("mergeFleetAircraft", () => {
  it("does not duplicate an aircraft when telemetry connects for a configured record", () => {
    const configured = [makeConfigured("aircraft-1", { systemId: 7, name: "Falcon" })];
    const live = [makeLive(7)];
    const merged = mergeFleetAircraft(configured, live, new Map());
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe(7); // stays the live/systemId identity, not the fleetStore string id
    expect(merged[0].fleetStatus).toBe("CONNECTED");
    expect(merged[0].fleetEntityId).toBe("aircraft-1");
  });

  it("overlays configured name/callsign onto live telemetry without discarding telemetry fields", () => {
    const configured = [makeConfigured("aircraft-1", { systemId: 7, name: "Falcon", callsign: "UNIT-007" })];
    const live = [makeLive(7, { battery: 42, speed: 88 })];
    const merged = mergeFleetAircraft(configured, live, new Map());
    expect(merged[0].name).toBe("Falcon");
    expect(merged[0].tailNumber).toBe("UNIT-007");
    expect(merged[0].battery).toBe(42); // real telemetry preserved, not overwritten
    expect(merged[0].speed).toBe(88);
  });

  it("shows a configured-only aircraft as AWAITING_TELEMETRY with no fabricated telemetry fields", () => {
    const configured = [makeConfigured("aircraft-1", { systemId: 7, name: "Falcon" })];
    const merged = mergeFleetAircraft(configured, [], new Map());
    expect(merged).toHaveLength(1);
    expect(merged[0].fleetStatus).toBe("AWAITING_TELEMETRY");
    expect(merged[0].speed).toBeNull();
    expect(merged[0].battery).toBeNull();
    expect(merged[0].moving).toBe(false);
    expect(merged[0].currentCoords).toEqual([39, 32]); // the operator-entered initial position, not telemetry
  });

  it("shows a configured-only aircraft with no systemId as CONFIGURED, not AWAITING_TELEMETRY", () => {
    const configured = [makeConfigured("aircraft-1", { name: "Planning Only" })];
    const merged = mergeFleetAircraft(configured, [], new Map());
    expect(merged[0].fleetStatus).toBe("CONFIGURED");
    expect(merged[0].id).toBe("aircraft-1"); // no systemId assigned -> falls back to the fleetStore id
  });

  it("passes through telemetry-only aircraft as UNCONFIGURED, preserving today's default behavior", () => {
    const merged = mergeFleetAircraft([], [makeLive(9)], new Map());
    expect(merged).toHaveLength(1);
    expect(merged[0].fleetStatus).toBe("UNCONFIGURED");
    expect(merged[0].fleetConfig).toBeNull();
  });

  it("excludes a disabled configured aircraft's normal identity but still reports it as DISABLED, not silently vanished", () => {
    const configured = [makeConfigured("aircraft-1", { systemId: 7, name: "Falcon", enabled: false })];
    const merged = mergeFleetAircraft(configured, [makeLive(7)], new Map());
    // Disabled records are reported (never silently dropped) but do not
    // reconcile with live telemetry — the live aircraft for sysid 7 still
    // appears separately as UNCONFIGURED since the disabled record opted out.
    const disabled = merged.find(a => a.fleetStatus === "DISABLED");
    expect(disabled).toBeTruthy();
    expect(merged.some(a => a.fleetStatus === "UNCONFIGURED" && a.id === 7)).toBe(true);
  });

  it("keeps a configured-only aircraft's identity stable across repeated merges (no object churn) unless its record changes", () => {
    const cache = new Map();
    const configured = [makeConfigured("aircraft-1", { systemId: 7 }, [1, 2], 100)];
    const first = mergeFleetAircraft(configured, [], cache)[0];
    const second = mergeFleetAircraft(configured, [], cache)[0];
    expect(second).toBe(first); // same object reference — preserves useSelection's in-place .selected mutation
  });

  it("rebuilds the synthetic entry only when the configured record actually changes", () => {
    const cache = new Map();
    const v1 = mergeFleetAircraft([makeConfigured("aircraft-1", { systemId: 7 }, [1, 2], 100)], [], cache)[0];
    const v2 = mergeFleetAircraft([makeConfigured("aircraft-1", { systemId: 7, name: "Renamed" }, [1, 2], 200)], [], cache)[0];
    expect(v2).not.toBe(v1);
    expect(v2.name).toBe("Renamed");
  });

  it("does not duplicate when the same systemId is configured and later goes stale then reconnects (identity survives via merge, not recreation)", () => {
    const configured = [makeConfigured("aircraft-1", { systemId: 7, name: "Falcon" })];
    const connectedOnce = mergeFleetAircraft(configured, [makeLive(7)], new Map());
    expect(connectedOnce).toHaveLength(1);
    const droppedAgain = mergeFleetAircraft(configured, [], new Map());
    expect(droppedAgain).toHaveLength(1);
    expect(droppedAgain[0].fleetStatus).toBe("AWAITING_TELEMETRY");
    expect(droppedAgain[0].id).toBe(7); // same identity before/after telemetry loss
  });

  it("supports multiple independent configured and live aircraft simultaneously without cross-contamination", () => {
    const configured = [
      makeConfigured("aircraft-1", { systemId: 7, name: "Falcon" }),
      makeConfigured("aircraft-2", { name: "Planning Only" }),
    ];
    const live = [makeLive(7), makeLive(9)];
    const merged = mergeFleetAircraft(configured, live, new Map());
    expect(merged).toHaveLength(3);
    const ids = merged.map(a => a.id).sort((a, b) => String(a).localeCompare(String(b)));
    expect(ids).toEqual([7, 9, "aircraft-2"]);
  });
});
