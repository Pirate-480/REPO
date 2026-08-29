import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cesium", () => {
  class Cartesian3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    static fromDegrees(lng, lat, height = 0) { return new Cartesian3(lng, lat, height); }
    static distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }
  }
  class Cartesian2 {
    constructor(x, y) { this.x = x; this.y = y; }
  }
  class HeadingPitchRange {
    constructor(heading, pitch, range) { this.heading = heading; this.pitch = pitch; this.range = range; }
  }
  class BoundingSphere {
    static fromPoints(positions) {
      const distinctKeys = new Set(positions.map(p => `${p.x},${p.y},${p.z}`));
      return { center: positions[0], radius: distinctKeys.size > 1 ? 1000 : 0 };
    }
  }
  return {
    Cartesian3,
    Cartesian2,
    HeadingPitchRange,
    BoundingSphere,
    Matrix4: { IDENTITY: "IDENTITY_TRANSFORM" },
    Math: { toRadians: deg => deg * Math.PI / 180, toDegrees: rad => rad * 180 / Math.PI, EPSILON3: 1e-3 },
  };
});

const groundRenderHeightMeters = vi.fn(() => 0);
vi.mock("./cesiumInteraction.js", () => ({
  latLngToCartesian: (coords, height = 0) => ({ x: coords[1], y: coords[0], z: height }),
  groundRenderHeightMeters: (...args) => groundRenderHeightMeters(...args),
}));

import * as Cesium from "cesium";
import {
  initialColumbusView, focusCameraOnPoint, focusCameraOnGeometry, tiltAnchoredAtCenter,
  clampWorldPanTarget, enforceWorldPanBounds,
} from "./cesiumCamera.js";

function makeViewer(overrides = {}) {
  return {
    camera: {
      lookAt: vi.fn(),
      lookAtTransform: vi.fn(),
      flyToBoundingSphere: vi.fn(),
      setView: vi.fn(),
      getPickRay: vi.fn(() => "RAY"),
      pickEllipsoid: vi.fn(() => undefined),
      positionCartographic: { height: 6000, longitude: 0, latitude: 0 },
      position: new Cesium.Cartesian3(1, 2, 3),
      positionWC: new Cesium.Cartesian3(0, 0, 10000),
      heading: 0.25,
      pitch: -0.7,
      roll: 0,
      frustum: { fovy: Math.PI / 3, aspectRatio: 800 / 600 },
      ...overrides.camera,
    },
    scene: {
      canvas: { clientWidth: 800, clientHeight: 600 },
      globe: { pick: vi.fn(() => undefined), ellipsoid: "ELLIPSOID" },
      ...overrides.scene,
    },
  };
}

beforeEach(() => {
  groundRenderHeightMeters.mockReset().mockReturnValue(0);
});

describe("initialColumbusView", () => {
  it("frames the target with lookAt and resets the transform to IDENTITY", () => {
    const viewer = makeViewer();
    initialColumbusView(viewer, { latitude: 39, longitude: 35, rangeMeters: 650000, pitch: -1.2 });

    expect(viewer.camera.lookAt).toHaveBeenCalledTimes(1);
    const [target, hpr] = viewer.camera.lookAt.mock.calls[0];
    expect(target).toEqual({ x: 35, y: 39, z: 0 });
    expect(hpr).toMatchObject({ heading: 0, pitch: -1.2, range: 650000 });
    expect(viewer.camera.lookAtTransform).toHaveBeenCalledWith("IDENTITY_TRANSFORM");
  });
});

describe("focusCameraOnPoint", () => {
  it("does nothing without a viewer", () => {
    expect(() => focusCameraOnPoint(null, [39, 35])).not.toThrow();
  });

  it("derives range from the camera's current height so zoom is preserved", () => {
    const viewer = makeViewer({ camera: { positionCartographic: { height: 6000 } } });
    focusCameraOnPoint(viewer, [39, 35]);

    const [target, hpr] = viewer.camera.lookAt.mock.calls[0];
    expect(target).toEqual({ x: 35, y: 39, z: 0 });
    // height / sin(45deg) == 6000 / 0.70710678
    expect(hpr.range).toBeCloseTo(6000 / Math.sin(Math.PI / 4), 3);
    expect(viewer.camera.lookAtTransform).toHaveBeenCalledWith("IDENTITY_TRANSFORM");
  });

  it("clamps a derived range to the configured min/max envelope", () => {
    const viewer = makeViewer({ camera: { positionCartographic: { height: 100_000_000 } } });
    focusCameraOnPoint(viewer, [39, 35]);
    const [, hpr] = viewer.camera.lookAt.mock.calls[0];
    expect(hpr.range).toBe(400_000); // CAMERA_CONFIG.maxCenterRangeMeters
  });

  it("passes an explicit range through unclamped", () => {
    const viewer = makeViewer();
    focusCameraOnPoint(viewer, [39, 35], { range: 999_999 });
    const [, hpr] = viewer.camera.lookAt.mock.calls[0];
    expect(hpr.range).toBe(999_999);
  });

  // Regression: an airborne aircraft has no altitude in its plain [lat,lng]
  // coords — without targetHeightMeters this always framed the GROUND point
  // directly beneath it, so the gap between the camera's crosshair and the
  // aircraft's own (real-altitude) billboard grew with every meter climbed.
  it("targets the real altitude when targetHeightMeters is given, instead of ground height", () => {
    const viewer = makeViewer({ camera: { positionCartographic: { height: 6000 } } });
    focusCameraOnPoint(viewer, [39, 35], { targetHeightMeters: 450 });
    const [target, hpr] = viewer.camera.lookAt.mock.calls[0];
    expect(target).toEqual({ x: 35, y: 39, z: 450 });
    // The range basis also uses targetHeight instead of ground height.
    expect(hpr.range).toBeCloseTo((6000 - 450) / Math.sin(Math.PI / 4), 3);
  });

  it("falls back to ground height when targetHeightMeters is not finite", () => {
    const viewer = makeViewer();
    focusCameraOnPoint(viewer, [39, 35], { targetHeightMeters: null });
    const [target] = viewer.camera.lookAt.mock.calls[0];
    expect(target.z).toBe(0);
  });

  it("widens an auto-derived range by rangeMultiplier, then clamps", () => {
    const viewer = makeViewer({ camera: { positionCartographic: { height: 6000 } } });
    focusCameraOnPoint(viewer, [39, 35], { rangeMultiplier: 2 });
    const [, hpr] = viewer.camera.lookAt.mock.calls[0];
    expect(hpr.range).toBeCloseTo((6000 / Math.sin(Math.PI / 4)) * 2, 3);
  });

  it("never applies rangeMultiplier to an explicit range", () => {
    const viewer = makeViewer();
    focusCameraOnPoint(viewer, [39, 35], { range: 5000, rangeMultiplier: 3 });
    const [, hpr] = viewer.camera.lookAt.mock.calls[0];
    expect(hpr.range).toBe(5000);
  });
});

describe("focusCameraOnGeometry", () => {
  it("delegates a single point to focusCameraOnPoint", () => {
    const viewer = makeViewer();
    focusCameraOnGeometry(viewer, [39, 35]);
    expect(viewer.camera.lookAt).toHaveBeenCalledTimes(1);
    expect(viewer.camera.flyToBoundingSphere).not.toHaveBeenCalled();
  });

  it("flies to a bounding sphere for genuinely distinct points, fit to the camera's actual FOV/aspect", () => {
    const viewer = makeViewer();
    focusCameraOnGeometry(viewer, [[39, 35], [40, 36]]);
    expect(viewer.camera.lookAtTransform).toHaveBeenCalledWith("IDENTITY_TRANSFORM");
    expect(viewer.camera.flyToBoundingSphere).toHaveBeenCalledTimes(1);
    const [bounds, options] = viewer.camera.flyToBoundingSphere.mock.calls[0];
    expect(bounds.radius).toBe(1000);
    // Replicates Cesium's own flyToBoundingSphere auto-fit formula (radius /
    // tan(half-fovy), widened for aspect ratio) with the module's padding
    // factor on top — see cesiumCamera.js#focusCameraOnGeometry.
    const tanPhi = Math.tan(viewer.camera.frustum.fovy / 2);
    const tanTheta = viewer.camera.frustum.aspectRatio * tanPhi;
    const expectedRange = Math.max(1000 / tanTheta, 1000 / tanPhi) * 1.25;
    expect(options.offset.range).toBeCloseTo(expectedRange, 6);
  });

  it("clamps the fit range to the configured max zoom envelope", () => {
    // An extremely narrow FOV would compute a fit range far past the
    // configured ceiling without this clamp (a manually-supplied
    // offset.range bypasses Cesium's own internal clamp, done here instead).
    const viewer = makeViewer({ camera: { frustum: { fovy: 0.0001, aspectRatio: 800 / 600 } } });
    focusCameraOnGeometry(viewer, [[39, 35], [40, 36]]);
    expect(viewer.camera.flyToBoundingSphere).toHaveBeenCalledTimes(1);
    const [, options] = viewer.camera.flyToBoundingSphere.mock.calls[0];
    expect(options.offset.range).toBe(16_000_000); // CAMERA_CONFIG.maximumZoomDistanceMeters
  });

  it("falls back to a point focus for a degenerate (zero-radius) sphere", () => {
    const viewer = makeViewer();
    focusCameraOnGeometry(viewer, [[39, 35], [39, 35]]);
    expect(viewer.camera.flyToBoundingSphere).not.toHaveBeenCalled();
    expect(viewer.camera.lookAt).toHaveBeenCalledTimes(1);
  });

  it("ignores non-finite points and no-ops if none remain valid", () => {
    const viewer = makeViewer();
    focusCameraOnGeometry(viewer, [[NaN, 35], [39, undefined]]);
    expect(viewer.camera.lookAt).not.toHaveBeenCalled();
    expect(viewer.camera.flyToBoundingSphere).not.toHaveBeenCalled();
  });
});

describe("tiltAnchoredAtCenter", () => {
  it("anchors to the terrain point under screen-center when one is found", () => {
    const groundPoint = new Cesium.Cartesian3(0, 0, 0);
    const viewer = makeViewer({ scene: { globe: { pick: vi.fn(() => groundPoint) } } });

    tiltAnchoredAtCenter(viewer, -0.9, 0.3);

    expect(viewer.camera.lookAt).toHaveBeenCalledTimes(1);
    const [target, hpr] = viewer.camera.lookAt.mock.calls[0];
    expect(target).toBe(groundPoint);
    expect(hpr).toMatchObject({ heading: 0.3, pitch: -0.9, range: 10000 });
    expect(viewer.camera.lookAtTransform).toHaveBeenCalledWith("IDENTITY_TRANSFORM");
    expect(viewer.camera.setView).not.toHaveBeenCalled();
  });

  it("falls back to pivoting around the eye when screen-center hits open sky", () => {
    const viewer = makeViewer(); // globe.pick and pickEllipsoid both return undefined
    tiltAnchoredAtCenter(viewer, -0.9);

    expect(viewer.camera.lookAt).not.toHaveBeenCalled();
    expect(viewer.camera.setView).toHaveBeenCalledWith({
      destination: viewer.camera.position,
      orientation: { heading: viewer.camera.heading, pitch: -0.9, roll: 0 },
    });
  });

  // Regression tests: a real Cesium pick can return a Cartesian3 that LOOKS
  // present but carries a NaN component — observed at steep pitch near the
  // edge of loaded terrain/globe data (a near-grazing-incidence ray
  // intersection is numerically unstable). camera.lookAt has no validation
  // of its own, so a NaN groundPoint/range used to silently produce a NaN
  // camera transform — corrupting the camera such that EVERY later
  // Camera.computeViewRectangle call (GraticuleLayer, imageryPrefetch,
  // AirportLayer, AirspaceLayer — all called every frame or on every camera
  // change) started throwing, an uncaught error loop triggered by nothing
  // more than holding the tilt key through a steep angle.
  it("falls back to pivoting around the eye when the ground pick returns a NaN component", () => {
    const nanPoint = new Cesium.Cartesian3(NaN, 0, 0);
    const viewer = makeViewer({ scene: { globe: { pick: vi.fn(() => nanPoint) } } });

    tiltAnchoredAtCenter(viewer, -0.9, 0.3);

    expect(viewer.camera.lookAt).not.toHaveBeenCalled();
    expect(viewer.camera.setView).toHaveBeenCalledWith({
      destination: viewer.camera.position,
      orientation: { heading: 0.3, pitch: -0.9, roll: 0 },
    });
  });

  it("falls back to pivoting around the eye when the resulting range is degenerate (camera sitting on the ground point)", () => {
    const groundPoint = new Cesium.Cartesian3(0, 0, 10000); // same as camera.positionWC below
    const viewer = makeViewer({
      camera: { positionWC: new Cesium.Cartesian3(0, 0, 10000) },
      scene: { globe: { pick: vi.fn(() => groundPoint) } },
    });

    tiltAnchoredAtCenter(viewer, -0.9);

    expect(viewer.camera.lookAt).not.toHaveBeenCalled();
    expect(viewer.camera.setView).toHaveBeenCalled();
  });
});

describe("clampWorldPanTarget", () => {
  const bounds = {
    worldPanMinLongitudeDeg: -180, worldPanMaxLongitudeDeg: 180,
    worldPanMinLatitudeDeg: -85, worldPanMaxLatitudeDeg: 85,
  };

  it("passes a target already inside bounds through unchanged", () => {
    expect(clampWorldPanTarget(35, 39, bounds)).toEqual({ longitude: 35, latitude: 39 });
  });

  it("clamps longitude past the east/west edge", () => {
    expect(clampWorldPanTarget(190, 10, bounds)).toEqual({ longitude: 180, latitude: 10 });
    expect(clampWorldPanTarget(-190, 10, bounds)).toEqual({ longitude: -180, latitude: 10 });
  });

  it("clamps latitude past the north/south edge", () => {
    expect(clampWorldPanTarget(35, 90, bounds)).toEqual({ longitude: 35, latitude: 85 });
    expect(clampWorldPanTarget(35, -90, bounds)).toEqual({ longitude: 35, latitude: -85 });
  });
});

describe("enforceWorldPanBounds", () => {
  it("does nothing when the camera's ground target is already inside bounds", () => {
    const viewer = makeViewer({
      camera: { positionCartographic: { height: 6000, longitude: Cesium.Math.toRadians(35), latitude: Cesium.Math.toRadians(39) } },
    });
    enforceWorldPanBounds(viewer);
    expect(viewer.camera.setView).not.toHaveBeenCalled();
  });

  it("snaps the ground target back inside bounds while preserving height/heading/pitch/roll", () => {
    const viewer = makeViewer({
      camera: {
        positionCartographic: { height: 9_000_000, longitude: Cesium.Math.toRadians(190), latitude: Cesium.Math.toRadians(39) },
        heading: 1.1, pitch: -0.8, roll: 0.05,
      },
    });
    enforceWorldPanBounds(viewer);
    expect(viewer.camera.setView).toHaveBeenCalledTimes(1);
    const [options] = viewer.camera.setView.mock.calls[0];
    expect(options.destination).toEqual({ x: 180, y: 39, z: 9_000_000 });
    expect(options.orientation).toEqual({ heading: 1.1, pitch: -0.8, roll: 0.05 });
  });
});
