// scripts/mirror_global_imagery.mjs
// Mirrors real Sentinel-2 cloudless satellite imagery (EOX/s2maps.eu) into a
// local XYZ tile pyramid at public/assets/tiles/{z}/{x}/{y}.jpg — the exact
// path engine/cesiumProviders.js's createImageryProvider() already probes
// for local tiles. Same resumable/concurrency/byte-limit/license-gate shape
// as mirror_global_terrain.mjs, adapted for a standard WebMercator XYZ
// raster pyramid instead of a quantized-mesh TMS pyramid.
//
// Source tile addressing is WMTS RESTful "GoogleMapsCompatible" (the "/g/"
// segment): {z}/{TileRow}/{TileCol}.jpg, where TileRow is a NORTH-origin row
// (row 0 = top of the world) — this is the opposite origin from the terrain
// mirror's EPSG:4326/TMS south-origin scheme, and was confirmed by fetching
// and visually inspecting a Norway-coastline tile before writing this script
// (z=6, row=18, col=33 -> correct Scandinavian coastline; swapped order
// returned the Andes instead). The on-disk path uses the app's own
// {z}/{x}/{y} convention (x=col, y=row), matching Cesium's default
// UrlTemplateImageryProvider + WebMercatorTilingScheme token order, which is
// NOT the same order as the source URL — this script translates between them.
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const argumentsByName = new Map(process.argv.slice(2).map(argument => {
  const [name, ...value] = argument.replace(/^--/, "").split("=");
  return [name, value.length > 0 ? value.join("=") : true];
}));
const option = (name, environmentName, fallback) => (
  argumentsByName.get(name) ?? process.env[environmentName] ?? fallback
);

// EOX's Sentinel-2 cloudless service (https://s2maps.eu / https://cloudless.eox.at).
// License: DEM/imagery layers are CC BY 4.0-family per-product; EOX's terms
// require attribution and gate COMMERCIAL redistribution behind a separate
// "Commercial Attribution-RestrictedUse" agreement, and do not explicitly
// address defense/restricted-network deployment — see the attribution/
// license fields written into coverage.json below, and confirm with EOX
// directly before a production defense-context rollout.
const sourceRoot = String(option(
  "source",
  "IMAGERY_SOURCE_URL",
  "https://s2maps-tiles.eu/wmts/1.0.0",
)).replace(/\/$/, "");
const layer = String(option("layer", "IMAGERY_LAYER", "s2cloudless-2023_3857"));
const referer = String(option("referer", "IMAGERY_REFERER", "https://s2maps.eu/"));
const destination = resolve(String(option("dest", "IMAGERY_DEST", "public/assets/tiles")));
const concurrency = Math.max(1, Math.min(32, Number(option("concurrency", "IMAGERY_CONCURRENCY", 8))));
const byteLimit = Number(option("max-bytes", "IMAGERY_MAX_BYTES", 2_000_000_000));
const maxZoom = Math.max(0, Math.min(14, Number(option("max-zoom", "IMAGERY_MAX_ZOOM", 6))));
const licenseAccepted = option("accept-license", "IMAGERY_ACCEPT_LICENSE", false) === true
  || option("accept-license", "IMAGERY_ACCEPT_LICENSE", false) === "true";

if (!licenseAccepted) {
  throw new Error(
    "Pass --accept-license after confirming EOX's Sentinel-2 cloudless terms permit this deployment " +
    "(attribution required; commercial use needs EOX's separate Attribution-RestrictedUse license; " +
    "defense/restricted-network use is not explicitly addressed by EOX's published terms — confirm " +
    "directly with EOX before a production rollout). See https://cloudless.eox.at/documentation/license"
  );
}
if (!Number.isFinite(byteLimit) || byteLimit <= 0) {
  throw new Error("IMAGERY_MAX_BYTES must be a positive safety limit");
}

const tiles = [];
for (let level = 0; level <= maxZoom; level += 1) {
  const count = 2 ** level;
  for (let col = 0; col < count; col += 1) {
    for (let row = 0; row < count; row += 1) tiles.push({ level, col, row });
  }
}

let downloadedBytes = 0;
let downloadedTiles = 0;
let skippedTiles = 0;
let cursor = 0;

async function existingSize(path) {
  try {
    return (await stat(path)).size;
  } catch {
    return null;
  }
}

async function mirrorTile({ level, col, row }) {
  // Source order is {z}/{row}/{col} (north-origin row) — confirmed above.
  const sourceUrl = `${sourceRoot}/${layer}/default/g/${level}/${row}/${col}.jpg`;
  // On-disk order matches the app's own template: {z}/{x=col}/{y=row}.jpg.
  const output = resolve(destination, String(level), String(col), `${row}.jpg`);
  if (await existingSize(output)) {
    skippedTiles += 1;
    return;
  }

  const response = await fetch(sourceUrl, {
    headers: { "User-Agent": "Mozilla/5.0", Referer: referer },
  });
  if (!response.ok) throw new Error(`Tile ${level}/${col}/${row} failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (downloadedBytes + bytes.byteLength > byteLimit) {
    throw new Error(`IMAGERY_MAX_BYTES exceeded after ${downloadedTiles} downloaded tiles`);
  }
  await mkdir(dirname(output), { recursive: true });
  const temporary = `${output}.part`;
  await writeFile(temporary, bytes);
  await rename(temporary, output);
  downloadedBytes += bytes.byteLength;
  downloadedTiles += 1;
  if (downloadedTiles % 1000 === 0) {
    process.stdout.write(`Downloaded ${downloadedTiles}/${tiles.length} tiles (${downloadedBytes} bytes)\n`);
  }
}

async function worker() {
  while (cursor < tiles.length) {
    const index = cursor;
    cursor += 1;
    await mirrorTile(tiles[index]);
  }
}

await mkdir(destination, { recursive: true });
await writeFile(resolve(destination, "mirror-progress.json"), JSON.stringify({
  source: sourceRoot,
  layer,
  startedAt: new Date().toISOString(),
  maxZoom,
  tileCount: tiles.length,
}, null, 2));

await Promise.all(Array.from({ length: concurrency }, worker));

const coverage = {
  source: sourceRoot,
  layer,
  provider: "EOX IT Services GmbH — Sentinel-2 cloudless (https://s2maps.eu)",
  license: "Attribution required; commercial use requires EOX's separate Attribution-RestrictedUse 1.2 license; defense/restricted-network use not explicitly addressed — confirm with EOX before production rollout.",
  attribution: `EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data)`,
  resolution: "10m (native Sentinel-2 ground sample distance)",
  projection: "EPSG:3857 (Web Mercator)",
  tileFormat: "{z}/{x}/{y}.jpg",
  maxZoom,
  tileCount: tiles.length,
  mirroredAt: new Date().toISOString(),
};
await writeFile(resolve(destination, "coverage.json"), JSON.stringify(coverage, null, 2));

try {
  const progress = JSON.parse(await readFile(resolve(destination, "mirror-progress.json"), "utf8"));
  await writeFile(resolve(destination, "mirror-progress.json"), JSON.stringify({
    ...progress,
    completedAt: new Date().toISOString(),
    downloadedTiles,
    skippedTiles,
    downloadedBytes,
  }, null, 2));
} catch {
  // coverage.json remains the authoritative completion signal.
}

process.stdout.write(`Imagery mirror complete: ${downloadedTiles} downloaded, ${skippedTiles} reused.\n`);
