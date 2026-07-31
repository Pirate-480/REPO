import { describe, it, expect } from "vitest";
import {
  haversineMeters, polylineLengthMeters, polygonAreaM2, circleAreaM2,
  centroid, destinationPoint, circlePolygon, pointInPolygon,
  segmentIntersectsPolygon, routeAroundZones, buildAvoidingRoute, isSimplePolygon,
  canAppendPolygonVertex, zonesNearRoute, isValidLine, boundaryDiagonalMeters,
  boundaryWithIntersectionPoints, filledPolygonFaces, boundaryGeodesicSubdivided,
} from "./geometry.js";

const SQUARE = [[0, 0], [0, 1], [1, 1], [1, 0]]; // ~111km x 111km kaba kare

describe("haversineMeters / polylineLengthMeters", () => {
  it("aynı nokta için 0 döner", () => {
    expect(haversineMeters([40, 29], [40, 29])).toBe(0);
  });

  it("bilinen bir enlem farkı için ~111km civarı mesafe döner", () => {
    const m = haversineMeters([40, 29], [41, 29]);
    expect(m).toBeGreaterThan(110000);
    expect(m).toBeLessThan(112000);
  });

  it("polylineLengthMeters ardışık segment mesafelerini toplar", () => {
    const total = polylineLengthMeters([[40, 29], [41, 29], [41, 30]]);
    const leg1 = haversineMeters([40, 29], [41, 29]);
    const leg2 = haversineMeters([41, 29], [41, 30]);
    expect(total).toBeCloseTo(leg1 + leg2, 5);
  });
});

describe("boundaryDiagonalMeters", () => {
  it("degenerate (<2 point) input returns 0", () => {
    expect(boundaryDiagonalMeters([])).toBe(0);
    expect(boundaryDiagonalMeters([[0, 0]])).toBe(0);
    expect(boundaryDiagonalMeters(null)).toBe(0);
  });

  it("returns the bounding-box diagonal, matching the corner-to-corner haversine distance", () => {
    const boundary = [[40, 29], [41, 29], [41, 30], [40, 30]];
    expect(boundaryDiagonalMeters(boundary)).toBeCloseTo(haversineMeters([40, 29], [41, 30]), 5);
  });
});

describe("boundaryWithIntersectionPoints", () => {
  it("returns a simple (non-crossing) boundary unchanged", () => {
    const boundary = [[0, 0], [0, 1], [1, 1], [1, 0]];
    expect(boundaryWithIntersectionPoints(boundary)).toEqual(boundary);
  });

  it("splices exactly one vertex per crossing into a self-intersecting (bowtie) boundary", () => {
    const bowtie = [[0, 0], [1, 1], [0, 1], [1, 0]]; // two diagonals crossing near (0.5, 0.5)
    const split = boundaryWithIntersectionPoints(bowtie);
    expect(split).toHaveLength(5);
    // Geodesic-accurate, not the flat chord midpoint — see the large-scale
    // test below for why exact-midpoint math isn't good enough here.
    const crossing = split.filter(([lat, lng]) => Math.abs(lat - 0.5) < 0.01 && Math.abs(lng - 0.5) < 0.01);
    expect(crossing).toHaveLength(1);
  });

  it("places a large (theater-scale) crossing on the true geodesic, not the flat-chord approximation", () => {
    // A bowtie spanning ~35 degrees of longitude at mid-latitude (comparable
    // to ZONE-27: a self-intersecting zone spanning hundreds of km) — flat
    // lat/lng chord math and true great-circle geodesics visibly diverge at
    // this scale, which is exactly what made a straight flat-math crossing
    // land tens of km from where the rendered (geodesic) edges actually
    // cross on screen.
    const bowtie = [[36, 26], [42, 45], [42, 26], [36, 45]];
    const split = boundaryWithIntersectionPoints(bowtie);
    expect(split).toHaveLength(5);
    const inserted = split.find(point => !bowtie.some(corner => corner[0] === point[0] && corner[1] === point[1]));
    expect(inserted).toBeDefined();
    const flatChordMidpoint = [39, 35.5];
    // The geodesic crossing is measurably off the flat chord midpoint — this
    // is the regression check: it must NOT collapse back to flat math.
    expect(haversineMeters(inserted, flatChordMidpoint)).toBeGreaterThan(1000);
    // ...but it must still land near the shape's own middle, not somewhere
    // wildly wrong.
    expect(haversineMeters(inserted, flatChordMidpoint)).toBeLessThan(150000);
  });

  it("is idempotent — re-running on an already-split boundary adds nothing new", () => {
    const bowtie = [[0, 0], [1, 1], [0, 1], [1, 0]];
    const split = boundaryWithIntersectionPoints(bowtie);
    expect(boundaryWithIntersectionPoints(split)).toHaveLength(split.length);
  });

  it("keeps face decomposition identical before and after the crossing is made explicit", () => {
    const bowtie = [[0, 0], [1, 1], [0, 1], [1, 0]];
    const split = boundaryWithIntersectionPoints(bowtie);
    expect(filledPolygonFaces(split).length).toBe(filledPolygonFaces(bowtie).length);
  });

  it("makes filledPolygonFaces land its own crossing vertex EXACTLY on the already-explicit inserted point", () => {
    // Theater-scale, like ZONE-27 — filledPolygonFaces re-detects this same
    // crossing from a DIFFERENT (shorter, post-split) edge pairing than the
    // one that originally produced it, so the two independent geodesic
    // estimates don't land bit-for-bit identical on their own; only the
    // snap-to-known-vertex step in filledPolygonFaces makes them agree. This
    // is the fill-vs-border consistency itself, not just a proxy for it.
    const bowtie = [[36, 26], [42, 45], [42, 26], [36, 45]];
    const split = boundaryWithIntersectionPoints(bowtie);
    const inserted = split.find(point => !bowtie.some(corner => corner[0] === point[0] && corner[1] === point[1]));
    const faces = filledPolygonFaces(split);
    expect(faces.length).toBe(2);
    for (const face of faces) {
      const nearCrossing = face.find(p => haversineMeters(p, inserted) < 1000);
      expect(nearCrossing).toBeDefined();
      expect(nearCrossing[0]).toBe(inserted[0]);
      expect(nearCrossing[1]).toBe(inserted[1]);
    }
  });

  it("inserts one vertex per crossing when they're on different, unrelated edge pairs", () => {
    // Two independent bowties joined into one ring by bridge edges routed
    // to avoid crossing anything else (a vertical bridge out, a horizontal
    // + vertical bridge back) — verified by construction, not just assumed.
    const boundary = [
      [0, 0], [1, 1], [0, 1], [1, 0],
      [1, 100], [2, 101], [1, 101], [2, 100], [0, 100],
    ];
    const split = boundaryWithIntersectionPoints(boundary);
    const inserted = split.filter(p => !boundary.some(c => c[0] === p[0] && c[1] === p[1]));
    expect(inserted).toHaveLength(2);
    expect(inserted.some(p => haversineMeters(p, [0.5, 0.5]) < 10000)).toBe(true);
    expect(inserted.some(p => haversineMeters(p, [1.5, 100.5]) < 10000)).toBe(true);
  });

  it("inserts one vertex per crossing when the SAME edge is crossed by two different edges", () => {
    // e0 is the edge lat=5 from lng=0 to lng=10; two short edges cross it
    // near lng=2 and lng=8 respectively — both crossings land on e0 itself.
    const boundary = [
      [5, 0], [5, 10],
      [6, 9], [4, 7],
      [4, 3], [6, 1],
    ];
    const split = boundaryWithIntersectionPoints(boundary);
    const inserted = split.filter(p => !boundary.some(c => c[0] === p[0] && c[1] === p[1]));
    expect(inserted).toHaveLength(2);
    expect(inserted.every(([lat]) => Math.abs(lat - 5) < 0.5)).toBe(true);
  });

  it("normalizes a boundary an edit turned self-intersecting, with exactly one new vertex", () => {
    // "Before": a plain simple square. "After": the same 4 points with two
    // of them swapped, as dragging a vertex across an edge would produce —
    // exactly the bowtie shape, framed as an edit rather than a fresh draw.
    const beforeEdit = [[0, 0], [0, 1], [1, 1], [1, 0]];
    expect(isSimplePolygon(beforeEdit)).toBe(true);
    const afterEdit = [beforeEdit[0], beforeEdit[2], beforeEdit[1], beforeEdit[3]];
    expect(isSimplePolygon(afterEdit)).toBe(false);
    const split = boundaryWithIntersectionPoints(afterEdit);
    expect(split).toHaveLength(5);
  });

  it("normalizes a boundary an edit turned into a multi-crossing star, with one vertex per crossing", () => {
    // Reordering a simple pentagon's vertices to visit every other one turns
    // it into a pentagram — the classic "several new crossings from one
    // topology change" edit case, with exactly 5 self-intersections.
    const pentagon = Array.from({ length: 5 }, (_, i) => {
      const angle = (i / 5) * Math.PI * 2;
      return [40 + Math.sin(angle), 30 + Math.cos(angle)];
    });
    expect(isSimplePolygon(pentagon)).toBe(true);
    const pentagram = [pentagon[0], pentagon[2], pentagon[4], pentagon[1], pentagon[3]];
    expect(isSimplePolygon(pentagram)).toBe(false);
    const split = boundaryWithIntersectionPoints(pentagram);
    expect(split).toHaveLength(10); // 5 original + 5 crossings
    expect(filledPolygonFaces(split).length).toBeGreaterThan(0);
  });

  it("merges independently-computed crossings that land within metres of each other into one vertex", () => {
    // Two overlapping bowties offset by ~10m — every edge pair's own
    // crossing estimate lands within CROSSING_DEDUP_METERS of the others,
    // so they must all resolve to a single inserted vertex, not several
    // near-duplicates.
    const boundary = [
      [0, 0], [1, 1],
      [0.0001, 1], [1.0001, 0],
      [0.00005, 0], [1.00005, 1],
      [0.00015, 1], [1.00015, 0],
    ];
    const split = boundaryWithIntersectionPoints(boundary);
    const inserted = split.filter(p => !boundary.some(c => c[0] === p[0] && c[1] === p[1]));
    expect(inserted).toHaveLength(1);
  });

  it("does not duplicate a vertex that already lies exactly on another (non-adjacent) edge", () => {
    // Vertex (1, 0) sits exactly on the bottom edge (0,0)-(2,0) — a
    // self-touch, not a genuine X crossing between two segment interiors.
    const boundary = [[0, 0], [2, 0], [2, 2], [1, 0], [0, 2]];
    const split = boundaryWithIntersectionPoints(boundary);
    expect(split).toHaveLength(boundary.length);
  });

  it("fully normalizes a complex self-intersecting star polygon and stays idempotent", () => {
    const N = 40;
    const star = Array.from({ length: N }, (_, i) => {
      const angle = (i / N) * Math.PI * 2 * 7; // high-frequency winding -> many self-crossings
      const radius = 5 + (i % 5);
      return [35 + radius * Math.sin(angle), 30 + radius * Math.cos(angle)];
    });
    const split = boundaryWithIntersectionPoints(star);
    expect(split.length).toBeGreaterThan(star.length);
    expect(filledPolygonFaces(split).length).toBeGreaterThan(0);
    // No two distinct vertices should be closer than the dedup tolerance —
    // if they were, they should have been merged into one instead.
    for (let i = 0; i < split.length; i++) {
      for (let j = i + 1; j < split.length; j++) {
        expect(haversineMeters(split[i], split[j])).toBeGreaterThanOrEqual(25);
      }
    }
    expect(boundaryWithIntersectionPoints(split)).toHaveLength(split.length);
  });

  it("stays perfectly stable across 100 repeated normalization passes", () => {
    const bowtie = [[0, 0], [1, 1], [0, 1], [1, 0]];
    let current = boundaryWithIntersectionPoints(bowtie);
    const stableLength = current.length;
    for (let i = 0; i < 100; i++) {
      current = boundaryWithIntersectionPoints(current);
      expect(current).toHaveLength(stableLength);
    }
  });
});

describe("boundaryGeodesicSubdivided", () => {
  it("returns an open ring — no duplicate closing point", () => {
    const triangle = [[0, 0], [0, 0.01], [0.01, 0]];
    const dense = boundaryGeodesicSubdivided(triangle);
    expect(dense[0]).toEqual(triangle[0]);
    const last = dense[dense.length - 1];
    expect(haversineMeters(last, triangle[0])).toBeGreaterThan(0);
  });

  it("includes every original vertex, in order", () => {
    const triangle = [[40, 29], [40.01, 29], [40.01, 29.01]];
    const dense = boundaryGeodesicSubdivided(triangle);
    for (const vertex of triangle) {
      expect(dense.some(p => p[0] === vertex[0] && p[1] === vertex[1])).toBe(true);
    }
  });

  it("subdivides a long edge into multiple short segments close to the target length", () => {
    const edge = [[0, 0], [0, 0.01], [0.01, 0.01], [0.01, 0]]; // ~1.1km square
    const dense = boundaryGeodesicSubdivided(edge);
    expect(dense.length).toBeGreaterThan(edge.length * 50); // ~1.1km / 4m target ≈ 275 points/edge
    for (let i = 1; i < dense.length; i++) {
      expect(haversineMeters(dense[i - 1], dense[i])).toBeLessThan(10);
    }
  });

  it("does not over-subdivide an edge already shorter than the target segment", () => {
    const tiny = [[0, 0], [0, 0.0000005], [0.0000005, 0]]; // sub-metre edges
    const dense = boundaryGeodesicSubdivided(tiny);
    expect(dense.length).toBe(tiny.length);
  });

  it("caps segment count for a theater-scale edge instead of generating an unbounded number of points", () => {
    const huge = [[36, 26], [42, 45], [42, 26]]; // ~2000km+ edges
    const dense = boundaryGeodesicSubdivided(huge);
    // 3 edges * 250-segment cap = at most 750 points.
    expect(dense.length).toBeLessThanOrEqual(750);
  });

  it("keeps a self-intersecting boundary's fill (per-face) and border (whole-boundary) within a metre of each other everywhere", () => {
    // This is the actual fix. filledPolygonFaces() needs to split BOTH
    // crossing edges to build correct faces (see its own "snap to known
    // vertex" comment), while boundaryWithIntersectionPoints() deliberately
    // splits only ONE of the two (see its own comment on why: one physical
    // crossing is one point, not two) — so a face's fill can walk a shared
    // edge as two sub-segments (e.g. P2-C, then C-P3) while the border walks
    // the exact same physical edge as one un-split segment (P2-P3). Their
    // independent 4m-target subdivisions are consequently NOT required to
    // land on bit-identical points (two independently-4m-spaced grids over
    // the same line can land several metres apart vertex-to-nearest-vertex,
    // purely from spacing phase — that's not drift, it's sampling) — what
    // actually matters is that the LINES they trace stay within a metre of
    // each other everywhere, measured as point-to-segment distance, which
    // the ≤4m-chord sagitta (a few mm at most) already guarantees.
    const bowtie = [[39, 35], [39.01, 35.01], [39, 35.01], [39.01, 35]];
    const split = boundaryWithIntersectionPoints(bowtie);
    const faces = filledPolygonFaces(split);
    const wholeDense = boundaryGeodesicSubdivided(split);
    const toXY = ([lat, lng]) => [lng * 111320 * Math.cos(lat * Math.PI / 180), lat * 111320];
    const pointToSegmentMeters = (p, a, b) => {
      const [px, py] = toXY(p), [ax, ay] = toXY(a), [bx, by] = toXY(b);
      const dx = bx - ax, dy = by - ay;
      const lengthSq = dx * dx + dy * dy;
      let t = lengthSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lengthSq : 0;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    };
    const distanceToPolylineMeters = (point, polyline) => {
      let min = Infinity;
      for (let i = 0; i < polyline.length; i++) {
        min = Math.min(min, pointToSegmentMeters(point, polyline[i], polyline[(i + 1) % polyline.length]));
      }
      return min;
    };
    for (const face of faces) {
      for (const point of boundaryGeodesicSubdivided(face)) {
        expect(distanceToPolylineMeters(point, wholeDense)).toBeLessThan(1);
      }
    }
  });
});

describe("polygonAreaM2", () => {
  it("<3 noktalı degenerate girişte 0 döner", () => {
    expect(polygonAreaM2([])).toBe(0);
    expect(polygonAreaM2([[0, 0]])).toBe(0);
    expect(polygonAreaM2([[0, 0], [1, 1]])).toBe(0);
  });

  it("kabaca kare bir bölge için pozitif, makul büyüklükte alan döner", () => {
    const area = polygonAreaM2(SQUARE);
    expect(area).toBeGreaterThan(0);
    // ~111km kenarlı bir "kare" (enlem/boylam düzleştirmesiyle) ~1e10 m² mertebesinde
    expect(area).toBeGreaterThan(1e9);
  });
});

describe("isSimplePolygon", () => {
  it.each([
    ["fewer than three points", [[0, 0], [1, 1]]],
    ["a repeated adjacent vertex", [[0, 0], [0, 1], [0, 1], [1, 0]]],
    ["crossed edges", [[0, 0], [1, 1], [0, 1], [1, 0]]],
    ["zero area", [[0, 0], [1, 1], [2, 2]]],
  ])("rejects %s", (_scenario, points) => {
    expect(isSimplePolygon(points)).toBe(false);
  });

  it("accepts a non-intersecting closed ring", () => {
    expect(isSimplePolygon(SQUARE)).toBe(true);
  });
});

describe("isValidLine", () => {
  it.each([
    ["fewer than two points", [[40, 29]]],
    ["an empty array", []],
    ["two identical points (fast double-click, no cursor movement)", [[40, 29], [40, 29]]],
    ["three points that all collapse to the same location", [[40, 29], [40, 29], [40, 29]]],
    ["a non-array input", null],
    ["a non-finite coordinate", [[40, 29], [NaN, 29]]],
  ])("rejects %s", (_scenario, points) => {
    expect(isValidLine(points)).toBe(false);
  });

  it("accepts two geometrically distinct points", () => {
    expect(isValidLine([[40, 29], [41, 30]])).toBe(true);
  });

  it("accepts a longer route even with a duplicated interior waypoint", () => {
    expect(isValidLine([[40, 29], [40, 29], [41, 30]])).toBe(true);
  });
});

describe("canAppendPolygonVertex", () => {
  it("accepts an open-path vertex even when closing at that stage would cross an edge", () => {
    const openPath = [[0, 0], [0, 3], [2, 1]];
    const candidate = [2, 3];

    expect(isSimplePolygon([...openPath, candidate])).toBe(false);
    expect(canAppendPolygonVertex(openPath, candidate)).toBe(true);
  });

  it.each([
    ["a repeated vertex", [[0, 0], [0, 2], [2, 2]], [0, 0]],
    ["an edge crossing the open path", [[0, 0], [0, 2], [2, 2]], [-1, 1]],
  ])("rejects %s", (_scenario, points, candidate) => {
    expect(canAppendPolygonVertex(points, candidate)).toBe(false);
  });
});

describe("circleAreaM2 / circlePolygon", () => {
  it("çember alanı formülüyle eşleşir", () => {
    expect(circleAreaM2(100)).toBeCloseTo(Math.PI * 100 * 100, 5);
  });

  it("circlePolygon istenen sayıda köşe üretir", () => {
    const poly = circlePolygon([40, 29], 500, 12);
    expect(poly).toHaveLength(12);
  });

  it("circlePolygon köşeleri merkeze yaklaşık yarıçap kadar uzaklıkta", () => {
    const center = [40, 29];
    const radius = 1000;
    const poly = circlePolygon(center, radius, 8);
    poly.forEach(p => {
      expect(haversineMeters(center, p)).toBeCloseTo(radius, -1); // ~10m tolerans
    });
  });
});

describe("centroid", () => {
  it("noktaların aritmetik ortalamasını döner", () => {
    expect(centroid([[0, 0], [2, 0], [0, 2], [2, 2]])).toEqual([1, 1]);
  });
});

describe("destinationPoint", () => {
  it("0 mesafede başlangıç noktasına (yaklaşık) döner", () => {
    const [lat, lng] = destinationPoint([40, 29], 90, 0);
    expect(lat).toBeCloseTo(40, 5);
    expect(lng).toBeCloseTo(29, 5);
  });

  it("kuzeye (bearing 0) giden nokta enlemi artırır, boylamı değiştirmez", () => {
    const [lat, lng] = destinationPoint([40, 29], 0, 10000);
    expect(lat).toBeGreaterThan(40);
    expect(lng).toBeCloseTo(29, 3);
  });
});

describe("pointInPolygon", () => {
  it("çokgenin içindeki noktayı true olarak işaretler", () => {
    expect(pointInPolygon([0.5, 0.5], SQUARE)).toBe(true);
  });

  it("çokgenin dışındaki noktayı false olarak işaretler", () => {
    expect(pointInPolygon([5, 5], SQUARE)).toBe(false);
  });

  it("degenerate (<3 nokta) çokgen için her zaman false döner", () => {
    expect(pointInPolygon([0.5, 0.5], [])).toBe(false);
    expect(pointInPolygon([0.5, 0.5], [[0, 0]])).toBe(false);
    expect(pointInPolygon([0.5, 0.5], [[0, 0], [1, 1]])).toBe(false);
  });
});

describe("segmentIntersectsPolygon", () => {
  it("çokgeni kesen bir segmenti true olarak işaretler", () => {
    expect(segmentIntersectsPolygon([-1, 0.5], [2, 0.5], SQUARE)).toBe(true);
  });

  it("çokgenden tamamen uzak bir segmenti false olarak işaretler", () => {
    expect(segmentIntersectsPolygon([10, 10], [11, 11], SQUARE)).toBe(false);
  });

  it("degenerate (<3 nokta) çokgen için her zaman false döner", () => {
    expect(segmentIntersectsPolygon([-1, 0.5], [2, 0.5], [[0, 0], [1, 1]])).toBe(false);
  });
});

describe("routeAroundZones / buildAvoidingRoute", () => {
  it("hiç bölge yokken doğrudan hedefi döner", () => {
    expect(routeAroundZones([0, -1], [0, 2], [])).toEqual([[0, 2]]);
  });

  it("kesişmeyen bir rota için doğrudan hedefi döner", () => {
    const zones = [{ coordinates: SQUARE }];
    expect(routeAroundZones([10, 10], [11, 11], zones)).toEqual([[11, 11]]);
  });

  // Bu paket bir grup senaryoyu tek bir yardımcıyla doğrular: routeAroundZones
  // sonucu null DEĞİLSE, dönen rotanın HİÇBİR bacağı zone'u kesmemeli ve son
  // nokta tam olarak `end` olmalı. computeDetourWaypoint/routeAroundZones'un
  // eski hâli (bkz. git geçmişi) bu senaryoların TAMAMINDA null dönüyordu —
  // kök neden: ikinci recursion seviyesinde "en yakın köşe" seçimi kendine
  // referans verip hiç ilerleme kaydetmiyordu. Düzeltme: adaylar (a) start/end'e
  // eşit olanlar elenir, (b) önce iki bacağı da temiz olan köşe, (c) yoksa en
  // azından start bacağı temiz olan köşe tercih edilir, (d) routeAroundZones
  // artık TEK bir "en iyi" adaya değil, SIRALI bir aday listesine geriye
  // izlemeyle (backtracking) bakar — bir aday çözüme götürmezse bir sonrakini
  // dener.
  function expectValidAvoidance(start, end, zones, maxDetours) {
    const route = routeAroundZones(start, end, zones, maxDetours);
    expect(route).not.toBeNull();
    expect(route[route.length - 1]).toEqual(end);
    let from = start;
    for (const to of route) {
      zones.forEach(z => expect(segmentIntersectsPolygon(from, to, z.coordinates)).toBe(false));
      from = to;
    }
    return route;
  }

  it("simetrik bir kesişimde (start/end aynı eksende, zone'un tam ortasından) geçerli bir kaçınma rotası döner", () => {
    expect(segmentIntersectsPolygon([0.5, -1], [0.5, 2], SQUARE)).toBe(true); // gerçekten kesişiyor
    expectValidAvoidance([0.5, -1], [0.5, 2], [{ coordinates: SQUARE }], 2);
  });

  it("asimetrik uzun bir kesişimde geçerli bir kaçınma rotası döner", () => {
    expectValidAvoidance([0.2, -1], [0.8, 2], [{ coordinates: SQUARE }], 2);
  });

  it("zone'a yakın, kısa bir kesişimde (gerçekçi kullanım) geçerli bir rota döner", () => {
    expectValidAvoidance([0.3, -0.2], [0.7, 1.2], [{ coordinates: SQUARE }], 2);
  });

  it("gerçekçi ölçekli (derece bazında küçük) bir bölgede de çalışır", () => {
    const realZone = [[40.97, 28.81], [40.97, 28.82], [40.98, 28.82], [40.98, 28.81]];
    expectValidAvoidance([40.965, 28.812], [40.985, 28.818], [{ coordinates: realZone }], 2);
  });

  it("hedef nokta zone'un İÇİNDEYSE (imkânsız istek) null döner", () => {
    // routeAroundZones bir zone'un etrafından dolanarak o zone'un içindeki bir
    // noktaya ulaşamaz — bu durumda null, hata değil, matematiksel olarak
    // doğru cevaptır.
    expect(pointInPolygon([0.2, 0.2], SQUARE)).toBe(true);
    expect(routeAroundZones([-0.05, -0.05], [0.2, 0.2], [{ coordinates: SQUARE }], 5)).toBeNull();
  });

  it("maxDetours tükenirse null döner", () => {
    const zones = [{ coordinates: SQUARE }];
    expect(routeAroundZones([0.5, -1], [0.5, 2], zones, 0)).toBeNull();
  });

  it("buildAvoidingRoute çok noktalı bir rotanın her bacağını kontrol eder", () => {
    const route = buildAvoidingRoute([10, 10], [[11, 11], [12, 12]], []);
    expect(route).toEqual([[11, 11], [12, 12]]);
  });

  it("buildAvoidingRoute bir kesişimde de geçerli bir rota döner (regresyon)", () => {
    const zones = [{ coordinates: SQUARE }];
    const route = buildAvoidingRoute([0.5, -1], [[0.5, 2]], zones);
    expect(route).not.toBeNull();
    expect(route[route.length - 1]).toEqual([0.5, 2]);
  });

  it("buildAvoidingRoute imkânsız bir hedefte (zone içi) null döner", () => {
    const zones = [{ coordinates: SQUARE }];
    const route = buildAvoidingRoute([-0.05, -0.05], [[0.2, 0.2]], zones);
    expect(route).toBeNull();
  });
});

describe("zonesNearRoute", () => {
  it("keeps a zone with a vertex inside the route's padded bounding box", () => {
    const route = [[0, 0], [1, 1]];
    const zone = { id: "z1", coordinates: SQUARE }; // has a vertex at [0,0], well inside
    expect(zonesNearRoute(route, [zone])).toEqual([zone]);
  });

  it("drops a zone far from the route", () => {
    const route = [[0, 0], [1, 1]];
    const farZone = { id: "z2", coordinates: [[50, 50], [50, 51], [51, 51], [51, 50]] };
    expect(zonesNearRoute(route, [farZone])).toEqual([]);
  });

  it("keeps zones near either end of a multi-point route, not just its overall midpoint", () => {
    const route = [[0, 0], [0.5, 0.5], [10, 10]];
    const nearStart = { id: "start", coordinates: [[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01]] };
    const nearEnd = { id: "end", coordinates: [[10, 10], [10.01, 10], [10.01, 10.01], [10, 10.01]] };
    const result = zonesNearRoute(route, [nearStart, nearEnd]);
    expect(result).toHaveLength(2);
  });

  it("returns [] for an empty/invalid route or zone list", () => {
    expect(zonesNearRoute([], [{ coordinates: SQUARE }])).toEqual([]);
    expect(zonesNearRoute([[0, 0], [1, 1]], [])).toEqual([]);
    expect(zonesNearRoute(null, [{ coordinates: SQUARE }])).toEqual([]);
  });

  it("ignores a zone with malformed coordinates instead of throwing", () => {
    const broken = { id: "broken", coordinates: null };
    expect(zonesNearRoute([[0, 0], [1, 1]], [broken])).toEqual([]);
  });
});
