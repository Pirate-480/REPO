import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const terrainRoot = resolve("public/assets/terrain");

// Bir zoom seviyesindeki GERÇEK karo dosyalarını batı yarıküre (x < 2^z,
// bkz. scripts/generate_western_hemisphere_placeholder.py) ve doğu yarıküre
// (x >= 2^z, gerçek Türkiye DEM'i — scripts/generate_turkey_terrain.py) diye
// İKİ AYRI kümeye ayırıp her biri için kendi bounding-box'ını döner — TEK bir
// kombine aralık DEĞİL. Derinlere indikçe (z>=2) doğu tarafının GERÇEKTEN
// doldurulmamış bir x aralığı kalır (Türkiye'nin dışı) — tek bir bounding box
// bu boşluğu da "mevcut" gibi göstererek Cesium'un hiç yüklenmemiş karoları
// istemesine yol açardı.
function tileRanges(level) {
  const levelDirectory = resolve(terrainRoot, String(level));
  const tiles = readdirSync(levelDirectory, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(entry => readdirSync(resolve(levelDirectory, entry.name))
      .filter(name => name.endsWith(".terrain"))
      .map(name => ({ x: Number(entry.name), y: Number(name.replace(".terrain", "")) })));

  const hemisphereSplitX = 2 ** level;
  const hemispheres = [
    tiles.filter(tile => tile.x < hemisphereSplitX),
    tiles.filter(tile => tile.x >= hemisphereSplitX),
  ];

  return hemispheres.filter(group => group.length > 0).map(group => ({
    startX: Math.min(...group.map(tile => tile.x)),
    startY: Math.min(...group.map(tile => tile.y)),
    endX: Math.max(...group.map(tile => tile.x)),
    endY: Math.max(...group.map(tile => tile.y)),
  }));
}

describe("regional terrain manifest", () => {
  it("matches the TMS tile files so unavailable terrain cannot clip the globe", () => {
    const manifest = JSON.parse(readFileSync(resolve(terrainRoot, "layer.json"), "utf8"));
    manifest.available.forEach((ranges, level) => {
      expect(ranges).toEqual(tileRanges(level));
    });
  });
});
