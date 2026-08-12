import { describe, it, expect } from "vitest";
import { groupByScreenGrid } from "./clustering.js";

describe("groupByScreenGrid", () => {
  it("groups points within the distance threshold into one cluster", () => {
    const points = [{ id: 1, x: 5, y: 5 }, { id: 2, x: 8, y: 9 }];
    const buckets = groupByScreenGrid(points, 20);
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toHaveLength(2);
  });

  it("keeps points beyond the distance threshold in separate clusters", () => {
    const points = [{ id: 1, x: 0, y: 0 }, { id: 2, x: 100, y: 100 }];
    const buckets = groupByScreenGrid(points, 20);
    expect(buckets).toHaveLength(2);
  });

  it("returns an empty array for empty input", () => {
    expect(groupByScreenGrid([], 20)).toEqual([]);
  });

  // Regression test for the actual bug this algorithm replaces: the old
  // screen-anchored grid decided membership from absolute cell boundaries,
  // so two points with the SAME relative distance could cluster or not
  // depending purely on where the camera happened to be panned to. Distance-
  // based clustering must be invariant to a uniform screen-space shift.
  it("keeps the same clustering decision when every point is shifted by a uniform pan offset", () => {
    const points = [
      { id: 1, x: 10, y: 10 }, { id: 2, x: 15, y: 12 }, // close pair — should cluster
      { id: 3, x: 200, y: 200 }, // far away — should not
    ];
    const before = groupByScreenGrid(points, 20).map(g => g.map(p => p.id).sort()).sort();

    // A pan large enough to cross many grid-cell boundaries for every point,
    // with every point's position RELATIVE to every other point unchanged.
    const panned = points.map(p => ({ ...p, x: p.x + 1237, y: p.y + 954 }));
    const after = groupByScreenGrid(panned, 20).map(g => g.map(p => p.id).sort()).sort();

    expect(after).toEqual(before);
  });

  it("chains transitively: A close to B, B close to C, clusters all three even if A and C alone would not", () => {
    const points = [
      { id: "A", x: 0, y: 0 },
      { id: "B", x: 15, y: 0 },
      { id: "C", x: 30, y: 0 },
    ];
    // A-C distance (30) exceeds cellSizePx (20) on its own, but A-B and B-C
    // (15 each) are both within range — standard marker-clustering chaining.
    const buckets = groupByScreenGrid(points, 20, 1000); // generous maxDiameterPx so the cap doesn't interfere here
    expect(buckets).toHaveLength(1);
    expect(buckets[0].map(p => p.id).sort()).toEqual(["A", "B", "C"]);
  });

  it("caps a cluster's screen-space diameter instead of letting a long chain merge into one arbitrarily large badge", () => {
    // A straight line of points, each exactly cellSizePx from its neighbor —
    // every adjacent pair would transitively chain into a single cluster
    // with no diameter cap, growing without bound as more points are added.
    const cellSizePx = 20;
    const points = Array.from({ length: 10 }, (_, i) => ({ id: i, x: i * cellSizePx, y: 0 }));
    const maxDiameterPx = 50; // well below the full chain's ~180px span

    const buckets = groupByScreenGrid(points, cellSizePx, maxDiameterPx);

    expect(buckets.length).toBeGreaterThan(1); // split into multiple smaller clusters
    for (const bucket of buckets) {
      const xs = bucket.map(p => p.x);
      const diameter = Math.max(...xs) - Math.min(...xs);
      expect(diameter).toBeLessThanOrEqual(maxDiameterPx);
    }
  });

  it("defaults maxDiameterPx to 2x cellSizePx when not given", () => {
    const cellSizePx = 20;
    const points = Array.from({ length: 20 }, (_, i) => ({ id: i, x: i * cellSizePx, y: 0 }));
    const buckets = groupByScreenGrid(points, cellSizePx);
    for (const bucket of buckets) {
      const xs = bucket.map(p => p.x);
      const diameter = Math.max(...xs) - Math.min(...xs);
      expect(diameter).toBeLessThanOrEqual(cellSizePx * 2);
    }
  });
});
