import { describe, expect, it } from "vitest";
import { getFormationOffsets, makeAircraftName, makeTailNumber } from "./TelemetryData.js";

describe("aircraft display identifiers", () => {
  it("formats stable aircraft names and tail numbers", () => {
    expect(makeAircraftName(0)).toBe("UNIT-001");
    expect(makeAircraftName(41)).toBe("UNIT-042");
    expect(makeTailNumber(0)).toBe("UAV-01");
  });
});

describe("getFormationOffsets", () => {
  it("preserves the requested member count for every supported formation", () => {
    for (const mode of ["ECHELON_RIGHT", "COLUMN", "V", "CRESCENT", "WALL"]) {
      expect(getFormationOffsets(7, mode)).toHaveLength(7);
    }
  });

  it("keeps wall members abreast", () => {
    getFormationOffsets(5, "WALL").forEach(([latitudeOffset]) => {
      expect(latitudeOffset).toBe(0);
    });
  });

  it("keeps a column on one lateral axis", () => {
    const offsets = getFormationOffsets(5, "COLUMN");
    offsets.forEach(([, longitudeOffset]) => expect(longitudeOffset).toBe(0));
    for (let index = 1; index < offsets.length; index += 1) {
      expect(offsets[index][0]).toBeLessThan(offsets[index - 1][0]);
    }
  });

  it("keeps the V leader at the origin", () => {
    expect(getFormationOffsets(5, "V")[0]).toEqual([0, 0]);
  });

  it("creates a symmetric crescent", () => {
    const offsets = getFormationOffsets(5, "CRESCENT");
    expect(offsets[2]).toEqual([0, 0]);
    expect(offsets[0][0]).toBeCloseTo(offsets[4][0], 6);
    expect(offsets[0][1]).toBeCloseTo(-offsets[4][1], 6);
  });
});
