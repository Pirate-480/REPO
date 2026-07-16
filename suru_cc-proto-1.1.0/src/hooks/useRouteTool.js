// hooks/useRouteTool.js
// Serbest çizim rota aracı: DRAW_ROUTE modu, çizim bitince kalıcılık (drawingStore)
// ile filoya gönderim (engine.sendRoute) birbirinden bağımsızdır — seçim boşken
// çizilen bir rota da kaydedilir (sonra atanmak üzere), sadece hiçbir İHA'ya
// gönderilmez ve bu durum `notify` ile kullanıcıya bildirilir.

import { useEffect, useMemo, useState } from "react";

export function useRouteTool({ drawingStore, interactionMode, toggle, setInteractionMode, engine, selection, formationRef, notify }) {
  const [editingId, setEditingId] = useState(null);
  // Seçim YOKKEN çizilip kaydedilen (bu yüzden otomatik gönderilmeyen) en son
  // rotanın id'si — RouteDrawLayer bu rotanın SON noktasında bir "Rotayı
  // Gönder" düğmesi gösterir (bkz. confirmPendingSend), böylece kullanıcı
  // Rota Detayları panelini açmadan, çizimin hemen ardından uçakları seçip
  // tek tıkla gönderebilir.
  const [pendingSendRouteId, setPendingSendRouteId] = useState(null);

  // useMemo ŞART: filter() her çağrıda yeni bir dizi referansı üretir —
  // memoize edilmezse RouteDrawLayer'ın entity-rebuild efekti (routes
  // referansına bağlı) MapWindow'un her throttled re-render'ında (bkz.
  // useThrottledSnapshot, ~5Hz) yeniden tetiklenir ve TÜM waypoint noktaları
  // silinip yeniden kurulur — "yanıp sönme/büyüyüp küçülme" şikayetinin kök
  // nedeni buydu.
  const items = useMemo(
    () => drawingStore.drawings.filter(d => d.type === "route"),
    [drawingStore.drawings]
  );

  // Yeni bir çizim başladığında (DRAW_ROUTE tekrar aktif olduğunda) önceki
  // rotanın "Gönder" düğmesi anlamsız kalır — temizlenir.
  useEffect(() => {
    if (interactionMode === "DRAW_ROUTE") setPendingSendRouteId(null);
  }, [interactionMode]);

  const onFinish = (waypoints) => {
    let newId = null;
    if (waypoints && waypoints.length >= 2) {
      newId = drawingStore.add("route", waypoints, { name: "", altitudesM: waypoints.map(() => 0) });
    }
    if (selection.selectedRef.current.size > 0) {
      engine.sendRoute(waypoints, selection.selectedRef.current, formationRef.current);
      selection.clearSelection();
    } else {
      // Sessizce hiçbir şey olmaması ("uçaklar rotayı takip etmiyor" şikayeti)
      // kafa karıştırıcıydı — seçim yokken çizilen rotanın SADECE kaydedildiğini,
      // hiçbir İHA'ya gönderilmediğini açıkça bildir.
      notify("Route saved but not sent — select aircraft, then press \"Send Route\" at the route's endpoint.");
      setPendingSendRouteId(newId);
    }
    setInteractionMode("NORMAL");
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
    pendingSendRouteId,
    confirmPendingSend,
  };
}
