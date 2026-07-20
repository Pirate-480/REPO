import { describe, expect, it } from "vitest";
import { calculateRouteAdherence, ROUTE_DEVIATION_LEVEL } from "./routeAdherence.js";

const route = [[40, 29], [40, 29.01], [40.01, 29.01]];

describe("calculateRouteAdherence", () => {
  it("projects telemetry onto the active segment without changing the position", () => {
    const position = [40.00005, 29.005];
    const original = [...position];
    const result = calculateRouteAdherence({ position, waypoints: route, currentSequence: 1 });
    expect(position).toEqual(original);
    expect(result.level).toBe(ROUTE_DEVIATION_LEVEL.NORMAL);
    expect(result.activeSegmentIndex).toBe(0);
    expect(result.crossTrackErrorMeters).toBeLessThan(10);
    expect(result.progress).toBeGreaterThan(0);
  });

  it("reports warning and critical cross-track deviation", () => {
    const warning = calculateRouteAdherence({
      position: [40.0012, 29.005], waypoints: route, currentSequence: 1,
      warningMeters: 100, criticalMeters: 250,
    });
    const critical = calculateRouteAdherence({
      position: [40.003, 29.005], waypoints: route, currentSequence: 1,
      warningMeters: 100, criticalMeters: 250,
    });
    expect(warning.level).toBe(ROUTE_DEVIATION_LEVEL.WARNING);
    expect(critical.level).toBe(ROUTE_DEVIATION_LEVEL.CRITICAL);
  });

  it("does not flag an ordinary turn inside the waypoint acceptance radius", () => {
    const result = calculateRouteAdherence({
      position: [40.0001, 29.0101],
      waypoints: route,
      currentSequence: 1,
      acceptanceRadiusMeters: 35,
      warningMeters: 20,
      criticalMeters: 50,
    });
    expect(result.level).toBe(ROUTE_DEVIATION_LEVEL.NORMAL);
  });

  it("requires confirmed recovery below the hysteresis threshold", () => {
    const stillRecovering = calculateRouteAdherence({
      position: [40.00072, 29.005], waypoints: route, currentSequence: 1,
      warningMeters: 100, criticalMeters: 250, recoveryMeters: 70,
      previousLevel: ROUTE_DEVIATION_LEVEL.CRITICAL,
    });
    const recovered = calculateRouteAdherence({
      position: [40.00045, 29.005], waypoints: route, currentSequence: 1,
      warningMeters: 100, criticalMeters: 250, recoveryMeters: 70,
      previousLevel: ROUTE_DEVIATION_LEVEL.WARNING,
    });
    expect(stillRecovering.level).toBe(ROUTE_DEVIATION_LEVEL.WARNING);
    expect(recovered.level).toBe(ROUTE_DEVIATION_LEVEL.NORMAL);
  });

  it("handles a segment crossing the antimeridian", () => {
    const result = calculateRouteAdherence({
      position: [10, 180],
      waypoints: [[10, 179.9], [10, -179.9]],
      currentSequence: 1,
    });
    expect(result.level).toBe(ROUTE_DEVIATION_LEVEL.NORMAL);
    expect(result.crossTrackErrorMeters).toBeLessThan(1);
  });
});
