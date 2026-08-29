import { GEODESY_CONFIG, HEIGHT_DATUM } from "../config/geodesy.js";

const MODEL_ASSETS = Object.freeze({
  EGM96: Object.freeze({
    metadata: "assets/geoid/egm96-global-5min.json",
    binary: "assets/geoid/egm96-global-5min.bin",
  }),
  EGM2008: Object.freeze({
    metadata: "assets/geoid/egm2008-global-5min.json",
    binary: "assets/geoid/egm2008-global-5min.bin",
  }),
});

const models = new Map();
const listeners = new Set();
let loadPromise = null;
let loadError = null;
const HOST_IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function notify() {
  const snapshot = verticalDatumStatus();
  listeners.forEach(listener => listener(snapshot));
}

function datumModelName(datum) {
  if (datum === HEIGHT_DATUM.EGM96_MSL) return "EGM96";
  if (datum === HEIGHT_DATUM.EGM2008_MSL) return "EGM2008";
  return null;
}

function assetUrl(url) {
  return new URL(url, window.location.href).toString();
}

function decodeUint16LittleEndian(buffer, expectedSamples) {
  if (HOST_IS_LITTLE_ENDIAN) return new Uint16Array(buffer);
  const view = new DataView(buffer);
  const samples = new Uint16Array(expectedSamples);
  for (let index = 0; index < samples.length; index++) samples[index] = view.getUint16(index * 2, true);
  return samples;
}

async function loadModel(asset) {
  const metadataUrl = assetUrl(asset.metadata);
  const binaryUrl = assetUrl(asset.binary);
  const metadataRequest = fetch(metadataUrl, { cache: "force-cache" });
  const binaryRequest = fetch(binaryUrl, { cache: "force-cache" });

  const metadataResponse = await metadataRequest;
  if (!metadataResponse.ok) throw new Error(`Unable to load geoid metadata: ${metadataUrl}`);
  const metadata = await metadataResponse.json();
  const resolvedMetadataBinaryUrl = new URL(metadata.binary, metadataUrl).toString();
  if (resolvedMetadataBinaryUrl !== binaryUrl) {
    throw new Error(`Unexpected ${metadata.model} binary path: ${metadata.binary}`);
  }

  const binaryResponse = await binaryRequest;
  if (!binaryResponse.ok) throw new Error(`Unable to load geoid grid: ${binaryUrl}`);
  const buffer = await binaryResponse.arrayBuffer();
  const expectedBytes = metadata.rows * metadata.columns * 2;
  if (buffer.byteLength !== expectedBytes) {
    throw new Error(`Invalid ${metadata.model} grid size: expected ${expectedBytes}, received ${buffer.byteLength}`);
  }
  const samples = decodeUint16LittleEndian(buffer, metadata.rows * metadata.columns);
  return { metadata, samples };
}

export function loadVerticalDatumModels() {
  if (loadPromise) return loadPromise;
  loadPromise = Promise.all(Object.entries(MODEL_ASSETS).map(async ([name, asset]) => {
    models.set(name, await loadModel(asset));
  })).then(() => {
    loadError = null;
    notify();
    return verticalDatumStatus();
  }).catch(error => {
    loadError = error;
    loadPromise = null;
    notify();
    throw error;
  });
  return loadPromise;
}

export function subscribeVerticalDatum(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function verticalDatumStatus() {
  return {
    ready: models.has("EGM96") && models.has("EGM2008"),
    loadedModels: [...models.keys()],
    coverage: GEODESY_CONFIG.geoidCoverage,
    error: loadError?.message || null,
  };
}

function normalizeLongitude(longitude) {
  return ((longitude % 360) + 360) % 360;
}

export function geoidSeparationMeters(modelName, latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const model = models.get(modelName);
  if (!model) return null;
  const { metadata, samples } = model;
  const longitude360 = normalizeLongitude(longitude);
  const row = (latitude - metadata.originLatitude) / metadata.latitudeStep;
  const column = (longitude360 - metadata.originLongitude) / metadata.longitudeStep;
  if (row < 0 || row > metadata.rows - 1) return null;

  const row0 = Math.min(metadata.rows - 1, Math.floor(row));
  const row1 = Math.min(metadata.rows - 1, row0 + 1);
  const column0 = ((Math.floor(column) % metadata.columns) + metadata.columns) % metadata.columns;
  const column1 = (column0 + 1) % metadata.columns;
  const rowWeight = row - row0;
  const columnWeight = column - column0;
  const sample = (sampleRow, sampleColumn) =>
    metadata.offsetMeters + metadata.scaleMeters * samples[sampleRow * metadata.columns + sampleColumn];
  const northWest = sample(row0, column0);
  const northEast = sample(row0, column1);
  const southWest = sample(row1, column0);
  const southEast = sample(row1, column1);
  const north = northWest + (northEast - northWest) * columnWeight;
  const south = southWest + (southEast - southWest) * columnWeight;
  return north + (south - north) * rowWeight;
}

export function convertHeightMeters(heightMeters, fromDatum, toDatum, latitude, longitude) {
  if (!Number.isFinite(heightMeters)) return null;
  if (fromDatum === toDatum) return heightMeters;

  const fromModel = datumModelName(fromDatum);
  const toModel = datumModelName(toDatum);
  const fromSeparation = fromModel ? geoidSeparationMeters(fromModel, latitude, longitude) : 0;
  const toSeparation = toModel ? geoidSeparationMeters(toModel, latitude, longitude) : 0;
  if (fromSeparation == null || toSeparation == null) return null;

  const ellipsoidHeight = heightMeters + fromSeparation;
  return ellipsoidHeight - toSeparation;
}

export function operatorMslToEllipsoidMeters(heightMsl, latitude, longitude) {
  return convertHeightMeters(
    heightMsl,
    GEODESY_CONFIG.operatorHeightDatum,
    HEIGHT_DATUM.WGS84_ELLIPSOID,
    latitude,
    longitude,
  );
}

export function ellipsoidToOperatorMslMeters(heightEllipsoid, latitude, longitude) {
  return convertHeightMeters(
    heightEllipsoid,
    HEIGHT_DATUM.WGS84_ELLIPSOID,
    GEODESY_CONFIG.operatorHeightDatum,
    latitude,
    longitude,
  );
}

export function terrainSourceToEllipsoidMeters(heightTerrain, latitude, longitude) {
  return convertHeightMeters(
    heightTerrain,
    GEODESY_CONFIG.terrainSourceHeightDatum,
    HEIGHT_DATUM.WGS84_ELLIPSOID,
    latitude,
    longitude,
  );
}

export function terrainSourceToOperatorMslMeters(heightTerrain, latitude, longitude) {
  return convertHeightMeters(
    heightTerrain,
    GEODESY_CONFIG.terrainSourceHeightDatum,
    GEODESY_CONFIG.operatorHeightDatum,
    latitude,
    longitude,
  );
}
