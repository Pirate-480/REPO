// config/regionBounds.js
// Bounding-box catalogue for the terrain/airport data-fetching region
// filter (see engine/regionFilter.js). These are deliberately simple
// rectangles, not political boundary polygons — the filter's job is
// "should the app spend network/CPU fetching real detail near here,"
// not drawing a legally precise border, so a rectangle is both sufficient
// and far cheaper to test against than a polygon. Coordinates are plain
// [west, south, east, north] degrees; a region that crosses the
// antimeridian (west > east) is valid and handled by rectanglesIntersect.
//
// This is a starting catalogue, not an exhaustive list of all ~195
// sovereign states — it's weighted toward this deployment's apparent
// operational context (Turkey and its neighbors) plus a broad global
// spread of major countries, and is a flat, trivially extensible table.
// Add entries as needed rather than treating this as complete.

export const REGION_KIND = Object.freeze({
  CONTINENT: "continent",
  REGION: "region",
  COUNTRY: "country",
});

function bounds(west, south, east, north) {
  return Object.freeze({ west, south, east, north });
}

export const PRESET_REGIONS = Object.freeze([
  // ── Continents ──────────────────────────────────────────────────────
  { id: "continent-africa", kind: REGION_KIND.CONTINENT, label: "Africa", bounds: bounds(-18, -35, 52, 38) },
  { id: "continent-asia", kind: REGION_KIND.CONTINENT, label: "Asia", bounds: bounds(25, -11, 180, 81) },
  { id: "continent-europe", kind: REGION_KIND.CONTINENT, label: "Europe", bounds: bounds(-25, 34, 45, 71) },
  { id: "continent-north-america", kind: REGION_KIND.CONTINENT, label: "North America", bounds: bounds(-170, 5, -50, 84) },
  { id: "continent-south-america", kind: REGION_KIND.CONTINENT, label: "South America", bounds: bounds(-82, -56, -34, 13) },
  { id: "continent-oceania", kind: REGION_KIND.CONTINENT, label: "Oceania", bounds: bounds(110, -50, 180, 0) },
  { id: "continent-antarctica", kind: REGION_KIND.CONTINENT, label: "Antarctica", bounds: bounds(-180, -90, 180, -60) },

  // ── Broader named regions ───────────────────────────────────────────
  { id: "region-middle-east", kind: REGION_KIND.REGION, label: "Middle East", bounds: bounds(26, 12, 63, 42) },
  { id: "region-balkans", kind: REGION_KIND.REGION, label: "Balkans", bounds: bounds(13, 39, 30, 48) },
  { id: "region-caucasus", kind: REGION_KIND.REGION, label: "Caucasus", bounds: bounds(38, 38, 50, 44) },
  { id: "region-central-asia", kind: REGION_KIND.REGION, label: "Central Asia", bounds: bounds(46, 35, 88, 56) },
  { id: "region-south-asia", kind: REGION_KIND.REGION, label: "South Asia", bounds: bounds(60, 5, 92, 38) },
  { id: "region-western-europe", kind: REGION_KIND.REGION, label: "Western Europe", bounds: bounds(-10, 36, 15, 60) },
  { id: "region-eastern-europe", kind: REGION_KIND.REGION, label: "Eastern Europe", bounds: bounds(15, 42, 40, 60) },
  { id: "region-north-africa", kind: REGION_KIND.REGION, label: "North Africa", bounds: bounds(-18, 12, 37, 38) },

  // ── Countries — Turkey and immediate neighbors first ────────────────
  { id: "country-tr", kind: REGION_KIND.COUNTRY, label: "Turkey", bounds: bounds(25.6, 35.8, 44.8, 42.1) },
  { id: "country-gr", kind: REGION_KIND.COUNTRY, label: "Greece", bounds: bounds(19.3, 34.8, 29.7, 41.8) },
  { id: "country-bg", kind: REGION_KIND.COUNTRY, label: "Bulgaria", bounds: bounds(22.3, 41.2, 28.6, 44.2) },
  { id: "country-ge", kind: REGION_KIND.COUNTRY, label: "Georgia", bounds: bounds(40.0, 41.0, 46.7, 43.6) },
  { id: "country-am", kind: REGION_KIND.COUNTRY, label: "Armenia", bounds: bounds(43.4, 38.8, 46.6, 41.3) },
  { id: "country-az", kind: REGION_KIND.COUNTRY, label: "Azerbaijan", bounds: bounds(44.7, 38.3, 50.6, 41.9) },
  { id: "country-ir", kind: REGION_KIND.COUNTRY, label: "Iran", bounds: bounds(44.0, 25.0, 63.3, 39.8) },
  { id: "country-iq", kind: REGION_KIND.COUNTRY, label: "Iraq", bounds: bounds(38.8, 29.0, 48.6, 37.4) },
  { id: "country-sy", kind: REGION_KIND.COUNTRY, label: "Syria", bounds: bounds(35.6, 32.3, 42.4, 37.3) },
  { id: "country-cy", kind: REGION_KIND.COUNTRY, label: "Cyprus", bounds: bounds(32.2, 34.5, 34.6, 35.7) },

  // ── Other major countries — broad global spread ─────────────────────
  { id: "country-eg", kind: REGION_KIND.COUNTRY, label: "Egypt", bounds: bounds(24.7, 22.0, 36.9, 31.7) },
  { id: "country-sa", kind: REGION_KIND.COUNTRY, label: "Saudi Arabia", bounds: bounds(34.5, 16.0, 55.7, 32.2) },
  { id: "country-il", kind: REGION_KIND.COUNTRY, label: "Israel", bounds: bounds(34.2, 29.5, 35.9, 33.3) },
  { id: "country-jo", kind: REGION_KIND.COUNTRY, label: "Jordan", bounds: bounds(34.9, 29.2, 39.3, 33.4) },
  { id: "country-lb", kind: REGION_KIND.COUNTRY, label: "Lebanon", bounds: bounds(35.1, 33.0, 36.6, 34.7) },
  { id: "country-ru", kind: REGION_KIND.COUNTRY, label: "Russia", bounds: bounds(19.6, 41.2, 180, 82) },
  { id: "country-ua", kind: REGION_KIND.COUNTRY, label: "Ukraine", bounds: bounds(22.1, 44.4, 40.2, 52.4) },
  { id: "country-de", kind: REGION_KIND.COUNTRY, label: "Germany", bounds: bounds(5.9, 47.3, 15.0, 55.1) },
  { id: "country-fr", kind: REGION_KIND.COUNTRY, label: "France", bounds: bounds(-5.1, 41.3, 9.6, 51.1) },
  { id: "country-gb", kind: REGION_KIND.COUNTRY, label: "United Kingdom", bounds: bounds(-8.6, 49.9, 1.8, 60.9) },
  { id: "country-es", kind: REGION_KIND.COUNTRY, label: "Spain", bounds: bounds(-9.3, 36.0, 4.3, 43.8) },
  { id: "country-it", kind: REGION_KIND.COUNTRY, label: "Italy", bounds: bounds(6.6, 35.5, 18.5, 47.1) },
  { id: "country-cn", kind: REGION_KIND.COUNTRY, label: "China", bounds: bounds(73.5, 18.2, 134.8, 53.6) },
  { id: "country-in", kind: REGION_KIND.COUNTRY, label: "India", bounds: bounds(68.2, 6.7, 97.4, 35.5) },
  { id: "country-pk", kind: REGION_KIND.COUNTRY, label: "Pakistan", bounds: bounds(60.9, 23.6, 77.8, 37.1) },
  { id: "country-jp", kind: REGION_KIND.COUNTRY, label: "Japan", bounds: bounds(122.9, 24.0, 153.9, 45.6) },
  { id: "country-us", kind: REGION_KIND.COUNTRY, label: "United States", bounds: bounds(-125.0, 24.5, -66.9, 49.4) },
  { id: "country-ca", kind: REGION_KIND.COUNTRY, label: "Canada", bounds: bounds(-141.0, 41.7, -52.6, 83.1) },
  { id: "country-br", kind: REGION_KIND.COUNTRY, label: "Brazil", bounds: bounds(-74.0, -33.8, -34.8, 5.3) },
  { id: "country-au", kind: REGION_KIND.COUNTRY, label: "Australia", bounds: bounds(112.9, -43.6, 153.6, -10.7) },
  { id: "country-za", kind: REGION_KIND.COUNTRY, label: "South Africa", bounds: bounds(16.5, -34.8, 32.9, -22.1) },
]);

const REGION_BY_ID = new Map(PRESET_REGIONS.map(region => [region.id, region]));

export function regionById(id) {
  return REGION_BY_ID.get(id) ?? null;
}

export function regionsByKind(kind) {
  return PRESET_REGIONS.filter(region => region.kind === kind);
}

// Antimeridian-safe rectangle intersection — a region's bounds (or a
// requested tile's rectangle) can legitimately have west > east (e.g.
// Russia's country box here spans 19.6E through 180). Splits either
// rectangle into one or two normal (west <= east) segments and checks
// every segment pair, mirroring the antimeridian-splitting pattern already
// used elsewhere in this codebase (engine/imageryPrefetch.js,
// engine/airportData.js) rather than introducing a new convention.
function longitudeSegments(west, east) {
  return west <= east ? [[west, east]] : [[west, 180], [-180, east]];
}

function segmentsOverlap(aWest, aEast, bWest, bEast) {
  return aWest <= bEast && bWest <= aEast;
}

export function rectanglesIntersect(a, b) {
  if (a.south > b.north || b.south > a.north) return false;
  for (const [aWest, aEast] of longitudeSegments(a.west, a.east)) {
    for (const [bWest, bEast] of longitudeSegments(b.west, b.east)) {
      if (segmentsOverlap(aWest, aEast, bWest, bEast)) return true;
    }
  }
  return false;
}
