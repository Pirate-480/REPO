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
// shipping this time instead of after.
//
// GSAT/GHYB's base layer went through a SECOND revision after that: the
// first working replacement (NASA GIBS MODIS_Terra_CorrectedReflectance_
// TrueColor) is CORS-correct and public-domain, but it is a whole-globe
// DAILY SCIENCE COMPOSITE capped at native zoom level 9 (~250m/pixel) — at
// this project's city-scale camera altitude that tile was being upscaled
// roughly 100x past its real detail, which is what "resolution is too bad"
// was reporting. It has been replaced with EOX's Sentinel-2 cloudless
// mosaic (tiles.maps.eox.at), empirically verified (live CORS-mode fetches
// at real tile coordinates near this project's default camera location) to
// return distinct, non-blank imagery through the zoom levels used here — a
// real, evidenced quality jump, not a documentation claim taken on faith.
//
// KNOWN TRADE-OFF, disclosed rather than hidden: EOX's s2cloudless mosaic is
// licensed CC BY-NC-SA 4.0 — NON-COMMERCIAL use only (see
// https://cloudless.eox.at for a commercial license). That fits this
// project's current context (a non-commercial Teknofest competition
// prototype) but would need to be revisited before any commercial/
// production deployment. EOX also documents that heavy traffic may trigger
// their own rate limiting. Both are called out here so the trade-off is
// visible in code, not just in a chat log.
//
// GSAT_HIRES exists because EOX's ~10m/pixel Sentinel-2 source data still
// looks soft at close, building-level zoom — that ceiling is in the source
// imagery itself, not fixable by picking a different CORS-friendly host. A
// genuinely sharper option (MapTiler's satellite-v4) requires a developer
// API key; there is no free, keyless, CORS-enabled provider that also has
// sub-10m real detail. (Esri's World_Imagery has that detail and
// needs no key, but was independently confirmed NOT reachable even via a
// same-origin dev-server proxy — Esri's Akamai edge returns a hard 403
// "Access Denied" on proxied/programmatic requests, which is the provider
// actively refusing this kind of access, not a missing header to route
// around. That is a deliberate access control, not a bug to bypass, so Esri
// is excluded outright.) GSAT_HIRES is inert until VITE_MAPTILER_KEY is set
// (see Code/.env.example) — see services/applyMapStyle.js for how a missing
// key safely falls back to GSAT (EOX) instead of sending MapTiler a doomed
// keyless request. MapTiler's attribution needs visible credit rendering
// (see `creditHtml` below), which is why MapView.jsx no longer hides
// Cesium's credit container.

export const MAP_STYLE_ID = {
  GSAT: "GSAT",
  GHYB: "GHYB",
  DARK: "DARK",
  TOPO: "TOPO",
  GSAT_HIRES: "GSAT_HIRES",
  GSAT_GOOGLE: "GSAT_GOOGLE",
};

// Read once at module load. Genuinely optional — this project must keep
// working with zero API keys configured (GSAT/GHYB/DARK/TOPO all require
// none). Left empty/undefined when no key is set; services/applyMapStyle.js
// is responsible for detecting that (via `requiresEnvKey` below) and falling
// back automatically instead of sending MapTiler a keyless, doomed request.
const MAPTILER_KEY = import.meta.env.VITE_MAPTILER_KEY;

export const MAP_STYLES = {
  [MAP_STYLE_ID.GSAT]: {
    id: MAP_STYLE_ID.GSAT,
    name: "Satellite",
    description:
      "EOX Sentinel-2 cloudless mosaic — global cloud-free satellite composite at native ~10m/pixel resolution.",
    layers: [
      {
        url: "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg",
        credit:
          "Sentinel-2 cloudless — https://s2maps.eu by EOX IT Services GmbH " +
          "(Contains modified Copernicus Sentinel data 2020), CC BY-NC-SA 4.0 — non-commercial use only",
        // NOT a claim that real detail exists at z18 — Sentinel-2's true
        // native resolution is still ~10m/pixel. This cap was originally set
        // to 15 to avoid overstating the source data's detail, but that
        // backfired visually: at this project's tilted -45° camera, the near
        // half of the screen needs tiles well past z15 to match its own
        // pixel density, and clamping the provider to 15 forced Cesium to
        // stretch an already-coarse z15 tile even further, compounding the
        // blur on top of Sentinel-2's real ceiling. EOX's own WMTS
        // capabilities declare tiles up through z21, and z16/17/18 were each
        // verified live to return distinct, non-blank imagery (EOX upsamples
        // server-side past native resolution, same as any basemap does) —
        // letting Cesium request the level it actually wants, instead of
        // always over-stretching z15, is strictly less blurry even though
        // the underlying data's true detail ceiling hasn't moved.
        maximumLevel: 18,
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
        url: "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg",
        credit:
          "Sentinel-2 cloudless — https://s2maps.eu by EOX IT Services GmbH " +
          "(Contains modified Copernicus Sentinel data 2020), CC BY-NC-SA 4.0 — non-commercial use only",
        // See GSAT's identical layer above for why this is 18, not 15.
        maximumLevel: 18,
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

  // Genuinely high-resolution satellite imagery — but requires a MapTiler
  // API key (see Code/.env.example). Inert without one:
  // applyMapStyle() checks `requiresEnvKey` before ever constructing this
  // provider and falls back to GSAT (EOX) if the key is absent, so leaving
  // this unconfigured is always safe. NOT the active default — Code/.env
  // is local, untracked, and this project must keep running with zero keys
  // configured. To use it: add VITE_MAPTILER_KEY to Code/.env, then set
  // ACTIVE_MAP_STYLE to MAP_STYLE_ID.GSAT_HIRES in mapStyle.config.js.
  [MAP_STYLE_ID.GSAT_HIRES]: {
    id: MAP_STYLE_ID.GSAT_HIRES,
    name: "Satellite (High-Res)",
    description: "MapTiler Satellite (satellite-v4) — sub-10m real aerial/satellite detail. Requires an API key.",
    requiresEnvKey: "VITE_MAPTILER_KEY",
    layers: [
      {
        url: `https://api.maptiler.com/tiles/satellite-v4/{z}/{x}/{y}?key=${MAPTILER_KEY ?? ""}`,
        credit: "© MapTiler © OpenStreetMap contributors",
        // Rendered as real HTML via Cesium.Credit(html, true) in
        // applyMapStyle.js so the provider's visible attribution can include
        // the logo instead of escaped markup.
        creditHtml:
          '<a href="https://www.maptiler.com" style="display:inline-flex;align-items:center;gap:4px;">' +
          '<img src="https://api.maptiler.com/resources/logo.svg" alt="MapTiler logo" style="height:14px;">' +
          "</a> " +
          '<a href="https://www.maptiler.com/copyright/" target="_blank" rel="noopener">© MapTiler</a> ' +
          '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>',
        maximumLevel: 20,
      },
    ],
    terrain2D5: {
      elevationData: false,
      note: "Flat EllipsoidTerrainProvider — imagery only, no real elevation data.",
    },
    fallback: MAP_STYLE_ID.GSAT,
  },

  // UNOFFICIAL, NOT A DOCUMENTED PUBLIC API. This is the same
  // mt1.google.com legacy tile endpoint this project's own history already
  // flagged once (see the top-of-file comment) and had explicitly excluded
  // for exactly that reason. Re-added by explicit developer decision after
  // a teammate's own branch (proto-1.0.0, commit 0dba0e0) was found using it
  // directly for its main map, and after live-testing it here (real
  // CORS-mode fetch + a real Cesium.UrlTemplateImageryProvider added to the
  // live viewer, zero errorEvent/console errors across the tested tiles) —
  // see Docs/week01/incident-map-resolution.md for the full writeup this
  // decision is documented in. It is NOT Google's official Maps JavaScript
  // API/Static Maps API/Maps Platform (those require billing + an API key
  // and are the actually-supported way to use Google's imagery); this is an
  // undocumented internal endpoint Google could rate-limit, block, or change
  // the shape of at any time without notice, with no SLA and no ToS coverage
  // for this kind of direct access. Genuinely the sharpest imagery of every
  // style in this registry (z20, real sub-meter aerial photography in most
  // urban areas) — that is the entire reason it exists here, and the entire
  // risk, in one fact.
  [MAP_STYLE_ID.GSAT_GOOGLE]: {
    id: MAP_STYLE_ID.GSAT_GOOGLE,
    name: "Satellite (Google, unofficial)",
    description:
      "Google's unofficial mt1.google.com satellite tile endpoint — sharpest imagery available, " +
      "but undocumented/unsupported and may break or get blocked without notice.",
    layers: [
      {
        url: "https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
        credit: "Imagery ©2026 Google — unofficial endpoint, not Google's supported Maps API",
        maximumLevel: 20,
      },
    ],
    terrain2D5: {
      elevationData: false,
      note: "Flat EllipsoidTerrainProvider — imagery only, no real elevation data.",
    },
    // Falls back to the reliable, ToS-clean EOX style if Google's endpoint
    // ever breaks/blocks this app — not to another Google layer.
    fallback: MAP_STYLE_ID.GSAT,
  },
};
