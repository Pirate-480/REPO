import { describe, expect, it } from "vitest";
import { FallbackTerrainProvider } from "./fallbackTerrainProvider.js";

function provider({ available = true, value = "terrain", reject = false, real = false, source = null } = {}) {
  return {
    errorEvent: {},
    credit: undefined,
    tilingScheme: {},
    getLevelMaximumGeometricError: level => 100 / (level + 1),
    getTileDataAvailable: () => available,
    requestTileGeometry: () => reject ? Promise.reject(new Error("tile failed")) : Promise.resolve(value),
    isRealTerrain: real,
    terrainSource: source,
  };
}

describe("FallbackTerrainProvider", () => {
  it("uses complete fallback terrain below the regional detail level", async () => {
    const primary = provider({ value: "regional" });
    const fallback = provider({ value: "global" });
    const terrain = new FallbackTerrainProvider(primary, fallback, { minimumPrimaryLevel: 4 });

    await expect(terrain.requestTileGeometry(0, 0, 0)).resolves.toBe("global");
  });

  it("uses regional terrain where a detailed tile is available", async () => {
    const primary = provider({ value: "regional" });
    const fallback = provider({ value: "global" });
    const terrain = new FallbackTerrainProvider(primary, fallback, { minimumPrimaryLevel: 4 });

    await expect(terrain.requestTileGeometry(20, 4, 4)).resolves.toBe("regional");
  });

  it("fills unavailable or failed regional tiles from the global fallback", async () => {
    const unavailable = provider({ available: false });
    const failed = provider({ reject: true });
    const fallback = provider({ value: "global" });

    await expect(new FallbackTerrainProvider(unavailable, fallback, { minimumPrimaryLevel: 4 })
      .requestTileGeometry(0, 0, 6)).resolves.toBe("global");
    await expect(new FallbackTerrainProvider(failed, fallback, { minimumPrimaryLevel: 4 })
      .requestTileGeometry(0, 0, 6)).resolves.toBe("global");
  });

  it("uses the online tier above the mirrored offline maximum level", async () => {
    const offline = provider({ value: "offline" });
    const online = provider({ value: "online" });
    const terrain = new FallbackTerrainProvider(offline, online, { maximumPrimaryLevel: 5 });

    await expect(terrain.requestTileGeometry(0, 0, 5)).resolves.toBe("offline");
    await expect(terrain.requestTileGeometry(0, 0, 6)).resolves.toBe("online");
    expect(terrain.sampleFallbackLevels).toContain(5);
  });

  it("reports real elevation only inside verified regional coverage", () => {
    const terrain = new FallbackTerrainProvider(provider({ real: true }), provider(), {
      coverage: { west: 25, south: 35, east: 45, north: 43 },
    });

    expect(terrain.hasRealElevationAt(39, 35)).toBe(true);
    expect(terrain.hasRealElevationAt(50, 35)).toBe(false);
    expect(terrain.availability).toBeUndefined();
    expect(terrain.getTileDataAvailable(0, 0, 0)).toBe(true);
  });

  it("reports global real elevation and coordinate provenance outside the override", () => {
    const regionalSource = { id: "regional" };
    const globalSource = { id: "global" };
    const terrain = new FallbackTerrainProvider(
      provider({ real: true, source: regionalSource }),
      provider({ real: true, source: globalSource }),
      {
        coverage: { west: 25, south: 35, east: 45, north: 43 },
        regionalSource,
        globalSource,
      },
    );
    expect(terrain.hasRealElevationAt(50, 10)).toBe(true);
    expect(terrain.provenanceAt(39, 35)).toBe(regionalSource);
    expect(terrain.provenanceAt(50, 10)).toBe(globalSource);
  });
});
