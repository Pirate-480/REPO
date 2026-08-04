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
import { buildAvoidingRoute, zonesNearRoute } from "../engine/geometry.js";
import { drawingSegmentIntersectsPolygon } from "../engine/drawingGeometry.js";
import { ZONE_KIND, zoneKindOf } from "../config/zoneKinds.js";
import { planMission, waitForMissionReady, fetchMissionRoute, prefetchRouteCorridor } from "@proxy/backendMissionClient.js";
import { toBackendFormationName } from "@proxy/backendFormationMap.js";
import { createConsoleLogger } from "@proxy/consoleLogger.js";
import { ROUTE_PLANNING_CONFIG } from "../config/index.js";

// commandType tag distinguishes a plain Route (null) from a Taxi/Takeoff/
// Climb drawing sharing the SAME drawingStore "route" type (see this file's
// commandType comment further down) — each tool instance only considers its
// OWN drawings, so a Taxi drawing never shows up as a plain Route's "items".
const isRouteOfCommandType = (commandType) => (d) => (
  d.type === "route" && (d.properties?.commandType ?? null) === commandType
);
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

// Asks the backend path planner for a route from waypoints[0] through the
// remaining points, avoiding any No-Fly Zone near it. Only zones within the
// route's own bounding box are sent (zonesNearRoute) — most drawn zones
// aren't anywhere near a given route, and the backend shouldn't have to
// consider all of them. Altitude is deliberately sent as 0 for every point
// (not the route's own drawn altitudes) so the backend's own terrain-based
// safe-altitude clamping always applies rather than trusting a frontend
// value it can raise but not lower.
// Returns [[lat,lng,alt],...] on success; throws on any failure (network,
// rejection, timeout) — the caller falls back to client-side avoidance.
async function planRouteWithBackend(waypoints, drawings, planningContext) {
  const restrictedZones = drawings.filter(d => d.type === "zone" && zoneKindOf(d) === ZONE_KIND.RESTRICTED);
  const nearbyZones = zonesNearRoute(waypoints, restrictedZones);
  const restrictedAreas = nearbyZones.length > 0 ? nearbyZones.map(zoneToRestrictedFeature) : null;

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

// commandType: null (default) = a plain Follow Route mission, exactly the
// original behavior below. "TAXI" | "TAKEOFF" | "CLIMB" reuse this EXACT
// same hook (persistence via drawingStore, backend-planner-with-fallback
// avoidance, editing, "send to selection") for those three ground-phase
// commands instead of duplicating it — see RouteDrawLayer.jsx's matching
// commandType-aware color/label. This is a deliberate architecture choice:
// those three used to be a separate, NON-persisted draw+dispatch mechanism
// (useGroundPhaseTool.js/GroundPhaseDrawLayer.jsx, now removed) whose drawn
// path only existed for as long as the backend mission's WebSocket stayed
// open — the moment a (typically SECONDS-long) Taxi/Takeoff/Climb leg
// completed and the backend closed that socket, the drawing vanished with
// nothing left to look at or select. Routing them through the SAME
// drawingStore-backed mechanism as every other route makes their visibility
// structurally independent of mission/telemetry state, exactly like Route.
//
// interactionModeKey: lets 4 independent tool instances (Route/Taxi/Takeoff/
// Climb) coexist without fighting over the same "DRAW_ROUTE" mode.
//
// onPathReady: Takeoff/Climb need ONE more piece of information collected
// via a confirmation modal (TakeoffBehaviorModal.jsx's post-liftoff
// behavior / ClimbAltitudeModal.jsx's target altitude) before the real
// engine.sendTakeoff/sendClimb call, which needs args this hook has no way
// to collect itself — so for those two, onFinish/sendToSelection persist
// the drawing (same as always) but hand the points to the caller instead of
// dispatching directly; the caller's modal confirm handler calls
// engine.sendTakeoff/sendClimb itself (their signatures need extra args —
// post-liftoff behavior / target altitude — this hook has no way to
// collect; MapWindow.jsx's onPathReady always provides a value for those
// two, so the branch below never actually needs to dispatch them itself).
// Taxi (and plain Route) have no such extra step and dispatch immediately.
function directDispatchFor(engine, commandType) {
  return commandType === "TAXI" ? engine.sendTaxi : engine.sendRoute;
}

const COMMAND_TYPE_NOUN = { TAXI: "Taxi", TAKEOFF: "Takeoff", CLIMB: "Climb" };

export function useRouteTool({
  drawingStore, interactionMode, toggle, setInteractionMode, engine, selection, formationRef, notify,
  geometryMode, enforceBoundaryRules, missionConstraints = {},
  commandType = null,
  interactionModeKey = "DRAW_ROUTE",
  onPathReady = null,
  // Taxi-only (bkz. MapWindow.jsx'in scheduledDrawRequest'i — Timeline'in
  // "Draw path on map…" secenegi): verilirse directDispatchFor(engine,
  // commandType) YERINE bu fonksiyon cagrilir, AYNI (waypoints, selectedIds,
  // formationMode, missionConstraints) imzasiyla — Taxi'nin cizimi hemen
  // gonderme YERINE bir Timeline task'i olarak kuyruklamasi gerektiginde
  // kullanilir. Takeoff/Climb bu ihtiyaci onPathReady uzerinden zaten kendi
  // modal onay handler'larinda (handleConfirmTakeoff/handleConfirmClimb)
  // cozer, bu parametreye gerek duymazlar.
  dispatchOverride = null,
}) {
  const [editingId, setEditingId] = useState(null);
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

  const noun = COMMAND_TYPE_NOUN[commandType] ?? "Route";

  // See useStableFilteredList.js — stable across unrelated (different-type
  // or different-record) store mutations, including every ~30Hz commit from
  // a zone/measurement/target being drag-edited elsewhere.
  const items = useStableFilteredList(drawingStore.drawings, isRouteOfCommandType(commandType));

  // useCallback so RouteDrawLayer.jsx (a React.memo'd, otherwise mostly-idle
  // layer) can actually skip re-rendering on an unrelated telemetry tick —
  // a plain inline function here would give it a fresh reference every
  // MapWindow render, defeating the memo before it runs. Same fix already
  // applied to useZoneTool.js/useTargetTool.js/useGcsTool.js.
  const onFinish = useCallback(async (waypoints) => {
    if (waypoints && waypoints.length >= 2) {
      drawingStore.add("route", waypoints, {
        name: "",
        altitudesM: waypoints.map(() => 0),
        altitudeDatum: HEIGHT_DATUM.EGM96_MSL,
        checkpointMode: missionConstraints.checkpointMode ?? DEFAULT_CHECKPOINT_MODE,
        checkpointCaptureRadiusM: missionConstraints.checkpointCaptureRadiusM
          ?? DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M,
        commandType,
      });
      if (commandType === null) {
        // Fire-and-forget the instant the route is drawn (before "Send Route"
        // is even pressed) — warms the backend's tile/terrain cache for this
        // corridor so the real /plan call below (or a later manual send)
        // isn't starting cold. Taxi/Takeoff/Climb skip this: they never go
        // through the backend corridor planner at all (ground_hugging/
        // gamma-clamped direct legs, see uav_adapter.py), so there's no
        // corridor cache to warm.
        prefetchRouteCorridor(waypoints.map(([lat, lon]) => ({ lat, lon }))).catch(() => {});
      }
    }
    setInteractionMode("NORMAL");

    if (commandType !== null && onPathReady) {
      // Takeoff/Climb: already persisted above; the real dispatch needs one
      // more piece of info collected via a confirmation modal (see this
      // file's onPathReady comment) — hand off instead of sending now.
      if (waypoints && waypoints.length >= 2) onPathReady(waypoints);
      return;
    }

    if (selection.selectedRef.current.size > 0) {
      if (routeSendInFlightRef.current) {
        notify(`${noun} saved, but not sent — a previous ${noun.toLowerCase()}-send is still being planned (this can take up to several minutes with restricted zones). Wait for it to finish, then use "Send Selected UAVs to This Route" from the Routes list.`);
        return;
      }
      routeSendInFlightRef.current = true;
      try {
        const effectiveMissionConstraints = normalizeMissionConstraints(missionConstraints);
        // Route alone pre-plans a SAFE path (backend corridor planner with a
        // client-side No-Fly-Zone-avoidance fallback) before sending — Taxi
        // (and Takeoff/Climb, though they never reach this branch — see
        // onPathReady above) skip it: sendTaxi's own dispatchToBackend
        // already computes zone-awareness itself, and running a ground leg
        // through the FLIGHT-envelope corridor planner would fight its
        // ground_hugging semantics rather than help them.
        let sendWaypoints = waypoints;
        if (commandType === null) {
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
          sendWaypoints = safe.waypoints;
        }
        const result = await (dispatchOverride ?? directDispatchFor(engine, commandType))(
          sendWaypoints,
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
      notify(`${noun} saved but not sent to any UAV (nothing was selected) — open it from the Routes list and use "Send Selected UAVs to This Route" to assign it later.`);
    }
  }, [
    drawingStore, setInteractionMode, selection, geometryMode, enforceBoundaryRules,
    engine, formationRef, missionConstraints, notify, commandType, onPathReady, noun, dispatchOverride,
  ]);

  // Kayıtlı/düzenlenen bir rotayı (RouteDetailsPanel — ters çevrilmiş veya
  // waypoint'leri elle değiştirilmiş hâliyle) seçili İHA'lara GÖNDERİR.
  // Kaydetme (drawingStore.update) sadece kalıcılığı sağlar, uçan filoya
  // hiçbir komut basmaz.
  const sendToSelection = useCallback(async (waypoints, routeConstraints = null) => {
    if (selection.selectedRef.current.size === 0 || !waypoints || waypoints.length < 2) return;
    if (commandType !== null && onPathReady) {
      // Same hand-off as onFinish above — the route is already saved (this
      // is re-sending an EXISTING drawingStore entry), only the dispatch
      // itself needs the modal's extra info.
      onPathReady(waypoints);
      return;
    }
    if (routeSendInFlightRef.current) {
      notify(`Not sent — a ${noun.toLowerCase()}-send is already being planned (this can take up to several minutes with restricted zones). Wait for it to finish before sending another.`);
      return;
    }
    routeSendInFlightRef.current = true;
    try {
      const effectiveMissionConstraints = normalizeMissionConstraints({
        ...missionConstraints,
        ...routeConstraints,
      });
      let sendWaypoints = waypoints;
      if (commandType === null) {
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
        sendWaypoints = safe.waypoints;
      }
      const result = await (dispatchOverride ?? directDispatchFor(engine, commandType))(
        sendWaypoints,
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
    engine, formationRef, missionConstraints, notify, commandType, onPathReady, noun, dispatchOverride,
  ]);

  const toggleDraw = useCallback(() => toggle(interactionModeKey), [toggle, interactionModeKey]);
  const onCancel = useCallback(() => setInteractionMode("NORMAL"), [setInteractionMode]);
  const closeEditing = useCallback(() => setEditingId(null), []);
  const save = useCallback((id, patch) => drawingStore.update(id, patch), [drawingStore]);

  return {
    items,
    active: interactionMode === interactionModeKey,
    toggleDraw,
    onFinish,
    onCancel,
    editing: editingId ? items.find(d => d.id === editingId) ?? null : null,
    edit: setEditingId,
    save,
    remove: drawingStore.remove,
    closeEditing,
    sendToSelection,
  };
}
