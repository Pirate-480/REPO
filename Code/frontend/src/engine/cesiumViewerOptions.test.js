import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cesium", () => {
  class GeographicProjection {
    constructor(ellipsoid) { this.ellipsoid = ellipsoid; }
  }
  return {
    SceneMode: { COLUMBUS_VIEW: "COLUMBUS_VIEW" },
    CameraEventType: { MIDDLE_DRAG: "MIDDLE_DRAG" },
    Ellipsoid: { WGS84: "WGS84_ELLIPSOID" },
    GeographicProjection,
  };
});

import {
  COLUMBUS_SCENE_MODE,
  columbusMapProjection,
  applyColumbusTranslateController,
  logColumbusDiagnostics,
} from "./cesiumViewerOptions.js";

describe("Columbus viewer-options contract", () => {
  it("exposes the single fixed scene-mode constant", () => {
    expect(COLUMBUS_SCENE_MODE).toBe("COLUMBUS_VIEW");
  });

  it("mints a fresh projection instance per call (never a shared singleton)", () => {
    const a = columbusMapProjection();
    const b = columbusMapProjection();
    expect(a).not.toBe(b);
    expect(a.ellipsoid).toBe("WGS84_ELLIPSOID");
  });

  it("configures native Columbus translation on the screenSpaceCameraController", () => {
    const ctrl = { enableTranslate: false, translateEventTypes: [], inertiaTranslate: 0.8 };
    const viewer = { scene: { screenSpaceCameraController: ctrl } };
    applyColumbusTranslateController(viewer);
    expect(ctrl.enableTranslate).toBe(true);
    expect(ctrl.translateEventTypes).toEqual(["MIDDLE_DRAG"]);
    expect(ctrl.inertiaTranslate).toBe(0);
  });

  describe("logColumbusDiagnostics", () => {
    afterEach(() => vi.restoreAllMocks());

    it("does not throw and logs nothing for a missing viewer", () => {
      const spy = vi.spyOn(console, "info").mockImplementation(() => {});
      expect(() => logColumbusDiagnostics(null, null)).not.toThrow();
      expect(spy).not.toHaveBeenCalled();
    });

    it("reports actual scene mode, projection, and resolved map source in dev", () => {
      const spy = vi.spyOn(console, "info").mockImplementation(() => {});
      const viewer = {
        scene: {
          mode: "COLUMBUS_VIEW",
          mapProjection: columbusMapProjection(),
        },
      };
      logColumbusDiagnostics(viewer, { imagery: "online", terrain: { tier: "global-real-terrain" } });
      expect(spy).toHaveBeenCalledWith("[cesium/columbus]", expect.objectContaining({
        sceneMode: "COLUMBUS_VIEW",
        projection: "GeographicProjection",
        imageryTier: "online",
        terrainTier: "global-real-terrain",
      }));
    });
  });
});
