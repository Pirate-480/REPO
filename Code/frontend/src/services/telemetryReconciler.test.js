import { common } from "mavlink-mappings";
import { describe, expect, it, vi } from "vitest";
import {
  applyOperationalDetection,
  mergeMavlinkMessages,
  STALE_TIMEOUT_MS,
  TRAIL_MAX,
} from "./telemetryReconciler.js";
import { decodedFrame, globalPositionMessage } from "../test/mavlinkFixtures.js";

function positionFrame(overrides = {}, frameOptions = {}) {
  return decodedFrame(globalPositionMessage(overrides), frameOptions);
}

describe("mergeMavlinkMessages", () => {
  it("creates an aircraft only after valid position telemetry", () => {
    const state = new Map();
    const lastSeen = new Map();
    mergeMavlinkMessages(state, [positionFrame()], lastSeen, 1000);
    const aircraft = state.get(1);
    expect(aircraft.currentCoords).toEqual([40.9769, 28.8146]);
    expect(aircraft.altitudeMslFt).toBeCloseTo(8202.1, 1);
    expect(aircraft.heading).toBe(90);
    expect(aircraft.speed).toBe(18);
    expect(aircraft.telemetryProtocol).toBe("MAVLink");
  });

  it("preserves stable object identity while applying independent attitude and battery messages", () => {
    const state = new Map();
    const lastSeen = new Map();
    mergeMavlinkMessages(state, [positionFrame()], lastSeen, 1000);
    const original = state.get(1);

    const attitude = new common.Attitude();
    Object.assign(attitude, { roll: 0.1, pitch: -0.2, yaw: Math.PI / 2 });
    const battery = new common.BatteryStatus();
    Object.assign(battery, { batteryRemaining: 73, timeRemaining: 900, currentBattery: 230 });
    mergeMavlinkMessages(state, [decodedFrame(attitude), decodedFrame(battery)], lastSeen, 1100);

    expect(state.get(1)).toBe(original);
    expect(original.roll).toBeCloseTo(5.73, 1);
    expect(original.battery).toBe(73);
    expect(original.batteryTimeRemainingSeconds).toBe(900);
  });

  it("uses explicit altitude source priority instead of frame arrival order", () => {
    const state = new Map();
    const lastSeen = new Map();
    const altitude = new common.Altitude();
    Object.assign(altitude, { timeUsec: 123n, altitudeAmsl: 1500, altitudeRelative: 100 });
    const vfr = new common.VfrHud();
    Object.assign(vfr, { alt: 900, groundspeed: 20, airspeed: 21, heading: 90, climb: 0 });
    mergeMavlinkMessages(state, [
      positionFrame({ alt: 1200000 }),
      decodedFrame(altitude),
      decodedFrame(vfr),
    ], lastSeen, 1000);
    const aircraft = state.get(1);
    expect(aircraft.altitudeMslFt).toBeCloseTo(4921.26, 1);
    expect(aircraft.altitudeState.msl).toMatchObject({
      datum: "EGM96_MSL",
      source: "MAVLink ALTITUDE.altitudeAmsl",
      sourceTimestamp: { field: "timeUsec", value: "123" },
    });
  });

  it("suppresses small landed altitude jitter without hiding material changes", () => {
    const state = new Map();
    const lastSeen = new Map();
    mergeMavlinkMessages(state, [positionFrame({ alt: 100000 })], lastSeen, 1000);
    const initial = state.get(1).altitudeMslFt;
    const landed = new common.ExtendedSysState();
    landed.landedState = 1;
    mergeMavlinkMessages(state, [
      decodedFrame(landed),
      positionFrame({ alt: 101000, vx: 0, vy: 0 }),
    ], lastSeen, 1100);
    expect(state.get(1).altitudeMslFt).toBe(initial);

    mergeMavlinkMessages(state, [positionFrame({ alt: 110000, vx: 0, vy: 0 })], lastSeen, 1200);
    expect(state.get(1).altitudeMslFt).not.toBe(initial);
  });

  it("samples stable trails and caps their size", () => {
    const state = new Map();
    const lastSeen = new Map();
    for (let index = 0; index < TRAIL_MAX + 5; index += 1) {
      mergeMavlinkMessages(
        state,
        [positionFrame({ lat: 400000000 + index * 1000 })],
        lastSeen,
        1000 + index * 100,
      );
    }
    const trail = state.get(1).trail;
    expect(trail).toHaveLength(TRAIL_MAX);
    expect(trail.at(-1)[0]).toBeCloseTo((400000000 + (TRAIL_MAX + 4) * 1000) / 1e7, 7);
  });

  it("does not add jitter points below the distance threshold", () => {
    const state = new Map();
    const lastSeen = new Map();
    mergeMavlinkMessages(state, [positionFrame()], lastSeen, 1000);
    mergeMavlinkMessages(state, [positionFrame({ lat: 409769001 })], lastSeen, 1100);
    expect(state.get(1).trail).toHaveLength(1);
  });

  it("removes aircraft only after the stale timeout", () => {
    const state = new Map();
    const lastSeen = new Map();
    mergeMavlinkMessages(state, [positionFrame()], lastSeen, 1000);
    mergeMavlinkMessages(state, [], lastSeen, 1000 + STALE_TIMEOUT_MS - 1);
    expect(state.has(1)).toBe(true);
    mergeMavlinkMessages(state, [], lastSeen, 1000 + STALE_TIMEOUT_MS + 1);
    expect(state.has(1)).toBe(false);
  });

  it("rejects non-array batches without mutating state", () => {
    const state = new Map();
    expect(() => mergeMavlinkMessages(state, null, new Map())).toThrow(TypeError);
    expect(state.size).toBe(0);
  });
});

describe("applyOperationalDetection", () => {
  it("flags horizontal and vertical proximity", () => {
    const onAlert = vi.fn();
    const list = [
      { id: 1, name: "UNIT-001", currentCoords: [40, 29], altitudeMslFt: 1000 },
      { id: 2, name: "UNIT-002", currentCoords: [40.0001, 29], altitudeMslFt: 1050 },
    ];
    expect(applyOperationalDetection(list, onAlert)).toBe(list);
    expect(list.every(aircraft => aircraft.collisionAlert)).toBe(true);
    expect(onAlert).toHaveBeenCalledOnce();
  });

  it("ignores a horizontally close pair with safe vertical separation", () => {
    const list = [
      { id: 1, currentCoords: [40, 29], altitudeMslFt: 1000 },
      { id: 2, currentCoords: [40.0001, 29], altitudeMslFt: 1300 },
    ];
    applyOperationalDetection(list);
    expect(list.every(aircraft => !aircraft.collisionAlert)).toBe(true);
  });
});
