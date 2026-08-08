// engine/airportData.js
// Loads and parses the airport reference dataset shown on the map (see
// AirportLayer.jsx). The CSV schema here — id/ident/type/name/latitude_deg/
// longitude_deg/elevation_ft/continent/iso_country/iso_region/municipality/
// scheduled_service/icao_code/iata_code/gps_code/local_code/home_link/
// wikipedia_link/keywords — is the public OurAirports.com `airports.csv`
// format (https://ourairports.com/data/), not OpenSky Network's API (OpenSky
// is a live ADS-B flight-tracking feed with no airport reference endpoint of
// its own — it's a different, unrelated data source from a different
// project). This module reads whatever's at `public/assets/airports.csv`
// verbatim. The bundled file is the complete worldwide export, kept offline
// with the app. AirportLayer performs camera-bounded filtering before creating
// billboards, so the global catalog does not become global marker clutter.

import { isRegionFilterEnabled, rectangleAllowedByFilter } from "./regionFilter.js";
import { AIRPORTS_CONFIG } from "../config/index.js";
import { createConsoleLogger } from "@proxy/consoleLogger.js";

const AIRPORTS_CSV_URL = "assets/airports.csv";
const AIRPORT_TILE_ROOT = import.meta.env?.VITE_AIRPORT_TILE_URL?.trim() || AIRPORTS_CONFIG.tileRootUrlDefault;
const logger = createConsoleLogger("frontend", "airport_data");
// The airport tile pyramid only goes to zoom 4 (see
// airportTileZoomForCameraHeight below), so the total possible tile count
// across the whole globe at every level is fixed: summing 2^(2z+1) tiles
// per level for z=1..4 is 8+32+128+512 = 680. Sizing the cache at 700
// means it can hold literally every tile that will ever exist for this
// layer at once — the cache never evicts, which is the actual ceiling of
// usefulness here, not just a bigger round number. Cost stays trivial
// either way (small JSON record arrays, not GPU/texture memory).
// 700 -> 1400 -> 2800 -> 6000: tiles are a few KB each and the WHOLE bundled
// airport dataset (public/assets/airports-tiles/) is ~16MB total across every
// zoom level — this cap now exceeds the actual tile count that could ever
// exist, so in practice the cache never evicts anything for the life of the
// session (equivalent to "hold the entire dataset resident").
const MAX_TILE_CACHE = AIRPORTS_CONFIG.maxTileCache;

const COLUMNS = [
  "id", "ident", "type", "name", "latitude_deg", "longitude_deg", "elevation_ft",
  "continent", "iso_country", "iso_region", "municipality", "scheduled_service",
  "icao_code", "iata_code", "gps_code", "local_code", "home_link", "wikipedia_link", "keywords",
];

// Airport reference types this layer treats as "map-worthy" — excludes
// `closed` (defunct, no longer usable) and `balloonport`/`seaplane_base`
// (real but visually noisy at low zoom; can be added back if ever needed).
export const AIRPORT_TYPES = ["large_airport", "medium_airport", "small_airport", "heliport"];

// Minimal RFC-4180-ish CSV line splitter — handles quoted fields (including
// escaped "" inside a quoted field) and embedded commas, which is all this
// dataset actually uses (no embedded newlines within a field in practice).
// Not a general CSV library — this repo has no CSV dependency, and the real
// OurAirports export only needs exactly this much.
function splitCsvLine(line) {
  const fields = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

export function parseAirportsCsv(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length < 2) return [];
  // First line is the header — trusted to match COLUMNS' order (the real
  // OurAirports export always does); not re-derived from the header text
  // itself, just skipped.
  const airports = [];
  for (let i = 1; i < lines.length; i++) {
    const raw = splitCsvLine(lines[i]);
    if (raw.length < COLUMNS.length) continue;
    const row = {};
    COLUMNS.forEach((col, idx) => { row[col] = raw[idx]; });

    const lat = Number(row.latitude_deg);
    const lng = Number(row.longitude_deg);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (!AIRPORT_TYPES.includes(row.type)) continue;

    airports.push({
      id: row.id || row.ident,
      ident: row.ident,
      type: row.type,
      name: row.name,
      coordinates: [lat, lng],
      elevationFt: row.elevation_ft ? Number(row.elevation_ft) : null,
      country: row.iso_country,
      region: row.iso_region,
      municipality: row.municipality,
      scheduledService: row.scheduled_service === "yes",
      icao: row.icao_code || null,
      iata: row.iata_code || null,
    });
  }
  return airports;
}

let cachedAirports = null;
let inFlight = null;
let manifestPromise = null;
const airportTileCache = new Map();
const airportTileRequests = new Map();

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function tileX(longitude, zoom) {
  const count = 2 ** (zoom + 1);
  return clamp(Math.floor(((longitude + 180) / 360) * count), 0, count - 1);
}

function tileY(latitude, zoom) {
  const count = 2 ** zoom;
  return clamp(Math.floor(((latitude + 90) / 180) * count), 0, count - 1);
}

export function airportTileKeysForBounds(bounds, zoom) {
  const south = clamp(Number(bounds.south), -90, 90);
  const north = clamp(Number(bounds.north), -90, 90);
  const west = clamp(Number(bounds.west), -180, 180);
  const east = clamp(Number(bounds.east), -180, 180);
  if (![south, north, west, east].every(Number.isFinite)) return [];

  const longitudeRanges = west <= east ? [[west, east]] : [[west, 180], [-180, east]];
  const keys = new Set();
  const firstY = tileY(Math.min(south, north), zoom);
  const lastY = tileY(Math.max(south, north), zoom);
  for (const [rangeWest, rangeEast] of longitudeRanges) {
    const firstX = tileX(rangeWest, zoom);
    const lastX = tileX(rangeEast, zoom);
    for (let x = firstX; x <= lastX; x += 1) {
      for (let y = firstY; y <= lastY; y += 1) keys.add(`${zoom}/${x}/${y}`);
    }
  }
  return Array.from(keys);
}

// Thresholds shifted coarser than a naive halving would suggest — the
// default initial camera view (config/geodesy.js's initialView,
// rangeMeters: 650_000) used to land exactly in the old ">250_000 -> 3"
// bracket, which meant a COLD LOAD fetched the full zoom-3 grid (128 tiles,
// confirmed by a real network trace) before the operator had touched
// anything. At 600+ km camera height, individual airports aren't visually
// distinguishable anyway, so zoom 2's coarser grid loses nothing
// perceptible while cutting that same cold-load fetch to ~32 tiles.
// Inverse of tileX/tileY — the geographic rectangle a given tile key covers,
// used to test that tile against the region filter before it's ever
// fetched. Same equirectangular tiling scheme as tileX/tileY above (this
// pyramid is not Web Mercator).
export function airportTileBounds(x, y, zoom) {
  const cols = 2 ** (zoom + 1);
  const rows = 2 ** zoom;
  return {
    west: (x / cols) * 360 - 180,
    east: ((x + 1) / cols) * 360 - 180,
    south: (y / rows) * 180 - 90,
    north: ((y + 1) / rows) * 180 - 90,
  };
}

export function airportTileZoomForCameraHeight(heightMeters) {
  const [level1, level2, level3] = AIRPORTS_CONFIG.zoomHeightThresholdsMeters;
  if (heightMeters > level1) return 1;
  if (heightMeters > level2) return 2;
  if (heightMeters > level3) return 3;
  return 4;
}

function expandAirportRecord(record) {
  return {
    id: record[0], ident: record[1], type: record[2], name: record[3],
    coordinates: [record[4], record[5]], elevationFt: record[6],
    country: record[7], region: record[8], municipality: record[9],
    scheduledService: record[10] === 1, icao: record[11], iata: record[12],
  };
}

async function loadAirportManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch(`${AIRPORT_TILE_ROOT}/manifest.json`)
      .then(response => (response.ok ? response.json() : Promise.reject(new Error(`${response.status}`))))
      .then(manifest => {
        if (manifest.format !== "suru-airport-pyramid-1" || manifest.projection !== "EPSG:4326") {
          throw new Error("Unsupported airport tile manifest");
        }
        return manifest;
      })
      .catch(error => {
        logger.warning(
          "tile_catalog.fallback",
          "The tiled airport catalog is unavailable; the CSV catalog will be used.",
          {
            manifestUrl: `${AIRPORT_TILE_ROOT}/manifest.json`,
            fallbackUrl: AIRPORTS_CSV_URL,
            error,
          },
        );
        return null;
      });
  }
  return manifestPromise;
}

function rememberTile(key, records) {
  airportTileCache.delete(key);
  airportTileCache.set(key, records);
  while (airportTileCache.size > MAX_TILE_CACHE) {
    airportTileCache.delete(airportTileCache.keys().next().value);
  }
  return records;
}

async function loadAirportTile(key) {
  if (airportTileCache.has(key)) return rememberTile(key, airportTileCache.get(key));
  if (airportTileRequests.has(key)) return airportTileRequests.get(key);
  const request = fetch(`${AIRPORT_TILE_ROOT}/${key}.json`)
    .then(response => (response.ok ? response.json() : response.status === 404 ? [] : Promise.reject(new Error(`${response.status}`))))
    .then(records => rememberTile(key, records.map(expandAirportRecord)))
    .finally(() => airportTileRequests.delete(key));
  airportTileRequests.set(key, request);
  return request;
}

// regionFilter/customAreasById: see engine/regionFilter.js. When the filter
// is enabled, tiles outside every selected region are dropped BEFORE
// fetching — "no fetching of data unless configured and filtered" — rather
// than being fetched and then discarded from the result. maxZoomLevel: the
// HUD CFG zoom ceiling (config/hudConfig.js zoomCeiling, shared with
// terrain/imagery — see engine/regionFilteredProviders.js) reused as a cap
// on this pyramid's own 1-4 zoom range; a ceiling below 4 still meaningfully
// coarsens the airport tile grid, one above 4 has no effect since airport
// zoom never exceeds it anyway.
export async function loadAirportsForView(bounds, cameraHeightMeters, regionFilter, customAreasById, maxZoomLevel) {
  const manifest = await loadAirportManifest();
  if (!manifest) {
    const airports = await loadAirports();
    return airports.filter(airport => {
      const [latitude, longitude] = airport.coordinates;
      const longitudeVisible = bounds.west <= bounds.east
        ? longitude >= bounds.west && longitude <= bounds.east
        : longitude >= bounds.west || longitude <= bounds.east;
      if (!(latitude >= bounds.south && latitude <= bounds.north && longitudeVisible)) return false;
      return !isRegionFilterEnabled(regionFilter)
        || rectangleAllowedByFilter({ west: longitude, south: latitude, east: longitude, north: latitude }, regionFilter, { customAreasById });
    });
  }
  const zoom = Number.isFinite(maxZoomLevel)
    ? Math.min(airportTileZoomForCameraHeight(cameraHeightMeters), maxZoomLevel)
    : airportTileZoomForCameraHeight(cameraHeightMeters);
  let keys = airportTileKeysForBounds(bounds, zoom);
  if (isRegionFilterEnabled(regionFilter)) {
    keys = keys.filter(key => {
      const [z, x, y] = key.split("/").map(Number);
      return rectangleAllowedByFilter(airportTileBounds(x, y, z), regionFilter, { customAreasById });
    });
  }
  const airports = (await Promise.all(keys.map(loadAirportTile))).flat();
  // The tile-level check above is a fetch-avoidance optimization only — at
  // zoom 1 each tile spans up to 90x90 degrees, so "this tile overlaps the
  // selected region" does NOT mean every airport inside that huge tile is
  // actually inside the (usually much smaller) selected region. Without this
  // per-airport pass, a small selected region (e.g. one country) rendered
  // every airport across up to a quarter of the globe whenever the camera
  // was zoomed out — matching the non-tiled fallback path a few lines above,
  // which already filters per-airport for exactly this reason.
  if (!isRegionFilterEnabled(regionFilter)) return airports;
  return airports.filter(airport => {
    const [latitude, longitude] = airport.coordinates;
    return rectangleAllowedByFilter({ west: longitude, south: latitude, east: longitude, north: latitude }, regionFilter, { customAreasById });
  });
}

function parseAirportsOffThread(text) {
  if (typeof Worker === "undefined") return Promise.resolve(parseAirportsCsv(text));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./airportParser.worker.js", import.meta.url), { type: "module" });
    worker.onmessage = event => {
      worker.terminate();
      if (event.data?.error) reject(new Error(event.data.error));
      else resolve(event.data.airports);
    };
    worker.onerror = event => {
      worker.terminate();
      reject(event.error || new Error(event.message || "Airport parser worker failed"));
    };
    worker.postMessage(text);
  });
}

// Cached — every AirportLayer mount (data-source toggles, sidebar re-mounts,
// etc.) reuses the same parsed array instead of re-fetching/re-parsing a
// dataset that never changes during a session.
export async function loadAirports() {
  if (cachedAirports) return cachedAirports;
  if (inFlight) return inFlight;
  inFlight = fetch(AIRPORTS_CSV_URL)
    .then(res => (res.ok ? res.text() : Promise.reject(new Error(`${res.status}`))))
    .then(parseAirportsOffThread)
    .then(airports => {
      cachedAirports = airports;
      return cachedAirports;
    })
    .catch(err => {
      logger.warning(
        "csv_catalog.unavailable",
        "The airport catalog is unavailable; the airport layer will be empty.",
        { catalogUrl: AIRPORTS_CSV_URL, error: err },
      );
      cachedAirports = [];
      return cachedAirports;
    })
    .finally(() => { inFlight = null; });
  return inFlight;
}

// AirportLayer.jsx's on-map label text. includeFullName is the caller's own
// zoom-gated decision (see that file's LABEL_FULL_NAME_HEIGHT_THRESHOLD_M) —
// full names routinely run 20-40+ characters and, shown at every zoom level
// a bare label is visible at all, collided with neighboring GCS/zone labels
// into unreadable run-on text ("GCS: LTAE-GCSInternational Airport").
// Code-only at anything past a close-in view keeps labels short enough to
// rarely collide while still identifying the airport.
export function airportLabel(a, includeFullName) {
  const code = a.iata || a.icao || a.ident;
  return includeFullName && a.name ? `${code} · ${a.name}` : code;
}
