// hooks/useRouteTool.js
// Serbest çizim rota aracı: DRAW_ROUTE modu, çizim bitince kalıcılık (drawingStore)
// ile filoya gönderim (engine.sendRoute) birbirinden bağımsızdır — seçim boşken
// çizilen bir rota da kaydedilir (sonra atanmak üzere), sadece hiçbir İHA'ya
// gönderilmez ve bu durum `notify` ile kullanıcıya bildirilir.

import { useEffect, useState } from "react";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { useStableFilteredList } from "./useStableFilteredList.js";

const isRoute = (d) => d.type === "route";

export function useRouteTool({ drawingStore, interactionMode, toggle, setInteractionMode, engine, selection, formationRef, notify }) {
  const [editingId, setEditingId] = useState(null);
  // Seçim YOKKEN çizilip kaydedilen (bu yüzden otomatik gönderilmeyen) en son
  // rotanın id'si — RouteDrawLayer bu rotanın SON noktasında bir "Rotayı
  // Gönder" düğmesi gösterir (bkz. confirmPendingSend), böylece kullanıcı
  // Rota Detayları panelini açmadan, çizimin hemen ardından uçakları seçip
  // tek tıkla gönderebilir.
  const [pendingSendRouteId, setPendingSendRouteId] = useState(null);

  // See useStableFilteredList.js — stable across unrelated (different-type
  // or different-record) store mutations, including every ~30Hz commit from
  // a zone/measurement/target being drag-edited elsewhere.
  const items = useStableFilteredList(drawingStore.drawings, isRoute);

  // Yeni bir çizim başladığında (DRAW_ROUTE tekrar aktif olduğunda) önceki
  // rotanın "Gönder" düğmesi anlamsız kalır — temizlenir.
  useEffect(() => {
    if (interactionMode === "DRAW_ROUTE") setPendingSendRouteId(null);
  }, [interactionMode]);

  const onFinish = async (waypoints) => {
    let newId = null;
    if (waypoints && waypoints.length >= 2) {
      newId = drawingStore.add("route", waypoints, {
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
      notify("Route saved but not sent — select aircraft, then press \"Send Route\" at the route's endpoint.");
      setPendingSendRouteId(newId);
    }
  };

  // RouteDrawLayer'daki uçtaki "Rotayı Gönder" düğmesine basınca çalışır —
  // handleSendToSelection (RouteDetailsPanel) ile AYNI mantık, sadece panel
  // açmadan doğrudan haritadan tetiklenir.
  const confirmPendingSend = () => {
    if (!pendingSendRouteId) return;
    if (selection.selectedRef.current.size === 0) {
      notify("Select at least one aircraft first, then press \"Send Route\" again.");
      return;
    }
    const route = items.find(r => r.id === pendingSendRouteId);
    if (!route) { setPendingSendRouteId(null); return; }
    engine.sendRoute(route.coordinates, selection.selectedRef.current, formationRef.current);
    selection.clearSelection();
    setPendingSendRouteId(null);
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
    pendingSendRouteId,
    confirmPendingSend,
  };
}
