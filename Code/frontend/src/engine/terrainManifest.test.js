import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const terrainRoot = resolve("public/assets/terrain");

function tilesOnDisk(level) {
  const levelDirectory = resolve(terrainRoot, String(level));
  const keys = readdirSync(levelDirectory, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(entry => readdirSync(resolve(levelDirectory, entry.name))
      .filter(name => name.endsWith(".terrain"))
      .map(name => `${entry.name},${name.replace(".terrain", "")}`));
  return new Set(keys);
}

function tileKeysInRange(range) {
  const keys = [];
  for (let x = range.startX; x <= range.endX; x++) {
    for (let y = range.startY; y <= range.endY; y++) keys.push(`${x},${y}`);
  }
  return keys;
}

describe("regional terrain manifest", () => {
  // A level's "available" list can be MORE than one disjoint rectangle
  // (e.g. levels 0-4 now have both the real Turkey region and the flat
  // western-hemisphere placeholder region, see
  // scripts/generate_western_hemisphere_placeholder.py) — this checks the
  // UNION of all declared ranges against what's actually on disk, in both
  // directions: never declare a tile "available" that doesn't exist (Cesium
  // would 404 requesting it), and never leave a real tile undeclared
  // (Cesium would treat it as absent and never request it).
  it("matches the TMS tile files so unavailable terrain cannot clip the globe", () => {
    const manifest = JSON.parse(readFileSync(resolve(terrainRoot, "layer.json"), "utf8"));
    manifest.available.forEach((ranges, level) => {
      const onDisk = tilesOnDisk(level);
      const declared = new Set();
      for (const range of ranges) {
        for (const key of tileKeysInRange(range)) {
          expect(onDisk.has(key)).toBe(true); // no range may claim a tile that isn't actually on disk
          declared.add(key);
        }
      }
      expect([...declared].sort()).toEqual([...onDisk].sort()); // every real tile is declared, nothing extra
    });
  });
});
