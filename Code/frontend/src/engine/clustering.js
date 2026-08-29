// engine/clustering.js
// Screen-space DISTANCE-based clustering — a grid is used only to accelerate
// neighbor search, it never decides cluster membership itself — near-O(n) in
// practice: each point is compared only against points in its own cell and
// the 8 surrounding cells, not every other point. AircraftLayer.jsx uses
// this to replace overlapping billboards (zoomed out, or in dense areas)
// with a single "N aircraft" badge.
//
// PREVIOUSLY this was pure floor()-based grid bucketing: whether two points
// landed in the same cluster depended on cell boundaries anchored to the
// screen's absolute (0,0) — so two aircraft's pixel distance to EACH OTHER
// could stay exactly the same, but panning the camera shifted which grid
// cell each one fell into, changing clustering with no relation to actual
// proximity (reported: "clustering flickers on/off, inconsistent, no
// pattern to it"). A "sticky cell" hysteresis was layered on top to reduce
// one point's own boundary jitter, but it only ever smoothed the symptom —
// the grid was still fixed to the screen, not to the points, so panning the
// camera could still flip clustering decisions with zero change in the
// aircraft's actual relative positions.
//
// Now: two points join the same cluster only if their ACTUAL pixel distance
// is within cellSizePx of each other — transitively chained (if A-B and B-C
// are each within range, all three become one cluster; standard marker-
// clustering behavior) — which is invariant to camera pan/zoom as long as
// the aircraft's positions relative to EACH OTHER don't change. No sticky-
// cell bookkeeping is needed anymore; the decision itself is now stable.

// points: [{ id, x, y, ... }] — screen pixel coordinates.
// maxDiameterPx: a cluster's screen-space bounding-box diagonal must not
// exceed this or a candidate merge is rejected — defaults to 2x cellSizePx.
// Left unbounded, a long chain of aircraft each just within cellSizePx of
// its neighbor (e.g. a taxi queue) would transitively merge into one,
// arbitrarily large badge; the diagonal cap keeps a cluster visually
// localized, splitting a long chain into several smaller ones instead.
// Returns: array of buckets, each the array of points in one cluster.
export function groupByScreenGrid(points, cellSizePx, maxDiameterPx = cellSizePx * 2) {
  if (points.length === 0) return [];

  // Neighbor-search acceleration grid ONLY — membership is decided by the
  // real-distance test below, never by which cell a point falls into.
  const cellKey = (cx, cy) => `${cx},${cy}`;
  const grid = new Map();
  points.forEach((p, index) => {
    const cx = Math.floor(p.x / cellSizePx);
    const cy = Math.floor(p.y / cellSizePx);
    const key = cellKey(cx, cy);
    let bucket = grid.get(key);
    if (!bucket) { bucket = []; grid.set(key, bucket); }
    bucket.push(index);
  });

  // Union-Find (disjoint set), path compression — two points within the
  // distance threshold are joined under the same root.
  const parent = points.map((_, index) => index);
  function find(i) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  // Per-root screen-space bounding box, maintained incrementally so
  // boxDiameter() never has to re-scan a cluster's members. See the
  // maxDiameterPx param comment above for why a merge can be rejected.
  const boxes = points.map(p => ({ minX: p.x, maxX: p.x, minY: p.y, maxY: p.y }));
  function boxDiameter(box) {
    return Math.hypot(box.maxX - box.minX, box.maxY - box.minY);
  }
  function union(a, b) {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) return;
    const boxA = boxes[rootA];
    const boxB = boxes[rootB];
    const merged = {
      minX: Math.min(boxA.minX, boxB.minX), maxX: Math.max(boxA.maxX, boxB.maxX),
      minY: Math.min(boxA.minY, boxB.minY), maxY: Math.max(boxA.maxY, boxB.maxY),
    };
    if (boxDiameter(merged) > maxDiameterPx) return;
    parent[rootA] = rootB;
    boxes[rootB] = merged;
  }

  const radiusSq = cellSizePx * cellSizePx;
  points.forEach((p, index) => {
    const cx = Math.floor(p.x / cellSizePx);
    const cy = Math.floor(p.y / cellSizePx);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const bucket = grid.get(cellKey(cx + dx, cy + dy));
        if (!bucket) continue;
        for (const otherIndex of bucket) {
          if (otherIndex <= index) continue; // evaluate each pair exactly once
          const other = points[otherIndex];
          const ddx = p.x - other.x;
          const ddy = p.y - other.y;
          if (ddx * ddx + ddy * ddy <= radiusSq) union(index, otherIndex);
        }
      }
    }
  });

  const groups = new Map();
  points.forEach((p, index) => {
    const root = find(index);
    let group = groups.get(root);
    if (!group) { group = []; groups.set(root, group); }
    group.push(p);
  });
  return [...groups.values()];
}
