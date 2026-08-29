import { pixelDistance, worldToWindowPx, groundRenderHeightMeters } from "./cesiumInteraction.js";
import { INTERACTION_CONFIG } from "../config/index.js";

const DEFAULT_SNAP_THRESHOLD_PX = INTERACTION_CONFIG.snapThresholdPx;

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

// ── Screen-space grid index ────────────────────────────────────────────────
// resolveSnapPointFromScreen used to linear-scan EVERY candidate — every
// vertex of every route/zone/target/marker/measurement in the whole
// session — on every hover tick, each requiring a screen-space projection.
// Cost grew with total drawn content, not with what's actually near the
// cursor. This mirrors engine/spatialGrid.js's technique (uniform grid,
// cell size = threshold, 3x3-neighborhood scan), in screen pixels instead
// of geographic degrees, guaranteeing identical results because any
// candidate within `thresholdPx` of the cursor must land in the cursor's
// own cell or one of its 8 neighbors when the cell size equals the
// threshold — same invariant, same proof, as the geographic grid.
//
// Cached across calls, keyed by BOTH the candidates array reference AND a
// camera signature: candidates only change when a vertex is added/removed
// anywhere in the session (rare relative to hover-tick frequency), but the
// screen position of every candidate also depends on camera state, which
// can change between ticks (pan/zoom/tilt) without the candidates array
// itself changing — missing either invalidation trigger would silently
// snap against stale screen positions after a camera move.
let gridCache = null; // { candidatesRef, cameraSignature, cellSizePx, grid }

function cameraSignature(viewer) {
  const camera = viewer?.camera;
  const p = camera?.positionWC;
  if (!p || !Number.isFinite(p.x)) return null;
  // Rounded so the cache doesn't rebuild every call on sub-pixel float
  // noise while the camera is genuinely stationary (the common case while
  // an operator is placing points).
  return `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)},`
    + `${camera.heading.toFixed(4)},${camera.pitch.toFixed(4)},${camera.roll.toFixed(4)}`;
}

// Same [lat,lng] -> screen-position convention pixelDistance uses
// internally (ground render height, not a flat height=0 projection) —
// bucketing at a different height convention than the exact check risks
// exactly the parallax-drift class of bug this codebase has already fixed
// more than once elsewhere (see cesiumInteraction.js's own history).
function projectForGrid(viewer, latlng) {
  return worldToWindowPx(viewer, latlng, groundRenderHeightMeters(viewer, latlng) ?? 0);
}

// Pure grid math — no Cesium dependency, so (unlike the projection step
// around it) this half is directly unit-testable, mirroring
// engine/spatialGrid.js's/clustering.js's own testing pattern: bucket
// already-projected {x, y, ...} items, then look up a query point's cell
// plus its 8 neighbors.
export function bucketByScreenCell(projectedItems, cellSizePx) {
  const grid = new Map();
  for (const item of projectedItems) {
    const key = `${Math.floor(item.x / cellSizePx)},${Math.floor(item.y / cellSizePx)}`;
    let bucket = grid.get(key);
    if (!bucket) { bucket = []; grid.set(key, bucket); }
    bucket.push(item);
  }
  return grid;
}

export function queryScreenCellNeighborhood(grid, cellSizePx, x, y) {
  const cx = Math.floor(x / cellSizePx);
  const cy = Math.floor(y / cellSizePx);
  const nearby = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const bucket = grid.get(`${cx + dx},${cy + dy}`);
      if (bucket) nearby.push(...bucket);
    }
  }
  return nearby;
}

function buildScreenGrid(viewer, candidates, cellSizePx) {
  const projected = [];
  for (const candidate of candidates) {
    const p = projectForGrid(viewer, candidate.point);
    if (p) projected.push({ x: p.x, y: p.y, candidate });
  }
  return bucketByScreenCell(projected, cellSizePx);
}

function nearbyCandidates(viewer, candidates, screenPosition, cellSizePx) {
  const signature = cameraSignature(viewer);
  const stale = !gridCache
    || gridCache.candidatesRef !== candidates
    || gridCache.cameraSignature !== signature
    || gridCache.cellSizePx !== cellSizePx;
  if (stale) {
    gridCache = {
      candidatesRef: candidates,
      cameraSignature: signature,
      cellSizePx,
      grid: buildScreenGrid(viewer, candidates, cellSizePx),
    };
  }
  return queryScreenCellNeighborhood(gridCache.grid, cellSizePx, screenPosition.x, screenPosition.y)
    .map(item => item.candidate);
}

export function resolveSnapPointFromScreen(viewer, point, screenPosition, candidates, enabled, thresholdPx = DEFAULT_SNAP_THRESHOLD_PX) {
  if (!enabled || !viewer || !point || !screenPosition || !candidates?.length) return point;

  // The 3x3-neighborhood invariant only holds when the grid's cell size is
  // at least as large as the requested threshold. Every current call site
  // uses the default threshold, but fail safe (fall back to the exhaustive
  // scan) rather than silently miss a valid snap candidate if a future
  // caller ever passes a larger one.
  const cellSizePx = DEFAULT_SNAP_THRESHOLD_PX;
  const scanList = thresholdPx <= cellSizePx
    ? nearbyCandidates(viewer, candidates, screenPosition, cellSizePx)
    : candidates;

  let best = null;
  for (const candidate of scanList) {
    const distancePx = pixelDistance(viewer, candidate.point, screenPosition);
    if (distancePx <= thresholdPx && (!best || distancePx < best.distancePx)) {
      best = { candidate, distancePx };
    }
  }
  return best ? best.candidate.point : point;
}
