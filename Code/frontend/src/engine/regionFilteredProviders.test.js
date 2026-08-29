import { describe, it, expect } from "vitest";
import {
  RegionFilteredTerrainProvider,
  RegionFilteredImageryProvider,
} from "./regionFilteredProviders.js";

const DEG = Math.PI / 180;

// A tiny fake tiling scheme: each named tile maps to a fixed lat/lng
// rectangle (in radians, matching Cesium.TilingScheme's real contract) so
// tests can address tiles by a readable x/y/level triple without needing
// real Cesium geographic-tiling-scheme math.
function fakeTilingScheme(rectanglesByKey) {
  return {
    tileXYToRectangle(x, y, level) {
      const key = `${level}/${x}/${y}`;
      const [west, south, east, north] = rectanglesByKey[key];
      return { west: west * DEG, south: south * DEG, east: east * DEG, north: north * DEG };
    },
  };
}

const TURKEY_TILE = { level: 5, x: 1, y: 1 }; // inside Turkey (country-tr: 25.6,35.8,44.8,42.1)
const OUTSIDE_TILE = { level: 5, x: 2, y: 2 }; // South America — outside every preset used below
const ROOT_TILE = { level: 1, x: 0, y: 0 }; // below the safety floor — also geographically outside Turkey

const RECTANGLES = {
  "5/1/1": [30, 38, 31, 39],
  "5/2/2": [-60, -10, -59, -9],
  "3/3/3": [-90, -45, -67.5, -22.5],
  "1/0/0": [-60, -10, -59, -9],
};

const TURKEY_FILTER = { enabled: true, presetIds: ["country-tr"], customAreaIds: [] };
const DISABLED_FILTER = { enabled: false, presetIds: [], customAreaIds: [] };

describe("RegionFilteredTerrainProvider", () => {
  it("delegates getTileDataAvailable straight through when the filter is disabled", () => {
    const source = { tilingScheme: fakeTilingScheme(RECTANGLES), getTileDataAvailable: () => "SOURCE_VALUE" };
    const provider = new RegionFilteredTerrainProvider(source, () => ({ filterConfig: DISABLED_FILTER }));
    expect(provider.getTileDataAvailable(OUTSIDE_TILE.x, OUTSIDE_TILE.y, OUTSIDE_TILE.level)).toBe("SOURCE_VALUE");
  });

  it("reports a blocked tile (level >= floor) as unavailable without calling the source", () => {
    let sourceCalled = false;
    const source = {
      tilingScheme: fakeTilingScheme(RECTANGLES),
      getTileDataAvailable: () => { sourceCalled = true; return true; },
    };
    const provider = new RegionFilteredTerrainProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    const result = provider.getTileDataAvailable(OUTSIDE_TILE.x, OUTSIDE_TILE.y, OUTSIDE_TILE.level);

    expect(result).toBe(false);
    expect(sourceCalled).toBe(false);
  });

  it("delegates an allowed tile (inside the filter) to the source", () => {
    const source = { tilingScheme: fakeTilingScheme(RECTANGLES), getTileDataAvailable: () => "REAL_AVAILABILITY" };
    const provider = new RegionFilteredTerrainProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    expect(provider.getTileDataAvailable(TURKEY_TILE.x, TURKEY_TILE.y, TURKEY_TILE.level)).toBe("REAL_AVAILABILITY");
  });

  it("does not apply selected-region bounding boxes to terrain tiles that are too coarse for the selection", () => {
    const source = { tilingScheme: fakeTilingScheme(RECTANGLES), getTileDataAvailable: () => "COARSE_AVAILABILITY" };
    const provider = new RegionFilteredTerrainProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    expect(provider.getTileDataAvailable(3, 3, 3)).toBe("COARSE_AVAILABILITY");
  });

  it("never blocks tiles below the root-tile safety floor, even when they're outside every filtered region", () => {
    let sourceCalled = false;
    const source = {
      tilingScheme: fakeTilingScheme(RECTANGLES),
      getTileDataAvailable: () => { sourceCalled = true; return true; },
    };
    const provider = new RegionFilteredTerrainProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    const result = provider.getTileDataAvailable(ROOT_TILE.x, ROOT_TILE.y, ROOT_TILE.level);

    expect(result).toBe(true);
    expect(sourceCalled).toBe(true);
  });

  it("requestTileGeometry rejects a blocked tile without calling the source", async () => {
    let sourceCalled = false;
    const source = {
      tilingScheme: fakeTilingScheme(RECTANGLES),
      requestTileGeometry: () => { sourceCalled = true; return Promise.resolve("TILE_DATA"); },
    };
    const provider = new RegionFilteredTerrainProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    await expect(provider.requestTileGeometry(OUTSIDE_TILE.x, OUTSIDE_TILE.y, OUTSIDE_TILE.level))
      .rejects.toThrow("TERRAIN_TILE_BLOCKED_BY_FETCH_FILTER");
    expect(sourceCalled).toBe(false);
  });

  it("requestTileGeometry delegates an allowed tile to the source", async () => {
    const source = {
      tilingScheme: fakeTilingScheme(RECTANGLES),
      requestTileGeometry: () => Promise.resolve("TILE_DATA"),
    };
    const provider = new RegionFilteredTerrainProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    await expect(provider.requestTileGeometry(TURKEY_TILE.x, TURKEY_TILE.y, TURKEY_TILE.level)).resolves.toBe("TILE_DATA");
  });

  it("hasRealElevationAt returns false for a point outside the filter without calling the source", () => {
    let sourceCalled = false;
    const source = { hasRealElevationAt: () => { sourceCalled = true; return true; } };
    const provider = new RegionFilteredTerrainProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    expect(provider.hasRealElevationAt(-9.5, -59.5)).toBe(false); // South America point
    expect(sourceCalled).toBe(false);
  });

  it("hasRealElevationAt delegates to the source for a point inside the filter", () => {
    const source = { hasRealElevationAt: () => "SOURCE_ELEVATION_ANSWER" };
    const provider = new RegionFilteredTerrainProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    expect(provider.hasRealElevationAt(38.5, 30.5)).toBe("SOURCE_ELEVATION_ANSWER"); // inside Turkey
  });

  it("hasRealElevationAt delegates to the source when the filter is disabled", () => {
    const source = { hasRealElevationAt: () => "SOURCE_ELEVATION_ANSWER" };
    const provider = new RegionFilteredTerrainProvider(source, () => ({ filterConfig: DISABLED_FILTER }));

    expect(provider.hasRealElevationAt(-9.5, -59.5)).toBe("SOURCE_ELEVATION_ANSWER");
  });

  it("provenanceAt falls back to source.terrainSource when the source has no provenanceAt", () => {
    const source = { terrainSource: { id: "fallback-source" } };
    const provider = new RegionFilteredTerrainProvider(source, () => ({ filterConfig: DISABLED_FILTER }));

    expect(provider.provenanceAt(38.5, 30.5)).toEqual({ id: "fallback-source" });
  });

  it("blocks a tile above the zoom ceiling even with the region filter disabled", () => {
    let sourceCalled = false;
    const source = {
      tilingScheme: fakeTilingScheme(RECTANGLES),
      getTileDataAvailable: () => { sourceCalled = true; return true; },
    };
    const provider = new RegionFilteredTerrainProvider(source, () => ({
      filterConfig: DISABLED_FILTER, zoomCeiling: { enabled: true, maxLevel: 5 },
    }));

    const result = provider.getTileDataAvailable(9, 9, 10);

    expect(result).toBe(false);
    expect(sourceCalled).toBe(false);
  });

  it("allows a tile at or below the zoom ceiling", () => {
    const source = { tilingScheme: fakeTilingScheme(RECTANGLES), getTileDataAvailable: () => "REAL_AVAILABILITY" };
    const provider = new RegionFilteredTerrainProvider(source, () => ({
      filterConfig: DISABLED_FILTER, zoomCeiling: { enabled: true, maxLevel: 5 },
    }));

    expect(provider.getTileDataAvailable(9, 9, 5)).toBe("REAL_AVAILABILITY");
  });

  it("requestTileGeometry rejects tiles above the zoom ceiling without calling the source", async () => {
    let sourceCalled = false;
    const source = {
      tilingScheme: fakeTilingScheme(RECTANGLES),
      requestTileGeometry: () => { sourceCalled = true; return Promise.resolve("TILE_DATA"); },
    };
    const provider = new RegionFilteredTerrainProvider(source, () => ({
      filterConfig: DISABLED_FILTER, zoomCeiling: { enabled: true, maxLevel: 5 },
    }));

    await expect(provider.requestTileGeometry(OUTSIDE_TILE.x, OUTSIDE_TILE.y, 10))
      .rejects.toThrow("TERRAIN_TILE_BLOCKED_BY_FETCH_FILTER");
    expect(sourceCalled).toBe(false);
  });

  it("the zoom ceiling still respects the root-tile safety floor", () => {
    let sourceCalled = false;
    const source = {
      tilingScheme: fakeTilingScheme(RECTANGLES),
      getTileDataAvailable: () => { sourceCalled = true; return true; },
    };
    // A ceiling set below the safety floor must not block root tiles.
    const provider = new RegionFilteredTerrainProvider(source, () => ({
      filterConfig: DISABLED_FILTER, zoomCeiling: { enabled: true, maxLevel: 1 },
    }));

    const result = provider.getTileDataAvailable(ROOT_TILE.x, ROOT_TILE.y, ROOT_TILE.level);

    expect(result).toBe(true);
    expect(sourceCalled).toBe(true);
  });
});

describe("RegionFilteredImageryProvider", () => {
  it("delegates requestImage straight through when the filter is disabled", async () => {
    const source = { tilingScheme: fakeTilingScheme(RECTANGLES), requestImage: () => Promise.resolve("REAL_IMAGE") };
    const provider = new RegionFilteredImageryProvider(source, () => ({ filterConfig: DISABLED_FILTER }));

    await expect(provider.requestImage(OUTSIDE_TILE.x, OUTSIDE_TILE.y, OUTSIDE_TILE.level)).resolves.toBe("REAL_IMAGE");
  });

  it("resolves a blank tile for a fine blocked tile without calling the source", async () => {
    let sourceCalled = false;
    const source = {
      tilingScheme: fakeTilingScheme(RECTANGLES),
      requestImage: () => { sourceCalled = true; return Promise.resolve("REAL_IMAGE"); },
    };
    const provider = new RegionFilteredImageryProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    const image = await provider.requestImage(OUTSIDE_TILE.x, OUTSIDE_TILE.y, OUTSIDE_TILE.level);

    expect(image).not.toBe("REAL_IMAGE");
    expect(sourceCalled).toBe(false);
  });

  it("does not apply selected-region bounding boxes to imagery tiles that are too coarse for the selection", async () => {
    const source = { tilingScheme: fakeTilingScheme(RECTANGLES), requestImage: () => Promise.resolve("COARSE_IMAGE") };
    const provider = new RegionFilteredImageryProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    await expect(provider.requestImage(3, 3, 3)).resolves.toBe("COARSE_IMAGE");
  });

  it("delegates an allowed tile to the source", async () => {
    const source = { tilingScheme: fakeTilingScheme(RECTANGLES), requestImage: () => Promise.resolve("REAL_IMAGE") };
    const provider = new RegionFilteredImageryProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    await expect(provider.requestImage(TURKEY_TILE.x, TURKEY_TILE.y, TURKEY_TILE.level)).resolves.toBe("REAL_IMAGE");
  });

  it("reuses the same blank-tile value across multiple blocked requests", async () => {
    const source = { tilingScheme: fakeTilingScheme(RECTANGLES), requestImage: () => Promise.resolve("REAL_IMAGE") };
    const provider = new RegionFilteredImageryProvider(source, () => ({ filterConfig: TURKEY_FILTER, customAreasById: new Map() }));

    const first = await provider.requestImage(OUTSIDE_TILE.x, OUTSIDE_TILE.y, OUTSIDE_TILE.level);
    const second = await provider.requestImage(OUTSIDE_TILE.x, OUTSIDE_TILE.y, OUTSIDE_TILE.level);

    expect(second).toBe(first);
  });

  it("blocks a tile above the zoom ceiling even with the region filter disabled", async () => {
    let sourceCalled = false;
    const source = {
      tilingScheme: fakeTilingScheme(RECTANGLES),
      requestImage: () => { sourceCalled = true; return Promise.resolve("REAL_IMAGE"); },
    };
    const provider = new RegionFilteredImageryProvider(source, () => ({
      filterConfig: DISABLED_FILTER, zoomCeiling: { enabled: true, maxLevel: 5 },
    }));

    const image = await provider.requestImage(9, 9, 10);
    expect(image).not.toBe("REAL_IMAGE");
    expect(sourceCalled).toBe(false);
  });

  it("the zoom ceiling can block even the root level (imagery has no safety floor)", async () => {
    let sourceCalled = false;
    const source = {
      tilingScheme: fakeTilingScheme(RECTANGLES),
      requestImage: () => { sourceCalled = true; return Promise.resolve("REAL_IMAGE"); },
    };
    const provider = new RegionFilteredImageryProvider(source, () => ({
      filterConfig: DISABLED_FILTER, zoomCeiling: { enabled: true, maxLevel: -1 },
    }));

    const image = await provider.requestImage(0, 0, 0);
    expect(image).not.toBe("REAL_IMAGE");
    expect(sourceCalled).toBe(false);
  });

  it("allows a tile at or below the zoom ceiling", async () => {
    const source = { tilingScheme: fakeTilingScheme(RECTANGLES), requestImage: () => Promise.resolve("REAL_IMAGE") };
    const provider = new RegionFilteredImageryProvider(source, () => ({
      filterConfig: DISABLED_FILTER, zoomCeiling: { enabled: true, maxLevel: 5 },
    }));

    await expect(provider.requestImage(9, 9, 5)).resolves.toBe("REAL_IMAGE");
  });
});
