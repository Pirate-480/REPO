// hooks/useRouteTool.js
// Serbest çizim rota aracı: DRAW_ROUTE modu, çizim bitince kalıcılık (drawingStore)
// ile filoya gönderim (engine.sendRoute) birbirinden bağımsızdır — seçim boşken
// çizilen bir rota da kaydedilir (sonra atanmak üzere), sadece hiçbir İHA'ya
// gönderilmez ve bu durum `notify` ile kullanıcıya bildirilir.

import { useMemo, useState } from "react";

export function useRouteTool({ drawingStore, interactionMode, toggle, setInteractionMode, engine, selection, formationRef, notify }) {
  const [editingId, setEditingId] = useState(null);

  // Memoized against the stable `drawings` array — see useZoneTool.js's
  // comment on the same pattern (fixes RouteDrawLayer re-creating every
  // route entity on every ~200ms telemetry tick).
  const items = useMemo(
    () => drawingStore.drawings.filter(d => d.type === "route"),
    [drawingStore.drawings],
  );

  const onFinish = (waypoints) => {
    if (waypoints && waypoints.length >= 2) {
      drawingStore.add("route", waypoints, { name: "", altitudesM: waypoints.map(() => 0) });
    }
    if (selection.selectedRef.current.size > 0) {
      engine.sendRoute(waypoints, selection.selectedRef.current, formationRef.current);
      selection.clearSelection();
    } else {
      // Sessizce hiçbir şey olmaması ("uçaklar rotayı takip etmiyor" şikayeti)
      // kafa karıştırıcıydı — seçim yokken çizilen rotanın SADECE kaydedildiğini,
      // hiçbir İHA'ya gönderilmediğini açıkça bildir.
      notify("Route saved but not sent to any UAV (nothing was selected) — open it from the Routes list and use \"Send Selected UAVs to This Route\" to assign it later.");
    }
    setInteractionMode("NORMAL");
  };

  // Kayıtlı/düzenlenen bir rotayı (RouteDetailsPanel — ters çevrilmiş veya
  // waypoint'leri elle değiştirilmiş hâliyle) seçili İHA'lara GÖNDERİR.
  // Kaydetme (drawingStore.update) sadece kalıcılığı sağlar, uçan filoya
  // hiçbir komut basmaz.
  const sendToSelection = (waypoints) => {
    if (selection.selectedRef.current.size === 0 || !waypoints || waypoints.length < 2) return;
    engine.sendRoute(waypoints, selection.selectedRef.current, formationRef.current);
    selection.clearSelection();
  };

  return {
    items,
    active: interactionMode === "DRAW_ROUTE",
    toggleDraw: () => toggle("DRAW_ROUTE"),
    onFinish,
    onCancel: () => setInteractionMode("NORMAL"),
    editing: editingId ? items.find(d => d.id === editingId) ?? null : null,
    edit: setEditingId,
    save: (id, patch) => drawingStore.update(id, patch),
    remove: drawingStore.remove,
    closeEditing: () => setEditingId(null),
    sendToSelection,
  };
}
