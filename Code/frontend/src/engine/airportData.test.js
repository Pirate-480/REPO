import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { airportTileKeysForBounds, airportTileZoomForCameraHeight, airportTileBounds, loadAirportsForView } from "./airportData.js";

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

describe("airportTileBounds", () => {
  it("is the inverse of the tile x/y computed for a point inside it", () => {
    // Zoom 4: 32 columns x 16 rows. Tile (16, 8) should roughly cover the
    // prime-meridian/equator area.
    const rect = airportTileBounds(16, 8, 4);
    expect(rect.west).toBeCloseTo(0, 5);
    expect(rect.south).toBeCloseTo(0, 5);
    expect(rect.east).toBeGreaterThan(rect.west);
    expect(rect.north).toBeGreaterThan(rect.south);
  });

  it("covers the full globe across all tiles at a given zoom", () => {
    const zoom = 2;
    const cols = 2 ** (zoom + 1);
    const rows = 2 ** zoom;
    const first = airportTileBounds(0, 0, zoom);
    const last = airportTileBounds(cols - 1, rows - 1, zoom);
    expect(first.west).toBeCloseTo(-180, 5);
    expect(first.south).toBeCloseTo(-90, 5);
    expect(last.east).toBeCloseTo(180, 5);
    expect(last.north).toBeCloseTo(90, 5);
  });
});

describe("loadAirportsForView — region filter (mocked fetch, proves tiles outside the filter are never requested)", () => {
  const manifestResponse = { format: "suru-airport-pyramid-1", projection: "EPSG:4326" };

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn((url) => {
      if (url.endsWith("manifest.json")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(manifestResponse) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve([]) }); // empty tile — content doesn't matter for this test
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("never fetches a tile outside the enabled filter regions", async () => {
    // Bounds spanning roughly Turkey (in) through Spain (out) at a zoom
    // coarse enough to keep the tile count small and distinct from other
    // tests' cache keys (module-level tile cache persists across tests).
    const bounds = { west: -9, south: 35, east: 40, north: 43 };
    const filter = { enabled: true, presetIds: ["country-tr"], customAreaIds: [] };

    await loadAirportsForView(bounds, 500_000, filter);

    const fetchedUrls = fetch.mock.calls.map(call => call[0]);
    const fetchedTileUrls = fetchedUrls.filter(url => !url.endsWith("manifest.json"));
    expect(fetchedTileUrls.length).toBeGreaterThan(0); // sanity: at least the Turkey-covering tile(s) were fetched

    // None of the fetched tiles' own bounds should be entirely outside Turkey's box.
    for (const url of fetchedTileUrls) {
      const match = url.match(/(\d+)\/(\d+)\/(\d+)\.json$/);
      expect(match).not.toBeNull();
      const [, z, x, y] = match.map(Number);
      const rect = airportTileBounds(x, y, z);
      // Turkey's box (25.6..44.8 lon) — a fetched tile must overlap it.
      const overlapsTurkey = rect.west <= 44.8 && rect.east >= 25.6 && rect.south <= 42.1 && rect.north >= 35.8;
      expect(overlapsTurkey).toBe(true);
    }
  });

  it("fetches everything in view when the filter is disabled (unchanged baseline behavior)", async () => {
    const bounds = { west: 100, south: -5, east: 110, north: 5 }; // distinct bounds/zoom from the other test
    await loadAirportsForView(bounds, 2_000_000, { enabled: false, presetIds: [], customAreaIds: [] });
    const tileFetches = fetch.mock.calls.filter(call => !call[0].endsWith("manifest.json"));
    expect(tileFetches.length).toBeGreaterThan(0);
  });

  it("clamps the tile zoom to maxZoomLevel even when the camera height alone would select a finer level", async () => {
    // Distinct bounds/height from every other test in this file (module-level
    // tile cache persists across tests in the same file).
    const bounds = { west: 60, south: 10, east: 70, north: 20 };
    await loadAirportsForView(bounds, 100_000, null, null, 2); // height alone -> zoom 4; ceiling caps it to 2
    const tileFetches = fetch.mock.calls.map(call => call[0]).filter(url => !url.endsWith("manifest.json"));
    expect(tileFetches.length).toBeGreaterThan(0);
    for (const url of tileFetches) {
      expect(url).toMatch(/\/2\/\d+\/\d+\.json$/);
    }
  });

  it("leaves the zoom unclamped when maxZoomLevel is not provided", async () => {
    const bounds = { west: -60, south: 10, east: -50, north: 20 }; // distinct bounds from the clamped test
    await loadAirportsForView(bounds, 100_000, null, null, undefined);
    const tileFetches = fetch.mock.calls.map(call => call[0]).filter(url => !url.endsWith("manifest.json"));
    expect(tileFetches.length).toBeGreaterThan(0);
    for (const url of tileFetches) {
      expect(url).toMatch(/\/4\/\d+\/\d+\.json$/);
    }
  });
});
