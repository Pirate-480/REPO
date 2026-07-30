import * as Cesium from "cesium";

const MIN_LATITUDE = -85;
const MAX_LATITUDE = 85;
const MIN_SPAN_DEGREES = 0.02;
const DEFAULT_LATITUDE_SPAN_DEGREES = 5;
const DEFAULT_LONGITUDE_SPAN_DEGREES = 7;
const MIN_PITCH = Cesium.Math.toRadians(-85);
const MAX_PITCH = Cesium.Math.toRadians(-25);

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function validCoordinates(coordinates) {
  return Array.isArray(coordinates)
    && Number.isFinite(Number(coordinates[0]))
    && Number.isFinite(Number(coordinates[1]));
}

function cameraOrientation(camera) {
  return {
    heading: Number.isFinite(camera.heading) ? camera.heading : 0,
    pitch: clamp(Number.isFinite(camera.pitch) ? camera.pitch : Cesium.Math.toRadians(-60), MIN_PITCH, MAX_PITCH),
    roll: 0,
  };
}

function spansForCurrentView(viewer) {
  const rectangle = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
  if (!rectangle) {
    return { latitude: DEFAULT_LATITUDE_SPAN_DEGREES, longitude: DEFAULT_LONGITUDE_SPAN_DEGREES };
  }

  const latitude = Cesium.Math.toDegrees(rectangle.north - rectangle.south);
  const longitude = Cesium.Math.toDegrees(Cesium.Rectangle.computeWidth(rectangle));
  return {
    latitude: Number.isFinite(latitude) ? Math.max(latitude, MIN_SPAN_DEGREES) : DEFAULT_LATITUDE_SPAN_DEGREES,
    longitude: Number.isFinite(longitude) ? Math.max(longitude, MIN_SPAN_DEGREES) : DEFAULT_LONGITUDE_SPAN_DEGREES,
  };
}

function rectangleAround([latitude, longitude], latitudeSpan, longitudeSpan) {
  const halfLatitude = latitudeSpan / 2;
  const halfLongitude = longitudeSpan / 2;
  return Cesium.Rectangle.fromDegrees(
    longitude - halfLongitude,
    clamp(latitude - halfLatitude, MIN_LATITUDE, MAX_LATITUDE),
    longitude + halfLongitude,
    clamp(latitude + halfLatitude, MIN_LATITUDE, MAX_LATITUDE),
  );
}

export function setInitialColumbusView(viewer, initialView) {
  const latitudeSpan = Math.max(DEFAULT_LATITUDE_SPAN_DEGREES, initialView.rangeMeters / 111_320);
  const longitudeSpan = latitudeSpan * 1.35;
  viewer.camera.setView({
    destination: rectangleAround([initialView.latitude, initialView.longitude], latitudeSpan, longitudeSpan),
    orientation: { heading: 0, pitch: Cesium.Math.toRadians(-70), roll: 0 },
  });
}

export function focusColumbusPoint(viewer, coordinates) {
  if (!viewer || !validCoordinates(coordinates)) return;
  const span = spansForCurrentView(viewer);
  viewer.camera.setView({
    destination: rectangleAround(coordinates, span.latitude, span.longitude),
    orientation: cameraOrientation(viewer.camera),
  });
}

export function fitColumbusGeometry(viewer, coordinates, duration = 0.55) {
  const points = (Array.isArray(coordinates?.[0]) ? coordinates : [coordinates])
    .filter(validCoordinates)
    .map(([latitude, longitude]) => Cesium.Cartographic.fromDegrees(longitude, latitude));
  if (points.length === 0) return;
  if (points.length === 1) {
    focusColumbusPoint(viewer, coordinates);
    return;
  }

  const bounds = Cesium.Rectangle.fromCartographicArray(points);
  const latitudePad = Math.max(Cesium.Math.toRadians(0.01), (bounds.north - bounds.south) * 0.14);
  const longitudePad = Math.max(Cesium.Math.toRadians(0.01), Cesium.Rectangle.computeWidth(bounds) * 0.14);
  const padded = new Cesium.Rectangle(
    bounds.west - longitudePad,
    clamp(bounds.south - latitudePad, Cesium.Math.toRadians(MIN_LATITUDE), Cesium.Math.toRadians(MAX_LATITUDE)),
    bounds.east + longitudePad,
    clamp(bounds.north + latitudePad, Cesium.Math.toRadians(MIN_LATITUDE), Cesium.Math.toRadians(MAX_LATITUDE)),
  );
  viewer.camera.flyTo({ destination: padded, orientation: cameraOrientation(viewer.camera), duration });
}

export function setColumbusTilt(viewer, pitch) {
  if (!viewer) return;
  viewer.camera.setView({
    destination: Cesium.Cartesian3.clone(viewer.camera.position),
    orientation: { ...cameraOrientation(viewer.camera), pitch: clamp(pitch, MIN_PITCH, MAX_PITCH) },
    // camera.position is already in the Columbus projected scene frame.
    convert: false,
  });
}
