import { describe, it, expect } from "vitest";
import { PRESET_REGIONS, REGION_KIND, regionById, regionsByKind, rectanglesIntersect } from "./regionBounds.js";

describe("PRESET_REGIONS catalogue", () => {
  it("has no duplicate ids", () => {
    const ids = PRESET_REGIONS.map(r => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("every region has valid, finite bounds with south <= north", () => {
    for (const region of PRESET_REGIONS) {
      const { west, south, east, north } = region.bounds;
      expect([west, south, east, north].every(Number.isFinite)).toBe(true);
      expect(south).toBeLessThanOrEqual(north);
      expect(south).toBeGreaterThanOrEqual(-90);
      expect(north).toBeLessThanOrEqual(90);
    }
  });

  it("includes Turkey and its immediate neighbors as countries", () => {
    const countryIds = regionsByKind(REGION_KIND.COUNTRY).map(r => r.id);
    for (const id of ["country-tr", "country-gr", "country-bg", "country-ge", "country-am", "country-az", "country-ir", "country-iq", "country-sy"]) {
      expect(countryIds).toContain(id);
    }
  });

  it("includes all 7 continents", () => {
    expect(regionsByKind(REGION_KIND.CONTINENT)).toHaveLength(7);
  });
});

describe("regionById", () => {
  it("finds a known region", () => {
    expect(regionById("country-tr")?.label).toBe("Turkey");
  });

  it("returns null for an unknown id", () => {
    expect(regionById("country-does-not-exist")).toBeNull();
  });
});

describe("rectanglesIntersect", () => {
  const box = (west, south, east, north) => ({ west, south, east, north });

  it("detects overlapping rectangles", () => {
    expect(rectanglesIntersect(box(0, 0, 10, 10), box(5, 5, 15, 15))).toBe(true);
  });

  it("detects non-overlapping rectangles", () => {
    expect(rectanglesIntersect(box(0, 0, 10, 10), box(20, 20, 30, 30))).toBe(false);
  });

  it("detects edge-touching rectangles as intersecting (inclusive bounds)", () => {
    expect(rectanglesIntersect(box(0, 0, 10, 10), box(10, 0, 20, 10))).toBe(true);
  });

  it("one rectangle fully containing another counts as intersecting", () => {
    expect(rectanglesIntersect(box(-10, -10, 10, 10), box(-1, -1, 1, 1))).toBe(true);
  });

  it("handles a region crossing the antimeridian (west > east) correctly", () => {
    // Russia-shaped box: 19.6E through 180 (wraps to -180..180 in practice,
    // but this specific catalogue entry stops at 180, so use a genuinely
    // wrapping box here to prove the antimeridian-splitting logic itself).
    const wrapping = box(170, -10, -170, 10); // spans 170E -> 180 -> -180 -> -170W
    expect(rectanglesIntersect(wrapping, box(175, -5, 179, 5))).toBe(true); // inside the east segment
    expect(rectanglesIntersect(wrapping, box(-179, -5, -175, 5))).toBe(true); // inside the west segment
    expect(rectanglesIntersect(wrapping, box(0, -5, 10, 5))).toBe(false); // nowhere near either segment
  });

  it("returns false when latitude bands don't overlap even if longitude does", () => {
    expect(rectanglesIntersect(box(0, 0, 10, 10), box(0, 20, 10, 30))).toBe(false);
  });
});
