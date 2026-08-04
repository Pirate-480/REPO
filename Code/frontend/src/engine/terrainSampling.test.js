import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { createTerrainSampler, createHeightLockGroup, RELOCK_INTERVAL_MS, TERRAIN_SAMPLE_STATUS } from "./terrainSampling.js";

// A minimal stand-in for Cesium's Event class — addEventListener/
// removeEventListener plus a test-only fire() to simulate camera.moveStart/
// camera.moveEnd without a real Cesium viewer.
function createFakeCameraEvent() {
  const listeners = new Set();
  return {
    addEventListener: fn => listeners.add(fn),
    removeEventListener: fn => listeners.delete(fn),
    fire: () => listeners.forEach(fn => fn()),
  };
}

// Cesium's tileLoadProgressEvent listeners are called with the queue length
// (0 once every pending tile has finished loading) — the fake mirrors that.
function createFakeQueueEvent() {
  const listeners = new Set();
  return {
    addEventListener: fn => listeners.add(fn),
    removeEventListener: fn => listeners.delete(fn),
    fire: (queuedTileCount) => listeners.forEach(fn => fn(queuedTileCount)),
  };
}

function createFakeViewer(getHeight) {
  return {
    camera: { moveStart: createFakeCameraEvent(), moveEnd: createFakeCameraEvent() },
    scene: { globe: { getHeight, tileLoadProgressEvent: createFakeQueueEvent() } },
  };
}

function fakeEntity() {
  return { position: null, point: {}, label: undefined };
}

describe("createTerrainSampler", () => {
  it("does not report ellipsoid fallback as real elevation", async () => {
    const sample = vi.fn();
    const sampler = createTerrainSampler({ isRealTerrain: false }, { sample });
    await expect(sampler.sample([40, 29])).resolves.toMatchObject({
      status: TERRAIN_SAMPLE_STATUS.UNAVAILABLE,
      reason: "REAL_TERRAIN_UNAVAILABLE",
    });
    expect(sample).not.toHaveBeenCalled();
  });

  it("uses a fixed sampling level and caches the coordinate independently of camera zoom", async () => {
    const sample = vi.fn(async (_provider, level, positions) => {
      positions[0].height = 1234.5;
      expect(level).toBe(10);
      return positions;
    });
    const provider = { isRealTerrain: true, terrainSource: { id: "real-global", realElevation: true } };
    const sampler = createTerrainSampler(provider, { sample, sampleLevel: 10 });
    const first = await sampler.sample([40, 29]);
    const second = await sampler.sample([40.0000001, 29.0000001]);
    expect(first.ellipsoidHeightMeters).toBe(1234.5);
    expect(second.ellipsoidHeightMeters).toBe(first.ellipsoidHeightMeters);
    expect(sample).toHaveBeenCalledOnce();
  });

  it("deduplicates concurrent requests", async () => {
    let resolveSample;
    const sample = vi.fn(() => new Promise(resolve => { resolveSample = resolve; }));
    const sampler = createTerrainSampler({ isRealTerrain: true }, { sample });
    const first = sampler.sample([10, 20]);
    const second = sampler.sample([10, 20]);
    expect(sample).toHaveBeenCalledOnce();
    const positions = sample.mock.calls[0][2];
    positions[0].height = 5;
    resolveSample(positions);
    expect(await first).toEqual(await second);
  });

  it("evicts old coordinate samples and rejects excess concurrent work", async () => {
    const sample = vi.fn(async (_provider, _level, positions) => {
      positions[0].height = 10;
      return positions;
    });
    const sampler = createTerrainSampler(
      { isRealTerrain: true },
      { sample, maxCacheEntries: 2 },
    );
    await sampler.sample([1, 1]);
    await sampler.sample([2, 2]);
    await sampler.sample([3, 3]);
    expect(sampler.cacheSize()).toBe(2);

    let resolveSample;
    const slowSample = vi.fn(() => new Promise(resolve => { resolveSample = resolve; }));
    const constrained = createTerrainSampler(
      { isRealTerrain: true },
      { sample: slowSample, maxInFlight: 1 },
    );
    const first = constrained.sample([4, 4]);
    await expect(constrained.sample([5, 5])).resolves.toMatchObject({
      status: TERRAIN_SAMPLE_STATUS.ERROR,
      reason: "TERRAIN_SAMPLE_BACKPRESSURE",
    });
    const positions = slowSample.mock.calls[0][2];
    positions[0].height = 10;
    resolveSample(positions);
    await first;
  });

  it("skips a fresh sample when the cursor moves within the same retained tile", async () => {
    const sample = vi.fn(async (_provider, level, positions) => {
      positions[0].height = 100;
      return positions;
    });
    let requestTileGeometryCalls = 0;
    const terrainData = { interpolateHeight: () => 100 };
    // 1-degree cells — plenty of room for the two nearby points below to
    // land in the same tile. Cesium.Cartographic stores radians, so this
    // converts back to degrees the same way a real tilingScheme would key
    // off of, just with trivial 1:1 tile math.
    const provider = {
      isRealTerrain: true,
      terrainSource: { id: "real-global", realElevation: true },
      tilingScheme: {
        positionToTileXY: (position) => ({
          x: Math.floor(position.longitude * (180 / Math.PI)),
          y: Math.floor(position.latitude * (180 / Math.PI)),
        }),
        tileXYToRectangle: () => ({}),
      },
      requestTileGeometry: async () => { requestTileGeometryCalls += 1; return terrainData; },
    };
    const sampler = createTerrainSampler(provider, { sample, sampleLevel: 10 });

    const first = await sampler.sample([40.1, 29.1]);
    // retainTile is deliberately fire-and-forget from sampleAtAvailableLevel's
    // point of view (see terrainSampling.js) — let its background
    // requestTileGeometry call settle before the next sample checks it.
    await new Promise(resolve => setTimeout(resolve, 0));

    // A different point (different rounded cache key, so this isn't just
    // the point-precision cache), but still inside the same 1° tile.
    const second = await sampler.sample([40.2, 29.2]);

    expect(first.ellipsoidHeightMeters).toBe(100);
    expect(second.ellipsoidHeightMeters).toBe(100);
    expect(sample).toHaveBeenCalledOnce(); // second point never re-entered the real sample path
    expect(requestTileGeometryCalls).toBe(1); // retainTile's own tile handle was fetched only once
  });

  it("falls back to a fresh sample when the cursor leaves the retained tile", async () => {
    const sample = vi.fn(async (_provider, level, positions) => {
      positions[0].height = 100;
      return positions;
    });
    const terrainData = { interpolateHeight: () => 100 };
    const provider = {
      isRealTerrain: true,
      terrainSource: { id: "real-global", realElevation: true },
      tilingScheme: {
        positionToTileXY: (position) => ({
          x: Math.floor(position.longitude * (180 / Math.PI)),
          y: Math.floor(position.latitude * (180 / Math.PI)),
        }),
        tileXYToRectangle: () => ({}),
      },
      requestTileGeometry: async () => terrainData,
    };
    const sampler = createTerrainSampler(provider, { sample, sampleLevel: 10 });

    await sampler.sample([40.1, 29.1]);
    await new Promise(resolve => setTimeout(resolve, 0));
    await sampler.sample([41.1, 30.1]); // a whole degree away — a different tile

    expect(sample).toHaveBeenCalledTimes(2);
  });

  it("falls back to the highest mirrored level when online detail is unavailable", async () => {
    const sample = vi.fn(async (_provider, level, positions) => {
      if (level === 10) throw new Error("offline");
      positions[0].height = 42;
      return positions;
    });
    const provider = {
      isRealTerrain: true,
      sampleFallbackLevels: [5],
      terrainSource: { id: "hybrid", realElevation: true },
    };
    const result = await createTerrainSampler(provider, { sample, sampleLevel: 10 }).sample([1, 2]);

    expect(result.status).toBe(TERRAIN_SAMPLE_STATUS.AVAILABLE);
    expect(result.sampleLevel).toBe(5);
    expect(result.ellipsoidHeightMeters).toBe(42);
    expect(sample).toHaveBeenCalledTimes(2);
  });
});

describe("createHeightLockGroup", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("relocks every tracked point once on moveEnd", () => {
    const getHeight = vi.fn(() => 100);
    const viewer = createFakeViewer(getHeight);
    const group = createHeightLockGroup(viewer);
    const a = fakeEntity();
    const b = fakeEntity();
    group.track(a, [40, 29]);
    group.track(b, [41, 30]);

    viewer.camera.moveEnd.fire();

    expect(getHeight).toHaveBeenCalledTimes(2);
    expect(a.position).not.toBeNull();
    expect(b.position).not.toBeNull();
  });

  it("keeps relocking on an interval while the camera is actively moving (moveStart before moveEnd)", () => {
    const getHeight = vi.fn(() => 100);
    const viewer = createFakeViewer(getHeight);
    const group = createHeightLockGroup(viewer);
    group.track(fakeEntity(), [40, 29]);

    viewer.camera.moveStart.fire();
    vi.advanceTimersByTime(RELOCK_INTERVAL_MS * 3);

    // At least 3 interval ticks' worth, without moveEnd ever firing.
    expect(getHeight.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("stops the interval once moveEnd fires", () => {
    const getHeight = vi.fn(() => 100);
    const viewer = createFakeViewer(getHeight);
    const group = createHeightLockGroup(viewer);
    group.track(fakeEntity(), [40, 29]);

    viewer.camera.moveStart.fire();
    vi.advanceTimersByTime(RELOCK_INTERVAL_MS);
    viewer.camera.moveEnd.fire();
    const callsAtMoveEnd = getHeight.mock.calls.length;
    vi.advanceTimersByTime(RELOCK_INTERVAL_MS * 5);

    expect(getHeight.mock.calls.length).toBe(callsAtMoveEnd);
  });

  it("dispose() removes listeners and clears any pending interval", () => {
    const getHeight = vi.fn(() => 100);
    const viewer = createFakeViewer(getHeight);
    const group = createHeightLockGroup(viewer);
    group.track(fakeEntity(), [40, 29]);

    viewer.camera.moveStart.fire();
    vi.advanceTimersByTime(RELOCK_INTERVAL_MS);
    const callsBeforeDispose = getHeight.mock.calls.length;
    group.dispose();

    vi.advanceTimersByTime(RELOCK_INTERVAL_MS * 5);
    viewer.camera.moveEnd.fire();
    viewer.scene.globe.tileLoadProgressEvent.fire(0);

    expect(getHeight.mock.calls.length).toBe(callsBeforeDispose);
  });

  it("relocks once the tile load queue drains, even with no camera movement at all", () => {
    // The gap this closes: the camera can settle (moveEnd) before the finer
    // tile a tracked point needs has finished streaming in — relockPointToRenderedHeight
    // silently no-ops on that moveEnd (tile not loaded yet) and, since the
    // interval only runs DURING camera motion, nothing was ever going to
    // retry. Draining tileLoadProgressEvent back to 0 is the terrain-side
    // signal that a retry is finally worth attempting.
    const getHeight = vi.fn(() => 100);
    const viewer = createFakeViewer(getHeight);
    const group = createHeightLockGroup(viewer);
    const a = fakeEntity();
    group.track(a, [40, 29]);

    viewer.scene.globe.tileLoadProgressEvent.fire(0);

    expect(getHeight).toHaveBeenCalledTimes(1);
    expect(a.position).not.toBeNull();
  });

  it("does not relock while the tile load queue is still draining (nonzero count)", () => {
    const getHeight = vi.fn(() => 100);
    const viewer = createFakeViewer(getHeight);
    const group = createHeightLockGroup(viewer);
    group.track(fakeEntity(), [40, 29]);

    viewer.scene.globe.tileLoadProgressEvent.fire(3);
    viewer.scene.globe.tileLoadProgressEvent.fire(1);

    expect(getHeight).not.toHaveBeenCalled();
  });

  it("never relocks the point currently being dragged (callers simply don't track it)", () => {
    // Documents the contract DrawingEditHandlesLayer.jsx relies on: track()
    // is only ever called for handles NOT under an active drag, so a relock
    // firing mid-drag can't yank the dragged point away from the cursor.
    const getHeight = vi.fn(() => 100);
    const viewer = createFakeViewer(getHeight);
    createHeightLockGroup(viewer);
    const dragged = fakeEntity();
    // dragged is intentionally never tracked.
    viewer.camera.moveEnd.fire();
    expect(getHeight).not.toHaveBeenCalled();
    expect(dragged.position).toBeNull();
  });
});
