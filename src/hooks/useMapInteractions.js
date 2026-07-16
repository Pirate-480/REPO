// hooks/useMapInteractions.js
// MapWindow'un MapLasso ile paylaştığı etkileşim ref'lerini (hedefe gönder,
// hover-select, uçak/hedef/bölge/rota tıklaması, ölçüm menüsü, araç iptali,
// orta çift-tık menüsü açma) ve bunlara bağlı state'i (fare koordinatı, orta
// çift-tık menüsü, ölçüm silme menüsü) tek bir yerde toplar. Ref'ler MapLasso'ya
// sabit kimlikli geçilir (bkz. MapLasso.jsx — "ref'ler bağımlılık gerektirmez"),
// gerçek mantık her render'da .current üzerinden güncellenir.

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLngWithElevation, classifyEntityId } from "../engine/cesiumInteraction.js";

// Yer İşareti hover temizleme gecikmesi — bkz. hoveredMarkerId'nin dosya içi
// yorumu: pick'in ~200ms'lik throttle penceresinde bir kare "es geçmesi"
// (komşu piksel/entity sınırı) butonun anında kaybolup geri gelmesine
// (titreme) yol açmasın diye, hover kaybı hemen değil bu gecikmeyle uygulanır.
// (Hedef hover'ı artık BURADA değil — bkz. onTargetHoverRef — usePointerActions.js'in
// kendi piksel-mesafe tabanlı, daha az titrek hover mekanizmasını kullanıyor.)
const HOVER_CLEAR_DELAY_MS = 150;

export function useMapInteractions({
  viewer, engine, selection, formationRef,
  setInteractionMode, setEditingTargetId, setEditingZoneId, setEditingRouteId, setEditingMeasurementId = () => {},
  setSelectedAirportId = () => {},
  onInspectAircraft = () => {},
  setTargetCoord, setExpanderOpen = () => {},
}) {
  const [mouseCoord, setMouseCoord] = useState(null);
  const [mouseElevation, setMouseElevation] = useState(null); // metre | null ("mevcut değil" — bkz. UI-004)
  const [contextMenu, setContextMenu] = useState(null); // orta çift-tık menüsü — {x,y,latlng} | null
  const [measureContextMenu, setMeasureContextMenu] = useState(null); // ölçüm sağ-tık silme menüsü — {id,x,y} | null
  // TIKLANAN yer işareti/rota — Marker/Route Go-To butonlarını besleyen,
  // tıklama tabanlı sabit bir "sabitle" yolu (bkz. onMarkerGoToClickRef/
  // onRouteGoToClickRef). Hedef (target) artık BUNUN dışında — o artık SAF
  // HOVER tabanlı (bkz. onTargetHoverRef), tıklama fallback'i gerekmiyor.
  const [clickedMarkerId, setClickedMarkerId] = useState(null);
  // Kaydedilmiş bir ROTAYA tıklanınca beliren "Rotayı Git" butonu — Yer
  // İşareti ile AYNI tıklama-tabanlı desen (bkz. onRouteGoToClickRef). Bunun
  // ÖNCEKİ "Rotayı Gönder" butonundan (RouteSendButton.jsx) FARKI: o SADECE
  // yeni çizilmiş, henüz hiçbir İHA'ya gönderilmemiş TEK bir rotanın ucunda
  // beliriyordu — burada ise KAYDEDİLMİŞ HERHANGİ bir rotaya (yeni ya da eski)
  // tıklanınca, seçili bir sürü varken beliren genel bir gönderim yolu.
  const [clickedRouteId, setClickedRouteId] = useState(null);

  // Hedef hover — usePointerActions.js'in kendi piksel-mesafe tabanlı hover
  // mekanizması burayı besler (bkz. onTargetHoverRef), TargetGoToButton.jsx'i
  // sürer. Yer İşareti hover'ı ise HÂLÂ aşağıdaki scene.pick tabanlı, kendi
  // debounce'lu mekanizmasıyla tespit edilir (usePointerActions.js SADECE
  // `targets` listesini biliyor, marker'ları değil).
  const [hoveredTargetId, setHoveredTargetId] = useState(null);
  const [hoveredMarkerId, setHoveredMarkerId] = useState(null);
  const hoverClearTimerRef = useRef(null);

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
    const CURSOR_READOUT_THROTTLE_MS = 200; // ≈5Hz — bkz. yukarıdaki not
    handler.setInputAction((e) => {
      const now = performance.now();
      if (now - lastReadoutAt < CURSOR_READOUT_THROTTLE_MS) return;
      lastReadoutAt = now;
      // CURSOR ve ALT AYNI ışın-arazi kesişiminden gelir (bkz.
      // pickGroundLatLngWithElevation'ın yorumu) — gerçek arazi vurulamadıysa
      // ALT kasıtlı olarak null'dır, UI bunu "—" gösterir (yanlış/tutarsız bir
      // rakım göstermek yerine).
      const hit = pickGroundLatLngWithElevation(viewer, e.endPosition);
      if (hit) {
        setMouseCoord(hit.latlng);
        setMouseElevation(hit.elevation);
      }

      // Yer İşareti hover tespiti — bkz. hoveredMarkerId'nin dosya içi yorumu
      // (aynı throttle penceresini kullanır, ek bir yüksek-frekanslı dinleyici
      // EKLEMEZ). scene.pick entity-tabanlı olduğundan (lat/lng mesafe eşiği
      // DEĞİL) zaten Cesium'un kendi piksel isabet toleransını kullanır.
      // (Hedef hover'ı artık usePointerActions.js'in kendi mekanizmasında —
      // bkz. onTargetHoverRef — burada tekrar edilmiyor.)
      const picked = viewer.scene.pick(e.endPosition);
      const entityHit = classifyEntityId(picked?.id?.id);
      if (entityHit?.kind === "marker") {
        clearTimeout(hoverClearTimerRef.current);
        setHoveredMarkerId(entityHit.rawId);
      } else {
        clearTimeout(hoverClearTimerRef.current);
        hoverClearTimerRef.current = setTimeout(() => {
          setHoveredMarkerId(null);
        }, HOVER_CLEAR_DELAY_MS);
      }
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => { handler.destroy(); clearTimeout(hoverClearTimerRef.current); };
  }, [viewer]);

  // ── Orta tık hedef gönderme ────────────────────────────────
  const onTargetRef = useRef(null);
  onTargetRef.current = async ([lat, lng]) => {
    if (selection.selectedRef.current.size === 0) return;
    const result = await engine.sendToTarget([lat, lng], selection.selectedRef.current, formationRef.current);
    if (result?.ok === false) return;
    setTargetCoord([lat, lng]);
    selection.clearSelection();
    // Gönderim tamamlandı — açık kalmış bir Marker Go-to butonu varsa (bu
    // yoldan tetiklenmiş olsun olmasın, örn. context menu'nün "Noktaya Git"i
    // de buradan geçer) artık anlamsız, kapat.
    setClickedMarkerId(null);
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
    setClickedMarkerId(null);
    setClickedRouteId(null);
  };

  // ── Orta çift tık: tıklanan noktada eylem menüsü aç ──────────
  const onOpenContextMenuRef = useRef(null);
  onOpenContextMenuRef.current = (screenPos, latlng) => {
    setContextMenu({ x: screenPos.x, y: screenPos.y, latlng });
  };

  // ── Hedef hover — TargetGoToButton.jsx'in ne zaman görüneceğini besler ──
  const onTargetHoverRef = useRef(null);
  onTargetHoverRef.current = (id) => setHoveredTargetId(id);

  // ── Yer İşareti/Rota tıklaması — Go-to butonlarını besler, karşılıklı
  // dışlayıcı (bkz. clickedMarkerId'nin dosya başı yorumu). ──
  // Aynı işarete/rotaya TEKRAR tıklamak butonu kapatır (toggle) — bilerek
  // dışarı tıklamaya gerek kalmadan hızlı bir "vazgeç" yolu.
  const onMarkerGoToClickRef = useRef(null);
  onMarkerGoToClickRef.current = (id) => {
    setClickedMarkerId(prev => (prev === id ? null : id));
    setClickedRouteId(null);
  };

  const onRouteGoToClickRef = useRef(null);
  onRouteGoToClickRef.current = (id) => {
    setClickedRouteId(prev => (prev === id ? null : id));
    setClickedMarkerId(null);
  };

  // Boş bir yere/uçağa tıklanınca (ya da uçak seçimi değişince) marker/route
  // go-to butonlarını kapatır. Hedef hover'ı kendi kendini yönetir (bkz.
  // usePointerActions.js'in cleanup'ı — mouse mapten ayrılınca null'a döner).
  const onClearGoToRef = useRef(null);
  onClearGoToRef.current = () => {
    clearTimeout(hoverClearTimerRef.current);
    setClickedMarkerId(null); setClickedRouteId(null);
    setHoveredMarkerId(null);
  };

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
    mouseCoord, mouseElevation,
    onTargetRef, onBoxSelectRef, onAircraftClickRef, onAirportClickRef,
    onSelectTargetRef, onSelectZoneRef, onSelectRouteRef, onSelectMeasurementRef,
    onMeasurementContextRef, onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef,
    onMarkerGoToClickRef, onRouteGoToClickRef, onClearGoToRef,
    contextMenu, setContextMenu,
    measureContextMenu, setMeasureContextMenu,
    clickedMarkerId, clickedRouteId,
    hoveredTargetId, hoveredMarkerId,
  };
}
