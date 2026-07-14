import { describe, it, expect } from "vitest";
import { summarizeMissions } from "./telemetryConstants.js";
import { ATATURK_COORDS, IDLE_TASK } from "../services/TelemetryData.js";

function makeAc(overrides = {}) {
  return {
    id: 1, name: "SÜRÜ-001", origin: "ATATÜRK", swarmId: null,
    currentCoords: [...ATATURK_COORDS], targetCoords: [...ATATURK_COORDS],
    waypoints: [], speed: 150, altitude: 2000, pitch: 0, roll: 0,
    battery: 80, fuel: 80, heading: 0, signalStrength: 90,
    selected: false, moving: false, rtb: false,
    geofenceAlert: false,
    trail: [[...ATATURK_COORDS]], currentTask: IDLE_TASK,
    ...overrides,
  };
}

describe("summarizeMissions", () => {
  it("tüm üyeler varmışsa progress=1 ve status=DONE olur", () => {
    const mission = {
      id: 1, target: [40, 29], aircraftIds: [1, 2],
      initialDist: new Map([[1, 1], [2, 1]]),
      totalWaypoints: 1, arrivedIds: new Set([1, 2]), status: "DONE", createdAt: Date.now(),
    };
    const list = [makeAc({ id: 1 }), makeAc({ id: 2 })];
    const [summary] = summarizeMissions([mission], list);
    expect(summary.progress).toBe(1);
    expect(summary.status).toBe("DONE");
    expect(summary.etaSeconds).toBe(0);
  });

  it("hiç kimse varmamışsa progress 0 ile 1 arasında bir değer olur", () => {
    const mission = {
      id: 1, target: [50, 50], aircraftIds: [1],
      initialDist: new Map([[1, 10]]),
      totalWaypoints: 1, arrivedIds: new Set(), status: "ACTIVE", createdAt: Date.now(),
    };
    const list = [makeAc({ id: 1, currentCoords: [45, 45], targetCoords: [50, 50] })];
    const [summary] = summarizeMissions([mission], list);
    expect(summary.progress).toBeGreaterThanOrEqual(0);
    expect(summary.progress).toBeLessThanOrEqual(1);
  });
});
