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

  // Regression: a real airport-sized staging zone (~2.2km x 1.7km) at the
  // default aircraft-footprint cell size (28.5m) bounds to ~5,200 cells,
  // which the old MAX_GRID_CELLS=4000 cap silently rejected — the grid
  // overlay would render nothing, with no error anywhere, even though the
  // zone's showGrid property was correctly saved. Confirms this size of
  // zone now produces a non-null grid.
  it("does not reject a large, realistic airport-sized staging zone", () => {
    const airportZone = [
      [40.118101, 32.985098],
      [40.118101, 33.005098],
      [40.138101, 33.005098],
      [40.138101, 32.985098],
    ];
    const grid = computeZoneGrid(airportZone, 28.5, 10);
    expect(grid).not.toBeNull();
    expect(grid.cells.length).toBeGreaterThan(1000);
  });

  describe("gridLines (visual overlay)", () => {
    it("every gridLine endpoint lies on the cellSideM lattice", () => {
      const grid = computeZoneGrid(square, 100, 0);
      expect(grid.gridLines.length).toBeGreaterThan(0);
      const metersPerDegLat = 111_319.49079327357;
      for (const { start, end } of grid.gridLines) {
        // Each line run is either perfectly horizontal or vertical in the
        // projected plane (allow tiny floating point/unprojection noise).
        const dLat = Math.abs(start[0] - end[0]) * metersPerDegLat;
        const dLng = Math.abs(start[1] - end[1]) * metersPerDegLat * Math.cos(39 * Math.PI / 180);
        expect(dLat < 0.5 || dLng < 0.5).toBe(true);
      }
    });

    it("uses far fewer entities than one-per-cell-edge for a solid block of cells", () => {
      // A dense zone's grid used to cost 4 entities per cell (shared edges
      // drawn twice); merged row/column runs must cost dramatically less —
      // this is the fix that keeps a real airport zone from blowing past
      // any reasonable entity-count budget.
      const grid = computeZoneGrid(square, 30, 5);
      const perCellEdgeCount = grid.cells.length * 4;
      expect(grid.gridLines.length).toBeLessThan(perCellEdgeCount / 5);
    });

    it("produces no gridLines when there are no active cells", () => {
      const grid = computeZoneGrid(square, 100, 100_000);
      expect(grid.cells).toHaveLength(0);
      expect(grid.gridLines).toHaveLength(0);
    });
  });
});
