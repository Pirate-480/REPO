import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseAirportsCsv } from "../src/engine/airportData.js";

const input = resolve(process.env.AIRPORT_SOURCE ?? "public/assets/airports.csv");
const output = resolve(process.env.AIRPORT_TILE_DEST ?? "public/assets/airports-tiles");
const levels = [
  { zoom: 1, types: new Set(["large_airport"]) },
  { zoom: 2, types: new Set(["large_airport", "medium_airport"]) },
  { zoom: 3, types: new Set(["large_airport", "medium_airport", "small_airport"]) },
  { zoom: 4, types: new Set(["large_airport", "medium_airport", "small_airport", "heliport"]) },
];

function tileCoordinate(airport, zoom) {
  const [latitude, longitude] = airport.coordinates;
  const xTiles = 2 ** (zoom + 1);
  const yTiles = 2 ** zoom;
  const x = Math.min(xTiles - 1, Math.max(0, Math.floor(((longitude + 180) / 360) * xTiles)));
  const y = Math.min(yTiles - 1, Math.max(0, Math.floor(((latitude + 90) / 180) * yTiles)));
  return [x, y];
}

function compact(airport) {
  return [
    airport.id, airport.ident, airport.type, airport.name,
    airport.coordinates[0], airport.coordinates[1], airport.elevationFt,
    airport.country, airport.region, airport.municipality,
    airport.scheduledService ? 1 : 0, airport.icao, airport.iata,
  ];
}

const airports = parseAirportsCsv(await readFile(input, "utf8"));
const manifestLevels = [];
for (const { zoom, types } of levels) {
  const tiles = new Map();
  for (const airport of airports) {
    if (!types.has(airport.type)) continue;
    const [x, y] = tileCoordinate(airport, zoom);
    const key = `${x}/${y}`;
    if (!tiles.has(key)) tiles.set(key, []);
    tiles.get(key).push(compact(airport));
  }
  for (const [key, records] of tiles) {
    const path = resolve(output, String(zoom), `${key}.json`);
    await mkdir(resolve(path, ".."), { recursive: true });
    await writeFile(path, JSON.stringify(records));
  }
  manifestLevels.push({
    zoom,
    xTiles: 2 ** (zoom + 1),
    yTiles: 2 ** zoom,
    types: Array.from(types),
    populatedTiles: tiles.size,
  });
}

await mkdir(output, { recursive: true });
await writeFile(resolve(output, "manifest.json"), JSON.stringify({
  format: "suru-airport-pyramid-1",
  projection: "EPSG:4326",
  scheme: "tms",
  bounds: [-180, -90, 180, 90],
  source: "OurAirports airports.csv",
  sourceUrl: "https://ourairports.com/data/",
  license: "Public domain",
  recordCount: airports.length,
  generatedAt: new Date().toISOString(),
  tileTemplate: "{z}/{x}/{y}.json",
  recordLayout: [
    "id", "ident", "type", "name", "latitude", "longitude", "elevationFt",
    "country", "region", "municipality", "scheduledService", "icao", "iata",
  ],
  levels: manifestLevels,
}, null, 2));

process.stdout.write(`Airport pyramid complete: ${airports.length} real facilities across ${manifestLevels.length} levels.\n`);
