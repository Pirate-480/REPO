// hooks/useRouteTool.js
// Serbest çizim rota aracı: DRAW_ROUTE modu, çizim bitince kalıcılık (drawingStore)
// ile filoya gönderim (engine.sendRoute) birbirinden bağımsızdır — seçim boşken
// çizilen bir rota da kaydedilir (sonra atanmak üzere), sadece hiçbir İHA'ya
// gönderilmez ve bu durum `notify` ile kullanıcıya bildirilir.

import { useCallback, useRef, useState } from "react";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import {
  DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M,
  DEFAULT_CHECKPOINT_MODE,
  missionConstraintsPayload,
  normalizeMissionConstraints,
} from "../config/missionConstraints.js";
import { useStableFilteredList } from "./useStableFilteredList.js";
import { canonicalizeAircraftSelection } from "../engine/aircraftIdentity.js";
import { buildAvoidingRoute } from "../engine/geometry.js";
import { drawingSegmentIntersectsPolygon } from "../engine/drawingGeometry.js";
import { ZONE_KIND, zoneKindOf } from "../config/zoneKinds.js";
import { planMission, waitForMissionReady, fetchMissionRoute, prefetchRouteCorridor } from "@proxy/backendMissionClient.js";
import { toBackendFormationName } from "@proxy/backendFormationMap.js";
import { createConsoleLogger } from "@proxy/consoleLogger.js";
import { ROUTE_PLANNING_CONFIG } from "../config/index.js";

const isRoute = (d) => d.type === "route";
const logger = createConsoleLogger("frontend", "route_planning");

// A route-send that can't reach the backend planner (not running, network
// error, planning failure) shouldn't hang the UI indefinitely — this bounds
// how long planSafeRoute waits before giving up and falling back to the
// client-side avoidance below.
//
// Was 15_000 — far too short for REAL multi-waypoint/restricted-zone routes:
// confirmed live, the backend's own /debug/missions log showed routes
// routinely taking 139-647 SECONDS to plan (root cause: the routing engine's
// tile-graph assembly was redone from scratch on every leg — now cached, see
// uav/tileprovider.py's SQLiteTileProvider._graph_for_coords). Re-measured
// after that fix on the exact same reported route: 139s -> 62s. Every one of
// those calls previously hit this 15s timeout and silently fell back to
// client-side avoidance while the backend kept planning in the background —
// the real driver behind "the backend received 4 missions for one route
// send" (see routeSendInFlightRef below for the other half of that fix: even
// with a longer timeout, nothing previously stopped a second send from firing
// while the first was still in flight). 90s comfortably covers routes like
// the one that was re-measured at 62s; a route with many restricted zones
// can still exceed it (corridor-widening retries aren't fixed by the tile-
// graph cache) and will fall back to client-side avoidance as before — a
// real trade-off, not a bug, until that mechanism is addressed separately.
const BACKEND_PLAN_TIMEOUT_MS = ROUTE_PLANNING_CONFIG.backendTimeoutMs;

// planRouteWithBackend's result gets fed back into a SECOND, full mission
// dispatch as "waypoints" (see dispatchToBackend in useBackendTelemetryEngine.js)
// — the backend plans one leg PER CONSECUTIVE PAIR of those points. The
// backend's own route polyline is now densely resampled every ~20m (see
// kinematik/uav_adapter.py#_route_to_polyline — a deliberate fix for the
// flight simulator's line-following, not meant for re-planning), so a 20km
// route comes back as ~600 points. Feeding all of them back in here would
// force ~600 individual leg-plans, and with via-points that close together
// there isn't room for even a minimum turn-radius fillet between them —
// confirmed live: this makes the second /plan call fail outright with
// "checkpoint N fiziksel donuse uygun degil: ... yaklasma mesafesi yok".
// Downsample back down to a small via-point count before returning — same
// stride-decimation pattern already used backend-side for the same reason
// (see mavlink_codec.py#make_display_route_rows), always keeping the first
// and last point so start/goal never shift.
const MAX_BACKEND_ROUTE_WAYPOINTS = ROUTE_PLANNING_CONFIG.maxWaypointsResend;

function decimateRoutePoints(points, maxPoints = MAX_BACKEND_ROUTE_WAYPOINTS) {
  if (points.length <= maxPoints) return points;
  const stride = Math.ceil((points.length - 1) / (maxPoints - 1));
  const decimated = points.filter((_, i) => i % stride === 0);
  if (decimated[decimated.length - 1] !== points[points.length - 1]) decimated.push(points[points.length - 1]);
  return decimated;
}

// Converts a drawn zone ([[lat,lng],...], see drawingStore.js's header
// comment) into the GeoJSON Feature the backend expects — GeoJSON uses
// [lng,lat] order (the REVERSE of this app's [lat,lng] convention) and
// wants a closed ring (first point === last point).
function zoneToRestrictedFeature(zone) {
  const ring = zone.coordinates.map(([lat, lng]) => [lng, lat]);
  const [firstLat, firstLng] = zone.coordinates[0];
  const [lastLat, lastLng] = zone.coordinates[zone.coordinates.length - 1];
  if (firstLat !== lastLat || firstLng !== lastLng) ring.push([firstLng, firstLat]);
  return {
    type: "Feature",
    properties: { name: zone.properties?.name || "" },
    geometry: { type: "Polygon", coordinates: [ring] },
  };
}

function restrictedAreasFromDrawings(drawings) {
  const zones = (drawings ?? []).filter(zone =>
    zone?.type === "zone"
    && zoneKindOf(zone) === ZONE_KIND.RESTRICTED
    && Array.isArray(zone.coordinates)
    && zone.coordinates.length >= 3
    && zone.coordinates.every(point =>
      Array.isArray(point)
      && Number.isFinite(point[0])
      && Number.isFinite(point[1])
    )
  );
  return zones.length > 0 ? zones.map(zoneToRestrictedFeature) : null;
}

// Asks the backend path planner for a route from waypoints[0] through the
// remaining points, avoiding every valid No-Fly Zone. The backend is the
// authoritative route planner; a client-side bounding box can omit a polygon
// that crosses the route but has no vertex inside that box. Altitude is
// deliberately sent as 0 for every point
// (not the route's own drawn altitudes) so the backend's own terrain-based
// safe-altitude clamping always applies rather than trusting a frontend
// value it can raise but not lower.
// Returns [[lat,lng,alt],...] on success; throws on any failure (network,
// rejection, timeout) — the caller falls back to client-side avoidance.
async function planRouteWithBackend(waypoints, drawings, planningContext) {
  // The backend must evaluate every valid restricted zone. A client-side
  // bounding box (zonesNearRoute) can miss a large polygon that crosses this
  // route but has no vertex inside that box — see useBackendTelemetryEngine.js's
  // dispatchToBackend and its "sends every valid restricted zone" test.
  const restrictedAreas = restrictedAreasFromDrawings(drawings);

  const start = waypoints[0];
  const goal = waypoints[waypoints.length - 1];
  const viaPoints = waypoints.slice(1, -1);
  const aircraftIds = canonicalizeAircraftSelection(
    planningContext.aircraftIds,
    planningContext.configuredAircraft,
  );

  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), BACKEND_PLAN_TIMEOUT_MS);
  try {
    const { missionId } = await planMission({
      start: { lat: start[0], lon: start[1], alt: 0 },
      goal: { lat: goal[0], lon: goal[1], alt: 0 },
      waypoints: viaPoints.length > 0 ? viaPoints.map(([lat, lon]) => ({ lat, lon, alt: 0 })) : null,
      formation: toBackendFormationName(planningContext.formationMode),
      N: Math.max(1, aircraftIds.length),
      client_aircraft_ids: aircraftIds,
      restricted_areas: restrictedAreas,
      ...missionConstraintsPayload(planningContext.missionConstraints),
    });
    await waitForMissionReady(missionId, undefined, { signal: abortController.signal });
    const planned = await fetchMissionRoute(missionId);
    return decimateRoutePoints(planned.map(([lat, lon]) => [lat, lon]));
  } finally {
    clearTimeout(timeout);
  }
}

// Expands a route's own waypoints with detour points around any No-Fly Zone
// a leg would otherwise cut through — the safe-area avoidance algorithm
// itself (buildAvoidingRoute/routeAroundZones in engine/geometry.js) already
// existed and was fully tested, just never called from anywhere. Only the
// waypoints actually SENT to the aircraft (the MAVLink mission upload) get
// the detour; the stored/displayed route stays exactly what the operator
// drew. Returns `{ waypoints: null, blocked: true }` if no valid detour fits
// within budget — the caller must not silently send a route that cuts
// through a zone.
function avoidRestrictedZones(waypoints, drawings, geometryMode, enforceBoundaryRules) {
  if (!Array.isArray(waypoints) || waypoints.length < 2) return { waypoints, blocked: false };
  const restrictedZones = drawings.filter(d => d.type === "zone" && zoneKindOf(d) === ZONE_KIND.RESTRICTED);
  if (restrictedZones.length === 0) return { waypoints, blocked: false };
  // Mode-aware — a No-Fly Zone the map hides (invalid under the operator's
  // current Geometry Mode/Boundary Rules) must not still silently detour a
  // route around it, and vice versa (see drawingGeometry.js's header note).
  const intersects = (p1, p2, polygon) => drawingSegmentIntersectsPolygon(p1, p2, polygon, geometryMode, enforceBoundaryRules);
  const avoided = buildAvoidingRoute(waypoints[0], waypoints.slice(1), restrictedZones, intersects);
  if (!avoided) return { waypoints: null, blocked: true };
  return { waypoints: [waypoints[0], ...avoided], blocked: false };
}

// Tries the backend path planner first (real terrain/energy-aware A*,
// covers ANY zone near the route, not just RESTRICTED-kind ones the
// client-side algorithm targets) and falls back to the client-side
// avoidance above on any failure — the backend isn't guaranteed to be
// running, so route sending must keep working without it.
async function planSafeRoute(
  waypoints,
  drawings,
  geometryMode,
  enforceBoundaryRules,
  planningContext,
) {
  if (!Array.isArray(waypoints) || waypoints.length < 2) return { waypoints, blocked: false };
  try {
    const backendWaypoints = await planRouteWithBackend(waypoints, drawings, planningContext);
    if (Array.isArray(backendWaypoints) && backendWaypoints.length >= 2) {
      return { waypoints: backendWaypoints, blocked: false };
    }
  } catch (error) {
    logger.warning(
      "backend_plan.fallback",
      "Backend route planning is unavailable; local restricted-zone avoidance will be used.",
      {
        waypointCount: waypoints.length,
        drawingCount: drawings.length,
        geometryMode,
        enforceBoundaryRules,
        error,
      },
    );
  }
  return avoidRestrictedZones(waypoints, drawings, geometryMode, enforceBoundaryRules);
}

export function useRouteTool({
  drawingStore, interactionMode, toggle, setInteractionMode, engine, selection, formationRef, notify,
  geometryMode, enforceBoundaryRules, missionConstraints = {},
}) {
  const [editingId, setEditingId] = useState(null);
  // Draw-then-confirm (spec: double-click finishes the draw, but sending to
  // the fleet waits for an explicit "Confirm" — "Continue editing" reopens
  // the tool with the same points via resumePoints/RouteDrawLayer's
  // initialPoints, see RouteConfirmModal.jsx). `pendingRoute` holds the
  // just-finished points while that modal is open; null the rest of the time.
  const [pendingRoute, setPendingRoute] = useState(null);
  const [resumePoints, setResumePoints] = useState(null);
  // Guards onFinish (auto-send-on-draw, when a fleet is already selected) and
  // sendToSelection ("Send Selected UAVs to This Route") against firing a
  // SECOND overlapping /plan dispatch while one is still in flight. Real
  // backend planning has been observed taking 100-600+ seconds with restricted
  // zones present — with no in-flight indicator, an operator seeing no
  // response for that long had every reason to try sending again (or the
  // auto-send-on-finish and a manual "Send" both fired for the same route),
  // and each attempt could pick up a different restricted-zone snapshot if
  // more zones were drawn in between. That produced several distinct-but-
  // related backend missions for what was experienced as ONE "send route"
  // action. This ref spans the ENTIRE round trip (backend planning OR local
  // fallback, through the actual engine.sendRoute dispatch) — the 15s
  // AbortController timeout inside planRouteWithBackend only stops the
  // frontend from waiting, it does not stop a second send from starting.
  const routeSendInFlightRef = useRef(false);

  // See useStableFilteredList.js — stable across unrelated (different-type
  // or different-record) store mutations, including every ~30Hz commit from
  // a zone/measurement/target being drag-edited elsewhere.
  const items = useStableFilteredList(drawingStore.drawings, isRoute);

  // useCallback so RouteDrawLayer.jsx (a React.memo'd, otherwise mostly-idle
  // layer) can actually skip re-rendering on an unrelated telemetry tick —
  // a plain inline function here would give it a fresh reference every
  // MapWindow render, defeating the memo before it runs. Same fix already
  // applied to useZoneTool.js/useTargetTool.js/useGcsTool.js.
  //
  // Double-click only STAGES the drawn points now — RouteConfirmModal.jsx
  // ("Onayla"/"Düzenlemeye devam et") decides whether this actually runs.
  const onFinish = useCallback((waypoints) => {
    setInteractionMode("NORMAL");
    if (waypoints && waypoints.length >= 2) setPendingRoute(waypoints);
  }, [setInteractionMode]);

  const confirmPendingRoute = useCallback(async () => {
    const waypoints = pendingRoute;
    setPendingRoute(null);
    setResumePoints(null);
    if (waypoints && waypoints.length >= 2) {
      drawingStore.add("route", waypoints, {
        name: "",
        altitudesM: waypoints.map(() => 0),
        altitudeDatum: HEIGHT_DATUM.EGM96_MSL,
        checkpointMode: missionConstraints.checkpointMode ?? DEFAULT_CHECKPOINT_MODE,
        checkpointCaptureRadiusM: missionConstraints.checkpointCaptureRadiusM
          ?? DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M,
      });
      // Fire-and-forget the instant the route is drawn (before "Send Route"
      // is even pressed) — warms the backend's tile/terrain cache for this
      // corridor so the real /plan call below (or a later manual send) isn't
      // starting cold. Never affects the actual planned route in any way.
      prefetchRouteCorridor(waypoints.map(([lat, lon]) => ({ lat, lon }))).catch(() => {});
    }
    if (selection.selectedRef.current.size > 0) {
      if (routeSendInFlightRef.current) {
        notify("Route saved, but not sent — a previous route-send is still being planned (this can take up to several minutes with restricted zones). Wait for it to finish, then use \"Send Selected UAVs to This Route\" from the Routes list.");
        return;
      }
      routeSendInFlightRef.current = true;
      try {
        const effectiveMissionConstraints = normalizeMissionConstraints(missionConstraints);
        const safe = await planSafeRoute(
          waypoints, drawingStore.drawings, geometryMode, enforceBoundaryRules,
          {
            aircraftIds: [...selection.selectedRef.current],
            configuredAircraft: engine.fleetStore?.getByType("aircraft") ?? [],
            formationMode: formationRef.current,
            missionConstraints: effectiveMissionConstraints,
          },
        );
        if (safe.blocked) {
          notify("Route saved but not sent: no clear path around a No-Fly Zone could be planned within the detour budget.");
          return;
        }
        const result = await engine.sendRoute(
          safe.waypoints,
          selection.selectedRef.current,
          formationRef.current,
          effectiveMissionConstraints,
        );
        if (result?.ok === false) notify(result.error);
        else selection.clearSelection();
      } finally {
        routeSendInFlightRef.current = false;
      }
    } else {
      // Sessizce hiçbir şey olmaması ("uçaklar rotayı takip etmiyor" şikayeti)
      // kafa karıştırıcıydı — seçim yokken çizilen rotanın SADECE kaydedildiğini,
      // hiçbir İHA'ya gönderilmediğini açıkça bildir.
      notify("Route saved but not sent to any UAV (nothing was selected) — open it from the Routes list and use \"Send Selected UAVs to This Route\" to assign it later.");
    }
  }, [
    pendingRoute, drawingStore, selection, geometryMode, enforceBoundaryRules,
    engine, formationRef, missionConstraints, notify,
  ]);

  // "Düzenlemeye devam et" — closes the modal without sending; the drawn
  // points are handed back to RouteDrawLayer (via resumePoints/initialPoints)
  // instead of being discarded.
  const continueEditingPendingRoute = useCallback(() => {
    setResumePoints(pendingRoute);
    setPendingRoute(null);
    setInteractionMode("DRAW_ROUTE");
  }, [pendingRoute, setInteractionMode]);

  // Kayıtlı/düzenlenen bir rotayı (RouteDetailsPanel — ters çevrilmiş veya
  // waypoint'leri elle değiştirilmiş hâliyle) seçili İHA'lara GÖNDERİR.
  // Kaydetme (drawingStore.update) sadece kalıcılığı sağlar, uçan filoya
  // hiçbir komut basmaz.
  const sendToSelection = useCallback(async (waypoints, routeConstraints = null) => {
    if (selection.selectedRef.current.size === 0 || !waypoints || waypoints.length < 2) return;
    if (routeSendInFlightRef.current) {
      notify("Not sent — a route-send is already being planned (this can take up to several minutes with restricted zones). Wait for it to finish before sending another.");
      return;
    }
    routeSendInFlightRef.current = true;
    try {
      const effectiveMissionConstraints = normalizeMissionConstraints({
        ...missionConstraints,
        ...routeConstraints,
      });
      const safe = await planSafeRoute(
        waypoints, drawingStore.drawings, geometryMode, enforceBoundaryRules,
        {
          aircraftIds: [...selection.selectedRef.current],
          configuredAircraft: engine.fleetStore?.getByType("aircraft") ?? [],
          formationMode: formationRef.current,
          missionConstraints: effectiveMissionConstraints,
        },
      );
      if (safe.blocked) {
        notify("Route not sent: no clear path around a No-Fly Zone could be planned within the detour budget.");
        return;
      }
      const result = await engine.sendRoute(
        safe.waypoints,
        selection.selectedRef.current,
        formationRef.current,
        effectiveMissionConstraints,
      );
      if (result?.ok === false) notify(result.error);
      else selection.clearSelection();
    } finally {
      routeSendInFlightRef.current = false;
    }
  }, [
    selection, drawingStore, geometryMode, enforceBoundaryRules,
    engine, formationRef, missionConstraints, notify,
  ]);

  // A fresh "Çiz" press must never resume a stale, previously-declined draft.
  const toggleDraw = useCallback(() => { setResumePoints(null); toggle("DRAW_ROUTE"); }, [toggle]);
  const onCancel = useCallback(() => setInteractionMode("NORMAL"), [setInteractionMode]);
  const closeEditing = useCallback(() => setEditingId(null), []);
  const save = useCallback((id, patch) => drawingStore.update(id, patch), [drawingStore]);

  return {
    items,
    active: interactionMode === "DRAW_ROUTE",
    toggleDraw,
    onFinish,
    onCancel,
    editing: editingId ? items.find(d => d.id === editingId) ?? null : null,
    edit: setEditingId,
    save,
    remove: drawingStore.remove,
    closeEditing,
    sendToSelection,
    pendingRoute,
    confirmPendingRoute,
    continueEditingPendingRoute,
    resumePoints,
  };
}
