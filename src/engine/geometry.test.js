import { describe, it, expect } from "vitest";
import {
  haversineMeters, polylineLengthMeters, polygonAreaM2, circleAreaM2,
  centroid, destinationPoint, circlePolygon, pointInPolygon,
  segmentIntersectsPolygon, routeAroundZones, buildAvoidingRoute, isSimplePolygon,
  canAppendPolygonVertex,
} from "./geometry.js";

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

const SQUARE = [[0, 0], [0, 1], [1, 1], [1, 0]]; // ~111km x 111km kaba kare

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
