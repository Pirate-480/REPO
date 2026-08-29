import { describe, it, expect } from "vitest";
import * as Cesium from "cesium";
import { DatumTerrainProvider, MAX_CALIBRATED_TILE_CACHE } from "./datumTerrainProvider.js";
import { HEIGHT_DATUM } from "../config/geodesy.js";

// Real GeographicTilingScheme — pure math, no network/WebGL — so
// calibrateQuantizedMesh's tileXYToRectangle/ellipsoid calls behave exactly
// as they do against a real Cesium terrain provider.
const tilingScheme = new Cesium.GeographicTilingScheme();

// A real Cesium.QuantizedMeshTerrainData, shaped like what a real terrain
// provider's requestTileGeometry() resolves to — this is what exercises
// calibrateQuantizedMesh's actual per-vertex conversion path, as opposed to
// its early-return (see the "non-calibratable tiles" describe block below).
function fakeQuantizedMeshTile() {
  // 4 vertices: u row, v row, height row.
  const quantizedVertices = new Uint16Array([
    // u
    0, 32767, 0, 32767,
    // v
    0, 0, 32767, 32767,
    // height
    0, 10000, 20000, 32767,
  ]);
  return new Cesium.QuantizedMeshTerrainData({
    quantizedVertices,
    indices: new Uint16Array([0, 1, 2, 1, 3, 2]),
    minimumHeight: 0,
    maximumHeight: 200,
    boundingSphere: new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, 1),
    horizonOcclusionPoint: Cesium.Cartesian3.ZERO,
    westIndices: [],
    southIndices: [],
    eastIndices: [],
    northIndices: [],
    westSkirtHeight: 1,
    southSkirtHeight: 1,
    eastSkirtHeight: 1,
    northSkirtHeight: 1,
  });
}

function fakeSource({ delayMs = 0, tile = fakeQuantizedMeshTile } = {}) {
  const calls = [];
  return {
    calls,
    tilingScheme,
    requestTileGeometry(x, y, level) {
      calls.push(`${level}/${x}/${y}`);
      const data = tile();
      return delayMs > 0
        ? new Promise(resolve => setTimeout(() => resolve(data), delayMs))
        : Promise.resolve(data);
    },
  };
}

// sourceDatum defaults to WGS84_ELLIPSOID (DatumTerrainProvider's own
// default), matching the target datum used internally — convertHeightMeters
// short-circuits fromDatum === toDatum, so calibration runs its real
// per-vertex math synchronously without needing the EGM96/EGM2008 geoid
// grids loaded (see verticalDatum.js).
const REAL_DATUM_OPTIONS = { sourceDatum: HEIGHT_DATUM.WGS84_ELLIPSOID };

describe("DatumTerrainProvider — calibrated-tile caching", () => {
  it("only calls the source provider once for a calibratable tile requested twice sequentially", async () => {
    const source = fakeSource();
    const provider = new DatumTerrainProvider(source, REAL_DATUM_OPTIONS);

    const first = await provider.requestTileGeometry(5, 6, 7);
    const second = await provider.requestTileGeometry(5, 6, 7);

    expect(source.calls).toEqual(["7/5/6"]);
    // The regression this guards against: Cesium's QuantizedMeshTerrainData
    // is single-use (createMesh() nulls out its raw geometry fields once
    // consumed — see datumTerrainProvider.js's buildTerrainData comment).
    // Handing the SAME instance back on a cache hit meant a tile that had
    // already been consumed by Cesium's renderer came back with no usable
    // geometry the next time it was requested — reported as "unavailable"
    // for a tile that had loaded fine moments earlier. So a cache hit must
    // always build a fresh instance, never reuse the prior one.
    expect(second).not.toBe(first);
    expect(second._minimumHeight).toBe(first._minimumHeight);
    expect(second._maximumHeight).toBe(first._maximumHeight);
    expect(Array.from(second._quantizedVertices)).toEqual(Array.from(first._quantizedVertices));
    // Independent typed-array instances — consuming (or, as a stand-in for
    // Cesium's createMesh nulling them out, mutating) one must not affect
    // the other.
    expect(second._quantizedVertices).not.toBe(first._quantizedVertices);
    expect(second._indices).not.toBe(first._indices);
  });

  it("deduplicates concurrent in-flight requests for the same calibratable tile, but still hands each caller its own instance", async () => {
    const source = fakeSource({ delayMs: 20 });
    const provider = new DatumTerrainProvider(source, REAL_DATUM_OPTIONS);

    const [a, b] = await Promise.all([
      provider.requestTileGeometry(1, 1, 3),
      provider.requestTileGeometry(1, 1, 3),
    ]);

    expect(source.calls).toEqual(["3/1/1"]); // not called twice despite two concurrent callers
    expect(a).not.toBe(b);
    expect(Array.from(a._quantizedVertices)).toEqual(Array.from(b._quantizedVertices));
  });

  it("does not cache a rejected request — a later call retries the source", async () => {
    const source = {
      calls: [],
      tilingScheme,
      requestTileGeometry(x, y, level) {
        source.calls.push(`${level}/${x}/${y}`);
        return source.calls.length === 1
          ? Promise.reject(new Error("network error"))
          : Promise.resolve(fakeQuantizedMeshTile());
      },
    };
    const provider = new DatumTerrainProvider(source, REAL_DATUM_OPTIONS);

    await expect(provider.requestTileGeometry(2, 2, 4)).rejects.toThrow("network error");
    const result = await provider.requestTileGeometry(2, 2, 4);

    expect(source.calls).toHaveLength(2); // retried, not served from a poisoned cache entry
    expect(result._minimumHeight).toBe(0);
  });

  it("does not repopulate its cache after destruction", async () => {
    const source = fakeSource({ delayMs: 20 });
    const provider = new DatumTerrainProvider(source, REAL_DATUM_OPTIONS);

    const request = provider.requestTileGeometry(2, 2, 4);
    provider.destroy();
    await request;

    expect(provider.isDestroyed()).toBe(true);
    expect(provider._calibratedCache.size).toBe(0);
    expect(provider._calibratingRequests.size).toBe(0);
  });

  it("distinguishes tiles by x/y/level independently", async () => {
    const source = fakeSource();
    const provider = new DatumTerrainProvider(source, REAL_DATUM_OPTIONS);

    await provider.requestTileGeometry(0, 0, 1);
    await provider.requestTileGeometry(0, 1, 1); // different y
    await provider.requestTileGeometry(0, 0, 2); // different level

    expect(source.calls).toEqual(["1/0/0", "1/0/1", "2/0/0"]);
  });

  it("evicts the oldest calibrated tile once the cache exceeds its bound (FIFO)", async () => {
    const source = fakeSource();
    const provider = new DatumTerrainProvider(source, REAL_DATUM_OPTIONS);

    // One more than MAX_CALIBRATED_TILE_CACHE so the first tile must evict.
    const overflowCount = MAX_CALIBRATED_TILE_CACHE + 1;
    for (let i = 0; i < overflowCount; i += 1) {
      await provider.requestTileGeometry(i, 0, 10);
    }
    source.calls.length = 0;

    // The very first tile (x=0) should have been evicted — re-requesting it
    // must hit the source again, not return a stale cached instance.
    await provider.requestTileGeometry(0, 0, 10);
    expect(source.calls).toEqual(["10/0/0"]);

    // The most recently-requested tile should still be cached.
    const lastX = overflowCount - 1;
    await provider.requestTileGeometry(lastX, 0, 10);
    expect(source.calls).toEqual(["10/0/0"]); // unchanged — served from cache, no new call
  });
});

describe("DatumTerrainProvider — non-calibratable tiles (no _quantizedVertices)", () => {
  // calibrateQuantizedMesh early-returns null whenever a tile lacks
  // _quantizedVertices/_heightValues (e.g. a fallback/ellipsoid source with
  // no real geometry). That raw result is an opaque foreign object we can't
  // safely clone or reconstruct — so, unlike the calibratable case above, it
  // is intentionally NOT cached; every call re-fetches from the source, the
  // same as before this cache existed.
  function fakeOpaqueTile() {
    return { id: "opaque", tag: Symbol("tile") }; // no _quantizedVertices/_heightValues
  }

  it("re-fetches from the source on every call — nothing is cached", async () => {
    const source = fakeSource({ tile: fakeOpaqueTile });
    const provider = new DatumTerrainProvider(source, {});

    const first = await provider.requestTileGeometry(5, 6, 7);
    const second = await provider.requestTileGeometry(5, 6, 7);

    expect(source.calls).toEqual(["7/5/6", "7/5/6"]);
    expect(second).not.toBe(first);
  });

  it("still deduplicates concurrent in-flight requests", async () => {
    const source = fakeSource({ delayMs: 20, tile: fakeOpaqueTile });
    const provider = new DatumTerrainProvider(source, {});

    const [a, b] = await Promise.all([
      provider.requestTileGeometry(1, 1, 3),
      provider.requestTileGeometry(1, 1, 3),
    ]);

    expect(source.calls).toEqual(["3/1/1"]); // not called twice despite two concurrent callers
    expect(a).toBe(b); // same underlying fetch, resolved once
  });
});
