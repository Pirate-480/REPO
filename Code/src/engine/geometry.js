// Pure geometry helpers — no React/Cesium dependency. Coordinates are
// [lat, lng] pairs in degrees unless noted. Distances/areas in meters/m².

const EARTH_RADIUS_M = 6371000;
function toRad(d) {
  return (d * Math.PI) / 180;
}

// Haversine — real-world distance between two [lat,lng] points (PRD RUL-002).
export function haversineMeters(a, b) {
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const la1 = toRad(a[0]);
  const la2 = toRad(b[0]);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Total length of a polyline (PRD DRW-005 / RUL-002).
export function polylineLengthMeters(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversineMeters(points[i - 1], points[i]);
  return total;
}

// Polygon area (m²) via local equirectangular projection + shoelace formula.
// Accurate at regional/km scale (PRD RUL-003 / DRW-012).
export function polygonAreaM2(points) {
  if (points.length < 3) return 0;
  const lat0 = toRad(points[0][0]);
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos(lat0);
  const xy = points.map(([lat, lng]) => [lng * mPerDegLng, lat * mPerDegLat]);
  let sum = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i];
    const [x2, y2] = xy[(i + 1) % xy.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

export function circleAreaM2(radiusMeters) {
  return Math.PI * radiusMeters * radiusMeters;
}

// Destination point from a center, bearing (deg, clockwise from north) and
// distance (m) — the spherical "destination point" formula.
export function destinationPoint([lat, lng], bearingDeg, distanceMeters) {
  const delta = distanceMeters / EARTH_RADIUS_M;
  const theta = toRad(bearingDeg);
  const phi1 = toRad(lat);
  const lambda1 = toRad(lng);
  const phi2 = Math.asin(
    Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(theta)
  );
  const lambda2 =
    lambda1 +
    Math.atan2(
      Math.sin(theta) * Math.sin(delta) * Math.cos(phi1),
      Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2)
    );
  const lngDeg = (((lambda2 * 180) / Math.PI + 540) % 360) - 180;
  return [(phi2 * 180) / Math.PI, lngDeg];
}

// Circle-as-polygon approximation, used both for the Ruler's circle
// measurement and the Draw tool's circle-area object (PRD DRW-014).
export function circlePolygon(center, radiusMeters, sides = 32) {
  const points = [];
  for (let i = 0; i < sides; i++) points.push(destinationPoint(center, (360 * i) / sides, radiusMeters));
  return points;
}

export function distanceMeters2D(center, point) {
  return haversineMeters(center, point);
}

// Route reversal (PRD DRW-004): 1→2→3 becomes 3→2→1.
export function reverseRoute(points) {
  return [...points].reverse();
}
