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
import { sampleTerrainHeight, TERRAIN_SAMPLE_STATUS } from "../engine/terrainSampling.js";
import { INTERACTION_CONFIG } from "../config/index.js";

export function useMapInteractions({
  viewer, engine, selection, formationRef,
  setInteractionMode, setEditingTargetId, setEditingZoneId, setEditingRouteId, setEditingMeasurementId = () => {},
  setEditingGcsId = () => {},
  setSelectedAirportId = () => {},
  onInspectAircraft = () => {},
  setTargetCoord, setExpanderOpen = () => {},
}) {
  const [mouseCoord, setMouseCoord] = useState(null);
  const [mouseTerrainSample, setMouseTerrainSample] = useState(null);
  const [mouseElevation, setMouseElevation] = useState(null); // metre | null ("mevcut değil" — bkz. UI-004)
  const [contextMenu, setContextMenu] = useState(null); // orta çift-tık menüsü — {x,y,latlng} | null
  const [measureContextMenu, setMeasureContextMenu] = useState(null); // ölçüm sağ-tık silme menüsü — {id,x,y} | null
  const [hoveredTargetId, setHoveredTargetId] = useState(null); // fare bir Hedef'in üzerindeyken o hedefin id'si — TargetGoToButton.jsx'i besler
  const [hoveredMarkerId, setHoveredMarkerId] = useState(null);
  const [hoveredShape, setHoveredShape] = useState(null); // {kind, rawId} | null — fare bir rota/bölge/ölçüm üzerindeyken (seçili olsun olmasın) — GoToPointButton'ı besler

  // ── Fare imleci altındaki koordinat — alt bilgi çubuğunda gösterilir ────
  // ÖNEMLİ (orta-tık sürükleme sırasındaki titreme/jitter'ın kök nedeni):
  // Cesium MOUSE_MOVE'u HER ham tarayıcı mousemove olayında ateşler — bu
  // handler THROTTLE'SIZ bırakılırsa her olayda bir pickEllipsoid + arazi
  // yüksekliği örneklemesi VE İKİ React state güncellemesi (dolayısıyla
  // MapWindow'un yeniden render'ı) çalıştırılır. usePointerActions.js'in kendi
  // MOUSE_MOVE yorumunda BELGELENEN aynı anti-pattern: yüksek-anket-hızlı fare
  // olayları saniyede yüzlerce kez ateşleyebilir; her birinde ağır iş + state
  // güncellemesi yapmak, TAM ORTA-TIK SÜRÜKLEME sırasında usePointerActions'ın
  // KENDİ postRender-batched pan güncellemesiyle aynı ana thread'i paylaşarak
  // rekabet eder ve haritanın kayması "titreyerek" görünür. Çözüm AYNI desen:
  // gerçek pick+setState PRD'nin panel-metni yenileme hızıyla (≈5Hz/200ms —
  // bkz. TEL-003/UAV-004) tutarlı biçimde throttle'lanır; ham mousemove
  // olayının kendisi hâlâ her zaman gelir ama çoğu olay hiçbir iş yapmadan atlanır.
  useEffect(() => {
    if (!viewer) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    let lastReadoutAt = 0;
    let requestSequence = 0;
    const CURSOR_READOUT_THROTTLE_MS = INTERACTION_CONFIG.cursorReadoutThrottleMs; // ≈5Hz — bkz. yukarıdaki not
    handler.setInputAction((e) => {
      const now = performance.now();
      if (now - lastReadoutAt < CURSOR_READOUT_THROTTLE_MS) return;
      lastReadoutAt = now;
      // CURSOR ve ALT AYNI ışın-arazi kesişiminden gelir (bkz.
      // pickGroundLatLngWithElevation'ın yorumu) — gerçek arazi vurulamadıysa
      // ALT kasıtlı olarak null'dır, UI bunu "—" gösterir (yanlış/tutarsız bir
      // rakım göstermek yerine).
      const coordinate = pickGroundLatLng(viewer, e.endPosition);
      if (!coordinate) return;
      const requestId = ++requestSequence;
      setMouseCoord(coordinate);
      setMouseElevation(null);
      setMouseTerrainSample({ status: TERRAIN_SAMPLE_STATUS.PENDING, coordinate });
      sampleTerrainHeight(viewer, coordinate).then(sample => {
        if (requestId !== requestSequence) return;
        setMouseTerrainSample(sample);
        setMouseElevation(Number.isFinite(sample.orthometricHeightMeters)
          ? sample.orthometricHeightMeters
          : null);
      });
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => {
      requestSequence += 1;
      handler.destroy();
    };
  }, [viewer]);

  // ── Orta tık hedef gönderme ────────────────────────────────
  const onTargetRef = useRef(null);
  onTargetRef.current = async ([lat, lng]) => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.sendToTarget([lat, lng], selection.selectedRef.current, formationRef.current);
    if (result?.ok === false) return;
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

  // Plain click replaces the selection with just this one aircraft (standard
  // "click an item = select only it" convention — matches SEL-001/US-OPR
  // expectations, and is what "left-click selects one plane" actually needs).
  // Ctrl/Cmd (or Shift) held during the click instead toggles this aircraft
  // into/out of whatever's already selected — the deliberate multi-select
  // gesture, box-drag being the other one. See useLeftClickTool.js's modifier
  // tracking for how `additive` gets determined.
  const onAircraftClickRef = useRef(null);
  onAircraftClickRef.current = (id, additive = false) => {
    if (additive) selection.toggleAircraft(id);
    else {
      selection.selectAircraft(id);
      onInspectAircraft(id);
    }
  };

  // Clicking an aircraft-cluster badge (AircraftLayer.jsx) selects ALL of
  // its members at once — plain click REPLACES the selection (selectMany),
  // Ctrl/Cmd/Shift ADDS/REMOVES the whole group from whatever's already
  // selected (toggleMany), mirroring onAircraftClickRef's single-aircraft
  // convention exactly. Opening a detail view needs no separate "cluster
  // detail panel" — UnitDetailsPanel.jsx already renders its own multi-
  // select summary whenever more than one aircraft is selected.
  const onClusterClickRef = useRef(null);
  onClusterClickRef.current = (memberIds, additive = false) => {
    if (additive) selection.toggleMany(memberIds);
    else selection.selectMany(memberIds);
  };

  // Clicking an airport selects it (persistent tooltip — see
  // AirportLayer.jsx) — a second click on the SAME airport toggles it back
  // off, so clicking it again is how you dismiss the tooltip without having
  // to click empty space or hit Escape.
  const onAirportClickRef = useRef(null);
  onAirportClickRef.current = (id) => {
    setSelectedAirportId(current => current === id ? null : id);
  };

  const onSelectTargetRef = useRef(null);
  onSelectTargetRef.current = (id) => setEditingTargetId(id);

  const onSelectZoneRef = useRef(null);
  onSelectZoneRef.current = (id) => setEditingZoneId(id);

  const onSelectRouteRef = useRef(null);
  onSelectRouteRef.current = (id) => setEditingRouteId(id);

  const onSelectMeasurementRef = useRef(null);
  onSelectMeasurementRef.current = (id) => setEditingMeasurementId(id);

  const onSelectGcsRef = useRef(null);
  onSelectGcsRef.current = (id) => setEditingGcsId(id);

  const onMeasurementContextRef = useRef(null);
  onMeasurementContextRef.current = (id, screenPos) =>
    setMeasureContextMenu({ id, x: screenPos.x, y: screenPos.y });

  // ── Sağ tık: aktif harita aracını iptal et, seçili HA'ları temizle ve
  // "Seç" aracını YENİDEN AÇ — kullanıcı sağ tıkla iptal ettikten sonra
  // tekrar "Seç" butonuna basmak zorunda kalmamalı, sağ tık zaten "toparla ve
  // seçime devam et" niyetini taşıyor. (DRAW_* bir araç açıkken de aynı
  // şekilde davranır: önce o aracı kapatır, sonra Seç'i açar.) Expander
  // (Zaman Çizelgesi) interactionMode'dan bağımsız kendi state'i olduğundan
  // (SidePanel'in "active" mantığına göre değil, MapWindow'un expanderOpen'ına
  // göre açık/kapalı) aynı "toparla" niyetiyle burada ayrıca kapatılır.
  const onCancelToolRef = useRef(null);
  onCancelToolRef.current = () => {
    setInteractionMode("SELECT");
    selection.clearSelection();
    setExpanderOpen(false);
  };

  // ── Orta çift tık: tıklanan noktada eylem menüsü aç ──────────
  const onOpenContextMenuRef = useRef(null);
  onOpenContextMenuRef.current = (screenPos, latlng) => {
    setContextMenu({ x: screenPos.x, y: screenPos.y, latlng });
  };

  // ── Hedef hover — TargetGoToButton.jsx'in ne zaman görüneceğini besler ──
  const onTargetHoverRef = useRef(null);
  onTargetHoverRef.current = (id) => setHoveredTargetId(id);
  const onMarkerHoverRef = useRef(null);
  onMarkerHoverRef.current = (id) => setHoveredMarkerId(id);
  const onShapeHoverRef = useRef(null);
  onShapeHoverRef.current = (shape) => setHoveredShape(shape);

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
    mouseCoord, mouseElevation, mouseTerrainSample,
    onTargetRef, onBoxSelectRef, onAircraftClickRef, onClusterClickRef, onAirportClickRef,
    onSelectTargetRef, onSelectZoneRef, onSelectRouteRef, onSelectMeasurementRef, onSelectGcsRef,
    onMeasurementContextRef, onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef, onMarkerHoverRef, onShapeHoverRef,
    contextMenu, setContextMenu,
    measureContextMenu, setMeasureContextMenu,
    hoveredTargetId, hoveredMarkerId, hoveredShape,
  };
}
