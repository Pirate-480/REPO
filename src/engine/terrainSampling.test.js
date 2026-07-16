import { describe, expect, it, vi } from "vitest";
import { createTerrainSampler, TERRAIN_SAMPLE_STATUS } from "./terrainSampling.js";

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
