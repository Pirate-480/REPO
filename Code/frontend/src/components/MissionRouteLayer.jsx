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
import { getSwarmColorCesium } from "../engine/swarmColorsCesium.js";

// Fallback when a route's participating aircraft have no real Fleet swarm
// assignment (or a mixed/ambiguous one — see resolveRouteSwarmId) — the
// original fixed colors, unchanged for that case.
const PLANNED_COLOR = Cesium.Color.fromCssColorString("#00c2ff");
const FOLLOWED_COLOR = Cesium.Color.fromCssColorString("#ffb020");
// Widened from the original 2px — the backend-computed path is the one
// thing on the map that represents where a mission is ACTUALLY flying, and
// at 2px it read as thin/easy to lose against terrain imagery, especially
// once multiple swarms' routes are on screen at once. Followed (predicted)
// stays a notch thinner than planned so the two remain visually ordered
// (planned = the real, authoritative path) even where they diverge.
const PLANNED_NEAR_WIDTH = 4;
const FOLLOWED_NEAR_WIDTH = 3;
// Zoomed OUT far enough (a whole-region/continental view), a route's real-
// world length (often just hundreds of meters to a few km) shrinks toward a
// screen-space sliver — reported as "the route line isn't visible" at that
// zoom, distinct from the terrain-occlusion gap fixed above. Same fix
// FleetTrailLayer.jsx already uses for its own line (see that file's LOD
// comment): widen with camera height so the line stays a legible mark
// instead of vanishing. This has a hard physical floor — a route whose
// entire length collapses to sub-pixel screen space at extreme enough zoom
// can't be made visible by width alone (a single point has no direction to
// draw a thick line ALONG), but it meaningfully helps across the zoom range
// an operator actually works in.
const PLANNED_FAR_WIDTH = 7;
const FOLLOWED_FAR_WIDTH = 6;
const ROUTE_LOD_NEAR_M = 15_000;
const ROUTE_LOD_FAR_M = 800_000;
// Quantized rather than a continuous per-tick lerp: unlike FleetTrailLayer's
// low-level PolylineCollection (where mutating .width each tick is cheap),
// this layer's polylines are Entity-API primitives whose width only changes
// by fully rebuilding the entity (see the plannedSignature/followedSignature
// gating below) — folding a continuous value in would rebuild on every tiny
// camera-height change. A handful of discrete LOD steps keeps rebuilds rare
// (only when the camera crosses a bucket boundary) while still visibly
// ramping the width across the near→far band.
const ROUTE_LOD_BUCKETS = 8;

function routeLodBucket(cameraHeight) {
  const t = Math.min(1, Math.max(0, (cameraHeight - ROUTE_LOD_NEAR_M) / (ROUTE_LOD_FAR_M - ROUTE_LOD_NEAR_M)));
  return Math.round(t * ROUTE_LOD_BUCKETS);
}

function widthForBucket(bucket, nearWidth, farWidth) {
  return nearWidth + (farWidth - nearWidth) * (bucket / ROUTE_LOD_BUCKETS);
}

// A route's `aircraftIds` (see hooks/useBackendTelemetryEngine.js's recombine())
// are the mission's real participants — resolve THEIR actual Fleet swarmId
// (not the route's own `swarmId` field, which is a synthetic per-mission
// bookkeeping counter for backend formation math, unrelated to the Fleet
// swarm identity everything else on the map colors by — see
// engine/swarmColorsCesium.js/engine/swarmGroups.js for the real source).
// Returns a real swarmId if every participant agrees on one, null if every
// participant is genuinely unassigned, or undefined if participants disagree
// (e.g. mid-redirect) — null/undefined both fall back to the fixed colors.
function resolveRouteSwarmId(route, acsById) {
  const swarmIds = new Set();
  for (const id of route.aircraftIds ?? []) {
    const ac = acsById.get(id);
    swarmIds.add(ac?.swarmId ?? null);
  }
  return swarmIds.size === 1 ? [...swarmIds][0] : undefined;
}
// Depth testing is disabled UNCONDITIONALLY for every mission route line —
// same disableDepthTestDistance escape hatch already used for the entrance-
// point marker below. Taxi/Takeoff routes are planned only
// GROUND_HUGGING_CLEARANCE_M (2m, see kinematik/uav_adapter.py) above the
// BACKEND's own terrain sample; Cesium's rendered terrain tileset is a
// different dataset/resolution, so at that tiny a margin the line routinely
// sat at or just under the visible ground and got depth-occluded by it
// (reported as "the drawn path disappeared" / "got covered by the map").
// Flight-altitude routes have enough real clearance that this never
// mattered functionally, but disabling it for them too costs nothing
// (their nominal clearance already keeps them visually above terrain) and
// removes any remaining ambiguity — every drawn route must always be
// visible, matching zones/saved routes.
// Distinct from both route colors and from the ordinary aircraft palette —
// the one thing on the map that always means "this is where the loiter
// circle is entered", nothing else uses this color.
const ENTRANCE_COLOR = Cesium.Color.fromCssColorString("#ff2fd6");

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

export default function MissionRouteLayer({ viewer, engine, visible = true, routes = null }) {
  const entitiesByKeyRef = useRef(new Map()); // localKey -> { planned: Entity[], followed: Entity[] }
  const routeOverrideRef = useRef(routes);
  const applyFrameRef = useRef(() => {});
  routeOverrideRef.current = routes;

  useEffect(() => {
    if (!viewer) return undefined;

    const removeFor = (key) => {
      const group = entitiesByKeyRef.current.get(key);
      if (!group) return;
      removeCesiumEntities(viewer, [...group.planned, ...group.followed, ...group.entrance]);
      entitiesByKeyRef.current.delete(key);
    };

    if (!visible) {
      Array.from(entitiesByKeyRef.current.keys()).forEach(removeFor);
      return undefined;
    }

    const applyFrame = () => {
      const activeRoutes = routeOverrideRef.current ?? engine.missionRoutesRef?.current ?? [];
      const seenKeys = new Set();
      const acsById = new Map((engine.acRef?.current ?? []).map(ac => [ac.id, ac]));
      const lodBucket = routeLodBucket(viewer.camera?.positionCartographic?.height ?? ROUTE_LOD_NEAR_M);
      const plannedWidth = widthForBucket(lodBucket, PLANNED_NEAR_WIDTH, PLANNED_FAR_WIDTH);
      const followedWidth = widthForBucket(lodBucket, FOLLOWED_NEAR_WIDTH, FOLLOWED_FAR_WIDTH);

      for (const route of activeRoutes) {
        seenKeys.add(route.key);
        let group = entitiesByKeyRef.current.get(route.key);
        if (!group) {
          group = {
            planned: [], followed: [], entrance: [],
            plannedSignature: null, followedSignature: null, entranceSignature: null,
            resolvedSwarmId: undefined,
          };
          entitiesByKeyRef.current.set(route.key, group);
        }

        // "Sticky" resolution — see resolveRouteSwarmId's own comment for
        // when it returns undefined (participants disagree, which includes
        // one of them transiently missing from THIS tick's acsById, since
        // that map comes from a different 30Hz recompute cycle than the one
        // that produced route.aircraftIds). Only overwrite the group's
        // remembered swarmId on a confident (non-ambiguous) read — a single
        // stray tick where one participant briefly can't be found must NOT
        // flip plannedSignature/followedSignature below, or the polyline
        // gets destroyed and recreated that frame (reported: the route line
        // intermittently disappearing/cutting out at close zoom, where a
        // one-frame gap is actually visible instead of lost in a few far-
        // away screen pixels).
        const rawSwarmId = resolveRouteSwarmId(route, acsById);
        if (rawSwarmId !== undefined) group.resolvedSwarmId = rawSwarmId;
        const resolvedSwarmId = group.resolvedSwarmId ?? null;
        const plannedColor = resolvedSwarmId != null ? getSwarmColorCesium(resolvedSwarmId) : PLANNED_COLOR;
        const followedColor = resolvedSwarmId != null ? getSwarmColorCesium(resolvedSwarmId) : FOLLOWED_COLOR;

        // Waypoint count is a cheap-enough signature to avoid rebuilding a
        // (possibly hundreds-of-points) polyline every tick when nothing
        // about this mission's route has actually changed. The resolved
        // swarmId is folded in too — a swarm assignment can change AFTER a
        // route is first drawn (e.g. the auto-formed-swarm path), and the
        // line needs to pick up the new color without waiting for its
        // geometry to also happen to change.
        const plannedCount = route.waypoints?.length ?? 0;
        const plannedSignature = `${route.routeSignature ?? plannedCount}:${resolvedSwarmId}:${lodBucket}`;
        if (plannedSignature !== group.plannedSignature) {
          removeCesiumEntities(viewer, group.planned);
          group.planned = [];
          group.plannedSignature = plannedSignature;
          if (plannedCount > 1) {
            const positions = toPositions(route.waypoints);
            group.planned.push(viewer.entities.add({
              id: `missionroute-${route.key}-planned`,
              polyline: {
                positions, width: plannedWidth, material: plannedColor.withAlpha(1),
                // NOT disableDepthTestDistance — that property doesn't exist
                // on PolylineGraphics in this Cesium version (silently
                // dropped by merge(), confirmed against the Cesium source;
                // it only works on Point/Billboard/Label, see the entrance
                // marker below) and was a no-op, leaving the line genuinely
                // depth-occluded wherever it passes behind terrain relief
                // from the camera's angle (reported: a real, static gap with
                // both ends cut off, not flicker). depthFailMaterial is the
                // property PolylineGraphics actually supports for this —
                // same proven pattern as MissionHistoryPanel.jsx's replay
                // track (full-opacity material, dimmed depthFailMaterial for
                // the occluded portion) so the route stays visible through a
                // hill instead of vanishing.
                depthFailMaterial: plannedColor.withAlpha(0.35),
              },
            }));
          }
        }

        const followedCount = route.followedWaypoints?.length ?? 0;
        const followedSignature = `${route.followedRouteSignature ?? followedCount}:${resolvedSwarmId}:${lodBucket}`;
        if (followedSignature !== group.followedSignature) {
          removeCesiumEntities(viewer, group.followed);
          group.followed = [];
          group.followedSignature = followedSignature;
          if (followedCount > 1) {
            const positions = toPositions(route.followedWaypoints);
            group.followed.push(viewer.entities.add({
              id: `missionroute-${route.key}-followed`,
              polyline: {
                positions, width: followedWidth,
                material: new Cesium.PolylineDashMaterialProperty({ color: followedColor.withAlpha(1), dashLength: 12 }),
                // See the planned polyline's identical comment above —
                // depthFailMaterial (not disableDepthTestDistance) is what
                // actually keeps this visible behind terrain. Kept dashed
                // here too so planned-vs-followed stays visually
                // distinguishable even in an occluded stretch.
                depthFailMaterial: new Cesium.PolylineDashMaterialProperty({ color: followedColor.withAlpha(0.35), dashLength: 12 }),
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
  }, [routes]);

  return null;
}
