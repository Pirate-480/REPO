// Centralized 2.5D map-style registry. Pure data — no Cesium imports here —
// so it stays framework-agnostic and easy to read/extend. Consumed by
// services/applyMapStyle.js, which is the only place that turns a style
// entry into real Cesium imagery providers.
//
// IMPORTANT — what "2.5D" means for every style below: this project renders
// on a flat `Cesium.EllipsoidTerrainProvider` with a fixed -45° camera pitch
// (see MapView.jsx). That tilted-camera presentation is independent of
// which style is active — none of the styles below carry real terrain
// elevation data, and none of them should be described as providing terrain
// elevation. They are base imagery only. If a future style needs genuine
// elevation (e.g. a real Cesium terrain provider), that is a materially
// different addition and must be documented as such at that time, with its
// own compatibility notes — do not assume it "just works" the way imagery
// swaps do.
//
// Every provider below was individually verified (via a direct CORS-mode
// fetch of an actual tile, not just "the docs say so") to send the headers
// Cesium needs to decode tiles into a WebGL texture. This mattered in
// practice: the original candidate for GSAT/GHYB was Esri's ArcGIS REST
// tile service (server.arcgisonline.com/.../World_Imagery), which is
// widely used and well-documented — but does NOT send
// Access-Control-Allow-Origin headers. It failed with the exact same
// "cannot decode into a WebGL texture" failure class this project already
// hit once with an unofficial Google tile endpoint, just discovered before
// shipping this time instead of after. It was replaced with NASA GIBS
// (below), which is also free, documented, and requires no API key, and
// which does send correct CORS headers.

export const MAP_STYLE_ID = {
  GSAT: "GSAT",
  GHYB: "GHYB",
  DARK: "DARK",
  TOPO: "TOPO",
};

// GIBS serves date-stamped daily satellite composites; 2024-01-01 is a
// fixed, permanently-archived date chosen so the imagery never changes and
// nothing here depends on "today" at runtime. Swap it for a different
// archived date if desired — GIBS keeps its full history available.
const GIBS_SNAPSHOT_DATE = "2026-01-01";

export const MAP_STYLES = {
  [MAP_STYLE_ID.GSAT]: {
    id: MAP_STYLE_ID.GSAT,
    name: "Satellite",
    description: "NASA GIBS MODIS Terra Corrected Reflectance (True Color) — global daily satellite composite.",
    layers: [
      {
        url: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/${GIBS_SNAPSHOT_DATE}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`,
        credit: "NASA EOSDIS Global Imagery Browse Services (GIBS) — MODIS/Terra",
        maximumLevel: 9,
      },
    ],
    terrain2D5: {
      elevationData: false,
      note: "Flat EllipsoidTerrainProvider — imagery only, no real elevation data.",
    },
    // Falls back to itself: GSAT is DEFAULT_MAP_STYLE (see mapStyle.config.js),
    // so if GSAT's own layers ever fail there is nowhere safer left to fall
    // back to — applyMapStyle() detects this case explicitly and stops
    // rather than looping.
    fallback: MAP_STYLE_ID.GSAT,
  },

  [MAP_STYLE_ID.GHYB]: {
    id: MAP_STYLE_ID.GHYB,
    name: "Hybrid (Satellite + Boundaries)",
    description:
      "The same GSAT satellite base with NASA GIBS's coastlines/political-boundaries reference layer on top.",
    layers: [
      {
        url: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/${GIBS_SNAPSHOT_DATE}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`,
        credit: "NASA EOSDIS Global Imagery Browse Services (GIBS) — MODIS/Terra",
        maximumLevel: 9,
      },
      {
        url: "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/Reference_Features_15m/default/GoogleMapsCompatible_Level13/{z}/{y}/{x}.png",
        credit: "NASA EOSDIS Global Imagery Browse Services (GIBS) — Reference Features",
        maximumLevel: 13,
      },
    ],
    terrain2D5: {
      elevationData: false,
      note: "Flat EllipsoidTerrainProvider — imagery only, no real elevation data.",
    },
    fallback: MAP_STYLE_ID.GSAT,
  },

  [MAP_STYLE_ID.DARK]: {
    id: MAP_STYLE_ID.DARK,
    name: "Dark",
    description: "CARTO Dark Matter — dark-themed cartographic basemap.",
    layers: [
      {
        url: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png",
        subdomains: ["a", "b", "c", "d"],
        credit: "© CARTO, © OpenStreetMap contributors",
        maximumLevel: 20,
      },
    ],
    terrain2D5: {
      elevationData: false,
      note: "Flat EllipsoidTerrainProvider — imagery only, no real elevation data.",
    },
    fallback: MAP_STYLE_ID.GSAT,
  },

  [MAP_STYLE_ID.TOPO]: {
    id: MAP_STYLE_ID.TOPO,
    name: "Topographic",
    description: "OpenTopoMap — contour/topographic-style cartography (visual style, not real terrain).",
    layers: [
      {
        url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
        subdomains: ["a", "b", "c"],
        credit: "© OpenTopoMap (CC-BY-SA), © OpenStreetMap contributors, SRTM",
        // OpenTopoMap's own usage policy asks clients not to request above
        // z17 — respected here rather than left to fail at request time.
        maximumLevel: 17,
      },
    ],
    terrain2D5: {
      elevationData: false,
      note:
        "Flat EllipsoidTerrainProvider — the topographic *imagery* depicts contour lines visually, " +
        "but this project does not load real elevation/terrain data, so the map remains flat underneath.",
    },
    fallback: MAP_STYLE_ID.GSAT,
  },
};
