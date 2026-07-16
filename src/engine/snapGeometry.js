import { pixelDistance } from "./cesiumInteraction.js";

const DEFAULT_SNAP_THRESHOLD_PX = 14;

function pushPoint(candidates, point, type, sourceId, index) {
  if (!Array.isArray(point) || point.length < 2) return;
  const lat = Number(point[0]);
  const lng = Number(point[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
  candidates.push({ point: [lat, lng], type, sourceId, index });
}

export function collectSnapCandidates({
  routes = [],
  zones = [],
  targets = [],
  markers = [],
  measurements = [],
} = {}) {
  const candidates = [];
  routes.forEach(route => {
    route.coordinates?.forEach((point, index) => pushPoint(candidates, point, "route", route.id, index));
  });
  zones.forEach(zone => {
    zone.coordinates?.forEach((point, index) => pushPoint(candidates, point, "zone", zone.id, index));
  });
  targets.forEach(target => pushPoint(candidates, target.coordinates, "target", target.id, 0));
  markers.forEach(marker => pushPoint(candidates, marker.coordinates, "marker", marker.id, 0));
  measurements.forEach(measurement => {
    measurement.coordinates?.forEach((point, index) => pushPoint(candidates, point, "measurement", measurement.id, index));
  });
  return candidates;
}

export function resolveSnapPointFromScreen(viewer, point, screenPosition, candidates, enabled, thresholdPx = DEFAULT_SNAP_THRESHOLD_PX) {
  if (!enabled || !viewer || !point || !screenPosition || !candidates?.length) return point;
  let best = null;
  for (const candidate of candidates) {
    const distancePx = pixelDistance(viewer, candidate.point, screenPosition);
    if (distancePx <= thresholdPx && (!best || distancePx < best.distancePx)) {
      best = { candidate, distancePx };
    }
  }
  return best ? best.candidate.point : point;
}
