import * as Cesium from "cesium";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { ellipsoidToOperatorMslMeters } from "./verticalDatum.js";
import { FRONTEND_MEMORY_LIMITS } from "../config/memoryLimits.js";
import { MAP_CONFIG } from "../config/index.js";
import { groundRenderHeightMeters, latLngToCartesian } from "./cesiumInteraction.js";

const DEFAULT_SAMPLE_LEVEL = Math.max(
  0,
  Math.min(16, Number(import.meta.env.VITE_TERRAIN_SAMPLE_LEVEL) || 10),
);
const CACHE_PRECISION = MAP_CONFIG.terrainSampleCachePrecision;
export const MAX_TERRAIN_SAMPLE_CACHE = FRONTEND_MEMORY_LIMITS.terrainSampleEntries;
export const MAX_TERRAIN_SAMPLE_IN_FLIGHT = FRONTEND_MEMORY_LIMITS.terrainSampleInFlight;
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
  const maxCacheEntries = options.maxCacheEntries ?? MAX_TERRAIN_SAMPLE_CACHE;
  const maxInFlight = options.maxInFlight ?? MAX_TERRAIN_SAMPLE_IN_FLIGHT;
  const cache = new Map();
  const inFlight = new Map();
  let generation = 0;
  // The most recently resolved terrain tile — { level, x, y, rectangle,
  // terrainData } | null. A cursor hovering/drawing rarely leaves the tile
  // it was just in (the point-precision cache below only ever hits the
  // EXACT same rounded position, which a moving cursor almost never
  // repeats), so every hover tick was re-running the full sampleTerrain
  // round trip — a fresh QuantizedMeshTerrainData construction plus a
  // from-scratch triangle interpolation — even though the tile itself, and
  // thus the answer, hadn't changed. fastPathHeight below answers directly
  // from this retained tile whenever the new position still falls inside
  // it, skipping that round trip entirely. Populated by retainTile, which
  // DatumTerrainProvider.requestTileGeometry (see that file) already
  // serves from its own per-tile calibration cache, so retaining it here
  // costs no extra network/recompute beyond one cheap object handoff.
  let retainedTile = null;

  // Best-effort and deliberately NOT awaited by callers — its only job is
  // populating retainedTile for the NEXT hover tick's fast path, so it must
  // never add latency to the sample that's actually being awaited right now.
  const retainTile = async (latitude, longitude, level) => {
    const retainGeneration = generation;
    try {
      const position = Cesium.Cartographic.fromDegrees(longitude, latitude);
      const xy = provider.tilingScheme.positionToTileXY(position, level);
      if (!xy) return;
      const terrainData = await provider.requestTileGeometry(xy.x, xy.y, level);
      if (!terrainData) return;
      if (retainGeneration === generation) {
        retainedTile = { level, x: xy.x, y: xy.y, rectangle: provider.tilingScheme.tileXYToRectangle(xy.x, xy.y, level), terrainData };
      }
    } catch {
      // Fast path stays disabled for this tile — the caller already has its
      // height from the real (slow) sample, so this has no user-facing effect.
    }
  };

  // Returns a height (meters) if `latitude,longitude` falls inside
  // retainedTile, or null if there's no retained tile or it's a different
  // one — the caller falls back to the full sample in that case.
  const fastPathHeight = (latitude, longitude) => {
    if (!retainedTile) return null;
    const position = Cesium.Cartographic.fromDegrees(longitude, latitude);
    const xy = provider.tilingScheme.positionToTileXY(position, retainedTile.level);
    if (!xy || xy.x !== retainedTile.x || xy.y !== retainedTile.y) return null;
    const height = retainedTile.terrainData.interpolateHeight(retainedTile.rectangle, position.longitude, position.latitude);
    return Number.isFinite(height) ? height : null;
  };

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
          retainTile(latitude, longitude, level);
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
    if (cache.has(key)) {
      const cached = cache.get(key);
      cache.delete(key);
      cache.set(key, cached);
      return Promise.resolve(resultFromBase(cached));
    }
    if (inFlight.has(key)) return inFlight.get(key);
    if (inFlight.size >= maxInFlight) {
      return Promise.resolve({
        status: TERRAIN_SAMPLE_STATUS.ERROR,
        coordinate: [latitude, longitude],
        provenance,
        reason: "TERRAIN_SAMPLE_BACKPRESSURE",
      });
    }

    const cacheBase = base => {
      cache.delete(key);
      cache.set(key, base);
      while (cache.size > maxCacheEntries) {
        cache.delete(cache.keys().next().value);
      }
    };

    // The overwhelmingly common case while hovering/drawing: the cursor is
    // still inside the same tile it was in a moment ago. No fetch, no
    // datum-calibration lookup, not even a sampleTerrain round trip —
    // just interpolate against the tile data already retained below.
    const fastHeight = fastPathHeight(latitude, longitude);
    if (fastHeight != null) {
      const base = {
        coordinate: [latitude, longitude],
        sampleLevel: retainedTile.level,
        ellipsoidHeightMeters: fastHeight,
        ellipsoidDatum: HEIGHT_DATUM.WGS84_ELLIPSOID,
        provenance,
        sampledAt: Date.now(),
      };
      cacheBase(base);
      return Promise.resolve(resultFromBase(base));
    }

    const requestGeneration = generation;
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
        if (requestGeneration === generation) cacheBase(base);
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
    clear: () => {
      generation += 1;
      cache.clear();
      inFlight.clear();
      retainedTile = null;
    },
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

export function clearTerrainSampler(viewer) {
  const provider = viewer?.terrainProvider;
  const sampler = provider ? samplers.get(provider) : null;
  sampler?.clear();
  if (provider) samplers.delete(provider);
}

// Persisted route/zone/measurement polylines stay on clampToGround: true
// PERMANENTLY (GroundPolylinePrimitive tessellates against the actual loaded
// terrain mesh along the WHOLE segment, not just its two endpoints) — that is
// what makes a border/route leg correctly follow a ridge between two
// vertices instead of cutting a straight chord through a mountain. Do not
// "fix" line/point mismatch by disabling clampToGround on the line; fix it
// by making the POINT converge to the line instead (see
// lockPointToSampledHeight below).
//
// A vertex/handle point marker is a single PointGraphics primitive, not a
// terrain-following mesh — it has no equivalent "drape along a segment"
// concern, and Cesium's own HeightReference.CLAMP_TO_GROUND on a point
// converts it into a continuously-reclamped billboard that visibly lags and
// loses its pick target during camera motion (see cesiumInteraction.js
// #groundPointPosition's comment). So a saved vertex is instead locked ONCE
// to an explicit, stable height sampled from the real terrain — every
// interactive point (draft vertex, saved vertex, edit handle) on the SAME
// drawing must call this with the SAME coordinate so they all land on
// identical height, matching where the clamped line renders at that vertex.
export function lockPointToSampledHeight(viewer, entity, coordinate, cancelledRef) {
  if (!entity) return;
  sampleTerrainHeight(viewer, coordinate).then(result => {
    if (cancelledRef.current || result.status !== TERRAIN_SAMPLE_STATUS.AVAILABLE) return;
    entity.position = latLngToCartesian(coordinate, result.ellipsoidHeightMeters);
    if (entity.point) entity.point.heightReference = Cesium.HeightReference.NONE;
    if (entity.label) entity.label.heightReference = Cesium.HeightReference.NONE;
    if (entity.billboard) entity.billboard.heightReference = Cesium.HeightReference.NONE;
  });
}

// sampleTerrainHeight above always samples at ONE FIXED mesh level (see
// DEFAULT_SAMPLE_LEVEL) — deterministic and reliable even before any terrain
// tile is loaded/rendered, which is exactly why lockPointToSampledHeight uses
// it for a point's very first lock. But a fixed level does NOT track the
// terrain LOD Cesium is CURRENTLY rendering — clampToGround (see the comment
// above lockPointToSampledHeight) keeps refining as the operator zooms in and
// finer tiles load, so on real (non-flat) terrain a fixed-level lock can
// still end up measurably below the line's own current-LOD height at the
// last couple of zoom-in steps, most visible where a vertex sits mid-slope
// (reported: "small shifting for points and edges" at extreme zoom).
// groundRenderHeightMeters (globe.getHeight) reads height from whatever tile
// is ACTUALLY loaded/rendered right now — the exact same query clampToGround
// itself is built on — so re-applying it once the camera SETTLES (moveEnd,
// not every frame) converges the point onto whatever the line is showing at
// that moment, without reintroducing the original per-frame reclamp/lag
// problem (that was specifically about reclamping DURING active camera
// motion, every rendered frame; this only ever fires once motion has
// already stopped).
function relockPointToRenderedHeight(viewer, entity, coordinate) {
  if (!entity) return;
  const height = groundRenderHeightMeters(viewer, coordinate);
  if (height == null) return; // this tile isn't loaded yet — keep the last known-good height
  entity.position = latLngToCartesian(coordinate, height);
  if (entity.point) entity.point.heightReference = Cesium.HeightReference.NONE;
  if (entity.label) entity.label.heightReference = Cesium.HeightReference.NONE;
  if (entity.billboard) entity.billboard.heightReference = Cesium.HeightReference.NONE;
}

// moveEnd only fires once camera motion FULLY stops. During one continuous
// zoom gesture (the operator scrolling/pinching all the way in without a
// pause, rather than one discrete step at a time) that can be seconds away —
// every finer terrain tile that streams in along the way goes unused by the
// locked points until then, while the clamped line next to them keeps
// re-rendering against each new tile immediately (reported: consistent right
// after a fix, but drifting again "if I zoom in to the end"). This catches
// points up DURING the motion too, at a cadence cheap enough to never
// reintroduce the original per-frame reclamp/lag problem this whole locking
// scheme exists to avoid (see relockPointToRenderedHeight's own comment) —
// RELOCK_INTERVAL_MS, not every rendered frame. The existing moveEnd handler
// still fires its own final relock right as motion stops, so the point never
// waits up to a full interval past settling either.
export const RELOCK_INTERVAL_MS = 250;

// Batches every persisted vertex/handle point a drawing layer's current
// render pass creates, so ONE shared camera.moveEnd listener (plus the
// interval above, while the camera is actively moving) re-syncs all of them
// together (one listener per render pass, not one per point) — see
// relockPointToRenderedHeight above for why this needs to keep running after
// the initial lockPointToSampledHeight call. Usage: call track() for each
// point right after its own lockPointToSampledHeight call, then dispose()
// from the effect's own cleanup when the render pass is torn down/rebuilt.
export function createHeightLockGroup(viewer) {
  const points = [];
  const relockAll = () => {
    points.forEach(({ entity, coordinate }) => relockPointToRenderedHeight(viewer, entity, coordinate));
  };
  let intervalId = null;
  const startInterval = () => {
    if (intervalId != null) return;
    intervalId = setInterval(relockAll, RELOCK_INTERVAL_MS);
  };
  const stopInterval = () => {
    if (intervalId == null) return;
    clearInterval(intervalId);
    intervalId = null;
  };
  // moveEnd is a CAMERA signal, not a TERRAIN signal — at close zoom the
  // finer tile a tracked point actually needs can still be mid-download well
  // after the camera itself has already stopped (moveEnd's relock then hits
  // relockPointToRenderedHeight's "tile isn't loaded yet, keep the last
  // known-good height" early-out), and nothing else was ever going to retry
  // it: the interval above only runs DURING camera motion, so it had already
  // stopped too (reported: point still off "if I changed zoom level mid
  // drawing", i.e. exactly this camera-settled-before-terrain gap). Reacting
  // to tileLoadProgressEvent draining back to 0 catches that case with one
  // more relock attempt timed to when the terrain — not the camera — actually
  // finished changing.
  const onTileLoadProgress = (queuedTileCount) => {
    if (queuedTileCount === 0) relockAll();
  };
  viewer.camera.moveStart.addEventListener(startInterval);
  viewer.camera.moveEnd.addEventListener(relockAll);
  viewer.camera.moveEnd.addEventListener(stopInterval);
  viewer.scene.globe.tileLoadProgressEvent.addEventListener(onTileLoadProgress);
  return {
    track(entity, coordinate) {
      points.push({ entity, coordinate });
    },
    dispose() {
      viewer.camera.moveStart.removeEventListener(startInterval);
      viewer.camera.moveEnd.removeEventListener(relockAll);
      viewer.camera.moveEnd.removeEventListener(stopInterval);
      viewer.scene.globe.tileLoadProgressEvent.removeEventListener(onTileLoadProgress);
      stopInterval();
    },
  };
}
