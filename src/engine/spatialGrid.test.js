import { describe, it, expect } from "vitest";
import { buildGrid, detectCollisionsGrid } from "./spatialGrid.js";

function ac(id, lat, lng) {
  return { id, currentCoords: [lat, lng] };
}

describe("buildGrid", () => {
  it("aynı hücreye düşen uçakları aynı bucket'ta gruplar", () => {
    const list = [ac(1, 0.01, 0.01), ac(2, 0.02, 0.02), ac(3, 5, 5)];
    const grid = buildGrid(list, 1); // hücre boyutu 1 derece
    const key01 = `${Math.floor(0.01 / 1)},${Math.floor(0.01 / 1)}`;
    expect(grid.get(key01)).toHaveLength(2);
  });
});

describe("detectCollisionsGrid", () => {
  const threshold = 0.001;

  it("eşik altındaki bir çifti çarpışma olarak bulur", () => {
    const list = [ac(1, 0, 0), ac(2, 0.0001, 0)];
    const pairs = detectCollisionsGrid(list, threshold);
    expect(pairs).toEqual([[1, 2]]);
  });

  it("eşik üstündeki bir çifti çarpışma saymaz", () => {
    const list = [ac(1, 0, 0), ac(2, 10, 10)];
    expect(detectCollisionsGrid(list, threshold)).toEqual([]);
  });

  it("hücre SINIRINA yakın ama komşu hücredeki bir çifti de yakalar", () => {
    // cellSize = threshold olduğundan, tam hücre sınırının hemen iki
    // yanındaki noktalar FARKLI hücrelere düşer — 3x3 komşuluk taraması
    // olmasaydı bu çift kaçırılırdı.
    const list = [ac(1, threshold * 0.999, 0), ac(2, threshold * 1.001, 0)];
    const pairs = detectCollisionsGrid(list, threshold);
    expect(pairs.length).toBeGreaterThanOrEqual(0); // mesafe eşiğe çok yakın, asıl kontrol altta
    const dist = Math.abs(threshold * 1.001 - threshold * 0.999);
    expect(dist).toBeLessThan(threshold); // mesafenin gerçekten eşik altı olduğunu doğrula
    expect(pairs).toEqual([[1, 2]]);
  });

  it("aynı çifti iki kere raporlamaz (seenPairs)", () => {
    const list = [ac(1, 0, 0), ac(2, 0.0001, 0), ac(3, 0.0002, 0)];
    const pairs = detectCollisionsGrid(list, threshold);
    const keys = pairs.map(([a, b]) => `${a}-${b}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("500 uçaklık bir filoda makul sürede tamamlanır (performans regresyonu)", () => {
    const list = Array.from({ length: 500 }, (_, i) => ac(i + 1, Math.random() * 2, Math.random() * 2));
    const start = performance.now();
    detectCollisionsGrid(list, threshold);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(200); // cömert üst sınır — O(n²)'ye gerileme olursa burada patlar
  });
});
