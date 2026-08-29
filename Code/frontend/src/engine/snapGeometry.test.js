import { describe, it, expect } from "vitest";
import {
  collectSnapCandidates,
  bucketByScreenCell,
  queryScreenCellNeighborhood,
} from "./snapGeometry.js";

describe("collectSnapCandidates", () => {
  it("flattens every route/zone/target/marker/measurement vertex", () => {
    const candidates = collectSnapCandidates({
      routes: [{ id: "route-1", coordinates: [[0, 0], [0, 1]] }],
      zones: [{ id: "zone-1", coordinates: [[1, 1], [1, 2], [2, 2]] }],
      targets: [{ id: "target-1", coordinates: [3, 3] }],
      markers: [{ id: "marker-1", coordinates: [4, 4] }],
      measurements: [{ id: "measurement-1", coordinates: [[5, 5]] }],
    });
    expect(candidates).toHaveLength(2 + 3 + 1 + 1 + 1);
    expect(candidates.filter(c => c.type === "route")).toHaveLength(2);
    expect(candidates.filter(c => c.type === "zone")).toHaveLength(3);
  });

  it("drops points with non-finite or malformed coordinates rather than throwing", () => {
    const candidates = collectSnapCandidates({
      targets: [
        { id: "target-1", coordinates: [NaN, 3] },
        { id: "target-2", coordinates: [3] },
        { id: "target-3", coordinates: null },
        { id: "target-4", coordinates: [3, 3] },
      ],
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].sourceId).toBe("target-4");
  });

  it("returns an empty list for no input", () => {
    expect(collectSnapCandidates()).toEqual([]);
  });
});

describe("bucketByScreenCell / queryScreenCellNeighborhood", () => {
  const cellSizePx = 14; // matches DEFAULT_SNAP_THRESHOLD_PX

  it("groups items in the same cell together", () => {
    const items = [
      { x: 1, y: 1, id: "a" },
      { x: 5, y: 5, id: "b" },
      { x: 100, y: 100, id: "c" },
    ];
    const grid = bucketByScreenCell(items, cellSizePx);
    expect(grid.get("0,0")).toHaveLength(2);
  });

  it("a query point finds items in its own cell", () => {
    const items = [{ x: 5, y: 5, id: "a" }];
    const grid = bucketByScreenCell(items, cellSizePx);
    const found = queryScreenCellNeighborhood(grid, cellSizePx, 6, 6);
    expect(found.map(i => i.id)).toEqual(["a"]);
  });

  it("a query point finds items in a diagonally adjacent cell (3x3 neighborhood)", () => {
    // cellSizePx=14: cell (0,0) spans [0,14); cell (1,1) spans [14,28) on both axes.
    const items = [{ x: 15, y: 15, id: "neighbor" }];
    const grid = bucketByScreenCell(items, cellSizePx);
    const found = queryScreenCellNeighborhood(grid, cellSizePx, 13, 13); // in cell (0,0)
    expect(found.map(i => i.id)).toEqual(["neighbor"]);
  });

  it("does NOT find items two cells away (outside the 3x3 neighborhood)", () => {
    const items = [{ x: 100, y: 100, id: "far" }];
    const grid = bucketByScreenCell(items, cellSizePx);
    const found = queryScreenCellNeighborhood(grid, cellSizePx, 1, 1);
    expect(found).toEqual([]);
  });

  it("finds nothing when the grid is empty near the query point", () => {
    const grid = bucketByScreenCell([], cellSizePx);
    expect(queryScreenCellNeighborhood(grid, cellSizePx, 50, 50)).toEqual([]);
  });

  it("preserves item identity/order within a bucket rather than cloning", () => {
    const shared = { x: 2, y: 2, id: "shared" };
    const grid = bucketByScreenCell([shared], cellSizePx);
    const [found] = queryScreenCellNeighborhood(grid, cellSizePx, 2, 2);
    expect(found).toBe(shared);
  });

  it("stays fast at a large candidate count (performance regression)", () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({
      x: Math.random() * 4000,
      y: Math.random() * 4000,
      id: i,
    }));
    const start = performance.now();
    const grid = bucketByScreenCell(items, cellSizePx);
    queryScreenCellNeighborhood(grid, cellSizePx, 2000, 2000);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(50); // generous ceiling — regresses hard if this ever goes back to O(n) per query
  });
});
