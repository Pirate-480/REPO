const METERS_PER_DEGREE_LATITUDE = 111_320;

function rotateToNearest(points, reference) {
  if (!reference || points.length < 2) return points;
  let nearestIndex = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i++) {
    const dLat = points[i][0] - reference[0];
    const dLng = points[i][1] - reference[1];
    const distance = dLat * dLat + dLng * dLng;
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestIndex = i;
    }
  }
  return [...points.slice(nearestIndex), ...points.slice(0, nearestIndex)];
}

export function buildCircularLoiter(center, radiusMeters, startNear, segments = 32) {
  const radius = Math.max(50, Number(radiusMeters) || 500);
  const count = Math.max(12, Math.min(72, Math.round(segments)));
  const latitudeRadians = center[0] * Math.PI / 180;
  const metersPerDegreeLongitude = Math.max(1, METERS_PER_DEGREE_LATITUDE * Math.cos(latitudeRadians));
  const points = Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    return [
      center[0] + (Math.cos(angle) * radius) / METERS_PER_DEGREE_LATITUDE,
      center[1] + (Math.sin(angle) * radius) / metersPerDegreeLongitude,
    ];
  });
  return rotateToNearest(points, startNear);
}

export function normalizeFreeformLoop(points) {
  const valid = (points || []).filter(point => (
    Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])
  )).map(point => [point[0], point[1]]);
  if (valid.length > 1) {
    const first = valid[0];
    const last = valid[valid.length - 1];
    if (Math.abs(first[0] - last[0]) < 1e-10 && Math.abs(first[1] - last[1]) < 1e-10) valid.pop();
  }
  return valid;
}
