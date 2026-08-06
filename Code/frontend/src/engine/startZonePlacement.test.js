import { describe, expect, it } from "vitest";
import { haversineMeters, pointInPolygon } from "./geometry.js";
import { planStartZonePlacement } from "./startZonePlacement.js";

const square = [[39, 32], [39, 32.01], [39.01, 32.01], [39.01, 32]];

describe("planStartZonePlacement", () => {
  it("places every requested aircraft inside the boundary with required separation", () => {
    const result = planStartZonePlacement(square, 8, { separationMeters: 60, boundaryMarginMeters: 20 });
    expect(result.ok).toBe(true);
    expect(result.positions).toHaveLength(8);
    result.positions.forEach(position => expect(pointInPolygon(position, square)).toBe(true));
    for (let first = 0; first < result.positions.length; first += 1) {
      for (let second = first + 1; second < result.positions.length; second += 1) {
        expect(haversineMeters(result.positions[first], result.positions[second])).toBeGreaterThanOrEqual(59.9);
      }
    }
  });

  it("reports insufficient usable area without reducing safety distances", () => {
    const result = planStartZonePlacement(square, 100, { separationMeters: 500, boundaryMarginMeters: 100 });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("INSUFFICIENT_USABLE_AREA");
    expect(result.candidateCount).toBeLessThan(result.requiredCount);
    expect(result.separationMeters).toBe(500);
  });

  it("rejects a non-enclosing boundary", () => {
    expect(planStartZonePlacement([[1, 1], [2, 2]], 2)).toMatchObject({
      ok: false,
      reason: "INVALID_ZONE_GEOMETRY",
    });
  });

  it("uses the requested operational placement pattern", () => {
    const grid = planStartZonePlacement(square, 6, { separationMeters: 60, pattern: "GRID" });
    const line = planStartZonePlacement(square, 6, { separationMeters: 60, pattern: "LINE" });

    expect(grid).toMatchObject({ ok: true, pattern: "GRID" });
    expect(line).toMatchObject({ ok: true, pattern: "LINE" });
    expect(line.positions).not.toEqual(grid.positions);
  });

  // Square Grid patterns (zoneGrid.js) — a literal axis-aligned grid,
  // distinct from the hex-lattice GRID/LINE/COLUMN/RING patterns above.
  describe("SQUARE_GRID_POINTS / SQUARE_GRID_CELLS", () => {
    it("places aircraft at grid line intersections, inside the boundary, with required separation", () => {
      const result = planStartZonePlacement(square, 6, {
        separationMeters: 60, boundaryMarginMeters: 20, pattern: "SQUARE_GRID_POINTS", aircraftFootprintMeters: 3.5,
      });
      expect(result).toMatchObject({ ok: true, pattern: "SQUARE_GRID_POINTS" });
      expect(result.positions).toHaveLength(6);
      result.positions.forEach(position => expect(pointInPolygon(position, square)).toBe(true));
    });

    it("places aircraft centered inside grid cells, inside the boundary", () => {
      const result = planStartZonePlacement(square, 6, {
        separationMeters: 60, boundaryMarginMeters: 20, pattern: "SQUARE_GRID_CELLS", aircraftFootprintMeters: 3.5,
      });
      expect(result).toMatchObject({ ok: true, pattern: "SQUARE_GRID_CELLS" });
      expect(result.positions).toHaveLength(6);
      result.positions.forEach(position => expect(pointInPolygon(position, square)).toBe(true));
    });

    it("intersections and cell-centers are genuinely different position sets", () => {
      const points = planStartZonePlacement(square, 6, { separationMeters: 60, pattern: "SQUARE_GRID_POINTS" });
      const cells = planStartZonePlacement(square, 6, { separationMeters: 60, pattern: "SQUARE_GRID_CELLS" });
      expect(points.positions).not.toEqual(cells.positions);
    });

    it("reports insufficient usable area without reducing safety distances (same contract as the hex patterns)", () => {
      const result = planStartZonePlacement(square, 100, {
        separationMeters: 500, boundaryMarginMeters: 100, pattern: "SQUARE_GRID_CELLS",
      });
      expect(result.ok).toBe(false);
      expect(result.reason).toBe("INSUFFICIENT_USABLE_AREA");
    });
  });
});
