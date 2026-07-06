// hooks/useMapInteractions.js
// MapWindow'un MapLasso ile paylaştığı etkileşim ref'lerini (hedefe gönder,
// hover-select, uçak/hedef/bölge/rota tıklaması, ölçüm menüsü, araç iptali,
// orta çift-tık menüsü açma) ve bunlara bağlı state'i (fare koordinatı, orta
// çift-tık menüsü, ölçüm silme menüsü) tek bir yerde toplar. Ref'ler MapLasso'ya
// sabit kimlikli geçilir (bkz. MapLasso.jsx — "ref'ler bağımlılık gerektirmez"),
// gerçek mantık her render'da .current üzerinden güncellenir.

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng } from "../engine/cesiumInteraction.js";

export function useMapInteractions({
  viewer, engine, selection, formationRef,
  setInteractionMode, setEditingTargetId, setEditingZoneId, setEditingRouteId,
  setTargetCoord,
}) {
  const [mouseCoord, setMouseCoord] = useState(null);
  const [contextMenu, setContextMenu] = useState(null); // orta çift-tık menüsü — {x,y,latlng} | null
  const [measureContextMenu, setMeasureContextMenu] = useState(null); // ölçüm sağ-tık silme menüsü — {id,x,y} | null
  const [hoveredTargetId, setHoveredTargetId] = useState(null); // fare bir Hedef'in üzerindeyken o hedefin id'si — TargetGoToButton.jsx'i besler

  // ── Fare imleci altındaki koordinat — alt bilgi çubuğunda gösterilir ────
  useEffect(() => {
    if (!viewer) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction((e) => {
      const ll = pickGroundLatLng(viewer, e.endPosition);
      if (ll) setMouseCoord(ll);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer]);

  // ── Orta tık hedef gönderme ────────────────────────────────
  const onTargetRef = useRef(null);
  onTargetRef.current = ([lat, lng]) => {
    if (selection.selectedRef.current.size === 0) return;
    engine.sendToTarget([lat, lng], selection.selectedRef.current, formationRef.current);
    setTargetCoord([lat, lng]);
    selection.clearSelection();
  };

  // MapLasso'nun bounding-box seçiminden gelen sonuç — İHA'lar mevcut seçime
  // EKLENİR (üzerine yazmaz, art arda birkaç kutu tek seçime toplanabilir);
  // kutunun yakaladığı bir hedef/bölge/rota varsa (İHA olsun ya da olmasın)
  // o türün detay paneli açılır — kutu, tek bir noktaya isabet ettirmesi
  // gereken tıklamadan daha "affedici" bir seçim aracı olarak da çalışır.
  const onBoxSelectRef = useRef(null);
  onBoxSelectRef.current = ({ aircraftIds, targetId, zoneId, routeId } = {}) => {
    if (aircraftIds && aircraftIds.length) {
      const next = new Set(selection.selectedRef.current);
      aircraftIds.forEach(id => next.add(id));
      selection.applySelection(next);
    }
    if (targetId != null) setEditingTargetId(targetId);
    else if (zoneId != null) setEditingZoneId(zoneId);
    else if (routeId != null) setEditingRouteId(routeId);
  };

  const onAircraftClickRef = useRef(selection.toggleAircraft);
  onAircraftClickRef.current = (id) => selection.toggleAircraft(id);

  const onSelectTargetRef = useRef(null);
  onSelectTargetRef.current = (id) => setEditingTargetId(id);

  const onSelectZoneRef = useRef(null);
  onSelectZoneRef.current = (id) => setEditingZoneId(id);

  const onSelectRouteRef = useRef(null);
  onSelectRouteRef.current = (id) => setEditingRouteId(id);

  const onMeasurementContextRef = useRef(null);
  onMeasurementContextRef.current = (id, screenPos) =>
    setMeasureContextMenu({ id, x: screenPos.x, y: screenPos.y });

  // ── Sağ tık: aktif harita aracını iptal et, seçili HA'ları temizle ve
  // "Seç" aracını YENİDEN AÇ — kullanıcı sağ tıkla iptal ettikten sonra
  // tekrar "Seç" butonuna basmak zorunda kalmamalı, sağ tık zaten "toparla ve
  // seçime devam et" niyetini taşıyor. (DRAW_* bir araç açıkken de aynı
  // şekilde davranır: önce o aracı kapatır, sonra Seç'i açar.)
  const onCancelToolRef = useRef(null);
  onCancelToolRef.current = () => {
    setInteractionMode("SELECT");
    selection.clearSelection();
  };

  // ── Orta çift tık: tıklanan noktada eylem menüsü aç ──────────
  const onOpenContextMenuRef = useRef(null);
  onOpenContextMenuRef.current = (screenPos, latlng) => {
    setContextMenu({ x: screenPos.x, y: screenPos.y, latlng });
  };

  // ── Hedef hover — TargetGoToButton.jsx'in ne zaman görüneceğini besler ──
  const onTargetHoverRef = useRef(null);
  onTargetHoverRef.current = (id) => setHoveredTargetId(id);

  // ── Hedefe varan uçakların seçimini otomatik temizle ─────
  useEffect(() => {
    return engine.subscribe((event) => {
      if (!event?.arrivedIds?.length) return;
      const current = selection.selectedRef.current;
      if (current.size === 0) return;
      const next = new Set(current);
      let changed = false;
      event.arrivedIds.forEach(id => { if (next.delete(id)) changed = true; });
      if (changed) selection.applySelection(next);
    });
  }, [engine, selection]);

  return {
    mouseCoord,
    onTargetRef, onBoxSelectRef, onAircraftClickRef,
    onSelectTargetRef, onSelectZoneRef, onSelectRouteRef,
    onMeasurementContextRef, onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef,
    contextMenu, setContextMenu,
    measureContextMenu, setMeasureContextMenu,
    hoveredTargetId,
  };
}
