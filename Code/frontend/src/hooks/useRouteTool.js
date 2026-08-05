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
  normalizeMissionConstraints,
} from "../config/missionConstraints.js";
import { useStableFilteredList } from "./useStableFilteredList.js";
import { buildAvoidingRoute } from "../engine/geometry.js";
import { drawingSegmentIntersectsPolygon } from "../engine/drawingGeometry.js";
import { ZONE_KIND, zoneKindOf } from "../config/zoneKinds.js";
import { prefetchRouteCorridor } from "@proxy/backendMissionClient.js";

// commandType tag distinguishes a plain Route (null) from a Taxi/Takeoff/
// Climb drawing sharing the SAME drawingStore "route" type (see this file's
// commandType comment further down) — each tool instance only considers its
// OWN drawings, so a Taxi drawing never shows up as a plain Route's "items".
const isRouteOfCommandType = (commandType) => (d) => (
  d.type === "route" && (d.properties?.commandType ?? null) === commandType
);

// Expands a route's own waypoints with detour points around any No-Fly Zone
// a leg would otherwise cut through — the safe-area avoidance algorithm
// itself (buildAvoidingRoute/routeAroundZones in engine/geometry.js) already
// existed and was fully tested, just never called from anywhere. Only the
// waypoints actually SENT to the aircraft (the MAVLink mission upload) get
// the detour; the stored/displayed route stays exactly what the operator
// drew. Returns `{ waypoints: null, blocked: true }` if no valid detour fits
// within budget — the caller must not silently send a route that cuts
// through a zone.
//
// Client-side, no network round trip — the REAL dispatch below (a single
// /plan call, see dispatchToBackend in useBackendTelemetryEngine.js) already
// runs its own terrain-aware corridor search against the SAME restricted
// zones and would avoid them on its own; this is a cheap, same-tick pre-
// check that catches an obviously-blocked route before spending a dispatch
// on it, not a substitute for the backend's own avoidance.
//
// This used to be preceded by planRouteWithBackend/planSafeRoute (removed):
// a SEPARATE, full backend /plan round trip run purely to get a pre-avoided
// polyline, whose result was then fed BACK IN as the waypoints for the REAL
// dispatch's OWN /plan call — two full backend mission plans (two terrain-
// aware A* searches, two SwarmEngine allocations, one of them immediately
// discarded) for one "send route" action ("it sends the route, then sends
// another package with all the route's points plus the zones in the
// bounding box"). The real dispatch call already receives the raw drawn
// waypoints AND restricted_areas and plans avoidance itself in that ONE
// call — the separate pre-planning pass was redundant work, not extra
// safety, and is gone.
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
        // Route alone runs the client-side No-Fly-Zone pre-check (see
        // avoidRestrictedZones's own comment) before sending — Taxi (and
        // Takeoff/Climb, though they never reach this branch — see
        // onPathReady above) skip it: sendTaxi's own dispatchToBackend
        // already computes zone-awareness itself, and running a ground leg
        // through the FLIGHT-envelope corridor planner would fight its
        // ground_hugging semantics rather than help them.
        let sendWaypoints = waypoints;
        if (commandType === null) {
          const safe = avoidRestrictedZones(waypoints, drawingStore.drawings, geometryMode, enforceBoundaryRules);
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
        const safe = avoidRestrictedZones(waypoints, drawingStore.drawings, geometryMode, enforceBoundaryRules);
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
