// Operational memory envelope for the 16 GiB workstation profile.
//
// Every value has a conservative default plus a hard safety ceiling. Build
// deployments may tune within that envelope with VITE_* variables; malformed,
// zero, negative, or excessive values cannot silently re-enable the previous
// multi-gigabyte capacities.

function configuredInteger(name, fallback, minimum, maximum) {
  const configured = Number(import.meta.env[name]);
  if (!Number.isFinite(configured)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(configured)));
}

export const FRONTEND_MEMORY_LIMITS = Object.freeze({
  globeTileCache: configuredInteger("VITE_GLOBE_TILE_CACHE_SIZE", 800, 100, 2_000),
  calibratedTerrainTiles: configuredInteger("VITE_CALIBRATED_TERRAIN_CACHE_TILES", 4_000, 100, 8_000),
  terrainSampleEntries: configuredInteger("VITE_TERRAIN_SAMPLE_CACHE_ENTRIES", 5_000, 100, 10_000),
  terrainSampleInFlight: configuredInteger("VITE_TERRAIN_SAMPLE_MAX_IN_FLIGHT", 64, 4, 128),
  imageryTilesPerLevel: configuredInteger("VITE_IMAGERY_PREWARM_TILES_PER_LEVEL", 320, 16, 640),
  imageryTotalTiles: configuredInteger("VITE_IMAGERY_PREWARM_TOTAL_TILES", 640, 32, 1_280),
  imageryRememberedUrls: configuredInteger("VITE_IMAGERY_PREWARM_REMEMBERED_URLS", 9_600, 128, 19_200),
  imageryPendingImages: configuredInteger("VITE_IMAGERY_PREWARM_PENDING_IMAGES", 32, 4, 64),
});

// Mission-timeline (hooks/useMissionTimeline.js) memory budgets — these four
// were previously hardcoded module constants with no env override at all;
// moved here (rather than left as a one-off `history` section) since they
// are exactly the "per-record/global aircraft-sample and event budget" shape
// this file already owns for every other memory-bounded cache in the app.
// No env var previously existed for these, so none is added here either —
// centralizing to one place is the only change; current defaults/behavior
// are unchanged (plain constants, not read from import.meta.env).
export const MISSION_TIMELINE_MEMORY_LIMITS = Object.freeze({
  // Per-record (one mission/trip) aircraft-position-sample budget.
  maxAircraftSamplesPerRecord: 50_000,
  // Global (across every in-memory record) aircraft-position-sample budget.
  maxTotalAircraftSamples: 500_000,
  // Global (across every in-memory record) event budget.
  maxTotalRecordEvents: 100_000,
  // How many mission/trip records are kept in memory at once.
  maxInMemoryRecords: 50,
});
