export class FallbackTerrainProvider {
  constructor(primary, fallback, options = {}) {
    this.primary = primary;
    this.fallback = fallback;
    this.minimumPrimaryLevel = options.minimumPrimaryLevel ?? 0;
    this.maximumPrimaryLevel = options.maximumPrimaryLevel ?? Number.POSITIVE_INFINITY;
    this.coverage = options.coverage ?? primary.coverage ?? null;
    this.terrainTier = options.terrainTier ?? "regional-with-global-fallback";
    this.regionalSource = options.regionalSource ?? primary.terrainSource ?? null;
    this.globalSource = options.globalSource ?? fallback.terrainSource ?? null;
    this.isRealTerrain = Boolean(primary.isRealTerrain || fallback.isRealTerrain);
    this.sampleFallbackLevels = Array.from(new Set([
      ...(primary.sampleFallbackLevels ?? []),
      ...(Number.isFinite(this.maximumPrimaryLevel) ? [this.maximumPrimaryLevel] : []),
      ...(fallback.sampleFallbackLevels ?? []),
    ])).sort((a, b) => b - a);
  }

  get errorEvent() { return this.primary.errorEvent; }
  get credit() { return this.primary.credit; }
  get tilingScheme() { return this.primary.tilingScheme; }
  get hasWaterMask() { return false; }
  get hasVertexNormals() { return false; }
  get hasMetadata() { return false; }
  get requestVertexNormals() { return false; }
  get requestWaterMask() { return false; }
  get requestMetadata() { return false; }

  // The fallback covers the entire globe, so exposing the regional provider's
  // availability would make Cesium cull valid fallback tiles before requesting them.
  get availability() { return undefined; }

  getLevelMaximumGeometricError(level) {
    return this.primary.getLevelMaximumGeometricError(level);
  }

  getTileDataAvailable() {
    return true;
  }

  loadTileDataAvailability() {
    return undefined;
  }

  hasRealElevationAt(latitude, longitude) {
    const regional = this.coverage
      && latitude >= this.coverage.south
      && latitude <= this.coverage.north
      && longitude >= this.coverage.west
      && longitude <= this.coverage.east;
    if (regional && this.primary.isRealTerrain !== false) return true;
    return this.fallback.isRealTerrain === true;
  }

  provenanceAt(latitude, longitude) {
    const regional = this.coverage
      && latitude >= this.coverage.south
      && latitude <= this.coverage.north
      && longitude >= this.coverage.west
      && longitude <= this.coverage.east;
    if (regional && this.primary.isRealTerrain !== false) return this.regionalSource;
    if (this.fallback.isRealTerrain === true) return this.globalSource;
    return {
      id: "ellipsoid-unavailable",
      availability: "UNAVAILABLE",
      realElevation: false,
      verticalDatum: null,
    };
  }

  requestTileGeometry(x, y, level, request) {
    if (
      level < this.minimumPrimaryLevel
      || level > this.maximumPrimaryLevel
      || this.primary.getTileDataAvailable(x, y, level) === false
    ) {
      return this.fallback.requestTileGeometry(x, y, level, request);
    }

    const result = this.primary.requestTileGeometry(x, y, level, request);
    if (!result) return result;
    return result.catch(() => this.fallback.requestTileGeometry(x, y, level, request));
  }
}
