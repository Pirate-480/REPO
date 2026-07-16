import { describe, expect, it } from "vitest";
import { airportTileKeysForBounds, airportTileZoomForCameraHeight } from "./airportData.js";

describe("airport tile selection", () => {
  it("uses progressively denser real-data tiles as the camera approaches", () => {
    expect(airportTileZoomForCameraHeight(6_000_000)).toBe(1);
    expect(airportTileZoomForCameraHeight(2_000_000)).toBe(2);
    expect(airportTileZoomForCameraHeight(500_000)).toBe(3);
    expect(airportTileZoomForCameraHeight(100_000)).toBe(4);
  });

  it("selects both sides of an antimeridian-crossing view", () => {
    const keys = airportTileKeysForBounds({ west: 170, east: -170, south: -10, north: 10 }, 2);
    expect(keys.some(key => key.startsWith("2/0/"))).toBe(true);
    expect(keys.some(key => key.startsWith("2/7/"))).toBe(true);
    expect(keys.length).toBeLessThan(10);
  });
});
