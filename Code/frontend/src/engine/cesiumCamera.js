// engine/cesiumCamera.js
// Columbus-specific camera framing helpers shared by the operational viewer
// (hooks/useCesiumViewer.js), MapWindow.jsx's Center/Follow/multi-point focus
// actions, and hooks/useCameraTiltControl.js. Kept separate from
// engine/cesiumInteraction.js (picking and read-only world/screen
// conversion) because this module actually mutates camera state.
//
// Every helper here uses camera.lookAt + lookAtTransform(IDENTITY) rather
// than camera.setView with a raw position/orientation — lookAt derives the
// eye position FROM the target point, so the target stays framed regardless
// of pitch (a steep pitch with setView can push the target off the bottom of
// the frustum — see useCesiumViewer.js's header comment). lookAt leaves the
// camera in a target-relative transform; every helper below resets it to
// IDENTITY before returning so world-frame code elsewhere (Cesium's own
// wheel-zoom math, collision detection) keeps working correctly.

import * as Cesium from "cesium";
import { latLngToCartesian, groundRenderHeightMeters } from "./cesiumInteraction.js";
import { CAMERA_CONFIG } from "../config/index.js";

const DEFAULT_FOCUS_PITCH = Cesium.Math.toRadians(-45);

// One-time initial framing at viewer construction — see
// hooks/useCesiumViewer.js. `pitch` is required (no default) so every call
// site states its own intended tilt explicitly rather than inheriting one
// implicitly from this module.
export function initialColumbusView(viewer, { latitude, longitude, rangeMeters, heading = 0, pitch }) {
  viewer.camera.lookAt(
    Cesium.Cartesian3.fromDegrees(longitude, latitude, 0),
    new Cesium.HeadingPitchRange(heading, pitch, rangeMeters),
  );
  viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
}

// Range is derived from the camera's CURRENT ellipsoid height (converted to
// an equivalent range at this call's pitch) rather than a hardcoded value,
// so it preserves whatever zoom the operator already set instead of
// resetting it. This matters most for Follow, which re-invokes this every
// engine tick (~30Hz) — a hardcoded range would compound and snap zoom back
// to a fixed level within a fraction of a second.
//
// options.targetHeightMeters: the point's actual ABSOLUTE height (ellipsoid
// meters), when known — e.g. an airborne aircraft's real altitude (see
// engine/cesiumInteraction.js#aircraftDisplayHeight, used by MapWindow.jsx's
// Follow/Center-on-aircraft). Every other call site (zones, GCS positions,
// routes, targets) has no meaningful altitude and omits this, so this
// defaults to the terrain surface height exactly as before. Without it, an
// airborne target was always framed at GROUND level directly beneath it —
// as the aircraft climbed, the on-screen gap between the camera's ground
// crosshair and the aircraft's own (real-altitude) billboard grew larger
// and larger, which read as "the follow camera is late/behind the plane",
// worse the faster/higher it climbed (e.g. right after takeoff).
export function focusCameraOnPoint(viewer, coords, options = {}) {
  if (!viewer) return;
  const groundHeight = groundRenderHeightMeters(viewer, coords) ?? 0;
  const targetHeight = Number.isFinite(options.targetHeightMeters) ? options.targetHeightMeters : groundHeight;
  const pitch = options.pitch ?? DEFAULT_FOCUS_PITCH;
  let range = options.range;
  if (!Number.isFinite(range)) {
    const currentHeight = viewer.camera.positionCartographic?.height;
    range = Number.isFinite(currentHeight)
      ? (currentHeight - targetHeight) / Math.sin(Math.abs(pitch))
      : CAMERA_CONFIG.defaultCenterRangeMeters;
    // Only applied to the auto-derived range, never to an explicit
    // options.range — a caller that names an exact distance means exactly
    // that. Used by Follow (see MapWindow.jsx) to widen the shot as the
    // followed aircraft's own speed increases, clamped within the same
    // zoom envelope as every other range here.
    if (Number.isFinite(options.rangeMultiplier)) range *= options.rangeMultiplier;
    range = Math.min(CAMERA_CONFIG.maxCenterRangeMeters, Math.max(CAMERA_CONFIG.minCenterRangeMeters, range));
  }
  viewer.camera.lookAt(
    latLngToCartesian(coords, targetHeight),
    new Cesium.HeadingPitchRange(options.heading ?? 0, pitch, range),
  );
  viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
}

// Headroom applied on top of the exact FOV-fit range below, so a shape's
// bounding sphere doesn't touch the very edge of the viewport — there's
// always a docked side panel (and sometimes a details popup) overlapping
// part of the canvas, not accounted for by the frustum math itself.
const GEOMETRY_FOCUS_PADDING = 1.25;

// Multi-point geometry focus (route/zone/selection framing). Falls back to
// focusCameraOnPoint for a single point or a degenerate (zero-radius)
// bounding sphere — flyToBoundingSphere's offset math divides by radius, so
// a collapsed sphere (all points coincide, or a floating-point coincidence)
// must never reach it.
export function focusCameraOnGeometry(viewer, coordinates, options = {}) {
  if (!viewer) return;
  const points = Array.isArray(coordinates?.[0]) ? coordinates : [coordinates];
  const validPoints = points.filter(point =>
    Array.isArray(point) && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1]))
  );
  if (validPoints.length === 0) return;
  if (validPoints.length === 1) {
    focusCameraOnPoint(viewer, validPoints[0], options);
    return;
  }

  const positions = validPoints.map(point =>
    latLngToCartesian(point, groundRenderHeightMeters(viewer, point) ?? 0)
  );
  const bounds = Cesium.BoundingSphere.fromPoints(positions);
  if (!(bounds.radius > 0)) {
    focusCameraOnPoint(viewer, validPoints[0], options);
    return;
  }
  viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  // A flat multiple of the bounding sphere's radius has no relationship to
  // how much of the screen a given range actually covers — it under-framed
  // some shapes (parts left outside the viewport, exactly "zoom level isn't
  // set to contain the whole shape") and over-zoomed others, depending on the
  // shape's aspect versus the canvas's actual field of view/aspect ratio.
  // This replicates Cesium's own flyToBoundingSphere auto-fit formula
  // (triggered internally when offset.range is 0/undefined) so a fixed
  // padding factor can be layered on top of an otherwise exact fit, then
  // clamps to the same zoom envelope the screenSpaceCameraController already
  // enforces everywhere else (Cesium's own auto-fit path applies this same
  // clamp; a manually-supplied range bypasses it, so it's redone here).
  const frustum = viewer.camera.frustum;
  const tanPhi = Math.tan(frustum.fovy * 0.5);
  const tanTheta = frustum.aspectRatio * tanPhi;
  const fitRange = Math.max(bounds.radius / tanTheta, bounds.radius / tanPhi) * GEOMETRY_FOCUS_PADDING;
  const range = Math.min(
    CAMERA_CONFIG.maximumZoomDistanceMeters,
    Math.max(CAMERA_CONFIG.minimumZoomDistanceMeters, fitRange),
  );
  viewer.camera.flyToBoundingSphere(bounds, {
    duration: options.duration ?? 0.55,
    offset: new Cesium.HeadingPitchRange(options.heading ?? 0, options.pitch ?? DEFAULT_FOCUS_PITCH, range),
  });
}

// Tilts around the ground point currently under screen-center instead of
// pivoting around the camera's own eye. A raw
// camera.setView({destination: camera.position, orientation}) keeps the EYE
// fixed and reorients around it — the ground point the operator was looking
// at slides away as pitch changes. This anchors the same way Center/Follow
// do (lookAt + identity reset), so tilt and Center/Follow share one "what
// stays fixed" model.
// A Cesium pick can return a Cartesian3 that LOOKS present but carries a NaN
// component — observed at steep pitch near the edge of loaded terrain/globe
// data, where a near-grazing-incidence ray intersection is numerically
// unstable. camera.lookAt below has no validation of its own: a NaN
// groundPoint/range silently produces a NaN camera transform, which then
// makes EVERY later Camera.computeViewRectangle call throw (GraticuleLayer/
// imageryPrefetch/AirportLayer/AirspaceLayer all call it every frame or on
// every camera change — see cesiumInteraction.js#safeComputeViewRectangle,
// which guards THOSE call sites, but the real fix is to never hand lookAt a
// broken transform in the first place). Holding the tilt key through a
// steep angle was enough to trigger this — an uncaught, screen-flooding
// error loop with no user action beyond normal tilting.
function isFiniteCartesian3(c) {
  return c != null && Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z);
}

export function tiltAnchoredAtCenter(viewer, nextPitch, nextHeading) {
  const canvas = viewer.scene.canvas;
  const center = new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2);
  const ray = viewer.camera.getPickRay(center);
  const groundPoint = (ray && viewer.scene.globe.pick(ray, viewer.scene))
    ?? viewer.camera.pickEllipsoid(center, viewer.scene.globe.ellipsoid);
  const range = isFiniteCartesian3(groundPoint)
    ? Cesium.Cartesian3.distance(viewer.camera.positionWC, groundPoint)
    : NaN;

  if (!isFiniteCartesian3(groundPoint) || !Number.isFinite(range) || range < Cesium.Math.EPSILON3) {
    // Open sky under screen-center (steep pitch over an unloaded/off-map
    // area), or a pick that came back numerically degenerate (see above) —
    // nothing usable to anchor to either way. Falls back to pivoting around
    // the eye, matching the pre-Columbus behavior for this edge case.
    viewer.camera.setView({
      destination: viewer.camera.position,
      orientation: { heading: nextHeading ?? viewer.camera.heading, pitch: nextPitch, roll: 0 },
    });
    return;
  }

  viewer.camera.lookAt(
    groundPoint,
    new Cesium.HeadingPitchRange(nextHeading ?? viewer.camera.heading, nextPitch, range),
  );
  viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
}

// Pure clamp math — kept separate from the Cesium-wiring function below so
// it's unit-testable without a live viewer/canvas.
export function clampWorldPanTarget(longitudeDeg, latitudeDeg, bounds = CAMERA_CONFIG) {
  return {
    longitude: Math.min(
      bounds.worldPanMaxLongitudeDeg,
      Math.max(bounds.worldPanMinLongitudeDeg, longitudeDeg),
    ),
    latitude: Math.min(
      bounds.worldPanMaxLatitudeDeg,
      Math.max(bounds.worldPanMinLatitudeDeg, latitudeDeg),
    ),
  };
}

// Keeps the camera's ground target from panning past the edge of Columbus
// View's finite, non-wrapping map plane (see config/index.js's
// worldPanMin/MaxLongitude/LatitudeDeg comment). Deliberately reads/writes
// through camera.positionCartographic and Cartesian3.fromDegrees — both
// already do Cesium's own internal Columbus View axis conversion (confirmed
// by reading Cesium's own source: positionCartographic derives from
// positionWC via a mode-aware ENU remap, not a naive x/y/z read), so this
// never needs to know or assume Columbus View's internal (rotated) camera
// axis convention itself. Only longitude/latitude are corrected — height,
// heading, pitch, and roll are read back and passed through UNCHANGED, so
// hitting a pan boundary only stops further motion in that direction
// (a "wall"), it never resets zoom or look direction.
//
// Call every frame (scene.postRender) rather than only on camera.changed —
// changed only fires once movement crosses Cesium's own internal
// percentageChanged threshold, which is too coarse to hold a firm boundary
// during a slow drag right at the edge.
export function enforceWorldPanBounds(viewer) {
  const carto = viewer.camera.positionCartographic;
  if (!carto) return;
  const longitudeDeg = Cesium.Math.toDegrees(carto.longitude);
  const latitudeDeg = Cesium.Math.toDegrees(carto.latitude);
  const clamped = clampWorldPanTarget(longitudeDeg, latitudeDeg);
  if (clamped.longitude === longitudeDeg && clamped.latitude === latitudeDeg) return;

  viewer.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(clamped.longitude, clamped.latitude, carto.height),
    orientation: {
      heading: viewer.camera.heading,
      pitch: viewer.camera.pitch,
      roll: viewer.camera.roll,
    },
  });
}
