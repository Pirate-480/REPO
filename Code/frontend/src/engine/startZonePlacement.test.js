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

  it("fails fast instead of walking a runaway grid when separation is far too fine for the zone", () => {
    const start = performance.now();
    const result = planStartZonePlacement(square, 4, { separationMeters: 1 });
    const elapsedMs = performance.now() - start;
    expect(result).toMatchObject({ ok: false, reason: "SEPARATION_TOO_FINE_FOR_ZONE", positions: [] });
    expect(elapsedMs).toBeLessThan(500);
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

  it("forms multiple launch lines when aircraft-per-row is configured", () => {
    const result = planStartZonePlacement(square, 7, {
      separationMeters: 60,
      pattern: "LINE",
      aircraftPerRow: 3,
    });

    expect(result).toMatchObject({ ok: true, pattern: "LINE", aircraftPerRow: 3 });
    const distinctRows = new Set(result.positions.map(([lat]) => lat.toFixed(6)));
    expect(distinctRows.size).toBe(3); // 3 + 3 + 1 aircraft, three parallel lines
  });
});
