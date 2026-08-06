import { describe, expect, it } from "vitest";
import { pointInPolygon } from "./geometry.js";
import { computeZoneGrid } from "./zoneGrid.js";

// ~1.1km x 1.1km square at this latitude (0.01 degrees), same fixture
// startZonePlacement.test.js uses.
const square = [[39, 32], [39, 32.01], [39.01, 32.01], [39.01, 32]];

describe("computeZoneGrid", () => {
  it("tessellates the zone into cells whose centers all fall inside the boundary", () => {
    const grid = computeZoneGrid(square, 100, 20);
    expect(grid).not.toBeNull();
    expect(grid.cells.length).toBeGreaterThan(0);
    grid.cells.forEach(cell => expect(pointInPolygon(cell.center, square)).toBe(true));
  });

  it("every cell has exactly 4 corners, cellSideM apart", () => {
    const grid = computeZoneGrid(square, 100, 0);
    const [cell] = grid.cells;
    expect(cell.corners).toHaveLength(4);
    // Adjacent corners of an axis-aligned square cell are exactly cellSideM
    // apart along one axis and ~0 along the other — check corner 0->1.
    const dLat = Math.abs(cell.corners[0][0] - cell.corners[1][0]);
    const dLng = Math.abs(cell.corners[0][1] - cell.corners[1][1]);
    // One of the two deltas should correspond to ~100m, the other ~0.
    const metersPerDegLat = 111_319.49079327357;
    expect(Math.max(dLat * metersPerDegLat, dLng * metersPerDegLat * Math.cos(39 * Math.PI / 180)))
      .toBeCloseTo(100, 0);
  });

  it("intersection points are deduped — no two nearly-identical points from adjacent cells", () => {
    const grid = computeZoneGrid(square, 150, 0);
    const seen = new Set();
    for (const [lat, lng] of grid.intersections) {
      const key = `${lat.toFixed(6)},${lng.toFixed(6)}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it("a larger boundary margin shrinks both cell count and intersection count", () => {
    const loose = computeZoneGrid(square, 80, 5);
    const tight = computeZoneGrid(square, 80, 150);
    expect(tight.cells.length).toBeLessThan(loose.cells.length);
    expect(tight.intersections.length).toBeLessThan(loose.intersections.length);
  });

  it("returns null for a degenerate boundary", () => {
    expect(computeZoneGrid([[1, 1], [2, 2]], 50)).toBeNull();
  });

  it("returns null for a non-positive cell size", () => {
    expect(computeZoneGrid(square, 0)).toBeNull();
    expect(computeZoneGrid(square, -10)).toBeNull();
  });

  it("returns null instead of hanging when the cell count would be pathological", () => {
    // A tiny cell size over a ~1.1km zone would be millions of cells —
    // the MAX_GRID_CELLS guard must reject this instead of iterating.
    expect(computeZoneGrid(square, 0.01)).toBeNull();
  });
});
