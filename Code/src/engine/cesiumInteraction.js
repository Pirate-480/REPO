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

// Picks the ground [lat,lng] under a screen position via direct
// ray/ellipsoid intersection. This project always uses a flat
// EllipsoidTerrainProvider (no real elevation data — see the map-style
// architecture docs), so `camera.pickEllipsoid` is the correct tool here:
// it's pure geometry against the ellipsoid shape itself, with no
// dependency on the globe's rendered/loaded tile state. (An earlier version
// of this used `scene.globe.pick`, which intersects against the globe's
// currently rendered surface tiles instead of the ellipsoid directly — that
// dependency on render/tile state made it unreliable in at least one tested
// environment, failing to pick anything even with tiles reportedly loaded.
// Since this project has no real terrain to sample in the first place,
// there was no actual reason to depend on rendered-tile state here.)
export function pickGroundLatLng(viewer, screenPos) {
  const cartesian = viewer.camera.pickEllipsoid(screenPos, viewer.scene.globe.ellipsoid);
  if (!cartesian) return null;
  const result = cartesianToLatLng(cartesian);
  return result ? [result[0], result[1]] : null;
}

export function worldToWindowPx(viewer, cartesian) {
  const pos = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, cartesian);
  if (!pos || Number.isNaN(pos.x) || Number.isNaN(pos.y)) return null;
  return { x: pos.x, y: pos.y };
}
