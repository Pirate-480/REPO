// hooks/useRouteTool.js
// Serbest çizim rota aracı: DRAW_ROUTE modu, çizim bitince kalıcılık (drawingStore)
// ile filoya gönderim (engine.sendRoute) birbirinden bağımsızdır — seçim boşken
// çizilen bir rota da kaydedilir (sonra atanmak üzere), sadece hiçbir İHA'ya
// gönderilmez ve bu durum `notify` ile kullanıcıya bildirilir.

import { useCallback, useState } from "react";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { useStableFilteredList } from "./useStableFilteredList.js";
import { buildAvoidingRoute } from "../engine/geometry.js";
import { drawingSegmentIntersectsPolygon } from "../engine/drawingGeometry.js";
import { ZONE_KIND, zoneKindOf } from "../config/zoneKinds.js";

const isRoute = (d) => d.type === "route";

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

export function useRouteTool({
  drawingStore, interactionMode, toggle, setInteractionMode, engine, selection, formationRef, notify,
  geometryMode, enforceBoundaryRules,
}) {
  const [editingId, setEditingId] = useState(null);

  // See useStableFilteredList.js — stable across unrelated (different-type
  // or different-record) store mutations, including every ~30Hz commit from
  // a zone/measurement/target being drag-edited elsewhere.
  const items = useStableFilteredList(drawingStore.drawings, isRoute);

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
      });
    }
    setInteractionMode("NORMAL");
    if (selection.selectedRef.current.size > 0) {
      const safe = avoidRestrictedZones(waypoints, drawingStore.drawings, geometryMode, enforceBoundaryRules);
      if (safe.blocked) {
        notify("Route saved but not sent: no clear path around a No-Fly Zone could be planned within the detour budget.");
        return;
      }
      const result = await engine.sendRoute(safe.waypoints, selection.selectedRef.current, formationRef.current);
      if (result?.ok === false) notify(result.error);
      else selection.clearSelection();
    } else {
      // Sessizce hiçbir şey olmaması ("uçaklar rotayı takip etmiyor" şikayeti)
      // kafa karıştırıcıydı — seçim yokken çizilen rotanın SADECE kaydedildiğini,
      // hiçbir İHA'ya gönderilmediğini açıkça bildir.
      notify("Route saved but not sent to any UAV (nothing was selected) — open it from the Routes list and use \"Send Selected UAVs to This Route\" to assign it later.");
    }
  }, [drawingStore, setInteractionMode, selection, geometryMode, enforceBoundaryRules, engine, formationRef, notify]);

  // Kayıtlı/düzenlenen bir rotayı (RouteDetailsPanel — ters çevrilmiş veya
  // waypoint'leri elle değiştirilmiş hâliyle) seçili İHA'lara GÖNDERİR.
  // Kaydetme (drawingStore.update) sadece kalıcılığı sağlar, uçan filoya
  // hiçbir komut basmaz.
  const sendToSelection = useCallback(async (waypoints) => {
    if (selection.selectedRef.current.size === 0 || !waypoints || waypoints.length < 2) return;
    const safe = avoidRestrictedZones(waypoints, drawingStore.drawings, geometryMode, enforceBoundaryRules);
    if (safe.blocked) {
      notify("Route not sent: no clear path around a No-Fly Zone could be planned within the detour budget.");
      return;
    }
    const result = await engine.sendRoute(safe.waypoints, selection.selectedRef.current, formationRef.current);
    if (result?.ok === false) notify(result.error);
    else selection.clearSelection();
  }, [selection, drawingStore, geometryMode, enforceBoundaryRules, engine, formationRef, notify]);

  const toggleDraw = useCallback(() => toggle("DRAW_ROUTE"), [toggle]);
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
  };
}
