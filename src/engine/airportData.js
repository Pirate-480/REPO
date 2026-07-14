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

const AIRPORTS_CSV_URL = "assets/airports.csv";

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
      console.warn(`Airport data unavailable ("${AIRPORTS_CSV_URL}") — airport layer will be empty.`, err);
      cachedAirports = [];
      return cachedAirports;
    })
    .finally(() => { inFlight = null; });
  return inFlight;
}
