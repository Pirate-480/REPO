import { describe, it, expect, beforeEach } from "vitest";
import {
  loadHudConfig, saveHudConfig, DEFAULT_REGION_FILTER, DEFAULT_ZOOM_CEILING,
  MIN_ZOOM_CEILING_LEVEL, MAX_ZOOM_CEILING_LEVEL,
} from "./hudConfig.js";

// Only covers the new region-filter fields — pre-existing hudConfig
// normalization has no dedicated test file and is out of scope here.
describe("hudConfig — region filter fields", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("defaults both region filters to disabled with empty selections", () => {
    const config = loadHudConfig();
    expect(config.terrainRegionFilter).toEqual(DEFAULT_REGION_FILTER);
    expect(config.airportRegionFilter).toEqual(DEFAULT_REGION_FILTER);
  });

  it("round-trips an enabled filter with preset and custom-area selections", () => {
    saveHudConfig({
      terrainRegionFilter: { enabled: true, presetIds: ["country-tr", "region-middle-east"], customAreaIds: ["zone-1"] },
      airportRegionFilter: { enabled: true, presetIds: ["continent-europe"], customAreaIds: [] },
    });
    const config = loadHudConfig();
    expect(config.terrainRegionFilter).toEqual({ enabled: true, presetIds: ["country-tr", "region-middle-east"], customAreaIds: ["zone-1"] });
    expect(config.airportRegionFilter).toEqual({ enabled: true, presetIds: ["continent-europe"], customAreaIds: [] });
  });

  it("discards non-string entries from stored id arrays rather than throwing", () => {
    saveHudConfig({ terrainRegionFilter: { enabled: true, presetIds: ["country-tr", 42, null, "region-balkans"], customAreaIds: [] } });
    const config = loadHudConfig();
    expect(config.terrainRegionFilter.presetIds).toEqual(["country-tr", "region-balkans"]);
  });

  it("falls back to defaults when the stored filter is malformed", () => {
    saveHudConfig({ terrainRegionFilter: "not-an-object" });
    const config = loadHudConfig();
    expect(config.terrainRegionFilter).toEqual(DEFAULT_REGION_FILTER);
  });

  it("does not let a malformed region filter corrupt unrelated hudConfig fields", () => {
    saveHudConfig({ terrainRegionFilter: null, density: "comfortable" });
    const config = loadHudConfig();
    expect(config.density).toBe("comfortable");
    expect(config.terrainRegionFilter).toEqual(DEFAULT_REGION_FILTER);
  });
});

describe("hudConfig — terrain preference and zoom ceiling fields", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("defaults to preferring regional terrain with the zoom ceiling disabled", () => {
    const config = loadHudConfig();
    expect(config.preferRegionalTerrain).toBe(true);
    expect(config.zoomCeiling).toEqual(DEFAULT_ZOOM_CEILING);
  });

  it("round-trips preferRegionalTerrain=false and an enabled zoom ceiling", () => {
    saveHudConfig({ preferRegionalTerrain: false, zoomCeiling: { enabled: true, maxLevel: 10 } });
    const config = loadHudConfig();
    expect(config.preferRegionalTerrain).toBe(false);
    expect(config.zoomCeiling).toEqual({ enabled: true, maxLevel: 10 });
  });

  it("clamps a stored maxLevel below the safety floor up to MIN_ZOOM_CEILING_LEVEL", () => {
    saveHudConfig({ zoomCeiling: { enabled: true, maxLevel: 0 } });
    const config = loadHudConfig();
    expect(config.zoomCeiling.maxLevel).toBe(MIN_ZOOM_CEILING_LEVEL);
  });

  it("clamps a stored maxLevel above the maximum down to MAX_ZOOM_CEILING_LEVEL", () => {
    saveHudConfig({ zoomCeiling: { enabled: true, maxLevel: 999 } });
    const config = loadHudConfig();
    expect(config.zoomCeiling.maxLevel).toBe(MAX_ZOOM_CEILING_LEVEL);
  });

  it("falls back to defaults when the stored zoom ceiling is malformed", () => {
    saveHudConfig({ zoomCeiling: "not-an-object" });
    const config = loadHudConfig();
    expect(config.zoomCeiling).toEqual(DEFAULT_ZOOM_CEILING);
  });
});
