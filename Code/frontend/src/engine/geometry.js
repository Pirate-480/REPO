// engine/geometry.js
// Yasak bölge (çokgen) geometrisi ve serbest çizim rota sadeleştirmesi —
// React/Leaflet'ten bağımsız saf fonksiyonlar. Koordinatlar [lat, lng] çiftleri.

const EARTH_RADIUS_M = 6371000;
function toRad(d) { return (d * Math.PI) / 180; }

// Haversine — iki [lat,lng] noktası arası gerçek dünya mesafesi (metre).
// Cetvel ölçümleri için — geoDist'in derece-Öklid mesafesinden farklı olarak
// gerçek metre birimi döndürür.
export function haversineMeters(a, b) {
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const la1 = toRad(a[0]), la2 = toRad(b[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Ardışık noktalar arası haversine toplamı (çizgisel ölçüm — metre).
export function polylineLengthMeters(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversineMeters(points[i - 1], points[i]);
  return total;
}

// Cheap "how big is this boundary" proxy — a bounding-box diagonal in
// meters. Used to size ground-polygon tessellation adaptively (see
// engine/drawingLineStyle.js#groundPolygonGranularity) instead of off one
// fixed constant that's either too coarse for a small zone (visible gap
// against its own border line) or wastefully fine for a huge one.
export function boundaryDiagonalMeters(boundary) {
  if (!Array.isArray(boundary) || boundary.length < 2) return 0;
  const lats = boundary.map(p => p[0]);
  const lngs = boundary.map(p => p[1]);
  return haversineMeters(
    [Math.min(...lats), Math.min(...lngs)],
    [Math.max(...lats), Math.max(...lngs)],
  );
}

// Çokgen alanı (m²) — enlem/boylamı yerel bir düzleme (metre) izdüşürüp shoelace
// formülüyle hesaplar. Bölgesel ölçekte (birkaç km) yeterli hassasiyette.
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

const BOUNDARY_EPSILON = 1e-10;
const boundaryFacesCache = new WeakMap();

function finiteBoundaryPoint(point) {
  return Array.isArray(point) && point.length >= 2 &&
    Number.isFinite(point[0]) && Number.isFinite(point[1]);
}

function normalizeBoundary(points) {
  if (!Array.isArray(points)) return [];
  const normalized = [];
  for (const point of points) {
    if (!finiteBoundaryPoint(point)) return [];
    const next = [point[0], point[1]];
    const previous = normalized[normalized.length - 1];
    if (!previous || !pointsMatch(previous, next, BOUNDARY_EPSILON)) normalized.push(next);
  }
  if (normalized.length > 1 && pointsMatch(normalized[0], normalized[normalized.length - 1], BOUNDARY_EPSILON)) {
    normalized.pop();
  }
  return normalized;
}

function cross2d(ax, ay, bx, by) {
  return ax * by - ay * bx;
}

function segmentIntersection(startA, endA, startB, endB) {
  const ax = startA[1], ay = startA[0];
  const bx = endA[1], by = endA[0];
  const cx = startB[1], cy = startB[0];
  const dx = endB[1], dy = endB[0];
  const rx = bx - ax, ry = by - ay;
  const sx = dx - cx, sy = dy - cy;
  const denominator = cross2d(rx, ry, sx, sy);
  if (Math.abs(denominator) <= BOUNDARY_EPSILON) return null;

  const qpx = cx - ax, qpy = cy - ay;
  const t = cross2d(qpx, qpy, sx, sy) / denominator;
  const u = cross2d(qpx, qpy, rx, ry) / denominator;
  if (t < -BOUNDARY_EPSILON || t > 1 + BOUNDARY_EPSILON ||
      u < -BOUNDARY_EPSILON || u > 1 + BOUNDARY_EPSILON) return null;

  const clampedT = Math.max(0, Math.min(1, t));
  const clampedU = Math.max(0, Math.min(1, u));
  return {
    t: clampedT,
    u: clampedU,
    point: [ay + ry * clampedT, ax + rx * clampedT],
  };
}

// Spherical (great-circle) interpolation between two [lat,lng] points
// (degrees) at fraction f in [0,1]. Treats Earth as a sphere — the true
// rendered edge is a WGS84-ellipsoid geodesic (see drawingLineStyle.js's
// GROUND_DRAWING_ARC_TYPE), but sphere- vs ellipsoid-geodesic disagree by at
// most a few hundred meters even at continental scale, which is far below
// what matters for a drawn zone boundary.
function geodesicPoint(a, b, f) {
  const latA = toRad(a[0]), lngA = toRad(a[1]);
  const latB = toRad(b[0]), lngB = toRad(b[1]);
  const ax = Math.cos(latA) * Math.cos(lngA), ay = Math.cos(latA) * Math.sin(lngA), az = Math.sin(latA);
  const bx = Math.cos(latB) * Math.cos(lngB), by = Math.cos(latB) * Math.sin(lngB), bz = Math.sin(latB);
  const dot = Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz));
  const theta = Math.acos(dot);
  if (theta < 1e-12) return [a[0], a[1]];
  const sinTheta = Math.sin(theta);
  const weightA = Math.sin((1 - f) * theta) / sinTheta;
  const weightB = Math.sin(f * theta) / sinTheta;
  const x = ax * weightA + bx * weightB, y = ay * weightA + by * weightB, z = az * weightA + bz * weightB;
  return [Math.atan2(z, Math.sqrt(x * x + y * y)) * 180 / Math.PI, Math.atan2(y, x) * 180 / Math.PI];
}

// Cesium's polygon tessellation (PolygonGeometry, angular/radian-granularity)
// and its ground-polyline tessellation (GroundPolylineGeometry, surface-
// distance/metre-granularity — see groundPolylineGranularityMeters' own
// comment) are two DIFFERENT algorithms. Even handed the exact same nominal
// granularity value, they are not guaranteed to place their subdivision
// points at the same spots along an edge — invisible at ordinary zoom, but
// at extreme close zoom (individual buildings, sub-metre screen scale) that
// divergence shows up as the fill's facet edges not quite lining up with the
// border's. This sidesteps the problem entirely rather than trying to keep
// two separate algorithms in sync: subdivide the boundary ourselves, once,
// per edge, and hand BOTH the polygon hierarchy and the polyline positions
// the exact same dense point list. There is no Cesium-internal subdivision
// left to disagree, because there's nothing left for Cesium to subdivide.
//
// Segment length is a FIXED target (not scaled to the whole shape's size,
// unlike boundaryDiagonalMeters-based sizing) applied per EDGE — the whole
// point is that the same physical edge, whether walked as part of one face
// or as part of the whole boundary, always gets subdivided identically.
// MAX_SEGMENTS_PER_EDGE bounds a single edge's cost for a theater-scale
// zone; MIN_SEGMENTS_PER_EDGE avoids pointlessly subdividing an edge
// already shorter than the target.
const DENSE_TARGET_SEGMENT_METERS = 4;
const DENSE_MIN_SEGMENTS_PER_EDGE = 1;
const DENSE_MAX_SEGMENTS_PER_EDGE = 250;

export function boundaryGeodesicSubdivided(boundary) {
  if (!Array.isArray(boundary) || boundary.length < 2) return Array.isArray(boundary) ? boundary : [];
  const points = [boundary[0]];
  for (let i = 0; i < boundary.length; i++) {
    const start = boundary[i];
    const end = boundary[(i + 1) % boundary.length];
    const edgeMeters = haversineMeters(start, end);
    const segments = Math.min(
      DENSE_MAX_SEGMENTS_PER_EDGE,
      Math.max(DENSE_MIN_SEGMENTS_PER_EDGE, Math.ceil(edgeMeters / DENSE_TARGET_SEGMENT_METERS)),
    );
    for (let s = 1; s <= segments; s++) {
      points.push(s === segments ? end : geodesicPoint(start, end, s / segments));
    }
  }
  points.pop(); // last pushed point is boundary[0] again (the wraparound edge's end) — stays an OPEN ring, matching this codebase's boundary convention
  return points;
}

function boundsOverlap(aStart, aEnd, bStart, bEnd) {
  const aMinLat = Math.min(aStart[0], aEnd[0]), aMaxLat = Math.max(aStart[0], aEnd[0]);
  const aMinLng = Math.min(aStart[1], aEnd[1]), aMaxLng = Math.max(aStart[1], aEnd[1]);
  const bMinLat = Math.min(bStart[0], bEnd[0]), bMaxLat = Math.max(bStart[0], bEnd[0]);
  const bMinLng = Math.min(bStart[1], bEnd[1]), bMaxLng = Math.max(bStart[1], bEnd[1]);
  return aMinLat <= bMaxLat + BOUNDARY_EPSILON && aMaxLat >= bMinLat - BOUNDARY_EPSILON &&
    aMinLng <= bMaxLng + BOUNDARY_EPSILON && aMaxLng >= bMinLng - BOUNDARY_EPSILON;
}

// Cesium's own GroundPolylineGeometry (what clampToGround actually builds
// for every border/underlay/hit-line in this app) subdivides a GEODESIC
// polyline edge using its own granularity — 9999m (~10km) by default when
// the caller doesn't set one, which none of this app's polylines do — via a
// real EllipsoidGeodesic, i.e. the true WGS84 curve, not a flat lat/lng
// chord. To land on (not just near) that same rendered curve, this needs to
// subdivide at least that finely; a fixed step count that's fine for a small
// zone but coarser than ~10km per step on an 800km zone edge (ZONE-27-sized)
// is exactly what left a tens-of-metres-visible gap between the computed
// crossing and the actual rendered lines at close zoom.
const GEODESIC_TARGET_STEP_METERS = 5000;
const GEODESIC_MIN_STEPS = 8;
const GEODESIC_MAX_STEPS = 400;

// Two independent geodesicSegmentIntersection() calls that rediscover the
// SAME true crossing — e.g. once when a boundary is first split (see
// boundaryWithIntersectionPoints below), then again by filledPolygonFaces
// re-detecting it from a different, already-split edge pairing — land a few
// metres apart, not bit-for-bit identical (each subdivides its own edge
// independently; see geodesicSegmentIntersection's own comment). Every place
// that needs to recognize "this is the same crossing as that other point"
// shares this one tolerance so they never disagree with each other about it.
const CROSSING_DEDUP_METERS = 25;

function geodesicStepCount(a, b) {
  const steps = Math.ceil(haversineMeters(a, b) / GEODESIC_TARGET_STEP_METERS);
  return Math.min(GEODESIC_MAX_STEPS, Math.max(GEODESIC_MIN_STEPS, steps));
}

// segmentIntersection() above treats every edge as a straight chord in raw
// lat/lng space — a fine approximation for a small zone, but measurably
// wrong for one spanning hundreds of km (this app's theater-scale zones
// genuinely get that big): the edge Cesium actually renders is a geodesic
// curve, not that chord, so the reported crossing can land tens of km from
// where the lines visibly cross on screen. Every caller that needs the
// crossing's real location (not just whether one exists) should use this
// instead: it subdivides each edge into short geodesic steps first — steps
// short enough (see geodesicStepCount) that each one's own chord-vs-arc
// error is a couple of metres — and only then runs the flat test, on those
// short steps rather than the full edge. A cheap bounding-box reject keeps
// the common (non-crossing) case cheap.
function geodesicSegmentIntersection(startA, endA, startB, endB) {
  if (!boundsOverlap(startA, endA, startB, endB)) return null;
  const stepCountA = geodesicStepCount(startA, endA);
  const stepCountB = geodesicStepCount(startB, endB);
  const stepsA = Array.from({ length: stepCountA + 1 }, (_, i) => geodesicPoint(startA, endA, i / stepCountA));
  const stepsB = Array.from({ length: stepCountB + 1 }, (_, i) => geodesicPoint(startB, endB, i / stepCountB));
  for (let i = 0; i < stepsA.length - 1; i++) {
    for (let j = 0; j < stepsB.length - 1; j++) {
      const hit = segmentIntersection(stepsA[i], stepsA[i + 1], stepsB[j], stepsB[j + 1]);
      if (!hit) continue;
      return {
        t: (i + hit.t) / stepCountA,
        u: (j + hit.u) / stepCountB,
        point: hit.point,
      };
    }
  }
  return null;
}

function signedPlanarArea(points) {
  let twiceArea = 0;
  for (let index = 0; index < points.length; index++) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    twiceArea += current[1] * next[0] - next[1] * current[0];
  }
  return twiceArea / 2;
}

function pointKey([lat, lng]) {
  return `${Math.round(lat / BOUNDARY_EPSILON)}:${Math.round(lng / BOUNDARY_EPSILON)}`;
}

function normalizeFace(points) {
  let face = normalizeBoundary(points);
  if (face.length < 3) return [];

  // Intersections split a source edge into several graph edges. Remove the
  // resulting duplicate and collinear vertices before Cesium triangulates the
  // face; leaving them in can make an otherwise valid lobe disappear.
  let changed = true;
  while (changed && face.length >= 3) {
    changed = false;
    const nextFace = [];
    for (let index = 0; index < face.length; index++) {
      const previous = face[(index - 1 + face.length) % face.length];
      const current = face[index];
      const next = face[(index + 1) % face.length];
      const cross = (current[1] - previous[1]) * (next[0] - current[0]) -
        (current[0] - previous[0]) * (next[1] - current[1]);
      if (Math.abs(cross) <= BOUNDARY_EPSILON) {
        changed = true;
        continue;
      }
      nextFace.push(current);
    }
    face = nextFace;
  }
  return face;
}

function canonicalFaceKey(face) {
  const keys = face.map(pointKey);
  let smallest = 0;
  for (let index = 1; index < keys.length; index++) {
    if (keys[index] < keys[smallest]) smallest = index;
  }
  return [...keys.slice(smallest), ...keys.slice(0, smallest)].join("|");
}

// Converts a possibly self-crossing closed boundary into its bounded planar
// faces. Every bounded face is returned, so a figure-eight becomes two filled
// lobes instead of an invalid Cesium polygon or an alternating parity hole.
// The original coordinate sequence remains the editable source of truth.
export function filledPolygonFaces(points) {
  if (Array.isArray(points) && boundaryFacesCache.has(points)) return boundaryFacesCache.get(points);

  const boundary = normalizeBoundary(points);
  if (boundary.length < 3) return [];
  const edgeCount = boundary.length;
  const splits = Array.from({ length: edgeCount }, (_, index) => [
    { t: 0, point: boundary[index] },
    { t: 1, point: boundary[(index + 1) % edgeCount] },
  ]);

  for (let first = 0; first < edgeCount; first++) {
    for (let second = first + 1; second < edgeCount; second++) {
      const adjacent = second === first + 1 || (first === 0 && second === edgeCount - 1);
      if (adjacent) continue;
      const hit = geodesicSegmentIntersection(
        boundary[first], boundary[(first + 1) % edgeCount],
        boundary[second], boundary[(second + 1) % edgeCount]
      );
      if (!hit) continue;
      // If this crossing is already an explicit vertex somewhere in the
      // boundary — most commonly because boundaryWithIntersectionPoints()
      // already spliced it in for this very crossing, on a DIFFERENT
      // (longer, pre-split) edge pairing than the one just re-detected it
      // here — snap onto that exact vertex rather than trusting this
      // independently-recomputed point. Without this, the face graph below
      // (which merges vertices via pointKey's sub-millimetre-exact hash)
      // would build a second, almost-but-not-quite-coincident vertex right
      // next to the real one, and the fill's lobe corner would sit a few
      // metres off from the border's own kink at that same crossing —
      // invisible until zoomed in close enough to see it.
      const known = boundary.find(vertex => haversineMeters(vertex, hit.point) < CROSSING_DEDUP_METERS);
      const point = known ?? hit.point;
      splits[first].push({ t: hit.t, point });
      splits[second].push({ t: hit.u, point });
    }
  }

  const vertices = [];
  const vertexIds = new Map();
  const adjacency = new Map();
  const undirectedEdges = new Set();
  const getVertexId = (point) => {
    const key = pointKey(point);
    let id = vertexIds.get(key);
    if (id == null) {
      id = vertices.length;
      vertexIds.set(key, id);
      vertices.push([point[0], point[1]]);
      adjacency.set(id, new Set());
    }
    return id;
  };

  for (const edgeSplits of splits) {
    edgeSplits.sort((a, b) => a.t - b.t);
    const unique = edgeSplits.filter((entry, index, list) =>
      index === 0 || Math.abs(entry.t - list[index - 1].t) > BOUNDARY_EPSILON
    );
    for (let index = 1; index < unique.length; index++) {
      const from = getVertexId(unique[index - 1].point);
      const to = getVertexId(unique[index].point);
      if (from === to) continue;
      const edgeKey = from < to ? `${from}:${to}` : `${to}:${from}`;
      if (undirectedEdges.has(edgeKey)) continue;
      undirectedEdges.add(edgeKey);
      adjacency.get(from).add(to);
      adjacency.get(to).add(from);
    }
  }

  const orderedNeighbors = new Map();
  for (const [vertexId, neighbors] of adjacency) {
    const origin = vertices[vertexId];
    orderedNeighbors.set(vertexId, [...neighbors].sort((left, right) => {
      const leftPoint = vertices[left];
      const rightPoint = vertices[right];
      return Math.atan2(leftPoint[0] - origin[0], leftPoint[1] - origin[1]) -
        Math.atan2(rightPoint[0] - origin[0], rightPoint[1] - origin[1]);
    }));
  }

  const visitedHalfEdges = new Set();
  const faces = [];
  const faceKeys = new Set();
  const maxSteps = Math.max(8, undirectedEdges.size * 2 + 2);
  const halfEdgeKey = (from, to) => `${from}>${to}`;

  for (const edgeKey of undirectedEdges) {
    const [edgeStart, edgeEnd] = edgeKey.split(":").map(Number);
    for (const [start, end] of [[edgeStart, edgeEnd], [edgeEnd, edgeStart]]) {
      if (visitedHalfEdges.has(halfEdgeKey(start, end))) continue;
      let from = start;
      let to = end;
      const faceIds = [start];
      let closed = false;

      for (let step = 0; step < maxSteps; step++) {
        visitedHalfEdges.add(halfEdgeKey(from, to));
        faceIds.push(to);
        const neighbors = orderedNeighbors.get(to) || [];
        const reverseIndex = neighbors.indexOf(from);
        if (reverseIndex < 0 || neighbors.length < 2) break;
        const next = neighbors[(reverseIndex - 1 + neighbors.length) % neighbors.length];
        from = to;
        to = next;
        if (from === start && to === end) {
          closed = true;
          break;
        }
      }

      if (!closed) continue;
      if (faceIds[faceIds.length - 1] === faceIds[0]) faceIds.pop();
      const face = normalizeFace(faceIds.map(id => vertices[id]));
      const faceKey = canonicalFaceKey(face);
      if (face.length >= 3 && signedPlanarArea(face) > BOUNDARY_EPSILON && !faceKeys.has(faceKey)) {
        faceKeys.add(faceKey);
        faces.push(face);
      }
    }
  }

  if (Array.isArray(points)) boundaryFacesCache.set(points, faces);
  return faces;
}

// filledPolygonFaces() above treats a self-crossing edge as splitting there
// for fill/area purposes WITHOUT touching the input array — a crossing only
// ever exists inside its internal graph, never as a real vertex the operator
// can select or drag. This is the explicit, persisted counterpart: walks the
// boundary in its own original winding order and splices each crossing in
// as ONE real point, right where it falls on an edge. Called both when a
// self-intersecting zone/area is FINISHED (ZoneDrawLayer.jsx/MeasureLayer.jsx
// finish()) and after every vertex drag that can introduce a brand new
// crossing (DrawingEditHandlesLayer.jsx's drag-end) — every downstream
// consumer (faces, area, centroid, labels, edit handles) reads the boundary
// AFTER this runs, so they all agree on the crossing as an ordinary corner
// with no separate "adjust for intersections" step needed anywhere else.
// A single pass tests every ORIGINAL edge pair against its full extent, so
// it already finds every crossing the CURRENT boundary contains — splicing a
// point onto an edge at a spot already on that edge's own straight/geodesic
// path doesn't change the path's shape at all (A split into A-X and X-B
// traces the exact same line A-B did), so it can't manufacture a crossing
// that wasn't already there. One pass is therefore provably enough for any
// STATIC boundary. boundaryWithIntersectionPoints below still loops this to
// an explicit fixed point rather than relying on that argument alone —
// cheap insurance against any numerical-precision edge case, and it turns
// "should be idempotent" into a structural guarantee instead of a hopeful
// one: calling it again on an already-normalized boundary costs one more
// full scan that's immediately confirmed to find nothing new.
function singleIntersectionPass(boundary) {
  const edgeCount = boundary.length;
  if (edgeCount < 3) return boundary;

  // A crossing that's already a real vertex somewhere in the ring (either an
  // original corner, or one this same function spliced in on a PRIOR call)
  // must be recognized and skipped wherever it's rediscovered — not just
  // when it lands on the endpoint of the two edges currently being compared.
  // Once a crossing is split onto one edge, that edge's own endpoint now
  // sits exactly on the OTHER, still-unsplit edge; re-scanning finds that as
  // a "new" t-in-the-interior hit on the other edge unless checked against
  // every vertex up front — which is exactly what made an earlier version of
  // this function non-idempotent (a second call kept re-adding the same
  // point). This also doubles as the "did this drag introduce a genuinely
  // NEW crossing" check DrawingEditHandlesLayer.jsx's drag-end relies on.
  //
  // The match itself has to be metres-based, not the raw-degree
  // BOUNDARY_EPSILON used for exact-input dedup elsewhere: geodesicSegment-
  // Intersection reconstructs a crossing from whichever pair of short
  // subdivision steps happens to straddle it (see its own comment), so two
  // separate calls that rediscover the SAME true crossing from different
  // edge pairings can land a few metres apart from each other, not
  // sub-millimetre apart — a degree-tight check treated those as two
  // different points and kept re-adding them without ever converging.
  const isSameCrossing = (a, b) => haversineMeters(a, b) < CROSSING_DEDUP_METERS;
  const isExistingVertex = (point) => boundary.some(vertex => isSameCrossing(vertex, point));

  const splitsByEdge = Array.from({ length: edgeCount }, () => []);
  const scheduled = [];
  for (let first = 0; first < edgeCount; first++) {
    for (let second = first + 1; second < edgeCount; second++) {
      const adjacent = second === first + 1 || (first === 0 && second === edgeCount - 1);
      if (adjacent) continue;
      const hit = geodesicSegmentIntersection(
        boundary[first], boundary[(first + 1) % edgeCount],
        boundary[second], boundary[(second + 1) % edgeCount],
      );
      if (!hit) continue;
      if (isExistingVertex(hit.point) || scheduled.some(point => isSameCrossing(point, hit.point))) continue;
      // One crossing is one point in space — splice it into exactly ONE of
      // the two edges, never both. The other edge is a straight line that
      // already passes through that exact location, so it renders
      // identically either way; giving it its own copy of the same vertex
      // would leave two coincident-but-independent points that fall out of
      // sync the instant either one gets dragged. Prefer the lower-indexed
      // edge (first); fall back to the other only when the crossing lands on
      // (or within epsilon of) edge `first`'s own endpoint, i.e. it has
      // nothing to split there.
      if (hit.t > BOUNDARY_EPSILON && hit.t < 1 - BOUNDARY_EPSILON) {
        splitsByEdge[first].push({ t: hit.t, point: hit.point });
      } else if (hit.u > BOUNDARY_EPSILON && hit.u < 1 - BOUNDARY_EPSILON) {
        splitsByEdge[second].push({ t: hit.u, point: hit.point });
      } else {
        continue;
      }
      scheduled.push(hit.point);
    }
  }

  const result = [];
  for (let index = 0; index < edgeCount; index++) {
    result.push(boundary[index]);
    const edgeSplits = splitsByEdge[index].sort((a, b) => a.t - b.t);
    for (const split of edgeSplits) {
      const previous = result[result.length - 1];
      if (!isSameCrossing(previous, split.point)) result.push(split.point);
    }
  }
  return result;
}

// Generous — real input converges in a single extra confirmation pass (see
// singleIntersectionPass's own comment for why); this just bounds the loop
// so a pathological or corrupted boundary can never spin forever instead of
// returning its best-effort result.
const MAX_NORMALIZATION_PASSES = 10;

export function boundaryWithIntersectionPoints(points) {
  let boundary = normalizeBoundary(points);
  for (let pass = 0; pass < MAX_NORMALIZATION_PASSES; pass++) {
    const next = singleIntersectionPass(boundary);
    if (next.length === boundary.length) return next;
    boundary = next;
  }
  return boundary;
}

export function isFillableBoundary(points) {
  return filledPolygonFaces(points).length > 0;
}

// A route/LINEAR measurement needs at least 2 geometrically DISTINCT points,
// not just a length >= 2 — unlike zones/AREA measurements (guarded by
// isFillableBoundary above), nothing previously stopped a fast double-click
// that barely moves the cursor from saving (and rendering) a zero-length
// clampToGround polyline. A degenerate ground-clamped line like that is the
// same class of crash the polygon guards above exist for (see
// ZoneDrawLayer.jsx's hasValidRing comment on CLAMP_TO_GROUND + a NaN
// cartesian): Cesium tessellates GroundPolylinePrimitive geometry on a worker
// thread, and a zero-length segment's degenerate normal/cross-product makes
// that tessellation fail — silently, and only for THIS entity, which is why
// it looked like "the shape vanishes but everything else on the map (and the
// sidebar's own record of it) is fine".
export function isValidLine(points) {
  if (!Array.isArray(points)) return false;
  let distinctCount = 0;
  let previous = null;
  for (const point of points) {
    if (!finiteBoundaryPoint(point)) return false;
    if (!previous || !pointsMatch(previous, point, BOUNDARY_EPSILON)) {
      distinctCount += 1;
      previous = point;
    }
  }
  return distinctCount >= 2;
}

export function filledPolygonAreaM2(points) {
  return filledPolygonFaces(points).reduce((total, face) => total + polygonAreaM2(face), 0);
}

export function filledPolygonCentroid(points) {
  const faces = filledPolygonFaces(points);
  if (!faces.length) return centroid(normalizeBoundary(points));
  let totalArea = 0;
  let weightedLat = 0;
  let weightedLng = 0;
  for (const face of faces) {
    const area = polygonAreaM2(face);
    const center = centroid(face);
    totalArea += area;
    weightedLat += center[0] * area;
    weightedLng += center[1] * area;
  }
  return totalArea > 0 ? [weightedLat / totalArea, weightedLng / totalArea] : centroid(faces[0]);
}

function pointsMatch(a, b, epsilon = 1e-9) {
  return Math.abs(a[0] - b[0]) <= epsilon && Math.abs(a[1] - b[1]) <= epsilon;
}

function orientation(a, b, c) {
  const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(cross) <= 1e-12) return 0;
  return cross > 0 ? 1 : -1;
}

function pointOnSegment(point, start, end) {
  return orientation(start, end, point) === 0 &&
    point[0] >= Math.min(start[0], end[0]) - 1e-12 &&
    point[0] <= Math.max(start[0], end[0]) + 1e-12 &&
    point[1] >= Math.min(start[1], end[1]) - 1e-12 &&
    point[1] <= Math.max(start[1], end[1]) + 1e-12;
}

function segmentsTouchOrCross(a, b, c, d) {
  const abC = orientation(a, b, c);
  const abD = orientation(a, b, d);
  const cdA = orientation(c, d, a);
  const cdB = orientation(c, d, b);
  if (abC * abD < 0 && cdA * cdB < 0) return true;
  return (abC === 0 && pointOnSegment(c, a, b)) ||
    (abD === 0 && pointOnSegment(d, a, b)) ||
    (cdA === 0 && pointOnSegment(a, c, d)) ||
    (cdB === 0 && pointOnSegment(b, c, d));
}

export function canAppendPolygonVertex(points, candidate) {
  if (!Array.isArray(points) || !Array.isArray(candidate) || candidate.length < 2 ||
    !Number.isFinite(candidate[0]) || !Number.isFinite(candidate[1])) return false;
  if (points.some(point => !Array.isArray(point) || point.length < 2 ||
    !Number.isFinite(point[0]) || !Number.isFinite(point[1]))) return false;
  if (points.length === 0) return true;
  if (points.some(point => pointsMatch(point, candidate))) return false;

  const segmentStart = points[points.length - 1];
  for (let edgeIndex = 0; edgeIndex < points.length - 2; edgeIndex++) {
    if (segmentsTouchOrCross(segmentStart, candidate, points[edgeIndex], points[edgeIndex + 1])) {
      return false;
    }
  }
  return true;
}

export function isSimplePolygon(points) {
  if (!Array.isArray(points) || points.length < 3) return false;
  if (points.some(point => !Array.isArray(point) || point.length < 2 ||
    !Number.isFinite(point[0]) || !Number.isFinite(point[1]))) return false;

  const edgeCount = points.length;
  for (let edgeIndex = 0; edgeIndex < edgeCount; edgeIndex++) {
    const start = points[edgeIndex];
    const end = points[(edgeIndex + 1) % edgeCount];
    if (pointsMatch(start, end)) return false;

    for (let otherIndex = edgeIndex + 1; otherIndex < edgeCount; otherIndex++) {
      const adjacent = otherIndex === edgeIndex + 1 || (edgeIndex === 0 && otherIndex === edgeCount - 1);
      if (adjacent) continue;
      const otherStart = points[otherIndex];
      const otherEnd = points[(otherIndex + 1) % edgeCount];
      if (segmentsTouchOrCross(start, end, otherStart, otherEnd)) return false;
    }
  }

  return polygonAreaM2(points) > 0.01;
}

// Dairesel ölçüm alanı (m²) — merkez [lat,lng] ve yarıçap (metre).
export function circleAreaM2(radiusMeters) {
  return Math.PI * radiusMeters * radiusMeters;
}

// Noktaların aritmetik ortalaması — etiket/ikon çapa noktası için yeterli
// (küçük bölgesel ölçekte gerçek "centroid" ile pratik fark yaratmaz).
export function centroid(points) {
  const n = points.length;
  return [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
}

// Bir merkez noktadan verilen açıda (derece, kuzeyden saat yönünde) ve
// mesafede (metre) hedef nokta — küresel "destination point" formülü.
export function destinationPoint([lat, lng], bearingDeg, distanceMeters) {
  const delta = distanceMeters / EARTH_RADIUS_M;
  const theta = toRad(bearingDeg);
  const phi1 = toRad(lat), lambda1 = toRad(lng);
  const phi2 = Math.asin(
    Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(theta)
  );
  const lambda2 = lambda1 + Math.atan2(
    Math.sin(theta) * Math.sin(delta) * Math.cos(phi1),
    Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2)
  );
  const lngDeg = (((lambda2 * 180) / Math.PI) + 540) % 360 - 180; // -180..180 aralığına sar
  return [(phi2 * 180) / Math.PI, lngDeg];
}

// Merkez + yarıçaptan (metre) çokgen yaklaşıklığı — orta çift-tık menüsünün
// "Alan" seçeneği tek noktadan dairesel bir yasak bölge tanımlar; mevcut
// zone veri modeli/render/kaçınma mantığı zaten çokgen tabanlı olduğundan
// hiçbiri değişmeden yeniden kullanılabiliyor.
export function circlePolygon(center, radiusMeters, sides = 28) {
  const points = [];
  for (let i = 0; i < sides; i++) points.push(destinationPoint(center, (360 * i) / sides, radiusMeters));
  return points;
}

// Merkez + yarı-genişlik/yarı-yükseklik (metre, D-B/K-G) çevresinde eksene
// hizalı bir dikdörtgen köşeleri — orta çift-tık menüsünün "Alan Tanımla"
// akışındaki Dikdörtgen seçeneği için (bkz. ContextActionMenu.jsx). circlePolygon
// ile aynı yaklaşıklık düzeyinde: köşegen mesafe + köşeye olan açı hesaplanıp
// destinationPoint ile dört köşe tek tek üretilir. Dönüş NE→SE→SW→NW sırasıyla
// kapalı bir çokgen köşe listesi (zone veri modeliyle — polygonAreaM2/render —
// birebir uyumlu, circlePolygon'un ürettiği formatın aynısı).
export function rectanglePolygon(center, halfWidthM, halfHeightM) {
  const diag = Math.sqrt(halfWidthM * halfWidthM + halfHeightM * halfHeightM);
  const cornerBearing = (Math.atan2(halfWidthM, halfHeightM) * 180) / Math.PI; // kuzeyden NE köşesine açı
  return [
    destinationPoint(center, cornerBearing, diag),       // KD (NE)
    destinationPoint(center, 180 - cornerBearing, diag),  // GD (SE)
    destinationPoint(center, 180 + cornerBearing, diag),  // GB (SW)
    destinationPoint(center, 360 - cornerBearing, diag),  // KB (NW)
  ];
}

// Ray-casting: nokta çokgenin içinde mi? Degenerate (<3 nokta) bir "çokgen"
// hiçbir alanı kapatmaz — polygonAreaM2'deki aynı erken-çıkışla tutarlı olarak
// burada da açıkça `false` döner (asla yanlışlıkla "içeride" saymaz).
function pointInSimplePolygon(point, polygon) {
  if (!polygon || polygon.length < 3) return false;
  const [px, py] = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects = (yi > py) !== (yj > py) &&
      px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

// Faces-based core — shared by pointInPolygon below AND by
// drawingGeometry.js's mode-aware drawingPointInPolygon (Terrain/Legacy ×
// Rules On/Off decide how a raw ring becomes `faces`; this is the one place
// that then answers "is this point inside them").
export function pointInFaces(point, faces) {
  return faces.some(face => pointInSimplePolygon(point, face));
}

export function pointInPolygon(point, polygon) {
  return pointInFaces(point, filledPolygonFaces(polygon));
}

function segmentsIntersect(p1, p2, p3, p4) {
  const d = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
         ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

// Bir doğru parçası çokgenin herhangi bir kenarını kesiyor mu (ya da uçlarından biri içeride mi)?
// Degenerate (<3 nokta) bir çokgen hiçbir kenar/alan tanımlamaz — pointInPolygon
// ile aynı guard, tutarlılık için burada da erken `false` döner.
// Faces-based core — see pointInFaces above for why this is split out.
export function segmentIntersectsFaces(p1, p2, faces) {
  for (const face of faces) {
    if (pointInSimplePolygon(p1, face) || pointInSimplePolygon(p2, face)) return true;
    for (let i = 0; i < face.length; i++) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      if (segmentsIntersect(p1, p2, a, b)) return true;
    }
  }
  return false;
}

export function segmentIntersectsPolygon(p1, p2, polygon) {
  return segmentIntersectsFaces(p1, p2, filledPolygonFaces(polygon));
}

function dist(a, b) {
  const dl = a[0] - b[0], dn = a[1] - b[1];
  return Math.sqrt(dl * dl + dn * dn);
}

function isSamePoint(a, b, eps = 1e-9) {
  return Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps;
}

// Padded lat/lng bounding box for an arbitrary list of points — shared by
// boundingBoxCorners (a closed zone ring) and zonesNearRoute (an open route's
// start/waypoints/goal) below. Small regions get a barely-visible percentage
// margin, so an absolute floor (degrees) is enforced to keep the safety
// margin meaningful regardless of how small the input span is.
function pointsBoundingBox(points) {
  const lats = points.map(p => p[0]), lngs = points.map(p => p[1]);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const MIN_MARGIN = 0.0006;
  const marginLat = Math.max((maxLat - minLat) * 0.15, MIN_MARGIN);
  const marginLng = Math.max((maxLng - minLng) * 0.15, MIN_MARGIN);
  return {
    minLat: minLat - marginLat, maxLat: maxLat + marginLat,
    minLng: minLng - marginLng, maxLng: maxLng + marginLng,
  };
}

// Çokgenin (marjinla dışa ofsetlenmiş) bounding box köşeleri — rankedDetourCandidates'ın
// aday listesi için tek yerden üretilir.
function boundingBoxCorners(polygon) {
  const box = pointsBoundingBox(polygon);
  return [
    [box.minLat, box.minLng],
    [box.minLat, box.maxLng],
    [box.maxLat, box.minLng],
    [box.maxLat, box.maxLng],
  ];
}

// Zones relevant to a route — sending every zone drawn anywhere on the map
// to the backend planner as a restricted area is wasteful once there are
// many of them, and most aren't anywhere near this particular route. A zone
// is "relevant" if any of its own vertices fall inside the padded bounding
// box covering the route's start/waypoints/goal (pointsBoundingBox above) —
// a cheap point-in-box test. A zone that passes through the box without any
// vertex landing inside it (e.g. one much larger than the route's own span)
// is a rare enough edge case that a full polygon/rectangle intersection
// isn't worth the added complexity here.
export function zonesNearRoute(routePoints, zones) {
  if (!Array.isArray(routePoints) || routePoints.length === 0 || !Array.isArray(zones)) return [];
  const box = pointsBoundingBox(routePoints);
  return zones.filter(zone =>
    Array.isArray(zone?.coordinates) &&
    zone.coordinates.some(([lat, lng]) =>
      lat >= box.minLat && lat <= box.maxLat && lng >= box.minLng && lng <= box.maxLng));
}

// Çokgenin bounding box köşelerini, start/end açısından TERCİH SIRASINA göre
// (en iyiden en kötüye) sıralı bir liste olarak döner — routeAroundZones bu
// listeyi baştan sona DENER (geriye izleme/backtracking), tek bir "en iyi"
// köşeyi seçip o çözüme götürmezse pes eden bir tasarımın aksine.
//
// ÖNEMLİ (bkz. bu modülün eski hâlinin bug'ı): routeAroundZones recursion'un
// ikinci seviyesinde bu fonksiyonu start VEYA end olarak ÖNCEKİ seviyede
// seçilmiş köşenin KENDİSİYLE çağırabilir — "en yakın köşe" saf mesafeyle
// seçilirse köşe kendine mesafe 0 olduğundan yine KENDİSİNİ seçer, hiç
// ilerleme kaydedilmez ve bütçe tükenene kadar bu tekrarlanır. Düzeltme:
// (1) start/end'e eşit köşeler aday dışı bırakılır — kendine referans
// yapısal olarak imkânsız hâle gelir; (2) adaylar üç kademede sıralanır:
// önce HER İKİ bacağı da (start→köşe VE köşe→end) zone'u kesmeyenler, sonra
// sadece start→köşe bacağı temiz olanlar (dıştaki recursion bu bacağı hemen
// kapatır), sonra kalanlar — her kademe kendi içinde toplam mesafeye göre.
// Tek bir simetrik köşe çifti arasında salınıp asla ilerlemeyen bir durumda
// bile (iki aday sürekli birbirini "en iyi" seçip dursa da) routeAroundZones
// bu SIRALI listedeki bir sonraki adaya geçtiğinden nihayetinde ya bir çözüm
// bulunur ya da gerçekten tüm adaylar tükenir.
function rankedDetourCandidates(start, end, polygon, intersects) {
  const allCorners = boundingBoxCorners(polygon);
  const corners = allCorners.filter(c => !isSamePoint(c, start) && !isSamePoint(c, end));
  const candidates = corners.length ? corners : allCorners; // uç durum: hepsi start/end'e eşitse (pratikte olmaz) eski adaylara düş

  const byTotalDist = (list) => [...list].sort((a, b) =>
    (dist(start, a) + dist(a, end)) - (dist(start, b) + dist(b, end))
  );

  const fullyClear   = candidates.filter(c => !intersects(start, c, polygon) && !intersects(c, end, polygon));
  const startLegOnly = candidates.filter(c => !fullyClear.includes(c) && !intersects(start, c, polygon));
  const rest         = candidates.filter(c => !fullyClear.includes(c) && !startLegOnly.includes(c));

  return [...byTotalDist(fullyClear), ...byTotalDist(startLegOnly), ...byTotalDist(rest)];
}

// start→end bacağını tüm bölgelere karşı kontrol eder, kesişme varsa etrafından
// dolanacak ara nokta(lar) ekler. Dönüş: [ ...detourWaypoints, end ] BAŞARILI ise,
// maxDetours sınırına rağmen hiçbir aday köşeyle geçerli bir rota kurulamazsa
// `null` (çağıran taraf bunu "rota planlanamadı" olarak ele almalı — sessizce
// bölgeyi kesen bir rota asla döndürülmez).
// ÖNEMLİ: hem start→detour hem detour→end bacaklarını AYRI AYRI tekrar kontrol
// eder — sadece ikincisini kontrol etmek, uçağın kaçınma noktasına GİDERKEN
// bölgenin kenarından geçebilmesine yol açan bir açık kapı bırakıyordu.
// `intersects(p1, p2, polygon)` is injectable so callers who need the
// Terrain/Legacy × Rules On/Off-aware boundary test (see drawingGeometry.js's
// drawingSegmentIntersectsPolygon) can pass it in without this module having
// to import that mode-aware layer itself (drawingGeometry.js already imports
// FROM here — importing back would be circular). Defaults to the plain
// mode-agnostic segmentIntersectsPolygon, preserving every existing caller's
// behavior exactly.
export function routeAroundZones(start, end, zones, maxDetours = 2, intersects = segmentIntersectsPolygon) {
  if (!zones || zones.length === 0) return [end];

  const blocking = zones.find(z => intersects(start, end, z.coordinates));
  if (!blocking) return [end];
  if (maxDetours <= 0) return null; // kaçınma bütçesi tükendi — geçerli bir rota kurulamadı

  // Adayları sırayla dene (geriye izleme) — biri çözüme götürmezse bir sonrakine geç.
  for (const detour of rankedDetourCandidates(start, end, blocking.coordinates, intersects)) {
    const toDetour = routeAroundZones(start, detour, zones, maxDetours - 1, intersects); // her zaman `detour` ile biter
    if (!toDetour) continue;
    const fromDetour = routeAroundZones(detour, end, zones, maxDetours - 1, intersects); // her zaman `end` ile biter
    if (!fromDetour) continue;
    return [...toDetour.slice(0, -1), detour, ...fromDetour];
  }
  return null; // hiçbir aday köşe bu bütçeyle bir çözüme götürmedi
}

// Tek hedefli ([end]) veya çok noktalı ([wp1,wp2,...]) bir rotanın HER bacağını
// yasak bölgelere karşı kontrol edip gerekli kaçınma noktalarıyla genişletir.
// Dönüş: başarılıysa düz bir waypoint listesi (varsa detour noktaları dahil,
// orijinal noktaların hepsi sırayla içinde); herhangi bir bacak için geçerli bir
// kaçınma rotası bulunamazsa `null` (çağıran taraf bunu "rota planlanamadı"
// olarak ele almalı — sessizce bölgeyi kesen bir rota asla döndürülmez).
export function buildAvoidingRoute(start, points, zones, intersects = segmentIntersectsPolygon) {
  const result = [];
  let from = start;
  for (const to of points) {
    const leg = routeAroundZones(from, to, zones, 2, intersects);
    if (!leg) return null;
    result.push(...leg);
    from = to;
  }
  return result;
}
