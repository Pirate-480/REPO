import * as Cesium from "cesium";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { convertHeightMeters } from "./verticalDatum.js";

const MAX_QUANTIZED_HEIGHT = 32767;

function calibrateQuantizedMesh(source, tilingScheme, x, y, level, sourceDatum) {
  if (!source?._quantizedVertices || !source?._heightValues) return source;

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

  return new Cesium.QuantizedMeshTerrainData({
    quantizedVertices,
    indices: source._indices,
    minimumHeight,
    maximumHeight,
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
  });
}

export class DatumTerrainProvider {
  constructor(source, options = {}) {
    this.source = source;
    this.coverage = options.coverage ?? null;
    this.sourceDatum = options.sourceDatum ?? HEIGHT_DATUM.WGS84_ELLIPSOID;
    this.terrainSource = options.terrainSource ?? null;
    this.isRealTerrain = options.isRealTerrain ?? true;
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
    const result = this.source.requestTileGeometry(x, y, level, request);
    return result?.then(data => calibrateQuantizedMesh(
      data,
      this.tilingScheme,
      x,
      y,
      level,
      this.sourceDatum,
    ));
  }
}
