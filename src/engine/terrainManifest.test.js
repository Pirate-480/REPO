import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const terrainRoot = resolve("public/assets/terrain");

function tileRange(level) {
  const levelDirectory = resolve(terrainRoot, String(level));
  const tiles = readdirSync(levelDirectory, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(entry => readdirSync(resolve(levelDirectory, entry.name))
      .filter(name => name.endsWith(".terrain"))
      .map(name => ({ x: Number(entry.name), y: Number(name.replace(".terrain", "")) })));
  return {
    startX: Math.min(...tiles.map(tile => tile.x)),
    startY: Math.min(...tiles.map(tile => tile.y)),
    endX: Math.max(...tiles.map(tile => tile.x)),
    endY: Math.max(...tiles.map(tile => tile.y)),
  };
}

describe("regional terrain manifest", () => {
  it("matches the TMS tile files so unavailable terrain cannot clip the globe", () => {
    const manifest = JSON.parse(readFileSync(resolve(terrainRoot, "layer.json"), "utf8"));
    manifest.available.forEach((ranges, level) => {
      expect(ranges).toEqual([tileRange(level)]);
    });
  });
});
