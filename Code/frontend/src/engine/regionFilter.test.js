import { describe, it, expect } from "vitest";
import {
  isRegionFilterEnabled,
  polygonBounds,
  rectangleAllowedByFilter,
  pointAllowedByFilter,
  rectangleLongSpanDegrees,
  regionFilterResolutionSpanDegrees,
} from "./regionFilter.js";

const turkeyRect = { west: 30, south: 39, east: 31, north: 40 }; // well inside country-tr
const franceRect = { west: 2, south: 47, east: 3, north: 48 }; // well inside country-fr
const openOceanRect = { west: -40, south: 0, east: -39, north: 1 }; // not near any preset region

describe("isRegionFilterEnabled", () => {
  it("is false for undefined/null/disabled config", () => {
    expect(isRegionFilterEnabled(undefined)).toBe(false);
    expect(isRegionFilterEnabled(null)).toBe(false);
    expect(isRegionFilterEnabled({ enabled: false })).toBe(false);
  });

  it("is true when explicitly enabled", () => {
    expect(isRegionFilterEnabled({ enabled: true })).toBe(true);
  });
});

describe("rectangleAllowedByFilter", () => {
  it("allows everything when the filter is disabled (opt-in, no behavior change by default)", () => {
    expect(rectangleAllowedByFilter(openOceanRect, { enabled: false })).toBe(true);
    expect(rectangleAllowedByFilter(openOceanRect, undefined)).toBe(true);
  });

  it("allows nothing when enabled with no regions selected (hard-filter default)", () => {
    expect(rectangleAllowedByFilter(turkeyRect, { enabled: true, presetIds: [] })).toBe(false);
  });

  it("allows a rectangle inside a selected preset region", () => {
    expect(rectangleAllowedByFilter(turkeyRect, { enabled: true, presetIds: ["country-tr"] })).toBe(true);
  });

  it("rejects a rectangle outside every selected preset region", () => {
    expect(rectangleAllowedByFilter(franceRect, { enabled: true, presetIds: ["country-tr"] })).toBe(false);
  });

  it("allows a rectangle covered by any one of several selected regions", () => {
    const filter = { enabled: true, presetIds: ["country-tr", "country-fr"] };
    expect(rectangleAllowedByFilter(turkeyRect, filter)).toBe(true);
    expect(rectangleAllowedByFilter(franceRect, filter)).toBe(true);
    expect(rectangleAllowedByFilter(openOceanRect, filter)).toBe(false);
  });

  it("ignores unknown preset ids rather than throwing", () => {
    expect(rectangleAllowedByFilter(turkeyRect, { enabled: true, presetIds: ["nonexistent-region"] })).toBe(false);
  });

  it("allows a rectangle covered by a custom drawn area, keyed by id", () => {
    const customAreasById = new Map([
      ["zone-1", { coordinates: [[39.5, 30.2], [39.5, 30.8], [39.9, 30.8], [39.9, 30.2]] }],
    ]);
    const filter = { enabled: true, presetIds: [], customAreaIds: ["zone-1"] };
    expect(rectangleAllowedByFilter(turkeyRect, filter, { customAreasById })).toBe(true);
    expect(rectangleAllowedByFilter(franceRect, filter, { customAreasById })).toBe(false);
  });

  it("does not throw when customAreaIds reference a since-deleted zone", () => {
    const filter = { enabled: true, presetIds: [], customAreaIds: ["zone-deleted"] };
    expect(rectangleAllowedByFilter(turkeyRect, filter, { customAreasById: new Map() })).toBe(false);
  });
});

describe("pointAllowedByFilter", () => {
  it("allows a point inside a selected region", () => {
    expect(pointAllowedByFilter([39.9, 32.8], { enabled: true, presetIds: ["country-tr"] })).toBe(true);
  });

  it("rejects a point outside every selected region", () => {
    expect(pointAllowedByFilter([48.8, 2.3], { enabled: true, presetIds: ["country-tr"] })).toBe(false);
  });

  it("rejects a non-finite point rather than throwing", () => {
    expect(pointAllowedByFilter([NaN, 32.8], { enabled: true, presetIds: ["country-tr"] })).toBe(false);
  });
});

describe("region filter tile-resolution helpers", () => {
  it("returns null when the filter is disabled", () => {
    expect(regionFilterResolutionSpanDegrees({ enabled: false, presetIds: ["country-tr"] })).toBeNull();
  });

  it("uses the selected region's short side as its meaningful tile span", () => {
    expect(regionFilterResolutionSpanDegrees({ enabled: true, presetIds: ["country-tr"], customAreaIds: [] }))
      .toBeCloseTo(6.3, 5);
  });

  it("returns the largest selected short-side span across preset and custom areas", () => {
    const customAreasById = new Map([
      ["zone-1", { coordinates: [[0, 0], [0, 2], [10, 2], [10, 0]] }],
    ]);
    expect(regionFilterResolutionSpanDegrees(
      { enabled: true, presetIds: ["country-cy"], customAreaIds: ["zone-1"] },
      { customAreasById },
    )).toBeCloseTo(2, 5);
  });

  it("measures antimeridian-crossing rectangles by their wrapped longitude span", () => {
    expect(rectangleLongSpanDegrees({ west: 170, south: -5, east: -170, north: 5 })).toBe(20);
  });
});

describe("polygonBounds", () => {
  it("computes the min/max envelope of a coordinate list", () => {
    expect(polygonBounds([[0, 0], [5, 10], [-2, 3]])).toEqual({ west: 0, south: -2, east: 10, north: 5 });
  });

  it("returns null for empty/invalid input", () => {
    expect(polygonBounds([])).toBeNull();
    expect(polygonBounds(null)).toBeNull();
    expect(polygonBounds([[NaN, NaN]])).toBeNull();
  });

  it("skips individual non-finite points without corrupting the bounds", () => {
    expect(polygonBounds([[0, 0], [NaN, NaN], [5, 5]])).toEqual({ west: 0, south: 0, east: 5, north: 5 });
  });
});
