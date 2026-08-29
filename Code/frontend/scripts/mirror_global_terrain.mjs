import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const argumentsByName = new Map(process.argv.slice(2).map(argument => {
  const [name, ...value] = argument.replace(/^--/, "").split("=");
  return [name, value.length > 0 ? value.join("=") : true];
}));
const option = (name, environmentName, fallback) => (
  argumentsByName.get(name) ?? process.env[environmentName] ?? fallback
);

const sourceRoot = String(option(
  "source",
  "TERRAIN_SOURCE_URL",
  "https://terrain.reearth.land/cesium-mesh/ellipsoid",
)).replace(/\/$/, "");
const destination = resolve(String(option("dest", "TERRAIN_DEST", "public/assets/terrain-global")));
const concurrency = Math.max(1, Math.min(32, Number(option("concurrency", "TERRAIN_CONCURRENCY", 8))));
const byteLimit = Number(option("max-bytes", "TERRAIN_MAX_BYTES", 2_000_000_000));
const licenseAccepted = option("accept-license", "TERRAIN_ACCEPT_LICENSE", false) === true
  || option("accept-license", "TERRAIN_ACCEPT_LICENSE", false) === "true";

if (!licenseAccepted) throw new Error("Pass --accept-license after confirming the source permits offline mirroring");
if (!Number.isFinite(byteLimit) || byteLimit <= 0) {
  throw new Error("TERRAIN_MAX_BYTES must be a positive safety limit");
}

const manifestResponse = await fetch(`${sourceRoot}/layer.json`);
if (!manifestResponse.ok) throw new Error(`Unable to fetch source layer.json (${manifestResponse.status})`);
const manifest = await manifestResponse.json();
if (manifest.format !== "quantized-mesh-1.0" || manifest.scheme !== "tms") {
  throw new Error("Source must be TMS quantized-mesh-1.0 terrain");
}
const bounds = manifest.bounds?.map(Number);
if (bounds?.length !== 4 || bounds[0] > -180 || bounds[1] > -90 || bounds[2] < 180 || bounds[3] < 90) {
  throw new Error("Source manifest does not declare full-world coverage");
}

const requestedMaxZoom = Number(option("max-zoom", "TERRAIN_MAX_ZOOM", 5));
const maxZoom = Number.isInteger(requestedMaxZoom)
  ? Math.min(requestedMaxZoom, Number(manifest.maxzoom))
  : Number(manifest.maxzoom);
const tileTemplate = manifest.tiles?.[0];
if (!tileTemplate) throw new Error("Source manifest has no tile URL template");

function rangesForLevel(level) {
  const listed = manifest.available?.[level];
  if (Array.isArray(listed) && listed.length > 0) return listed;
  return [{ startX: 0, startY: 0, endX: 2 ** (level + 1) - 1, endY: 2 ** level - 1 }];
}

const tiles = [];
for (let level = Number(manifest.minzoom) || 0; level <= maxZoom; level += 1) {
  for (const range of rangesForLevel(level)) {
    for (let x = range.startX; x <= range.endX; x += 1) {
      for (let y = range.startY; y <= range.endY; y += 1) tiles.push({ level, x, y });
    }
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

async function mirrorTile({ level, x, y }) {
  const relative = tileTemplate
    .replace("{z}", String(level))
    .replace("{x}", String(x))
    .replace("{y}", String(y));
  const sourceUrl = new URL(relative, `${sourceRoot}/`).toString();
  const output = resolve(destination, String(level), String(x), `${y}.terrain`);
  if (await existingSize(output)) {
    skippedTiles += 1;
    return;
  }

  const response = await fetch(sourceUrl);
  if (!response.ok) throw new Error(`Tile ${level}/${x}/${y} failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (downloadedBytes + bytes.byteLength > byteLimit) {
    throw new Error(`TERRAIN_MAX_BYTES exceeded after ${downloadedTiles} downloaded tiles`);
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
  startedAt: new Date().toISOString(),
  maxZoom,
  tileCount: tiles.length,
}, null, 2));

await Promise.all(Array.from({ length: concurrency }, worker));

const outputManifest = {
  ...manifest,
  bounds: [-180, -90, 180, 90],
  maxzoom: maxZoom,
  tiles: ["{z}/{x}/{y}.terrain"],
  available: Array.from({ length: maxZoom + 1 }, (_, level) => rangesForLevel(level)),
  verticalDatum: "WGS84_ELLIPSOID",
  mirroredFrom: sourceRoot,
  mirroredAt: new Date().toISOString(),
};
await writeFile(resolve(destination, "layer.json"), JSON.stringify(outputManifest, null, 2));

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
  // The completed layer.json remains the authoritative availability signal.
}

process.stdout.write(`Terrain mirror complete: ${downloadedTiles} downloaded, ${skippedTiles} reused.\n`);
