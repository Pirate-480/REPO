// components/MissionRouteLayer.jsx
// Renders the backend-driven telemetry engine's per-mission route lines —
// same imperative subscribe/mutate pattern as SwarmCentroidLayer.jsx/
// DivePredictionLayer.jsx (React never reconciles these entities, engine.
// subscribe drives a plain Map of Cesium entities keyed by mission key).
//
// Two lines per mission, both altitude-aware (real MSL altitude from the
// backend, not clamped to ground — these are real flight paths, not drawn
// annotations):
//   - the PLANNED route (engine.missionRoutesRef's `waypoints` — the smoothed
//     polyline the backend actually computed for this mission)
//   - the PREDICTED FOLLOWED route (`followedWaypoints` — a follower-model
//     prediction of how the aircraft will ACTUALLY fly given real
//     acceleration/turn-radius limits, distinct from the smoothed planned
//     line; see kinematik/physics.py#predicted_followed_route_rows). Fetched
//     best-effort in the background — absent until ready, sometimes never;
//     simply not drawn when missing.
// Only meaningful for the backend telemetry engine (mock engine's
// missionRoutesRef, if present at all, is always empty) — safe to mount
// unconditionally either way.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { getSwarmColor } from "../engine/swarmColors.js";

const PLANNED_COLOR = Cesium.Color.fromCssColorString("#00c2ff");
const FOLLOWED_COLOR = Cesium.Color.fromCssColorString("#ffb020");
const GROUND_LOITER_COLOR = Cesium.Color.fromCssColorString("#a855f7");
const GROUND_PROFILE_COLOR = Cesium.Color.fromCssColorString("#25d9ff");
// Distinct from both route colors and from the ordinary aircraft palette —
// the one thing on the map that always means "this is where the loiter
// circle is entered", nothing else uses this color.
const ENTRANCE_COLOR = Cesium.Color.fromCssColorString("#ff2fd6");
const SWARM_ROUTE_COLOR_CACHE_MAX = 500;
const swarmRouteColorCache = new Map();

function routeColor(swarmId, fallback) {
  if (swarmId == null) return fallback;
  let color = swarmRouteColorCache.get(swarmId);
  if (!color) {
    color = Cesium.Color.fromCssColorString(getSwarmColor(swarmId));
    if (swarmRouteColorCache.size >= SWARM_ROUTE_COLOR_CACHE_MAX) {
      swarmRouteColorCache.delete(swarmRouteColorCache.keys().next().value);
    }
    swarmRouteColorCache.set(swarmId, color);
  }
  return color;
}

// The entrance point itself carries no altitude (it's a pure lat/lon
// computed client-side before the backend resolves a safe height) — use
// whichever of the mission's own resolved route points sits closest to it,
// so the marker renders at the same real MSL altitude the aircraft will
// actually be circling at, without needing a dedicated API round-trip.
function nearestAltitude(waypoints, point) {
  if (!Array.isArray(waypoints) || waypoints.length === 0 || !point) return 0;
  let best = waypoints[0];
  let bestDist = Infinity;
  for (const wp of waypoints) {
    const d = (wp[0] - point[0]) ** 2 + (wp[1] - point[1]) ** 2;
    if (d < bestDist) { bestDist = d; best = wp; }
  }
  return best[2] ?? 0;
}

// The backend resamples straight legs every ~20m for flight-following
// fidelity (see kinematik/uav_adapter.py#_route_to_polyline) - a 20km route
// can come back as 600-900 points, most of them collinear filler between
// real corners/arcs. A straight run renders pixel-identical with 2 points or
// 40, so simplify before handing positions to Cesium: single-pass, drop a
// point if it's within toleranceMeters of the line from the last KEPT point
// to the point right after it (this data is well-behaved - uniformly
// resampled straight segments + arc samples, never jittery - so this cheap
// heuristic is safe; no need for full recursive Douglas-Peucker). Real
// corners/arc curvature always exceed the tolerance and are always kept.
const SIMPLIFY_TOLERANCE_M = 3;
const DEG_TO_M_LAT = 111_320;

function perpendicularDistanceMeters(p, a, b) {
  const cosLat = Math.cos((a[0] * Math.PI) / 180);
  const toXY = ([lat, lon]) => [(lon - a[1]) * DEG_TO_M_LAT * cosLat, (lat - a[0]) * DEG_TO_M_LAT];
  const [px, py] = toXY(p);
  const [bx, by] = toXY(b);
  const segLen = Math.hypot(bx, by);
  if (segLen < 1e-6) return Math.hypot(px, py);
  return Math.abs(px * by - py * bx) / segLen;
}

function simplifyRoute(points, toleranceMeters = SIMPLIFY_TOLERANCE_M) {
  if (points.length <= 2) return points;
  const kept = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const lookahead = points[i + 1];
    if (perpendicularDistanceMeters(points[i], kept[kept.length - 1], lookahead) > toleranceMeters) {
      kept.push(points[i]);
    }
  }
  kept.push(points[points.length - 1]);
  return kept;
}

function toPositions(waypoints) {
  return simplifyRoute(waypoints).map(p => latLngToCartesian(p, p[2], HEIGHT_DATUM.EGM96_MSL));
}

export default function MissionRouteLayer({ viewer, engine, visible = true }) {
  const entitiesByKeyRef = useRef(new Map()); // localKey -> { planned: Entity[], followed: Entity[] }

  useEffect(() => {
    if (!viewer) return undefined;

    const removeFor = (key) => {
      const group = entitiesByKeyRef.current.get(key);
      if (!group) return;
      removeCesiumEntities(viewer, [...group.planned, ...group.followed, ...group.entrance, ...group.active]);
      entitiesByKeyRef.current.delete(key);
    };

    if (!visible) {
      Array.from(entitiesByKeyRef.current.keys()).forEach(removeFor);
      return undefined;
    }

    const applyFrame = () => {
      const routes = engine.missionRoutesRef?.current ?? [];
      const seenKeys = new Set();

      for (const route of routes) {
        seenKeys.add(route.key);
        let group = entitiesByKeyRef.current.get(route.key);
        if (!group) {
          group = {
            planned: [], followed: [], entrance: [], active: [],
            plannedSignature: null, followedSignature: null, entranceSignature: null, activeSignature: null,
          };
          entitiesByKeyRef.current.set(route.key, group);
        }

        // Waypoint count is a cheap-enough signature to avoid rebuilding a
        // (possibly hundreds-of-points) polyline every tick when nothing
        // about this mission's route has actually changed.
        const plannedWaypointCount = route.waypoints?.length ?? 0;
        const plannedSignature = `${plannedWaypointCount}:${route.swarmId ?? ""}:${route.groundProfile ? "ground" : "flight"}`;
        if (plannedSignature !== group.plannedSignature) {
          removeCesiumEntities(viewer, group.planned);
          group.planned = [];
          group.plannedSignature = plannedSignature;
          if (plannedWaypointCount > 1) {
            const positions = toPositions(route.waypoints);
            group.planned.push(viewer.entities.add({
              id: `missionroute-${route.key}-planned`,
              polyline: {
                positions, width: route.groundProfile ? 4 : route.groundLoiter ? 3 : 2,
                material: route.groundProfile
                  ? new Cesium.PolylineDashMaterialProperty({ color: routeColor(route.swarmId, GROUND_PROFILE_COLOR).withAlpha(0.95), dashLength: 14 })
                  : routeColor(route.swarmId, route.groundLoiter ? GROUND_LOITER_COLOR : PLANNED_COLOR).withAlpha(0.9),
              },
            }));
          }
        }

        // Active waypoint comes from the backend ground/twin snapshot. It is
        // a display marker only: Cesium never advances it or invents a route.
        const activeIndex = Number.isInteger(route.activeWaypointIndex) ? route.activeWaypointIndex : null;
        const activeWaypoint = activeIndex !== null ? route.waypoints?.[activeIndex] : null;
        const activeSignature = Array.isArray(activeWaypoint) ? `${route.swarmId ?? ""}:${activeIndex}:${activeWaypoint.join(",")}` : null;
        if (activeSignature !== group.activeSignature) {
          removeCesiumEntities(viewer, group.active);
          group.active = [];
          group.activeSignature = activeSignature;
          if (activeWaypoint) {
            group.active.push(viewer.entities.add({
              id: `missionroute-${route.key}-active-waypoint`,
              position: latLngToCartesian(activeWaypoint, activeWaypoint[2] ?? 0, HEIGHT_DATUM.EGM96_MSL),
              point: {
                pixelSize: 9, color: routeColor(route.swarmId, Cesium.Color.YELLOW), outlineColor: Cesium.Color.BLACK, outlineWidth: 2,
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
              },
              label: {
                text: "ACTIVE WP", font: "600 10px sans-serif", fillColor: routeColor(route.swarmId, Cesium.Color.YELLOW),
                pixelOffset: new Cesium.Cartesian2(0, -14), disableDepthTestDistance: Number.POSITIVE_INFINITY,
              },
            }));
          }
        }

        const followedWaypointCount = route.followedWaypoints?.length ?? 0;
        const followedSignature = `${followedWaypointCount}:${route.swarmId ?? ""}`;
        if (followedSignature !== group.followedSignature) {
          removeCesiumEntities(viewer, group.followed);
          group.followed = [];
          group.followedSignature = followedSignature;
          if (followedWaypointCount > 1) {
            const positions = toPositions(route.followedWaypoints);
            group.followed.push(viewer.entities.add({
              id: `missionroute-${route.key}-followed`,
              polyline: {
                positions, width: 2,
                material: new Cesium.PolylineDashMaterialProperty({ color: routeColor(route.swarmId, FOLLOWED_COLOR).withAlpha(0.85), dashLength: 12 }),
              },
            }));
          }
        }

        // Entrance point to the loiter circle — only present for a circular
        // orbit mission (see dispatchToBackend). Rendered in a color used
        // for nothing else on the map.
        const entranceSignature = route.entrancePoint ? `${route.entrancePoint[0]},${route.entrancePoint[1]}` : null;
        if (entranceSignature !== group.entranceSignature) {
          removeCesiumEntities(viewer, group.entrance);
          group.entrance = [];
          group.entranceSignature = entranceSignature;
          if (route.entrancePoint) {
            const height = nearestAltitude(route.waypoints, route.entrancePoint);
            const position = latLngToCartesian(route.entrancePoint, height, HEIGHT_DATUM.EGM96_MSL);
            group.entrance.push(viewer.entities.add({
              id: `missionroute-${route.key}-entrance`,
              position,
              point: {
                pixelSize: 12, color: ENTRANCE_COLOR, outlineColor: Cesium.Color.WHITE, outlineWidth: 2,
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
              },
              label: {
                text: "LOITER ENTRY", font: "600 11px sans-serif", fillColor: ENTRANCE_COLOR,
                pixelOffset: new Cesium.Cartesian2(0, -16), disableDepthTestDistance: Number.POSITIVE_INFINITY,
              },
            }));
          }
        }
      }

      Array.from(entitiesByKeyRef.current.keys()).forEach(key => {
        if (!seenKeys.has(key)) removeFor(key);
      });
    };

    const unsub = engine.subscribe(applyFrame);
    applyFrame();
    return () => {
      unsub();
      Array.from(entitiesByKeyRef.current.keys()).forEach(removeFor);
    };
  }, [viewer, engine, visible]);

  return null;
}
