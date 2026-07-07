// Screen-space density clustering (PRD UI-005 / Issue #26): when UAV icons
// would visually overlap, replace them with a single aggregate "N UAVs" label.
// Ported concept from the Demo_K2_UI prototype's zoom-adaptive grid (that
// prototype's implementation is Leaflet/lat-lng-grid based; this version
// operates in screen-space pixels, which works uniformly at any Cesium zoom
// level/tilt without needing a separate degrees-per-pixel table per zoom).

const CLUSTER_RADIUS_PX = 34; // roughly one billboard's footprint

// points: [{ id, x, y, lat, lng }]. Returns { clusters, singles } where
// clusters are { x, y, lat, lng, ids: [...] } for groups of size >= 2, and
// singles are the points that didn't merge into any cluster.
export function clusterScreenPoints(points, radiusPx = CLUSTER_RADIUS_PX) {
  const used = new Set();
  const clusters = [];
  const singles = [];

  for (let i = 0; i < points.length; i++) {
    if (used.has(points[i].id)) continue;
    const group = [points[i]];
    used.add(points[i].id);
    for (let j = i + 1; j < points.length; j++) {
      if (used.has(points[j].id)) continue;
      const d = Math.hypot(points[j].x - points[i].x, points[j].y - points[i].y);
      if (d <= radiusPx) {
        group.push(points[j]);
        used.add(points[j].id);
      }
    }
    if (group.length >= 2) {
      const cx = group.reduce((s, p) => s + p.x, 0) / group.length;
      const cy = group.reduce((s, p) => s + p.y, 0) / group.length;
      const clat = group.reduce((s, p) => s + p.lat, 0) / group.length;
      const clng = group.reduce((s, p) => s + p.lng, 0) / group.length;
      clusters.push({ x: cx, y: cy, lat: clat, lng: clng, ids: group.map((p) => p.id) });
    } else {
      singles.push(points[i]);
    }
  }
  return { clusters, singles };
}
