import { describe, it, expect } from "vitest";
import { buildGrid, detectCollisionsGrid } from "./spatialGrid.js";
// spatialGrid.js kendi geoDist'ini dışa açmıyor (döngüsel bağımlılığı önlemek
// için özel tutuluyor) — RouteOptimizer.js'deki AYNI formülü test doğrulaması için kullanıyoruz.
import { geoDist } from "../services/RouteOptimizer.js";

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

// ── Anizotropi — yüksek enlemde hücre eşlemesi geoDist'in ölçeğiyle tutarlı
// olmalı, aksi halde 3x3 komşuluk taraması gerçek eşik-altı bazı D-B ayrık
// çiftleri (aralarında 2+ ham hücre olduğunda) tamamen KAÇIRIR. ──
describe("detectCollisionsGrid — 37-41° enlem bandında anizotropi düzeltmesi", () => {
  const threshold = 0.001;
  const lat = 40; // İstanbul/Adana bandı — cos(40°)≈0.766

  it("D-B ayrık, ham boylam farkı 2+ hücre olan ama GERÇEK mesafesi eşik-altı bir çifti kaçırmadan yakalar", () => {
    // lng1=0.00095 (hücre 0'ın üst ucu), lng2=0.00225 — ham fark 0.0013,
    // ÖLÇEKSİZ hücreleme bunları 0 ve 2 numaralı (komşu OLMAYAN) hücrelere
    // koyardı; scaleLng ile ikisi de komşu hücrelere (0 ve 1) düşer.
    const list = [ac(1, lat, 0.00095), ac(2, lat, 0.00225)];
    const pairs = detectCollisionsGrid(list, threshold);
    expect(pairs).toEqual([[1, 2]]);
  });

  it("aynı çiftin GERÇEKTEN eşik altında olduğunu (geoDist ile) doğrular — yukarıdaki testin ön koşulu", () => {
    const dist = geoDist([lat, 0.00095], [lat, 0.00225]);
    expect(dist).toBeLessThan(threshold);
  });

  it("K-G yönünde AYNI gerçek mesafedeki bir çifti de (referans/simetri) yakalar", () => {
    const realWorldEquivDelta = geoDist([lat, 0.00095], [lat, 0.00225]);
    const list = [ac(1, lat, 0), ac(2, lat + realWorldEquivDelta, 0)];
    const pairs = detectCollisionsGrid(list, threshold);
    expect(pairs).toEqual([[1, 2]]);
  });
});
