import * as Cesium from "cesium";

// Bridges Cesium's [lng,lat] world convention with the rest of the app's
// [lat,lng] convention, and centralizes ground-picking so it lives in one place.

export function latLngToCartesian([lat, lng], altMeters = 0) {
  return Cesium.Cartesian3.fromDegrees(lng, lat, altMeters);
}

export function cartesianToLatLng(cartesian) {
  const carto = Cesium.Cartographic.fromCartesian(cartesian);
  if (!carto) return null;
  return [Cesium.Math.toDegrees(carto.latitude), Cesium.Math.toDegrees(carto.longitude), carto.height];
}

// Picks the ground [lat,lng] under a screen position, using ellipsoid
// intersection (works with the flat EllipsoidTerrainProvider used for the
// tilted 2.5D view — no terrain sampling round-trip needed).
export function pickGroundLatLng(viewer, screenPos) {
  const ray = viewer.camera.getPickRay(screenPos);
  if (!ray) return null;
  const cartesian = viewer.scene.globe.pick(ray, viewer.scene);
  if (!cartesian) return null;
  const result = cartesianToLatLng(cartesian);
  return result ? [result[0], result[1]] : null;
}

export function worldToWindowPx(viewer, cartesian) {
  const pos = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, cartesian);
  if (!pos || Number.isNaN(pos.x) || Number.isNaN(pos.y)) return null;
  return { x: pos.x, y: pos.y };
}
