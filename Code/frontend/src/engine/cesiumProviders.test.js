import { describe, expect, it, vi } from "vitest";
import { applyTerrainAwareCameraSettings, destroyProvider, requiresImageryAttribution } from "./cesiumProviders.js";
import { CAMERA_CONFIG } from "../config/index.js";

describe("applyTerrainAwareCameraSettings", () => {
  it("bounds both zoom-in and zoom-out on the screenSpaceCameraController", () => {
    const ctrl = {};
    const viewer = { scene: { screenSpaceCameraController: ctrl, globe: {} } };
    applyTerrainAwareCameraSettings(viewer);
    expect(ctrl.minimumZoomDistance).toBe(CAMERA_CONFIG.minimumZoomDistanceMeters);
    // Columbus View's map plane is finite — without this, zooming out kept
    // going past the plane's edge into empty space (see CAMERA_CONFIG's
    // maximumZoomDistanceMeters comment).
    expect(ctrl.maximumZoomDistance).toBe(CAMERA_CONFIG.maximumZoomDistanceMeters);
    expect(ctrl.maximumZoomDistance).toBeGreaterThan(ctrl.minimumZoomDistance);
  });
});

describe("destroyProvider", () => {
  it("destroys a provider that implements destroy() and isn't already destroyed", () => {
    const provider = { destroy: vi.fn(), isDestroyed: () => false };
    destroyProvider(provider);
    expect(provider.destroy).toHaveBeenCalledTimes(1);
  });

  it("does not call destroy() again on an already-destroyed provider", () => {
    const provider = { destroy: vi.fn(), isDestroyed: () => true };
    destroyProvider(provider);
    expect(provider.destroy).not.toHaveBeenCalled();
  });

  it("does nothing for a provider type with no destroy() method", () => {
    expect(() => destroyProvider({})).not.toThrow();
  });

  it("does nothing for a null/undefined provider", () => {
    expect(() => destroyProvider(null)).not.toThrow();
    expect(() => destroyProvider(undefined)).not.toThrow();
  });
});

describe("requiresImageryAttribution", () => {
  it("requires attribution for locally mirrored EOX tiles despite zero network calls", () => {
    expect(requiresImageryAttribution("local")).toBe(true);
  });

  it("requires attribution for the online Google fallback", () => {
    expect(requiresImageryAttribution("online")).toBe(true);
  });

  it("does not require attribution for Cesium's own bundled NaturalEarthII fallback", () => {
    expect(requiresImageryAttribution("bundled-offline")).toBe(false);
    expect(requiresImageryAttribution("online-unavailable")).toBe(false);
  });

  it("does not require attribution before any tier has resolved", () => {
    expect(requiresImageryAttribution(null)).toBe(false);
    expect(requiresImageryAttribution(undefined)).toBe(false);
  });
});
