import * as Cesium from "cesium";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { ellipsoidToOperatorMslMeters } from "./verticalDatum.js";

const DEFAULT_SAMPLE_LEVEL = Math.max(
  0,
  Math.min(16, Number(import.meta.env.VITE_TERRAIN_SAMPLE_LEVEL) || 10),
);
const CACHE_PRECISION = 5;
const samplers = new WeakMap();

export const TERRAIN_SAMPLE_STATUS = Object.freeze({
  PENDING: "PENDING",
  AVAILABLE: "AVAILABLE",
  DATUM_PENDING: "DATUM_PENDING",
  UNAVAILABLE: "UNAVAILABLE",
  ERROR: "ERROR",
});

function validCoordinate(coordinate) {
  return Array.isArray(coordinate)
    && Number.isFinite(Number(coordinate[0]))
    && Number.isFinite(Number(coordinate[1]));
}

function cacheKey([latitude, longitude]) {
  return `${Number(latitude).toFixed(CACHE_PRECISION)}:${Number(longitude).toFixed(CACHE_PRECISION)}`;
}

export function createTerrainSampler(provider, options = {}) {
  const sampleLevel = options.sampleLevel ?? DEFAULT_SAMPLE_LEVEL;
  const sample = options.sample ?? Cesium.sampleTerrain;
  const cache = new Map();
  const inFlight = new Map();

  const sampleAtAvailableLevel = async (latitude, longitude) => {
    const levels = Array.from(new Set([
      sampleLevel,
      ...(provider?.sampleFallbackLevels ?? []).filter(level => level < sampleLevel),
    ]));
    let lastError = null;
    for (const level of levels) {
      const position = Cesium.Cartographic.fromDegrees(longitude, latitude);
      try {
        const [cartographic] = await sample(provider, level, [position]);
        if (Number.isFinite(Number(cartographic?.height))) {
          return { cartographic, level };
        }
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? new Error("TERRAIN_TILE_NO_HEIGHT");
  };

  const resultFromBase = base => {
    const [latitude, longitude] = base.coordinate;
    const orthometricHeightMeters = ellipsoidToOperatorMslMeters(
      base.ellipsoidHeightMeters,
      latitude,
      longitude,
    );
    return {
      ...base,
      status: TERRAIN_SAMPLE_STATUS.AVAILABLE,
      datumStatus: Number.isFinite(orthometricHeightMeters)
        ? TERRAIN_SAMPLE_STATUS.AVAILABLE
        : TERRAIN_SAMPLE_STATUS.DATUM_PENDING,
      orthometricHeightMeters,
      orthometricDatum: HEIGHT_DATUM.EGM96_MSL,
    };
  };

  const sampleCoordinate = coordinate => {
    if (!validCoordinate(coordinate)) {
      return Promise.resolve({ status: TERRAIN_SAMPLE_STATUS.ERROR, reason: "INVALID_COORDINATE" });
    }
    const latitude = Number(coordinate[0]);
    const longitude = Number(coordinate[1]);
    const provenance = typeof provider?.provenanceAt === "function"
      ? provider.provenanceAt(latitude, longitude)
      : provider?.terrainSource ?? null;
    const hasRealElevation = typeof provider?.hasRealElevationAt === "function"
      ? provider.hasRealElevationAt(latitude, longitude)
      : provider?.isRealTerrain === true;
    if (!hasRealElevation || provenance?.realElevation === false) {
      return Promise.resolve({
        status: TERRAIN_SAMPLE_STATUS.UNAVAILABLE,
        coordinate: [latitude, longitude],
        provenance,
        reason: "REAL_TERRAIN_UNAVAILABLE",
      });
    }

    const key = cacheKey([latitude, longitude]);
    if (cache.has(key)) return Promise.resolve(resultFromBase(cache.get(key)));
    if (inFlight.has(key)) return inFlight.get(key);

    const request = sampleAtAvailableLevel(latitude, longitude)
      .then(({ cartographic, level }) => {
        const ellipsoidHeightMeters = Number(cartographic?.height);
        if (!Number.isFinite(ellipsoidHeightMeters)) {
          return {
            status: TERRAIN_SAMPLE_STATUS.UNAVAILABLE,
            coordinate: [latitude, longitude],
            provenance,
            reason: "TERRAIN_TILE_NO_HEIGHT",
          };
        }
        const base = {
          coordinate: [latitude, longitude],
          sampleLevel: level,
          ellipsoidHeightMeters,
          ellipsoidDatum: HEIGHT_DATUM.WGS84_ELLIPSOID,
          provenance,
          sampledAt: Date.now(),
        };
        cache.set(key, base);
        return resultFromBase(base);
      })
      .catch(error => ({
        status: TERRAIN_SAMPLE_STATUS.ERROR,
        coordinate: [latitude, longitude],
        provenance,
        reason: error?.message ?? "TERRAIN_SAMPLE_FAILED",
      }))
      .then(result => {
        inFlight.delete(key);
        return result;
      });
    inFlight.set(key, request);
    return request;
  };

  return {
    sample: sampleCoordinate,
    clear: () => cache.clear(),
    cacheSize: () => cache.size,
  };
}

export function sampleTerrainHeight(viewer, coordinate) {
  const provider = viewer?.terrainProvider;
  if (!provider) {
    return Promise.resolve({
      status: TERRAIN_SAMPLE_STATUS.UNAVAILABLE,
      coordinate,
      reason: "TERRAIN_PROVIDER_UNAVAILABLE",
    });
  }
  let sampler = samplers.get(provider);
  if (!sampler) {
    sampler = createTerrainSampler(provider);
    samplers.set(provider, sampler);
  }
  return sampler.sample(coordinate);
}
