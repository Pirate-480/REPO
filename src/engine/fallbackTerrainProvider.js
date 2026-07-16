export class FallbackTerrainProvider {
  constructor(primary, fallback, options = {}) {
    this.primary = primary;
    this.fallback = fallback;
    this.minimumPrimaryLevel = options.minimumPrimaryLevel ?? 0;
    this.coverage = options.coverage ?? primary.coverage ?? null;
    this.terrainTier = options.terrainTier ?? "regional-with-global-fallback";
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
    if (!this.coverage) return false;
    return latitude >= this.coverage.south
      && latitude <= this.coverage.north
      && longitude >= this.coverage.west
      && longitude <= this.coverage.east;
  }

  requestTileGeometry(x, y, level, request) {
    if (level < this.minimumPrimaryLevel || this.primary.getTileDataAvailable(x, y, level) === false) {
      return this.fallback.requestTileGeometry(x, y, level, request);
    }

    const result = this.primary.requestTileGeometry(x, y, level, request);
    if (!result) return result;
    return result.catch(() => this.fallback.requestTileGeometry(x, y, level, request));
  }
}
