// hooks/useRouteTool.js
// Serbest çizim rota aracı: DRAW_ROUTE modu, çizim bitince kalıcılık (drawingStore)
// ile filoya gönderim (engine.sendRoute) birbirinden bağımsızdır — seçim boşken
// çizilen bir rota da kaydedilir (sonra atanmak üzere), sadece hiçbir İHA'ya
// gönderilmez ve bu durum `notify` ile kullanıcıya bildirilir.

import { useState } from "react";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { useStableFilteredList } from "./useStableFilteredList.js";

const isRoute = (d) => d.type === "route";

export function useRouteTool({ drawingStore, interactionMode, toggle, setInteractionMode, engine, selection, formationRef, notify }) {
  const [editingId, setEditingId] = useState(null);

  // See useStableFilteredList.js — stable across unrelated (different-type
  // or different-record) store mutations, including every ~30Hz commit from
  // a zone/measurement/target being drag-edited elsewhere.
  const items = useStableFilteredList(drawingStore.drawings, isRoute);

  const onFinish = async (waypoints) => {
    if (waypoints && waypoints.length >= 2) {
      drawingStore.add("route", waypoints, {
        name: "",
        altitudesM: waypoints.map(() => 0),
        altitudeDatum: HEIGHT_DATUM.EGM96_MSL,
      });
    }
    setInteractionMode("NORMAL");
    if (selection.selectedRef.current.size > 0) {
      const result = await engine.sendRoute(waypoints, selection.selectedRef.current, formationRef.current);
      if (result?.ok === false) notify(result.error);
      else selection.clearSelection();
    } else {
      // Sessizce hiçbir şey olmaması ("uçaklar rotayı takip etmiyor" şikayeti)
      // kafa karıştırıcıydı — seçim yokken çizilen rotanın SADECE kaydedildiğini,
      // hiçbir İHA'ya gönderilmediğini açıkça bildir.
      notify("Route saved but not sent to any UAV (nothing was selected) — open it from the Routes list and use \"Send Selected UAVs to This Route\" to assign it later.");
    }
  };

  // Kayıtlı/düzenlenen bir rotayı (RouteDetailsPanel — ters çevrilmiş veya
  // waypoint'leri elle değiştirilmiş hâliyle) seçili İHA'lara GÖNDERİR.
  // Kaydetme (drawingStore.update) sadece kalıcılığı sağlar, uçan filoya
  // hiçbir komut basmaz.
  const sendToSelection = async (waypoints) => {
    if (selection.selectedRef.current.size === 0 || !waypoints || waypoints.length < 2) return;
    const result = await engine.sendRoute(waypoints, selection.selectedRef.current, formationRef.current);
    if (result?.ok === false) notify(result.error);
    else selection.clearSelection();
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
