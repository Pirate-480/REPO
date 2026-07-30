// engine/mgrs.js
// WGS84 UTM / MGRS conversion — pure functions, no external dependency.
// The forward/inverse Transverse Mercator formulas and the 100km grid-square
// lettering algorithm are ported faithfully from proj4js/mgrs (MIT), the
// widely-used reference implementation, rather than reconstructed from
// memory — coordinate-grid correctness isn't something to approximate.
//
// KNOWN SIMPLIFICATION: uses the regular 6-degree UTM zone grid everywhere.
// It does NOT implement the Norway (31V/32V) or Svalbard (31X-37X) irregular
// zone-boundary exceptions some charts use near those specific regions, and
// it does not implement the UPS polar zones (latitudes outside -80..84 report
// MGRS as unavailable, same as those latitudes being outside UTM's own
// domain). Good enough for a tactical grid overlay; not a substitute for a
// certified geodesy library if exact NATO MGRS compliance at those specific
// latitudes/longitudes is required.

const SEMI_MAJOR_AXIS = 6378137; // WGS84 a
const ECC_SQUARED = 0.00669438; // WGS84 first eccentricity squared
const SCALE_FACTOR = 0.9996; // UTM k0
const EASTING_OFFSET = 500000;
const NORTHING_OFFSET = 10000000;
const UTM_ZONE_WIDTH = 6;
const HALF_UTM_ZONE_WIDTH = UTM_ZONE_WIDTH / 2;

const MIN_LATITUDE = -80;
const MAX_LATITUDE = 84;

function toRad(deg) { return (deg * Math.PI) / 180; }
function toDeg(rad) { return (rad * 180) / Math.PI; }

export function utmZoneNumber(lngDeg) {
  return Math.min(60, Math.max(1, Math.floor((lngDeg + 180) / UTM_ZONE_WIDTH) + 1));
}

function centralMeridian(zoneNumber) {
  return (zoneNumber - 1) * UTM_ZONE_WIDTH - 180 + HALF_UTM_ZONE_WIDTH;
}

// C..X (excludes I, O), 8 degrees each except X (72..84, 12 degrees).
const LAT_BAND_LETTERS = "CDEFGHJKLMNPQRSTUVWX";

export function latitudeBandLetter(latDeg) {
  if (latDeg > MAX_LATITUDE || latDeg < MIN_LATITUDE) return null;
  if (latDeg >= 72) return "X";
  const index = Math.floor((latDeg - MIN_LATITUDE) / 8);
  return LAT_BAND_LETTERS[Math.max(0, Math.min(LAT_BAND_LETTERS.length - 1, index))];
}

// Forward: WGS84 lat/lng (degrees) -> UTM easting/northing (meters), for the
// given zone number (defaults to the point's own natural zone, but grid
// rendering deliberately projects points that drift outside their "home"
// zone's longitude range too — see mgrsGridSnapshot in GraticuleLayer.jsx).
export function latLngToUtm(latDeg, lngDeg, zoneNumber = utmZoneNumber(lngDeg)) {
  const lat = toRad(latDeg);
  const lng = toRad(lngDeg);
  const lngOrigin = toRad(centralMeridian(zoneNumber));
  const eccPrimeSquared = ECC_SQUARED / (1 - ECC_SQUARED);

  const N = SEMI_MAJOR_AXIS / Math.sqrt(1 - ECC_SQUARED * Math.sin(lat) * Math.sin(lat));
  const T = Math.tan(lat) * Math.tan(lat);
  const C = eccPrimeSquared * Math.cos(lat) * Math.cos(lat);
  const A = Math.cos(lat) * (lng - lngOrigin);

  const M = SEMI_MAJOR_AXIS * (
    (1 - ECC_SQUARED / 4 - 3 * ECC_SQUARED * ECC_SQUARED / 64 - 5 * ECC_SQUARED * ECC_SQUARED * ECC_SQUARED / 256) * lat
    - (3 * ECC_SQUARED / 8 + 3 * ECC_SQUARED * ECC_SQUARED / 32 + 45 * ECC_SQUARED * ECC_SQUARED * ECC_SQUARED / 1024) * Math.sin(2 * lat)
    + (15 * ECC_SQUARED * ECC_SQUARED / 256 + 45 * ECC_SQUARED * ECC_SQUARED * ECC_SQUARED / 1024) * Math.sin(4 * lat)
    - (35 * ECC_SQUARED * ECC_SQUARED * ECC_SQUARED / 3072) * Math.sin(6 * lat)
  );

  const easting = SCALE_FACTOR * N * (
    A + (1 - T + C) * A * A * A / 6
    + (5 - 18 * T + T * T + 72 * C - 58 * eccPrimeSquared) * A * A * A * A * A / 120
  ) + EASTING_OFFSET;

  let northing = SCALE_FACTOR * (
    M + N * Math.tan(lat) * (
      A * A / 2
      + (5 - T + 9 * C + 4 * C * C) * A * A * A * A / 24
      + (61 - 58 * T + T * T + 600 * C - 330 * eccPrimeSquared) * A * A * A * A * A * A / 720
    )
  );
  if (latDeg < 0) northing += NORTHING_OFFSET;

  return { zoneNumber, zoneLetter: latitudeBandLetter(latDeg), easting, northing };
}

// Inverse: UTM easting/northing (meters) -> WGS84 lat/lng (degrees). Needed
// to draw each MGRS grid line (a straight line in UTM space) back onto the
// ellipsoid as a sampled polyline. `zoneLetter` decides the hemisphere the
// same way the reference implementation does (bands N..X are northern,
// C..M are southern) rather than a separate hemisphere flag.
export function utmToLatLng(zoneNumber, zoneLetter, easting, northing) {
  const eccPrimeSquared = ECC_SQUARED / (1 - ECC_SQUARED);
  const e1 = (1 - Math.sqrt(1 - ECC_SQUARED)) / (1 + Math.sqrt(1 - ECC_SQUARED));

  const x = easting - EASTING_OFFSET;
  const y = zoneLetter < "N" ? northing - NORTHING_OFFSET : northing;
  const lngOrigin = centralMeridian(zoneNumber);

  const M = y / SCALE_FACTOR;
  const mu = M / (SEMI_MAJOR_AXIS * (1 - ECC_SQUARED / 4 - 3 * ECC_SQUARED * ECC_SQUARED / 64 - 5 * ECC_SQUARED * ECC_SQUARED * ECC_SQUARED / 256));

  const phi1 = mu
    + (3 * e1 / 2 - 27 * e1 * e1 * e1 / 32) * Math.sin(2 * mu)
    + (21 * e1 * e1 / 16 - 55 * e1 * e1 * e1 * e1 / 32) * Math.sin(4 * mu)
    + (151 * e1 * e1 * e1 / 96) * Math.sin(6 * mu);

  const N1 = SEMI_MAJOR_AXIS / Math.sqrt(1 - ECC_SQUARED * Math.sin(phi1) * Math.sin(phi1));
  const T1 = Math.tan(phi1) * Math.tan(phi1);
  const C1 = eccPrimeSquared * Math.cos(phi1) * Math.cos(phi1);
  const R1 = SEMI_MAJOR_AXIS * (1 - ECC_SQUARED) / Math.pow(1 - ECC_SQUARED * Math.sin(phi1) * Math.sin(phi1), 1.5);
  const D = x / (N1 * SCALE_FACTOR);

  const lat = phi1 - (N1 * Math.tan(phi1) / R1) * (
    D * D / 2
    - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * eccPrimeSquared) * D * D * D * D / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * eccPrimeSquared - 3 * C1 * C1) * D * D * D * D * D * D / 720
  );

  const lng = lngOrigin + toDeg((
    D
    - (1 + 2 * T1 + C1) * D * D * D / 6
    + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * eccPrimeSquared + 24 * T1 * T1) * D * D * D * D * D / 120
  ) / Math.cos(phi1));

  return { lat: toDeg(lat), lon: lng };
}

// ── 100km grid square identification ────────────────────────────────────
// Ported verbatim (structure and constants) from proj4js/mgrs's
// getLetter100kID/get100kSetForZone — the column/row letter alphabets
// deliberately skip I and O (too easily confused with 1 and 0 on a printed
// chart), which is why this can't just be "wrap through the 26-letter
// alphabet" arithmetic.
const A = 65, I = 73, O = 79, V = 86, Z = 90;
const NUM_100K_SETS = 6;
const SET_ORIGIN_COLUMN_LETTERS = "AJSAJS";
const SET_ORIGIN_ROW_LETTERS = "AFAFAF";

function get100kSetForZone(zoneNumber) {
  const setParm = zoneNumber % NUM_100K_SETS;
  return setParm === 0 ? NUM_100K_SETS : setParm;
}

function getLetter100kId(column, row, setParm) {
  const index = setParm - 1;
  const colOrigin = SET_ORIGIN_COLUMN_LETTERS.charCodeAt(index);
  const rowOrigin = SET_ORIGIN_ROW_LETTERS.charCodeAt(index);

  let colInt = colOrigin + column - 1;
  let rowInt = rowOrigin + row;
  let rollover = false;

  if (colInt > Z) {
    colInt = colInt - Z + A - 1;
    rollover = true;
  }
  if (colInt === I || (colOrigin < I && colInt > I) || ((colInt > I || colOrigin < I) && rollover)) {
    colInt++;
  }
  if (colInt === O || (colOrigin < O && colInt > O) || ((colInt > O || colOrigin < O) && rollover)) {
    colInt++;
    if (colInt === I) colInt++;
  }
  if (colInt > Z) colInt = colInt - Z + A - 1;

  if (rowInt > V) {
    rowInt = rowInt - V + A - 1;
    rollover = true;
  } else {
    rollover = false;
  }
  if ((rowInt === I) || ((rowOrigin < I) && (rowInt > I)) || (((rowInt > I) || (rowOrigin < I)) && rollover)) {
    rowInt++;
  }
  if ((rowInt === O) || ((rowOrigin < O) && (rowInt > O)) || (((rowInt > O) || (rowOrigin < O)) && rollover)) {
    rowInt++;
    if (rowInt === I) rowInt++;
  }
  if (rowInt > V) rowInt = rowInt - V + A - 1;

  return String.fromCharCode(colInt) + String.fromCharCode(rowInt);
}

export function get100kSquareId(easting, northing, zoneNumber) {
  const setParm = get100kSetForZone(zoneNumber);
  const column = Math.floor(easting / 100000);
  const row = Math.floor(northing / 100000) % 20;
  return getLetter100kId(column, row, setParm);
}

// Truncated easting/northing digits for a given MGRS precision (1-5 digits,
// matching the standard "read right, then up" grid-reference convention —
// e.g. digits=4 for a 10-meter grid gives a familiar 8-digit-total MGRS
// reference). Returns "" for digits<=0 (whole 100km-square precision, no
// digits to show).
function truncatedDigits(value, digits) {
  if (digits <= 0) return "";
  const within100k = Math.floor(value) % 100000;
  const scaled = Math.floor(within100k / Math.pow(10, 5 - digits));
  return String(scaled).padStart(digits, "0");
}

// Full formatted MGRS string, e.g. "35TLF1234567890" — precisionMeters is
// the grid interval the digits should resolve to (100000/10000/1000/100/10/1).
export function latLngToMgrs(latDeg, lngDeg, precisionMeters = 1) {
  if (latDeg > MAX_LATITUDE || latDeg < MIN_LATITUDE) return null;
  const zoneNumber = utmZoneNumber(lngDeg);
  const { zoneLetter, easting, northing } = latLngToUtm(latDeg, lngDeg, zoneNumber);
  const squareId = get100kSquareId(easting, northing, zoneNumber);
  const digits = Math.max(0, Math.min(5, Math.round(5 - Math.log10(Math.max(1, precisionMeters)))));
  const eastingDigits = truncatedDigits(easting, digits);
  const northingDigits = truncatedDigits(northing, digits);
  return `${zoneNumber}${zoneLetter}${squareId}${eastingDigits}${northingDigits}`;
}
