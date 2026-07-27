// hooks/useRouteTool.js
// Serbest çizim rota aracı: DRAW_ROUTE modu, çizim bitince kalıcılık (drawingStore)
// ile filoya gönderim (engine.sendRoute) birbirinden bağımsızdır. Çizimi
// tamamlamak rotayı yalnızca kaydeder; uçak seçili olsa bile dispatch, uç
// noktadaki açık "Send Route" onayından önce yapılmaz.

import { useEffect, useMemo, useState } from "react";

export function useRouteTool({ drawingStore, interactionMode, toggle, setInteractionMode, engine, selection, formationRef, notify }) {
  const [editingId, setEditingId] = useState(null);
  // Henüz kullanıcı onayıyla gönderilmemiş en son rotanın id'si — RouteDrawLayer
  // bu rotanın SON noktasında bir "Send Route" düğmesi gösterir (bkz.
  // confirmPendingSend). Seçim çizimden önce veya sonra yapılabilir.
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
      newId = drawingStore.add("route", waypoints, {
        name: "",
        altitudesM: waypoints.map(() => 0),
        checkpointMode: "PASS_THROUGH",
        checkpointCaptureRadiusM: 250,
        showDraft: true,
      });
    }
    // Finishing a multi-stop drawing only completes the route geometry; it is
    // not permission to dispatch aircraft. Keep the selection intact and show
    // the endpoint confirmation button in both selected/unselected cases.
    if (newId) setPendingSendRouteId(newId);
    notify(selection.selectedRef.current.size > 0
      ? "Route ready — press \"Send Route\" at the route's endpoint to dispatch the selected aircraft."
      : "Route saved — select aircraft, then press \"Send Route\" at the route's endpoint.");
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
    engine.sendRoute(route.coordinates, selection.selectedRef.current, formationRef.current, route.properties);
    // This dashed line is only the operator's checkpoint input. After dispatch,
    // hide it so it cannot cover the actual model-predicted follower path.
    // The stored drawing remains available for editing and export.
    drawingStore.update(route.id, {
      properties: { showDraft: false, dispatchedAt: Date.now() },
    });
    selection.clearSelection();
    setPendingSendRouteId(null);
  };

  // Kayıtlı/düzenlenen bir rotayı (RouteDetailsPanel — ters çevrilmiş veya
  // waypoint'leri elle değiştirilmiş hâliyle) seçili İHA'lara GÖNDERİR.
  // Kaydetme (drawingStore.update) sadece kalıcılığı sağlar, uçan filoya
  // hiçbir komut basmaz.
  const sendToSelection = (waypoints, routeProperties = {}, routeId = null) => {
    if (selection.selectedRef.current.size === 0 || !waypoints || waypoints.length < 2) return;
    engine.sendRoute(waypoints, selection.selectedRef.current, formationRef.current, routeProperties);
    if (routeId) {
      drawingStore.update(routeId, {
        properties: { showDraft: false, dispatchedAt: Date.now() },
      });
    }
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
