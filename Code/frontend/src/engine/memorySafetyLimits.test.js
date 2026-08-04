import { describe, expect, it } from "vitest";
import { FRONTEND_MEMORY_LIMITS } from "../config/memoryLimits.js";
import { MAX_CALIBRATED_TILE_CACHE } from "./datumTerrainProvider.js";
import {
  DEFAULT_MAX_TILES_PER_LEVEL,
  DEFAULT_MAX_TOTAL_TILES,
  MAX_PENDING_PREWARM_IMAGES,
  MAX_REMEMBERED_PREWARM_URLS,
} from "./imageryPrefetch.js";
import {
  MAX_TERRAIN_SAMPLE_CACHE,
  MAX_TERRAIN_SAMPLE_IN_FLIGHT,
} from "./terrainSampling.js";
import { GLOBE_TILE_CACHE_SIZE } from "../hooks/useCesiumViewer.js";
import { MAX_AUDIT_EVENTS } from "../store/fleetStore.js";
import { MAX_DRAWING_AUDIT_EVENTS } from "../store/drawingStore.js";

describe("frontend operational memory envelope", () => {
  it("keeps Cesium and terrain caches inside the validated workstation budget", () => {
    expect(GLOBE_TILE_CACHE_SIZE).toBeLessThanOrEqual(2_000);
    expect(MAX_CALIBRATED_TILE_CACHE).toBeLessThanOrEqual(8_000);
    expect(MAX_TERRAIN_SAMPLE_CACHE).toBeLessThanOrEqual(10_000);
    expect(MAX_TERRAIN_SAMPLE_IN_FLIGHT).toBeLessThanOrEqual(128);
  });

  it("keeps imagery prewarming bounded at both work and history layers", () => {
    expect(DEFAULT_MAX_TILES_PER_LEVEL).toBeLessThanOrEqual(640);
    expect(DEFAULT_MAX_TOTAL_TILES).toBeLessThanOrEqual(1_280);
    expect(MAX_REMEMBERED_PREWARM_URLS).toBeLessThanOrEqual(19_200);
    expect(MAX_PENDING_PREWARM_IMAGES).toBeLessThanOrEqual(64);
  });

  it("keeps full-snapshot audit histories small", () => {
    expect(MAX_AUDIT_EVENTS).toBe(500);
    expect(MAX_DRAWING_AUDIT_EVENTS).toBe(100);
  });

  it("exports the effective values used by every cache", () => {
    expect(FRONTEND_MEMORY_LIMITS.globeTileCache).toBe(GLOBE_TILE_CACHE_SIZE);
    expect(FRONTEND_MEMORY_LIMITS.calibratedTerrainTiles).toBe(MAX_CALIBRATED_TILE_CACHE);
  });
});
