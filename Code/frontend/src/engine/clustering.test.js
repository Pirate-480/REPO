import { describe, it, expect } from "vitest";
import { groupByScreenGrid } from "./clustering.js";

describe("groupByScreenGrid", () => {
  it("birbirine eşik mesafesi içindeki noktaları tek bucket'ta toplar", () => {
    const points = [{ id: 1, x: 5, y: 5 }, { id: 2, x: 8, y: 9 }];
    const buckets = groupByScreenGrid(points, 20);
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toHaveLength(2);
  });

  it("birbirinden uzak noktaları ayrı bucket'lara koyar", () => {
    const points = [{ id: 1, x: 0, y: 0 }, { id: 2, x: 100, y: 100 }];
    const buckets = groupByScreenGrid(points, 20);
    expect(buckets).toHaveLength(2);
  });

  it("boş girdi için boş dizi döner", () => {
    expect(groupByScreenGrid([], 20)).toEqual([]);
  });

  it("kümelenme kamera pan'ına göre değişmez — sadece noktalar arası göreli mesafeye bakar", () => {
    // Aynı iki nokta, aralarındaki fark aynı (dx=15, dy=0, eşik=20 içinde),
    // ama farklı mutlak konumlarda — biri ızgara hücre sınırını "doğal"
    // geçse bile ikisi de kümelenmeli. Eski floor()-tabanlı ızgarada bu,
    // hangi mutlak piksel konumunda oldukları değişince kümelenme kararını
    // da değiştirebiliyordu.
    const near = groupByScreenGrid([{ id: 1, x: 10, y: 10 }, { id: 2, x: 25, y: 10 }], 20);
    const shifted = groupByScreenGrid([{ id: 1, x: 1010, y: 1010 }, { id: 2, x: 1025, y: 1010 }], 20);
    expect(near).toHaveLength(1);
    expect(shifted).toHaveLength(1);
  });

  it("zincirleme geçişli kümelenme: A-B ve B-C yakınsa, A-C eşiği aşsa bile üçü tek küme olur", () => {
    const points = [
      { id: "a", x: 0, y: 0 },
      { id: "b", x: 18, y: 0 },
      { id: "c", x: 36, y: 0 },
    ];
    const buckets = groupByScreenGrid(points, 20);
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toHaveLength(3);
  });

  it("eşik mesafesini aşan bir çift asla kümelenmez, ızgara hizalamasından bağımsız", () => {
    // İki nokta tam olarak eşik mesafesinin biraz üzerinde (21px > 20px eşik).
    const points = [{ id: 1, x: 0, y: 0 }, { id: 2, x: 21, y: 0 }];
    const buckets = groupByScreenGrid(points, 20);
    expect(buckets).toHaveLength(2);
  });
});
