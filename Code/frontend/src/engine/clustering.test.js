import { describe, it, expect } from "vitest";
import { groupByScreenGrid } from "./clustering.js";

describe("groupByScreenGrid", () => {
  it("aynı hücreye düşen noktaları tek bucket'ta toplar", () => {
    const points = [{ id: 1, x: 5, y: 5 }, { id: 2, x: 8, y: 9 }];
    const buckets = groupByScreenGrid(points, 20);
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toHaveLength(2);
  });

  it("farklı hücrelere düşen noktaları ayrı bucket'lara koyar", () => {
    const points = [{ id: 1, x: 0, y: 0 }, { id: 2, x: 100, y: 100 }];
    const buckets = groupByScreenGrid(points, 20);
    expect(buckets).toHaveLength(2);
  });

  it("boş girdi için boş dizi döner", () => {
    expect(groupByScreenGrid([], 20)).toEqual([]);
  });
});
