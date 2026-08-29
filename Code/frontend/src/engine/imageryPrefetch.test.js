import { describe, expect, it } from "vitest";
import { imageryTileKeysForBounds, zoomLevelForBounds } from "./imageryPrefetch.js";

describe("imagery prefetch tile math", () => {
  it("chooses a bounded set of nearby viewport tiles", () => {
    const keys = imageryTileKeysForBounds(
      { west: 30, east: 32, south: 39, north: 41 },
      5,
      { marginTiles: 1, maxTiles: 12 },
    );

    expect(keys.length).toBeGreaterThan(0);
    expect(keys.length).toBeLessThanOrEqual(12);
    expect(keys.every(key => key.z === 5)).toBe(true);
    expect(new Set(keys.map(key => `${key.z}/${key.x}/${key.y}`)).size).toBe(keys.length);
  });

  it("handles antimeridian-crossing views as two edge tile bands", () => {
    const keys = imageryTileKeysForBounds(
      { west: 179, east: -179, south: -1, north: 1 },
      2,
      { marginTiles: 0, maxTiles: 16 },
    );
    const tileXs = new Set(keys.map(key => key.x));

    expect(tileXs.has(0)).toBe(true);
    expect(tileXs.has(3)).toBe(true);
  });

  it("clamps zoom estimates to the provider limits", () => {
    expect(zoomLevelForBounds({ west: 30, east: 30.001, south: 39, north: 40 }, 1600, 0, 5)).toBe(5);
    expect(zoomLevelForBounds({ west: -180, east: 180, south: -85, north: 85 }, 128, 2, 20)).toBe(2);
  });
});
