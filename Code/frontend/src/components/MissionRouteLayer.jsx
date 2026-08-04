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
// Taxi/Takeoff routes are planned only GROUND_HUGGING_CLEARANCE_M (2m, see
// kinematik/uav_adapter.py) above the BACKEND's own terrain sample — Cesium's
// rendered terrain tileset is a different dataset/resolution, so at that
// tiny a margin the line routinely sits at or just under the visible ground
// and gets depth-occluded by it (looks exactly like "the drawn path
// disappeared" / "got covered by the map"). Flight-altitude routes keep
// normal depth testing (100m+ clearance is enough that terrain occlusion is
// both rare and a meaningful depth cue when it does happen, e.g. behind a
// ridge) — only these two command types need the same
// disableDepthTestDistance escape hatch already used for point markers below.
const GROUND_HUGGING_COMMAND_TYPES = new Set(["TAXI", "TAKEOFF"]);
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

export default function MissionRouteLayer({ viewer, engine, visible = true, synchronizedRoutes = null }) {
  const entitiesByKeyRef = useRef(new Map()); // localKey -> { planned: Entity[], followed: Entity[] }
  // synchronizedRoutes: the operational-sync channel's OTHER-operator mission
  // routes (see components/MapWindow.jsx's projectSynchronizedMissionRoutes)
  // — an ADDITIONAL source merged with this client's own engine.missionRoutesRef,
  // never a replacement for it. A mission this client itself just dispatched
  // lives in engine.missionRoutesRef (including its freshly-fetched full
  // waypoint set) possibly before this client has any live telemetry of its
  // own yet (e.g. right after dispatch, before the first WS frame arrives) —
  // overriding with synchronizedRoutes in that window used to hide/truncate
  // the just-dispatched route entirely, since the operational-sync channel
  // may not have caught up with this exact mission yet. See own entries
  // winning on key collision below — same principle as
  // hooks/useFleetAwareEngine.js's aircraft merge.
  const synchronizedRoutesRef = useRef(synchronizedRoutes);
  const applyFrameRef = useRef(() => {});
  synchronizedRoutesRef.current = synchronizedRoutes;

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
      const ownRoutes = engine.missionRoutesRef?.current ?? [];
      const extraSynchronized = synchronizedRoutesRef.current ?? [];
      const activeRoutes = extraSynchronized.length === 0
        ? ownRoutes
        : (() => {
            const ownKeys = new Set(ownRoutes.map(route => route.key));
            const extras = extraSynchronized.filter(route => !ownKeys.has(route.key));
            return extras.length === 0 ? ownRoutes : [...ownRoutes, ...extras];
          })();
      const seenKeys = new Set();

      for (const route of activeRoutes) {
        seenKeys.add(route.key);
        const groundHugging = GROUND_HUGGING_COMMAND_TYPES.has(route.commandType);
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
        // Prefer the backend/engine-supplied signature (shared route geometry
        // — see MissionRouteLayer.test.jsx) when present; otherwise fall back
        // to a composite that also invalidates on swarm-color/ground-profile
        // changes, neither of which routeSignature is guaranteed to track.
        const plannedSignature = route.routeSignature
          ?? `${plannedWaypointCount}:${route.swarmId ?? ""}:${route.groundProfile ? "ground" : "flight"}`;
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
                ...(groundHugging ? { disableDepthTestDistance: Number.POSITIVE_INFINITY } : {}),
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
        const followedSignature = route.followedRouteSignature
          ?? `${followedWaypointCount}:${route.swarmId ?? ""}`;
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
                ...(groundHugging ? { disableDepthTestDistance: Number.POSITIVE_INFINITY } : {}),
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

    applyFrameRef.current = applyFrame;
    const unsub = engine.subscribe(applyFrame);
    applyFrame();
    return () => {
      applyFrameRef.current = () => {};
      unsub();
      Array.from(entitiesByKeyRef.current.keys()).forEach(removeFor);
    };
  }, [viewer, engine, visible]);

  useEffect(() => {
    applyFrameRef.current();
  }, [synchronizedRoutes]);

  return null;
}
