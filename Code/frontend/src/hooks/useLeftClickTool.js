// hooks/useLeftClickTool.js
// Sol tık — SADECE seçim/tıklama içindir, haritayı HİÇBİR modda kaydırmaz
// (panlamanın tek yolu orta tık basılı sürükleme — bkz. usePointerActions.js).
//   • mode==="SELECT" (SidePanel'deki "Seç" butonu AÇIK): UÇAK tekli seçimi
//     VE gerçek bir dikdörtgen (bounding box) çizerek çoklu ekleme.
//   • mode==="NORMAL" (hiçbir araç/Seç aktif değil): sürükleme HİÇBİR ŞEY
//     yapmaz (ne pan ne box-select); sürüklemesiz düz bir tık, bir Hedef/
//     Bölge/Rota'ya denk gelirse yine de o türün detay panelini açar — bu
//     "Seç" aracının asıl amacı olan İHA çoklu seçiminden ayrı, hafif bir
//     etkileşim; kullanıcı önce "Seç"i açmak zorunda kalmadan bir rota/bölge/
//     hedefi düzenlemek için tıklayabilmeli. Düz bir tıkla uçak SEÇİLMEZ.
//   • mode DRAW_*: bu hook hiç kurulmaz, ilgili çizim katmanı kendi handler'ını kurar.
//
// BOX-SELECT (yalnız SELECT modunda) sadece İHA'ları değil; kutunun kapsadığı
// hedef/bölge/rota'yı da yakalar (ilk eşleşen id — bkz. findEntitiesInBox).
// İHA'lar mevcut seçime EKLENİR, bir hedef/bölge/rota yakalanırsa o türün
// detay paneli açılır.
//
// MapLasso.jsx'ten ayrıldı (bkz. usePointerActions.js — sağ/orta tık + hover).

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { worldToWindowPx, aircraftDisplayHeight, classifyEntityId } from "../engine/cesiumInteraction.js";
import { INTERACTION_CONFIG } from "../config/index.js";

// Shared verbatim with usePointerActions.js's identical constant — see
// config/index.js's INTERACTION_CONFIG comment.
const DRAG_THRESHOLD_PX = INTERACTION_CONFIG.dragThresholdPx;   // bu kadar hareket ederse tık değil sürükleme (box-select) sayılır
const AIRCRAFT_HIT_MARGIN_PX = INTERACTION_CONFIG.aircraftHitMarginPx; // billboard genişliği/2 (bkz. AircraftLayer.jsx width:34)
const POINT_HIT_MARGIN_PX    = INTERACTION_CONFIG.pointHitMarginPx; // target crosshair billboard half-size (TargetLayer.jsx width:32)

// Airport billboards (AirportLayer.jsx) carry a plain string id prefixed
// this way — same idea as classifyEntityId's "-" prefixes for Cesium
// Entities, but airports are BillboardCollection items, not Entities, so
// they never match `picked.id instanceof Cesium.Entity` and would otherwise
// fall into the aircraft-click branch below (a string id being passed to
// selection.selectAircraft/toggleAircraft, silently corrupting the aircraft
// selection with an id that matches no real aircraft).
const AIRPORT_ID_PREFIX = "airport-marker-";

// Telemetry/visualization-only overlays (MissionRouteLayer's live planned/
// followed route lines, DivePredictionLayer's prediction line,
// SwarmCentroidLayer's "+" marker, ...) are real pickable Cesium entities
// but carry an id classifyEntityId doesn't recognize. MissionRouteLayer's
// planned-route line in particular is drawn right along/near the SAME path
// as its mission's own saved drawingStore route, with disableDepthTestDistance
// set — a plain scene.pick() can resolve to THAT line instead of the route
// underneath, silently swallowing the click (classifyEntityId returns null,
// so nothing happens) — BUG FIX: "clicking a route directly on the map no
// longer works once its aircraft is actively flying it" (sidebar access
// still worked, since that never goes through picking at all). drillPick
// (the same technique already used above for edit-handle vs. wide-hit-line
// disambiguation) looks PAST any such decorative/unclassified entity to the
// first one underneath that resolves to something real — same {id} shape
// scene.pick() returns, so every existing caller keeps working unchanged.
//
// SECOND, independent bug fixed here: an aircraft's own billboard (a raw
// Cesium.BillboardCollection primitive — AircraftLayer.jsx — never a
// Cesium.Entity) is picked as `{ id: <aircraft id> }`, same shape as any
// other non-Entity pick. A taxiing/parked/just-landed aircraft sits ON or
// immediately next to its own route for most of the route's length — so a
// click AIMED at the route very often lands on the aircraft billboard
// first. Previously this function returned that billboard pick immediately
// (`return picked; // aircraft billboard`), which — per this file's own
// header comment ("Hedef/bölge/rota entity'sine tıklama ... HER MODDA aynı
// şekilde çalışır... sadece uçak billboard'una tıklama hâlâ SELECT modunu
// gerektiriyor") — is backwards: an entity click (route/zone/target/
// measurement/gcs) is supposed to ALWAYS win over an aircraft-billboard
// pick, in every mode; the aircraft billboard is only meant to be the
// FALLBACK when nothing classifiable sits anywhere in the same drill stack.
// Deselecting the aircraft never fixed this — the billboard is still
// physically there intercepting the pick regardless of selection state.
//
// THIRD: a zone's or GCS station's "lock down" toggle (Zones/GCS popups)
// makes that entity unselectable by click too, not just zones by box-select
// (see findEntitiesInBox's identical `!z.properties?.locked` guard below) —
// a locked zone/gcs's own entity is treated exactly like a decorative/
// unclassified one here (kept looking underneath), so a click aimed at an
// aircraft parked inside/on a locked staging zone's boundary, or sitting
// near a locked GCS marker, never opens that zone's/station's own popup by
// mistake.
//
// FOURTH: no drillPick depth LIMIT at all here (previously capped at 8) — a
// selected SWARM can be 50+ aircraft (real fleets in this app run that
// large), and sending a whole swarm to a taxi/route mission lands them
// tightly clustered, often at/near the exact same screen pixel as the route
// they were sent to fly. With a depth limit, once 8 stacked aircraft
// billboards were drilled through, the route entity sitting UNDER the 9th+
// one was never reached, so the "still hitting the same annoying error…
// when there's a plane in hand" report kept reproducing even after the
// single/couple-billboard case above was fixed — that fix only worked when
// fewer than `limit` aircraft happened to share the pixel. A single click is
// not a per-frame hot path, so an unbounded drillPick here costs nothing that
// matters; DrawingEditHandlesLayer.jsx's own LEFT_DOWN drillPick and this
// hook's edit-handle check below stay capped (6) since those exist purely to
// special-case ONE possible handle-vs-hit-line overlap, not to look past an
// arbitrarily large stack of aircraft.
function pickInteractiveEntity(viewer, position, isHitLocked = () => false) {
  const picks = viewer.scene.drillPick(position);
  let aircraftFallback = null;
  for (const picked of picks) {
    if (picked?.id instanceof Cesium.Entity) {
      const hit = classifyEntityId(picked.id.id);
      if (hit && !isHitLocked(hit)) return picked;
      continue; // decorative/unclassified entity, or a locked zone/gcs — keep looking underneath
    }
    if (typeof picked?.id === "string" && picked.id.startsWith(AIRPORT_ID_PREFIX)) return picked;
    if (picked && picked.id !== undefined) {
      // Aircraft billboard — remember the first (topmost) one as a fallback,
      // but keep drilling: a route/zone/target/etc. underneath still wins.
      if (aircraftFallback === null) aircraftFallback = picked;
      continue;
    }
  }
  return aircraftFallback;
}

export function useLeftClickTool({
  viewer, mode, onBoxSelectRef, onAircraftClickRef, onAirportClickRef, onSelectTargetRef,
  onSelectZoneRef, onSelectRouteRef, onSelectMeasurementRef, onSelectGcsRef,
  acRef, targets = [], zones = [], routes = [], gcs = [],
  setGcsClass, pinpointActiveRef = null,
}) {
  const selectActive = mode === "SELECT";
  const clickOnlyActive = mode === "NORMAL";

  // Her render'da güncellenen ref'ler — drawingStore listeleri sık değişse
  // bile ScreenSpaceEventHandler'ın yeniden kurulmasını (ve olası bir
  // sürüklemenin ortasında kesilmesini) tetiklemesin diye (bkz. MapLasso.jsx'in
  // eski *Ref deseni — aynı gerekçe).
  const targetsRef = useRef(targets); targetsRef.current = targets;
  const zonesRef   = useRef(zones);   zonesRef.current   = zones;
  const routesRef  = useRef(routes);  routesRef.current  = routes;
  const gcsRef     = useRef(gcs);     gcsRef.current     = gcs;

  // Ctrl/Cmd (or Shift) held during a plain aircraft click means "add/remove
  // this one from the current selection" instead of "select only this one"
  // (see useMapInteractions.js's onAircraftClickRef). Cesium's position-based
  // events (LEFT_UP included) don't carry modifier-key state themselves, so
  // it's tracked independently here via the native keyboard events — cheap,
  // and avoids duplicating this whole handler per Cesium KeyboardEventModifier.
  const modifierRef = useRef(false);
  useEffect(() => {
    const update = (e) => { modifierRef.current = e.ctrlKey || e.metaKey || e.shiftKey; };
    window.addEventListener("keydown", update);
    window.addEventListener("keyup", update);
    return () => {
      window.removeEventListener("keydown", update);
      window.removeEventListener("keyup", update);
    };
  }, []);

  useEffect(() => {
    if (!viewer || (!selectActive && !clickOnlyActive)) return;
    const canvas = viewer.scene.canvas;
    const handler = new Cesium.ScreenSpaceEventHandler(canvas);
    let leftDown = false;
    let dragging = false;
    let startPos = null;
    let boxEl = null;
    // Set when a gesture starts on a DrawingEditHandlesLayer vertex handle —
    // that layer owns the entire down/move/up sequence for editing a route/
    // zone/measurement point. Without this, its LEFT_DOWN and this hook's own
    // LEFT_DOWN both armed independently, so dragging a vertex also drew a
    // rubber-band box-select (and could select stray aircraft on release)
    // underneath the drag.
    let suppressedGesture = false;

    // Sürükleme sırasında görünür geri bildirim veren dikdörtgen — Cesium'un
    // kendi entity sistemi yerine düz bir DOM div'i (canvas'ın üzerine mutlak
    // konumlanmış), stil index.css'teki .selection-box sınıfında. Sadece
    // selectActive iken kullanılır.
    const ensureBoxEl = () => {
      if (boxEl) return boxEl;
      boxEl = document.createElement("div");
      boxEl.className = "selection-box";
      canvas.parentElement.appendChild(boxEl);
      return boxEl;
    };
    const updateBoxEl = (x1, y1, x2, y2) => {
      const el = ensureBoxEl();
      el.style.left   = `${Math.min(x1, x2)}px`;
      el.style.top    = `${Math.min(y1, y2)}px`;
      el.style.width  = `${Math.abs(x2 - x1)}px`;
      el.style.height = `${Math.abs(y2 - y1)}px`;
    };
    const removeBoxEl = () => { if (boxEl) { boxEl.remove(); boxEl = null; } };

    // Kutunun SON haliyle (sürükleme bitince) tek seferlik gerçek içerme
    // testi — sürükleme sırasında ara ara koşan bir hit-test YOK, bu yüzden
    // 300+ uçakta bile mousemove başına ekstra worldToWindowPx maliyeti yok.
    //
    // Saf "merkez noktası kutunun içinde mi" testi yetersizdi: bir uçağın
    // 34x34px ikonu görsel olarak kutuyla kesişse (kutunun kenarı ikonun
    // ortasına değil bir ucuna değse) bile MERKEZ nokta kutunun dışında
    // kalınca uçak seçilmiyordu. Bunun yerine iki dikdörtgenin (kutu ve
    // ikonun/noktanın kendi bounding box'ı) KESİŞİP kesişmediği test edilir —
    // her varlık türü kendi yarıçapı kadar (margin) kutuyu genişletiyormuş gibi.
    // SADECE gerçekten kutunun/margininin içinde KALAN varlıklar eşleşir —
    // uzaktaki hiçbir şey yanlışlıkla dahil edilmez.
    const inBox = (p, minX, maxX, minY, maxY, margin) =>
      !!p && p.x >= minX - margin && p.x <= maxX + margin && p.y >= minY - margin && p.y <= maxY + margin;

    // See pickInteractiveEntity's own "THIRD" comment above — a locked zone
    // or GCS station is skipped the same way, box-select's own
    // `!z.properties?.locked` guard below covers zones only (GCS markers
    // were never part of box-select detection to begin with).
    const isHitLocked = (hit) => {
      if (hit.kind === "zone") return !!zonesRef.current.find(z => z.id === hit.rawId)?.properties?.locked;
      if (hit.kind === "gcs") return !!gcsRef.current.find(g => g.id === hit.rawId)?.properties?.locked;
      return false;
    };

    const findEntitiesInBox = (x1, y1, x2, y2) => {
      const minX = Math.min(x1, x2), maxX = Math.max(x1, x2);
      const minY = Math.min(y1, y2), maxY = Math.max(y1, y2);

      // ÖNEMLİ: worldToWindowPx'e uçağın GÖRÜNTÜLENEN irtifasını (aircraftDisplayHeight)
      // vermezsek varsayılan height=0 (zemin) kullanılır — bu, AircraftLayer'ın
      // billboard'u GERÇEKTEN render ettiği (yükseltilmiş) ekran konumundan
      // sapar. Eğik kamerada bu sapma uçakları kutunun dışında/içinde YANLIŞ
      // gösterir — hem "kutunun içindeki uçak seçilmiyor" hem de "uzaktaki
      // bir uçak yanlışlıkla dahil oluyor" şikayetlerinin kök nedeni buydu.
      const aircraftIds = [];
      acRef.current.forEach(ac => {
        if (!ac?.currentCoords) return;
        const p = worldToWindowPx(viewer, ac.currentCoords, aircraftDisplayHeight(ac, viewer) ?? 0);
        if (inBox(p, minX, maxX, minY, maxY, AIRCRAFT_HIT_MARGIN_PX)) aircraftIds.push(ac.id);
      });

      // Hedefler tekil nokta — aynı margin tabanlı testle kutuya "değen" her
      // hedef bulunur, ilki (tek panel modeliyle uyumlu) kullanılır.
      const targetId = targetsRef.current.find(t =>
        inBox(worldToWindowPx(viewer, t.coordinates), minX, maxX, minY, maxY, POINT_HIT_MARGIN_PX)
      )?.id ?? null;

      // Bölge/rota çokgen/çizgi — herhangi bir köşe noktası kutuya değiyorsa
      // eşleşmiş sayılır (tam poligon-dikdörtgen kesişimi yerine ucuz bir
      // yaklaşıklık, mevcut nokta-tabanlı yaklaşımla tutarlı).
      //
      // LOCKED zones ("lock down" toggle, Zones popup) are skipped entirely
      // here — a box drawn to grab the parked aircraft SITTING INSIDE a
      // staging zone almost always also touches that zone's own boundary
      // vertices, which used to ALSO populate zoneId and pop its edit panel
      // open (onBoxSelectRef in useMapInteractions.js) alongside the
      // aircraft selection — "selecting planes in a zone selects the zone
      // itself by mistake." A locked zone is still fully visible/rendered
      // and its aircraft are still selected normally; only ITS OWN
      // selection-by-box/click is suppressed until unlocked.
      const zoneId = zonesRef.current.find(z =>
        !z.properties?.locked && z.coordinates.some(v => inBox(worldToWindowPx(viewer, v), minX, maxX, minY, maxY, 0))
      )?.id ?? null;
      const routeId = routesRef.current.find(r =>
        r.coordinates.some(v => inBox(worldToWindowPx(viewer, v), minX, maxX, minY, maxY, 0))
      )?.id ?? null;

      return { aircraftIds, targetId, zoneId, routeId };
    };

    // Hedef/bölge/rota entity'sine tıklama — "Seç" AÇIK ya da KAPALI, HER
    // MODDA aynı şekilde çalışır: bunlar detay/düzenleme panelini açan HAFİF
    // bir etkileşim, "Seç" aracının gerçek amacı olan İHA çoklu seçimi/
    // bounding-box'tan farklı. Sadece uçak billboard'una tıklama ve box-select
    // hâlâ SELECT modunu gerektiriyor. Hedefe tıklama artık seçim olsun
    // olmasın HER ZAMAN detay panelini açar — sürüyü hedefe gönderme eylemi
    // hover butonuna taşındı (bkz. TargetGoToButton.jsx).
    const handleEntityClick = (hit) => {
      if (hit.kind === "target") onSelectTargetRef.current(hit.rawId);
      else if (hit.kind === "zone")  onSelectZoneRef.current(hit.rawId);
      else if (hit.kind === "route") onSelectRouteRef.current(hit.rawId);
      else if (hit.kind === "measurement") onSelectMeasurementRef.current?.(hit.rawId);
      else if (hit.kind === "gcs") onSelectGcsRef?.current?.(hit.rawId);
    };

    handler.setInputAction((e) => {
      // A pinpoint capture request (see usePinpointCapture.js) owns the very
      // next click entirely — without this, opening it while Select is
      // active would ALSO start a box-select drag from the same mousedown.
      if (pinpointActiveRef?.current) {
        suppressedGesture = true;
        leftDown = false;
        return;
      }
      // drillPick, not pick — a handle sits on top of its drawing's own wide
      // invisible hit-line, and a single pick() can resolve to the line
      // instead of the handle (see DrawingEditHandlesLayer.jsx's LEFT_DOWN
      // comment). Missing that here would silently re-arm a box-select
      // gesture underneath what looked like a successful vertex grab.
      const picks = viewer.scene.drillPick(e.position, 6);
      const onHandle = picks.some(p =>
        p?.id instanceof Cesium.Entity && typeof p.id.id === "string" && p.id.id.startsWith("edit-")
      );
      if (onHandle) {
        suppressedGesture = true;
        leftDown = false;
        return;
      }
      suppressedGesture = false;
      leftDown = true; dragging = false;
      startPos = { x: e.position.x, y: e.position.y };
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    handler.setInputAction((e) => {
      if (suppressedGesture || !leftDown) return;
      const d = Math.hypot(e.endPosition.x - startPos.x, e.endPosition.y - startPos.y);
      if (!dragging && d < DRAG_THRESHOLD_PX) return; // küçük titreşimler sürükleme başlatmasın
      dragging = true;

      if (selectActive) updateBoxEl(startPos.x, startPos.y, e.endPosition.x, e.endPosition.y);
      // clickOnlyActive (NORMAL): sürükleme kasıtlı olarak HİÇBİR ŞEY yapmaz
      // (ne pan ne box) — harita SADECE orta tıkla kaydırılır.
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction((e) => {
      if (suppressedGesture) { suppressedGesture = false; return; }
      leftDown = false;
      const wasDragging = dragging;
      dragging = false;

      if (clickOnlyActive) {
        if (wasDragging) return; // sürüklemeydi — kasıtlı no-op, tık semantiği yok
        // Seç kapalıyken düz bir tık uçak SEÇMEZ, AMA bir hedef/bölge/rota/
        // havalimanına denk gelirse yine de kendi paneli/tooltip'i açılır.
        const picked = pickInteractiveEntity(viewer, e.position, isHitLocked);
        if (picked?.id instanceof Cesium.Entity) {
          const hit = classifyEntityId(picked.id.id);
          if (hit) handleEntityClick(hit);
        } else if (typeof picked?.id === "string" && picked.id.startsWith(AIRPORT_ID_PREFIX)) {
          onAirportClickRef?.current(picked.id.slice(AIRPORT_ID_PREFIX.length));
        }
        return;
      }

      // selectActive:
      removeBoxEl();
      if (wasDragging) {
        const { aircraftIds, targetId, zoneId, routeId } = findEntitiesInBox(startPos.x, startPos.y, e.position.x, e.position.y);
        if (aircraftIds.length || targetId != null || zoneId != null || routeId != null) {
          onBoxSelectRef.current({ aircraftIds, targetId, zoneId, routeId });
        }
        return;
      }

      // Not: sol tık artık boş alana/tanınmayan bir öğeye tıklanınca seçimi
      // TEMİZLEMİYOR — seçimi iptal etmenin tek yolu sağ tık (bkz.
      // usePointerActions.js RIGHT_CLICK handler'ı, onCancelToolRef zaten
      // seçimi de temizliyor).
      const picked = pickInteractiveEntity(viewer, e.position, isHitLocked);
      if (picked && picked.id instanceof Cesium.Entity) {
        const hit = classifyEntityId(picked.id.id);
        if (hit) handleEntityClick(hit);
      } else if (typeof picked?.id === "string" && picked.id.startsWith(AIRPORT_ID_PREFIX)) {
        onAirportClickRef?.current(picked.id.slice(AIRPORT_ID_PREFIX.length));
      } else if (picked && picked.id !== undefined) {
        onAircraftClickRef.current(picked.id, modifierRef.current); // billboard.id = uçağın kendi id'si
      }
    }, Cesium.ScreenSpaceEventType.LEFT_UP);

    return () => {
      removeBoxEl();
      setGcsClass("");
      handler.destroy();
    };
  }, [viewer, selectActive, clickOnlyActive, setGcsClass]); // ref'ler bağımlılık gerektirmez
}
