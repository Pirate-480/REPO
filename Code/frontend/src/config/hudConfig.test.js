import { describe, it, expect, beforeEach } from "vitest";
import {
  loadHudConfig, saveHudConfig, DEFAULT_REGION_FILTER, DEFAULT_ZOOM_CEILING,
  MIN_ZOOM_CEILING_LEVEL, MAX_ZOOM_CEILING_LEVEL,
  DEFAULT_CLUSTER_CONFIG, MIN_CLUSTER_CELL_PX, MAX_CLUSTER_CELL_PX,
  MIN_CLUSTER_MIN_COUNT, MAX_CLUSTER_MIN_COUNT, clampClusterCellPx, clampClusterMinCount,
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

describe("hudConfig — aircraft cluster tunables", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("defaults to the same values AIRCRAFT_LAYER_CONFIG previously hardcoded", () => {
    const config = loadHudConfig();
    expect(config.clustering).toEqual(DEFAULT_CLUSTER_CONFIG);
    expect(DEFAULT_CLUSTER_CONFIG).toEqual({ cellPx: 34, minCount: 4 });
  });

  it("round-trips a stored cellPx/minCount within range", () => {
    saveHudConfig({ clustering: { cellPx: 50, minCount: 6 } });
    const config = loadHudConfig();
    expect(config.clustering).toEqual({ cellPx: 50, minCount: 6 });
  });

  it("clamps cellPx to [MIN_CLUSTER_CELL_PX, MAX_CLUSTER_CELL_PX]", () => {
    expect(clampClusterCellPx(0)).toBe(MIN_CLUSTER_CELL_PX);
    expect(clampClusterCellPx(9999)).toBe(MAX_CLUSTER_CELL_PX);
    expect(clampClusterCellPx(60)).toBe(60);
  });

  it("clamps minCount to [MIN_CLUSTER_MIN_COUNT, MAX_CLUSTER_MIN_COUNT]", () => {
    expect(clampClusterMinCount(0)).toBe(MIN_CLUSTER_MIN_COUNT);
    expect(clampClusterMinCount(9999)).toBe(MAX_CLUSTER_MIN_COUNT);
    expect(clampClusterMinCount(7)).toBe(7);
  });

  it("falls back to defaults for a non-finite stored value instead of throwing", () => {
    saveHudConfig({ clustering: { cellPx: "not-a-number", minCount: undefined } });
    const config = loadHudConfig();
    expect(config.clustering).toEqual(DEFAULT_CLUSTER_CONFIG);
  });

  it("falls back to defaults when the stored clustering config is malformed", () => {
    saveHudConfig({ clustering: "not-an-object" });
    const config = loadHudConfig();
    expect(config.clustering).toEqual(DEFAULT_CLUSTER_CONFIG);
  });
});

describe("hudConfig — route/handle color palette", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("defaults to classic", () => {
    const config = loadHudConfig();
    expect(config.colorPalette).toBe("classic");
  });

  it("round-trips every valid stored palette id", () => {
    for (const id of ["muted", "classic", "colorblindSafe", "highContrast", "nightOps"]) {
      saveHudConfig({ colorPalette: id });
      expect(loadHudConfig().colorPalette).toBe(id);
    }
  });

  it("falls back to the default for an unrecognized stored value instead of throwing", () => {
    saveHudConfig({ colorPalette: "not-a-real-palette" });
    expect(loadHudConfig().colorPalette).toBe("classic");
  });
});
