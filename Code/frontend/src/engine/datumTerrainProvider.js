import * as Cesium from "cesium";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { convertHeightMeters } from "./verticalDatum.js";

const MAX_QUANTIZED_HEIGHT = 32767;

// Computes the (expensive) datum-converted geometry for a tile and returns
// it as plain data — NOT a live Cesium.QuantizedMeshTerrainData. See the
// comment on buildTerrainData() below for why: that object is single-use,
// and this result is cached/reused across many requestTileGeometry() calls.
function calibrateQuantizedMesh(source, tilingScheme, x, y, level, sourceDatum) {
  if (!source?._quantizedVertices || !source?._heightValues) return null;

  const rectangle = tilingScheme.tileXYToRectangle(x, y, level);
  const vertexCount = source._heightValues.length;
  const heights = new Float64Array(vertexCount);
  const positions = Array.from({ length: vertexCount });
  let minimumHeight = Number.POSITIVE_INFINITY;
  let maximumHeight = Number.NEGATIVE_INFINITY;

  for (let index = 0; index < vertexCount; index++) {
    const u = source._uValues[index] / MAX_QUANTIZED_HEIGHT;
    const v = source._vValues[index] / MAX_QUANTIZED_HEIGHT;
    const longitude = Cesium.Math.lerp(rectangle.west, rectangle.east, u);
    const latitude = Cesium.Math.lerp(rectangle.south, rectangle.north, v);
    const sourceHeight = Cesium.Math.lerp(
      source._minimumHeight,
      source._maximumHeight,
      source._heightValues[index] / MAX_QUANTIZED_HEIGHT,
    );
    const ellipsoidHeight = convertHeightMeters(
      sourceHeight,
      sourceDatum,
      HEIGHT_DATUM.WGS84_ELLIPSOID,
      Cesium.Math.toDegrees(latitude),
      Cesium.Math.toDegrees(longitude),
    );
    if (ellipsoidHeight == null) {
      throw new Error(`Vertical datum model unavailable for ${sourceDatum}`);
    }
    heights[index] = ellipsoidHeight;
    minimumHeight = Math.min(minimumHeight, ellipsoidHeight);
    maximumHeight = Math.max(maximumHeight, ellipsoidHeight);
    positions[index] = tilingScheme.ellipsoid.cartographicToCartesian(
      new Cesium.Cartographic(longitude, latitude, ellipsoidHeight),
    );
  }

  const quantizedVertices = new Uint16Array(vertexCount * 3);
  quantizedVertices.set(source._uValues, 0);
  quantizedVertices.set(source._vValues, vertexCount);
  const heightRange = maximumHeight - minimumHeight;
  for (let index = 0; index < vertexCount; index++) {
    quantizedVertices[vertexCount * 2 + index] = heightRange > 0
      ? Math.round(((heights[index] - minimumHeight) / heightRange) * MAX_QUANTIZED_HEIGHT)
      : 0;
  }

  return {
    quantizedVertices,
    indices: source._indices,
    minimumHeight,
    maximumHeight,
    // Plain value objects (not typed-array buffers Cesium transfers/nulls on
    // consume) — safe, and cheap, to share by reference across every
    // QuantizedMeshTerrainData built from this same calibration result.
    boundingSphere: Cesium.BoundingSphere.fromPoints(positions),
    orientedBoundingBox: Cesium.OrientedBoundingBox.fromRectangle(
      rectangle,
      minimumHeight,
      maximumHeight,
      tilingScheme.ellipsoid,
    ),
    horizonOcclusionPoint: source._horizonOcclusionPoint,
    westIndices: source._westIndices,
    southIndices: source._southIndices,
    eastIndices: source._eastIndices,
    northIndices: source._northIndices,
    westSkirtHeight: source._westSkirtHeight,
    southSkirtHeight: source._southSkirtHeight,
    eastSkirtHeight: source._eastSkirtHeight,
    northSkirtHeight: source._northSkirtHeight,
    childTileMask: source._childTileMask,
    createdByUpsampling: source._createdByUpsampling,
    encodedNormals: source._encodedNormals,
    waterMask: source._waterMask,
    credits: source._credits,
  };
}

// Cesium's QuantizedMeshTerrainData is single-use: once its createMesh() has
// run (which the globe's own rendering pipeline does for every terrain tile
// it draws), Cesium NULLS OUT _quantizedVertices/_indices/_westIndices/
// _southIndices/_eastIndices/_northIndices/_encodedNormals on that instance
// (see QuantizedMeshTerrainData.prototype.createMesh in Cesium's own
// source) — it assumes a fresh, never-consumed object per
// requestTileGeometry() call. An earlier version of this cache handed out
// the SAME instance again on a later cache hit (e.g. a tile that cycled out
// of Cesium's own tile cache and back into view — precisely the case this
// cache targets); Cesium would then find already-nulled geometry on it and
// report the tile as having no data, even though it had loaded fine
// moments earlier. Fix: cache only the calibration RESULT (plain data,
// cheap to clone) and build a brand new QuantizedMeshTerrainData — with
// independent typed-array copies of every field createMesh consumes — on
// every call, cache hit or miss.
function buildTerrainData(calibration) {
  return new Cesium.QuantizedMeshTerrainData({
    quantizedVertices: calibration.quantizedVertices.slice(),
    indices: calibration.indices.slice(),
    minimumHeight: calibration.minimumHeight,
    maximumHeight: calibration.maximumHeight,
    boundingSphere: calibration.boundingSphere,
    orientedBoundingBox: calibration.orientedBoundingBox,
    horizonOcclusionPoint: calibration.horizonOcclusionPoint,
    westIndices: calibration.westIndices.slice(),
    southIndices: calibration.southIndices.slice(),
    eastIndices: calibration.eastIndices.slice(),
    northIndices: calibration.northIndices.slice(),
    westSkirtHeight: calibration.westSkirtHeight,
    southSkirtHeight: calibration.southSkirtHeight,
    eastSkirtHeight: calibration.eastSkirtHeight,
    northSkirtHeight: calibration.northSkirtHeight,
    childTileMask: calibration.childTileMask,
    createdByUpsampling: calibration.createdByUpsampling,
    encodedNormals: calibration.encodedNormals?.slice(),
    // Never passed to createMesh's worker task (Cesium reads it directly off
    // the TerrainData for water rendering) — not nulled on consume, safe to
    // share by reference like boundingSphere/orientedBoundingBox above.
    waterMask: calibration.waterMask,
    credits: calibration.credits,
  });
}

// calibrateQuantizedMesh is a pure function of (raw tile bytes, x, y, level,
// sourceDatum) — the same tile always calibrates to the same result. Without
// caching, a tile that cycles out of Cesium's own tile cache (tileCacheSize)
// and back into view re-runs the full per-vertex datum-conversion loop even
// when the underlying byte fetch is served instantly from the browser's disk
// cache — measured at 400ms+ per tile in DevTools, entirely CPU time, zero
// bytes transferred. Bounded FIFO eviction (same idiom as swarmColors.js
// etc.) so a long session doesn't grow this unboundedly; in-flight
// deduplication (same idiom as terrainSampling.js) so two concurrent
// requests for the same tile don't calibrate it twice.
//
// Sized for a ~16GB RAM target device. This is plain JS heap, not GPU
// memory (no vertex/texture buffers, just the typed arrays backing a
// QuantizedMeshTerrainData — roughly 20-50KB per entry), so it's far
// cheaper per tile than Cesium's own GPU-resident cache
// (useCesiumViewer.js's tileCacheSize) and is deliberately sized larger
// than it: this is the "second-level" cache behind that one, holding
// calibration results for tiles Cesium itself has since evicted — useful
// when the operator pans across a wide area and circles back later in the
// same session. Unlike tileCacheSize (VRAM-bound, a real ceiling), this is
// plain CPU heap with a lot of slack on a 16GB machine — pushed further on
// operator request: 60000 entries is still ~2.4GB at the documented
// 20-50KB/entry ceiling, leaving well over half the machine's RAM for the
// rest of the tab/backend/OS.
export const MAX_CALIBRATED_TILE_CACHE = 60000;

export class DatumTerrainProvider {
  constructor(source, options = {}) {
    this.source = source;
    this.coverage = options.coverage ?? null;
    this.sourceDatum = options.sourceDatum ?? HEIGHT_DATUM.WGS84_ELLIPSOID;
    this.terrainSource = options.terrainSource ?? null;
    this.isRealTerrain = options.isRealTerrain ?? true;
    this._calibratedCache = new Map();
    this._calibratingRequests = new Map();
  }

  get errorEvent() { return this.source.errorEvent; }
  get credit() { return this.source.credit; }
  get tilingScheme() { return this.source.tilingScheme; }
  get hasWaterMask() { return this.source.hasWaterMask; }
  get hasVertexNormals() { return this.source.hasVertexNormals; }
  get hasMetadata() { return this.source.hasMetadata; }
  get requestVertexNormals() { return this.source.requestVertexNormals; }
  get requestWaterMask() { return this.source.requestWaterMask; }
  get requestMetadata() { return this.source.requestMetadata; }
  get availability() { return this.source.availability; }

  getLevelMaximumGeometricError(level) {
    return this.source.getLevelMaximumGeometricError(level);
  }

  getTileDataAvailable(x, y, level) {
    return this.source.getTileDataAvailable(x, y, level);
  }

  loadTileDataAvailability(x, y, level) {
    return this.source.loadTileDataAvailability(x, y, level);
  }

  hasRealElevationAt(latitude, longitude) {
    if (!this.coverage) return true;
    return latitude >= this.coverage.south
      && latitude <= this.coverage.north
      && longitude >= this.coverage.west
      && longitude <= this.coverage.east;
  }

  requestTileGeometry(x, y, level, request) {
    const cacheKey = `${level}/${x}/${y}`;
    const cached = this._calibratedCache.get(cacheKey);
    if (cached) return Promise.resolve(buildTerrainData(cached));

    const inFlight = this._calibratingRequests.get(cacheKey);
    if (inFlight) return inFlight.then(resolveTileGeometry);

    const result = this.source.requestTileGeometry(x, y, level, request);
    if (!result) return result;

    const calibrating = result.then(data => ({
      data,
      calibration: calibrateQuantizedMesh(data, this.tilingScheme, x, y, level, this.sourceDatum),
    })).finally(() => this._calibratingRequests.delete(cacheKey));
    this._calibratingRequests.set(cacheKey, calibrating);

    return calibrating.then(entry => {
      if (entry.calibration) {
        this._calibratedCache.delete(cacheKey);
        this._calibratedCache.set(cacheKey, entry.calibration);
        if (this._calibratedCache.size > MAX_CALIBRATED_TILE_CACHE) {
          this._calibratedCache.delete(this._calibratedCache.keys().next().value);
        }
      }
      return resolveTileGeometry(entry);
    });
  }
}

// Not a quantized mesh (e.g. a fallback/ellipsoid source with no real
// geometry) — nothing to calibrate or safely cache; hand back this call's
// own fetch result untouched, exactly as before this cache existed.
function resolveTileGeometry({ data, calibration }) {
  return calibration ? buildTerrainData(calibration) : data;
}
