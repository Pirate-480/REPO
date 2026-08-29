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

import { useEffect, useMemo, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { getSwarmColor } from "../engine/swarmColors.js";
import { getIdentityColors } from "../engine/theme.js";
import { lineThicknessScale } from "../engine/drawingLineStyle.js";

// Both the planned and predicted-followed lines used to render in one fixed
// color (cyan/orange) for EVERY mission regardless of which aircraft/swarm
// it belonged to — with several swarms mid-flight simultaneously, every
// route on the map looked identical and there was no way to tell whose path
// was whose at a glance. Colored per-swarm instead (same
// engine/swarmColors.js#getSwarmColor every other swarm-aware layer uses,
// so a route matches its own aircraft/centroid color); the dash pattern
// alone keeps distinguishing planned vs. predicted-followed for the SAME
// mission. Rebuilt only when a route's signature actually changes (see
// plannedSignature/followedSignature below), not every tick, so re-parsing
// the CSS color string here is cheap enough without its own object cache.
const swarmRouteColor = (swarmId) => Cesium.Color.fromCssColorString(getSwarmColor(swarmId));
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
// circle is entered", nothing else uses this color. Palette-aware (HUD
// CFG) — see MissionRouteLayer's colorPalette prop below, not a module
// constant like it used to be.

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

export default function MissionRouteLayer({ viewer, engine, visible = true, routes = null, colorPalette = "muted", lineThickness = "normal" }) {
  const entitiesByKeyRef = useRef(new Map()); // localKey -> { planned: Entity[], followed: Entity[] }
  const routeOverrideRef = useRef(routes);
  const applyFrameRef = useRef(() => {});
  routeOverrideRef.current = routes;
  const entranceColor = useMemo(
    () => Cesium.Color.fromCssColorString(getIdentityColors(colorPalette).loiterEntry),
    [colorPalette],
  );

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

      for (const route of activeRoutes) {
        seenKeys.add(route.key);
        let group = entitiesByKeyRef.current.get(route.key);
        if (!group) {
          group = {
            planned: [], followed: [], entrance: [],
            plannedSignature: null, followedSignature: null, entranceSignature: null,
          };
          entitiesByKeyRef.current.set(route.key, group);
        }

        // Waypoint count is a cheap-enough signature to avoid rebuilding a
        // (possibly hundreds-of-points) polyline every tick when nothing
        // about this mission's route has actually changed. lineThickness is
        // folded in (like colorPalette is for entranceSignature below) so a
        // HUD CFG thickness change forces a rebuild at the new width even
        // though the route geometry itself hasn't changed.
        const plannedCount = route.waypoints?.length ?? 0;
        const plannedSignature = `${route.routeSignature ?? plannedCount},${lineThickness}`;
        if (plannedSignature !== group.plannedSignature) {
          removeCesiumEntities(viewer, group.planned);
          group.planned = [];
          group.plannedSignature = plannedSignature;
          if (plannedCount > 1) {
            const positions = toPositions(route.waypoints);
            group.planned.push(viewer.entities.add({
              id: `missionroute-${route.key}-planned`,
              polyline: {
                positions, width: 3 * lineThicknessScale(lineThickness), material: swarmRouteColor(route.swarmId).withAlpha(0.85),
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
              },
            }));
          }
        }

        const followedCount = route.followedWaypoints?.length ?? 0;
        const followedSignature = `${route.followedRouteSignature ?? followedCount},${lineThickness}`;
        if (followedSignature !== group.followedSignature) {
          removeCesiumEntities(viewer, group.followed);
          group.followed = [];
          group.followedSignature = followedSignature;
          if (followedCount > 1) {
            const positions = toPositions(route.followedWaypoints);
            group.followed.push(viewer.entities.add({
              id: `missionroute-${route.key}-followed`,
              polyline: {
                positions, width: 2 * lineThicknessScale(lineThickness),
                material: new Cesium.PolylineDashMaterialProperty({ color: swarmRouteColor(route.swarmId).withAlpha(0.7), dashLength: 12 }),
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
              },
            }));
          }
        }

        // Entrance point to the loiter circle — only present for a circular
        // orbit mission (see dispatchToBackend). Rendered in a color used
        // for nothing else on the map.
        // colorPalette is folded into the signature (not just entrancePoint)
        // so a HUD CFG palette switch forces a rebuild with the new
        // entranceColor even though the point itself hasn't moved.
        const entranceSignature = route.entrancePoint ? `${route.entrancePoint[0]},${route.entrancePoint[1]},${colorPalette}` : null;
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
                pixelSize: 12, color: entranceColor, outlineColor: Cesium.Color.WHITE, outlineWidth: 2,
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
              },
              label: {
                text: "LOITER ENTRY", font: "600 11px sans-serif", fillColor: entranceColor,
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
  }, [viewer, engine, visible, colorPalette, entranceColor, lineThickness]);

  useEffect(() => {
    applyFrameRef.current();
  }, [routes]);

  return null;
}
