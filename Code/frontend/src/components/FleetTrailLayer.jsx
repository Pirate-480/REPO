// components/FleetTrailLayer.jsx
// Per-SWARM "whole mission" trail — deliberately separate from AircraftLayer.jsx's
// per-aircraft trail (short/dense, expires by real time/distance, see that
// file + telemetryReconciler.js). This one traces each swarm's own live
// center of mass from mission start through to wherever it is now, and is
// meant to persist for the swarm's whole flight (start/taxi/takeoff through
// to the end) rather than fade — memory is bounded by THINNING older
// history (see engine/fleetTrailBuffer.js), never by dropping it outright.
//
// Kept as its own file/collection rather than folded into AircraftLayer.jsx
// on purpose: that file already carries the history of a real OOM (full
// collection teardown/rebuild on every fleet-id-set change, fixed earlier
// this session) — adding new, memory-sensitive, always-growing state to a
// SEPARATE file keeps that surface area minimal and this feature trivial to
// disable/rip out if it doesn't work out (see the default-off
// layerVisibility.fleetTrails flag in config/hudConfig.js).
//
// Same imperative Cesium pattern as AircraftLayer.jsx/SwarmCentroidLayer.jsx:
// React renders nothing, a persistent PolylineCollection is mutated directly
// on engine.subscribe ticks.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { aircraftDisplayHeight, safeViewerCleanup } from "../engine/cesiumInteraction.js";
import { getSwarmColor } from "../engine/swarmColors.js";
import {
  createFleetTrailBuffer, pushFleetTrailPoint, materializeFleetTrail, resetFleetTrailBuffer,
} from "../engine/fleetTrailBuffer.js";
import { FLEET_TRAIL_LAYER_CONFIG, SWARM_COLOR_CACHE_MAX } from "../config/index.js";

// Recomputing/pushing a new point every render tick (~30Hz, see
// AircraftLayer.jsx's own throttle comment) would push far denser than this
// trail ever needs to be — it's meant to span a whole mission (potentially
// hours), not the last few seconds. Once every ~2s (at ~30fps) still gives a
// smooth-looking path; FLEET_TRAIL_RECENT_CAPACITY (fleetTrailBuffer.js,
// 900 points) then covers ~30 minutes of full-density recent history before
// any thinning starts.
const FLEET_TRAIL_PUSH_EVERY_N_TICKS = FLEET_TRAIL_LAYER_CONFIG.pushEveryNTicks;

// A swarm's centroid jumping further than this between two pushes means
// "this is a new/unrelated mission for this swarm id", not continued flight
// — the same reasoning telemetryReconciler.js's TRAIL_RESET_JUMP_METERS
// already applies per-aircraft, scaled up here since a whole formation's
// centroid can legitimately move further in one push interval (2s @ formation
// speed) than a single aircraft moves in one WS tick (50ms).
const FLEET_TRAIL_RESET_JUMP_METERS = FLEET_TRAIL_LAYER_CONFIG.resetJumpMeters;

// LOD: a continuously interpolated visual style (width/opacity), NOT a
// discrete on/off switch or a second "representative icon" position to jump
// between — a swarm's rendered centroid IS already the same point a
// zoomed-out screen-space cluster icon would sit at (AircraftLayer.jsx's own
// cluster badge position is an average of member positions too), so there is
// no second real-world point to interpolate toward. What actually changes
// with zoom is how prominent the fleet trail should look: subtle up close
// (individual aircraft trails already carry the detail there), progressively
// more prominent zoomed out (individual aircraft become indistinguishable —
// the fleet trail becomes the primary visual summary of where the group has
// been). A continuous lerp over a camera-height band is inherently
// flicker-free (no boundary to cross), unlike the Schmitt-trigger idiom
// other layers use for binary show/hide (see AirportLayer.jsx) — appropriate
// here specifically because this is a continuous style blend, not a toggle.
const FLEET_TRAIL_LOD_NEAR_M = FLEET_TRAIL_LAYER_CONFIG.lodNearMeters;
const FLEET_TRAIL_LOD_FAR_M = FLEET_TRAIL_LAYER_CONFIG.lodFarMeters;
const FLEET_TRAIL_NEAR_WIDTH = 2.0;
const FLEET_TRAIL_FAR_WIDTH = 4.5;
const FLEET_TRAIL_NEAR_ALPHA = 0.35;
const FLEET_TRAIL_FAR_ALPHA = 0.8;

function haversineMeters(a, b) {
  const lat1 = a[0] * Math.PI / 180;
  const lat2 = b[0] * Math.PI / 180;
  const dLat = lat2 - lat1;
  const dLon = (b[1] - a[1]) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6_371_008.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

// swarmId -> Cesium.Color cache, same idiom as AircraftLayer.jsx's own
// swarmColorObj (kept as a separate instance here — this file has no reason
// to share state with that one, and re-parsing per swarm, not per aircraft,
// is already cheap regardless).
// Shared verbatim with AircraftLayer.jsx's identical cache-size constant —
// see config/index.js's SWARM_COLOR_CACHE_MAX comment.
const SWARM_COLOR_OBJ_CACHE_MAX = SWARM_COLOR_CACHE_MAX;
const swarmColorObjCache = new Map();
function swarmColorObj(swarmId) {
  let color = swarmColorObjCache.get(swarmId);
  if (!color) {
    color = Cesium.Color.fromCssColorString(getSwarmColor(swarmId));
    if (swarmColorObjCache.size >= SWARM_COLOR_OBJ_CACHE_MAX) {
      swarmColorObjCache.delete(swarmColorObjCache.keys().next().value);
    }
    swarmColorObjCache.set(swarmId, color);
  }
  return color;
}

function trailToPositions(points, viewer, scratchPool) {
  while (scratchPool.length < points.length) scratchPool.push(new Cesium.Cartesian3());
  const result = Array.from({ length: points.length });
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    const height = aircraftDisplayHeight({ currentCoords: point, altitudeMslFt: point[2] }, viewer) ?? 0;
    result[i] = Cesium.Cartesian3.fromDegrees(point[1], point[0], height, undefined, scratchPool[i]);
  }
  return result;
}

export default function FleetTrailLayer({ viewer, engine, visible = false }) {
  const buffersBySwarmRef = useRef(new Map()); // swarmId -> { buffer, lastPoint }
  const polylineBySwarmRef = useRef(new Map()); // swarmId -> Cesium.Polyline
  const scratchPoolBySwarmRef = useRef(new Map()); // swarmId -> Cartesian3[]
  const polylinesCollectionRef = useRef(null);

  // Collection lifecycle — created ONLY once per viewer, exactly the same
  // discipline AircraftLayer.jsx's own setup effect follows (see that file's
  // header comment on why a per-fleet-change rebuild is a real OOM risk).
  useEffect(() => {
    if (!viewer) return;
    const polylines = new Cesium.PolylineCollection();
    viewer.scene.primitives.add(polylines);
    polylinesCollectionRef.current = polylines;
    buffersBySwarmRef.current = new Map();
    polylineBySwarmRef.current = new Map();
    scratchPoolBySwarmRef.current = new Map();

    return () => {
      safeViewerCleanup(viewer, () => viewer.scene.primitives.remove(polylines));
      polylinesCollectionRef.current = null;
    };
  }, [viewer]);

  useEffect(() => {
    if (!viewer) return;
    if (!visible) {
      polylineBySwarmRef.current.forEach(line => { line.show = false; });
      return undefined;
    }
    let frame = 0;

    const removeSwarm = (swarmId) => {
      const polylines = polylinesCollectionRef.current;
      const line = polylineBySwarmRef.current.get(swarmId);
      if (line) { if (polylines) polylines.remove(line); polylineBySwarmRef.current.delete(swarmId); }
      buffersBySwarmRef.current.delete(swarmId);
      scratchPoolBySwarmRef.current.delete(swarmId);
    };

    const applyFrame = () => {
      frame++;
      const polylines = polylinesCollectionRef.current;
      if (!polylines) return;

      // Camera-height-driven style blend — computed once per tick, shared by
      // every swarm's line this frame (see header comment: continuous lerp,
      // not a per-swarm toggle).
      const cameraHeight = viewer.camera.positionCartographic?.height ?? FLEET_TRAIL_LOD_NEAR_M;
      const t = Math.min(1, Math.max(0,
        (cameraHeight - FLEET_TRAIL_LOD_NEAR_M) / (FLEET_TRAIL_LOD_FAR_M - FLEET_TRAIL_LOD_NEAR_M),
      ));
      const width = FLEET_TRAIL_NEAR_WIDTH + (FLEET_TRAIL_FAR_WIDTH - FLEET_TRAIL_NEAR_WIDTH) * t;
      const alpha = FLEET_TRAIL_NEAR_ALPHA + (FLEET_TRAIL_FAR_ALPHA - FLEET_TRAIL_NEAR_ALPHA) * t;

      const pushThisTick = frame % FLEET_TRAIL_PUSH_EVERY_N_TICKS === 0;

      // The full-fleet scan below (building per-swarm centroid sums from up
      // to 500 aircraft, then pushing/materializing trail buffers) only
      // needs to happen at the same ~2s cadence the trail content itself
      // updates at (pushThisTick) — it was previously running on EVERY rAF
      // tick regardless, allocating a fresh Map and touching every aircraft
      // up to 60x/sec purely to support this pass, even on the ~29 out of
      // 30 ticks where nothing about it would end up used. The one thing
      // that DOES need real per-tick precision — the continuous camera-
      // height LOD blend (width/alpha) and re-showing lines after the
      // layer toggles back visible — is O(swarm count), not O(fleet count),
      // so it stays unconditional but only touches existing lines, never
      // engine.acRef.current.
      if (!pushThisTick) {
        polylineBySwarmRef.current.forEach((line, swarmId) => {
          line.show = true;
          line.width = width;
          line.material.uniforms.color = swarmColorObj(swarmId).withAlpha(alpha);
        });
        return;
      }

      // Single pass: per-swarm running sums (swarmId==null aircraft don't
      // belong to a real swarm, see engine/swarmMath.js's own rule) — O(n)
      // regardless of swarm count, not O(n * swarms) like calling
      // computeSwarmCentroid once per swarm would be.
      const sums = new Map(); // swarmId -> { lat, lon, alt, count }
      for (const ac of engine.acRef.current) {
        if (ac?.swarmId == null || !Array.isArray(ac.currentCoords)) continue;
        let s = sums.get(ac.swarmId);
        if (!s) { s = { lat: 0, lon: 0, alt: 0, count: 0 }; sums.set(ac.swarmId, s); }
        s.lat += ac.currentCoords[0];
        s.lon += ac.currentCoords[1];
        s.alt += Number.isFinite(ac.altitude) ? ac.altitude : 0;
        s.count++;
      }

      sums.forEach((s, swarmId) => {
        const centroid = [s.lat / s.count, s.lon / s.count, s.alt / s.count];

        let entry = buffersBySwarmRef.current.get(swarmId);
        if (!entry) {
          entry = { buffer: createFleetTrailBuffer(), lastPoint: null };
          buffersBySwarmRef.current.set(swarmId, entry);
        }

        if (entry.lastPoint && haversineMeters(entry.lastPoint, centroid) > FLEET_TRAIL_RESET_JUMP_METERS) {
          // See FLEET_TRAIL_RESET_JUMP_METERS's comment — this swarm id is
          // effectively flying a new/unrelated mission now.
          resetFleetTrailBuffer(entry.buffer);
        }
        pushFleetTrailPoint(entry.buffer, centroid);
        entry.lastPoint = centroid;

        const points = materializeFleetTrail(entry.buffer);
        let scratchPool = scratchPoolBySwarmRef.current.get(swarmId);
        if (!scratchPool) { scratchPool = []; scratchPoolBySwarmRef.current.set(swarmId, scratchPool); }

        let line = polylineBySwarmRef.current.get(swarmId);
        if (!line) {
          line = polylines.add({
            positions: trailToPositions(points, viewer, scratchPool),
            width,
            material: Cesium.Material.fromType(Cesium.Material.ColorType, {
              color: swarmColorObj(swarmId).withAlpha(alpha),
            }),
          });
          polylineBySwarmRef.current.set(swarmId, line);
        } else {
          line.show = true;
          line.width = width;
          line.material.uniforms.color = swarmColorObj(swarmId).withAlpha(alpha);
          line.positions = trailToPositions(points, viewer, scratchPool);
        }
      });

      // Swarms no longer present in the fleet at all (every member
      // redirected/removed) get their line dropped — NOT their buffer's
      // history silently kept alive forever for an id that may never come
      // back (a genuinely returning swarm id gets a fresh buffer via the
      // jump-reset check above, or a fresh `!entry` branch if enough time
      // passed that this cleanup already ran).
      for (const swarmId of Array.from(polylineBySwarmRef.current.keys())) {
        if (!sums.has(swarmId)) removeSwarm(swarmId);
      }
    };

    const unsub = engine.subscribe(applyFrame);
    applyFrame();
    return () => {
      unsub();
      Array.from(polylineBySwarmRef.current.keys()).forEach(removeSwarm);
    };
  }, [viewer, engine, visible]);

  return null;
}
