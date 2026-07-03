// components/MapLasso.jsx — kullanıcı tercihlerine göre fare şeması:
// Sol tık — moda göre İKİ farklı davranış:
//   • mode==="SELECT" (SidePanel'deki "Seç" butonu AÇIK): UÇAK tekli seçimi
//     VE gerçek bir dikdörtgen (bounding box) çizerek çoklu ekleme. Bu ikisi
//     "Seç" kapalıyken TAMAMEN devre dışıdır — İHA çoklu seçimi artık her
//     zaman aktif bir "varsayılan" mod DEĞİL, açıkça etkinleştirilmesi
//     gereken bir araçtır.
//   • mode==="NORMAL" (hiçbir araç/Seç aktif değil — boşta/varsayılan durum):
//     sol basılı sürükleme haritayı KAYDIRIR (pan) — Seç kapalıyken kullanıcı
//     serbestçe gezinebilsin diye. Sürüklemesiz düz bir tık uçak SEÇMEZ.
//   • Hedef/Bölge/Rota'ya tıklama (detay panelini açmak) HER İKİ modda da
//     (SELECT/NORMAL) aynı şekilde çalışır (bkz. handleEntityClick) — bunlar
//     "Seç" aracının asıl amacı olan İHA çoklu seçiminden ayrı, hafif bir
//     etkileşim; kullanıcı önce "Seç"i açmak zorunda kalmadan bir rota/bölge/
//     hedefi düzenlemek için tıklayabilmeli.
//   • mode DRAW_*: bu bileşen sol tıkı hiç yönetmez, ilgili çizim katmanı
//     (ZoneDrawLayer/RouteDrawLayer/...) kendi handler'ını kurar.
// Sağ tık:            entity-aware: bir hedef/ölçüm üzerindeyse ilgili detay/
//                     silme menüsünü açar, aksi halde aktif harita aracını
//                     iptal edip "Seç" aracını YENİDEN AÇAR (kullanıcı sağ
//                     tıkla iptal ettikten sonra tekrar Seç butonuna basmak
//                     zorunda kalmasın diye — bkz. useMapInteractions.js
//                     onCancelToolRef). Moddan bağımsız HER ZAMAN aktif
//                     (çizim sırasında da çalışmalı).
// Orta tık (tek):     seçili İHA/sürü varken tıklanan noktaya hedefe gönder.
// Orta çift tık:      tıklanan noktada bir eylem menüsü açar (Noktaya Git /
//                     Hedef / Yer İşareti / Alan / İptal).
// Orta basılı+sürükle: harita kaydırma (pan) — moddan bağımsız her zaman çalışır.
// Tekerlek:           zoom in/out (Cesium varsayılanı, MapWindow'da yapılandırıldı).
//
// TAKTİKSEL YÖNLENDİRME: "Seç" modundayken seçili bir sürü varken mevcut bir
// Hedef'e sol tıklanırsa, hedef detay panelini açmak yerine sürü otomatik
// olarak o hedefin koordinatına gönderilir (bkz. LEFT_UP içindeki "target"
// dalı) — seçim yokken aynı tıklama yine detay panelini açar.
//
// BOX-SELECT sadece İHA'ları değil; kutunun kapsadığı hedef/bölge/rota'yı da
// yakalar (ilk eşleşen id — bkz. findEntitiesInBox). İHA'lar mevcut seçime
// EKLENİR, bir hedef/bölge/rota yakalanırsa o türün detay paneli açılır.
//
// classifyEntityId: zone/route/measurement/target prefix'li entity id'lerini
// tek bir yerden sınıflandırır — hem RIGHT_CLICK hem LEFT_UP bunu kullanır,
// böylece "bu entity ne anlama geliyor" mantığı iki yerde ayrışmaz.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, worldToWindowPx, cartesianToLatLng, aircraftDisplayHeight } from "../engine/cesiumInteraction.js";

const DRAG_THRESHOLD_PX  = 4;   // bu kadar hareket ederse tık değil sürükleme (pan/box-select) sayılır
const DOUBLE_CLICK_MS    = 350; // orta tık: iki tıklama arası bu sürenin altındaysa çift tık
const DOUBLE_CLICK_PX    = 12;  // ikinci tıklamanın ilkine piksel yakınlık eşiği
const AIRCRAFT_HIT_MARGIN_PX = 17; // billboard genişliği/2 (bkz. AircraftLayer.jsx width:34)
const POINT_HIT_MARGIN_PX    = 10; // hedef noktası yarıçapı (bkz. TargetLayer.jsx pixelSize:14)

function classifyEntityId(id) {
  if (typeof id !== "string") return null;
  if (id.startsWith("target-"))      return { kind: "target",      rawId: id.slice("target-".length) };
  if (id.startsWith("zone-"))        return { kind: "zone",        rawId: id.slice("zone-".length) };
  if (id.startsWith("route-"))       return { kind: "route",       rawId: id.slice("route-".length) };
  if (id.startsWith("measurement-")) return { kind: "measurement", rawId: id.slice("measurement-".length) };
  return null;
}

// Orta-tık pan VE (mode==="NORMAL" iken) sol-tık pan AYNI matematiği kullanır —
// tek yerden, iki ayrı sürükleme handler'ının birbirinden kopmasını önler.
function applyCameraPanDelta(viewer, fromLatLng, toLatLng) {
  const from = Cesium.Cartesian3.fromDegrees(fromLatLng[1], fromLatLng[0]);
  const to   = Cesium.Cartesian3.fromDegrees(toLatLng[1], toLatLng[0]);
  const delta = Cesium.Cartesian3.subtract(from, to, new Cesium.Cartesian3());
  viewer.camera.position = Cesium.Cartesian3.add(viewer.camera.position, delta, new Cesium.Cartesian3());
}

export default function MapLasso({
  viewer, onTargetRef, onBoxSelectRef, onAircraftClickRef, onSelectTargetRef,
  onSelectZoneRef, onSelectRouteRef, onMeasurementContextRef,
  onCancelToolRef, onOpenContextMenuRef,
  acRef, selectedRef, targets = [], zones = [], routes = [],
  setGcsClass, mode = "NORMAL",
}) {
  const selectActive = mode === "SELECT";
  const panActive    = mode === "NORMAL";

  // Her render'da güncellenen ref'ler — aşağıdaki efektlerin bağımlılık
  // dizisine girmeden (yeniden kurulum tetiklemeden) her zaman GÜNCEL
  // drawingStore listelerini okuyabilmesi için (bkz. diğer *Ref desenleri).
  const targetsRef = useRef(targets); targetsRef.current = targets;
  const zonesRef   = useRef(zones);   zonesRef.current   = zones;
  const routesRef  = useRef(routes);  routesRef.current  = routes;

  // ── Sağ tık (entity-aware: hedef/ölçüm menüsü veya iptal) + Orta tık (hedefe gönder/menü/pan) — moddan bağımsız, her zaman kurulu ──
  useEffect(() => {
    if (!viewer) return;
    const canvas = viewer.scene.canvas;
    const handler = new Cesium.ScreenSpaceEventHandler(canvas);

    const noCtx = e => e.preventDefault();
    canvas.addEventListener("contextmenu", noCtx);
    const noMiddleAutoScroll = e => { if (e.button === 1) e.preventDefault(); };
    canvas.addEventListener("mousedown", noMiddleAutoScroll);

    const pan = { down: null, anchor: null, dragging: false };
    let singleClickTimer = null;
    let lastClick = null; // { pos:{x,y}, time }

    handler.setInputAction((e) => {
      const picked = viewer.scene.pick(e.position);
      const hit = picked?.id instanceof Cesium.Entity ? classifyEntityId(picked.id.id) : null;
      if (hit?.kind === "target") { onSelectTargetRef.current(hit.rawId); return; }
      if (hit?.kind === "measurement") { onMeasurementContextRef.current(hit.rawId, e.position); return; }
      onCancelToolRef.current(); // zone/route/uçak/boş alan/tanınmayan — DEĞİŞMEDİ
    }, Cesium.ScreenSpaceEventType.RIGHT_CLICK);

    handler.setInputAction((e) => {
      pan.down = { x: e.position.x, y: e.position.y };
      pan.anchor = pickGroundLatLng(viewer, e.position);
      pan.dragging = false;
    }, Cesium.ScreenSpaceEventType.MIDDLE_DOWN);

    handler.setInputAction((e) => {
      if (!pan.down) return;
      const d = Math.hypot(e.endPosition.x - pan.down.x, e.endPosition.y - pan.down.y);
      if (!pan.dragging && d < DRAG_THRESHOLD_PX) return; // küçük titreşimler pan başlatmasın
      if (!pan.dragging) { pan.dragging = true; setGcsClass("pan-active"); }

      const cur = pickGroundLatLng(viewer, e.endPosition);
      // pickEllipsoid ufuk/gökyüzüne bakarken null döner — o karede hem
      // delta uygulamayı hem anchor güncellemeyi atla (aksi halde bir sonraki
      // başarılı pick, bayat bir anchor'a karşı sahte bir sıçrama hesaplar).
      if (cur && pan.anchor) applyCameraPanDelta(viewer, pan.anchor, cur);
      if (cur) pan.anchor = cur; // her harekette anchor'ı sıfırla — birikim/kayma önleme
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction((e) => {
      const wasDragging = pan.dragging;
      pan.down = null; pan.anchor = null; pan.dragging = false;
      setGcsClass("");
      if (wasDragging) return; // sürüklemeydi (pan) — tık semantiği tetiklenmez

      const pos = { x: e.position.x, y: e.position.y };
      const now = performance.now();

      // Önceki orta tıkla yeterince yakın zamanda + yeterince yakın konumda mı? → çift tık.
      if (lastClick && now - lastClick.time < DOUBLE_CLICK_MS &&
          Math.hypot(pos.x - lastClick.pos.x, pos.y - lastClick.pos.y) < DOUBLE_CLICK_PX) {
        clearTimeout(singleClickTimer);
        singleClickTimer = null;
        lastClick = null;
        const ll = pickGroundLatLng(viewer, pos);
        if (ll) onOpenContextMenuRef.current(pos, ll);
        return;
      }

      // Tek tık adayı — DOUBLE_CLICK_MS içinde ikinci bir tık gelmezse "hedefe gönder" olarak uygula.
      lastClick = { pos, time: now };
      singleClickTimer = setTimeout(() => {
        singleClickTimer = null;
        const ll = pickGroundLatLng(viewer, pos);
        if (ll) onTargetRef.current(ll); // onTargetRef zaten seçim boşsa no-op
      }, DOUBLE_CLICK_MS);
    }, Cesium.ScreenSpaceEventType.MIDDLE_UP);

    return () => {
      handler.destroy();
      canvas.removeEventListener("contextmenu", noCtx);
      canvas.removeEventListener("mousedown", noMiddleAutoScroll);
      if (singleClickTimer) clearTimeout(singleClickTimer);
      setGcsClass("");
    };
  }, [viewer, setGcsClass]); // ref'ler bağımlılık gerektirmez

  // ── Sol tık — mode==="SELECT" iken seçim/box-select, mode==="NORMAL" iken
  // pan. DRAW_* modlarında bu efekt hiç kurulmaz (ilgili çizim katmanı yönetir). ──
  useEffect(() => {
    if (!viewer || (!selectActive && !panActive)) return;
    const canvas = viewer.scene.canvas;
    const handler = new Cesium.ScreenSpaceEventHandler(canvas);
    let leftDown = false;
    let dragging = false;
    let startPos = null;
    let boxEl = null;
    let panAnchor = null;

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
        const p = worldToWindowPx(viewer, ac.currentCoords, aircraftDisplayHeight(ac));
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
      const zoneId = zonesRef.current.find(z =>
        z.coordinates.some(v => inBox(worldToWindowPx(viewer, v), minX, maxX, minY, maxY, 0))
      )?.id ?? null;
      const routeId = routesRef.current.find(r =>
        r.coordinates.some(v => inBox(worldToWindowPx(viewer, v), minX, maxX, minY, maxY, 0))
      )?.id ?? null;

      return { aircraftIds, targetId, zoneId, routeId };
    };

    // Hedef/bölge/rota entity'sine tıklama — "Seç" AÇIK ya da KAPALI, HER
    // MODDA aynı şekilde çalışır: bunlar detay/düzenleme panelini açan
    // HAFİF bir etkileşim, "Seç" aracının gerçek amacı olan İHA çoklu
    // seçimi/bounding-box'tan farklı. Sadece uçak billboard'una tıklama ve
    // box-select hâlâ SELECT modunu gerektiriyor. Hedefte ek olarak: seçili
    // bir sürü varsa detay paneli yerine sürü doğrudan o hedefe gönderilir.
    const handleEntityClick = (entity, hit) => {
      if (hit.kind === "target") {
        const hasSelection = (selectedRef?.current?.size ?? 0) > 0;
        const entityPos = entity.position?.getValue(viewer.clock.currentTime);
        const latlng = entityPos ? cartesianToLatLng(entityPos) : null;
        if (hasSelection && latlng) { onTargetRef.current(latlng); return; }
        onSelectTargetRef.current(hit.rawId);
      }
      else if (hit.kind === "zone")  onSelectZoneRef.current(hit.rawId);
      else if (hit.kind === "route") onSelectRouteRef.current(hit.rawId);
    };

    handler.setInputAction((e) => {
      leftDown = true; dragging = false;
      startPos = { x: e.position.x, y: e.position.y };
      if (panActive) panAnchor = pickGroundLatLng(viewer, e.position);
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    handler.setInputAction((e) => {
      if (!leftDown) return;
      const d = Math.hypot(e.endPosition.x - startPos.x, e.endPosition.y - startPos.y);
      if (!dragging && d < DRAG_THRESHOLD_PX) return; // küçük titreşimler sürükleme başlatmasın
      dragging = true;

      if (selectActive) {
        updateBoxEl(startPos.x, startPos.y, e.endPosition.x, e.endPosition.y);
        return;
      }
      // panActive: orta-tık pan ile birebir aynı davranış, sadece sol tık ile.
      setGcsClass("pan-active");
      const cur = pickGroundLatLng(viewer, e.endPosition);
      if (cur && panAnchor) applyCameraPanDelta(viewer, panAnchor, cur);
      if (cur) panAnchor = cur;
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction((e) => {
      leftDown = false;
      const wasDragging = dragging;
      dragging = false;

      if (panActive) {
        setGcsClass("");
        panAnchor = null;
        if (wasDragging) return; // sürüklemeydi (pan) — tık semantiği yok
        // Seç kapalıyken düz bir tık uçak SEÇMEZ, AMA bir hedef/bölge/rota'ya
        // denk gelirse yine de detay panelini açar (yukarıdaki not).
        const picked = viewer.scene.pick(e.position);
        if (picked?.id instanceof Cesium.Entity) {
          const hit = classifyEntityId(picked.id.id);
          if (hit) handleEntityClick(picked.id, hit);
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
      // TEMİZLEMİYOR — seçimi iptal etmenin tek yolu sağ tık (bkz. yukarıdaki
      // RIGHT_CLICK handler'ı, onCancelToolRef zaten seçimi de temizliyor).
      const picked = viewer.scene.pick(e.position);
      if (picked && picked.id instanceof Cesium.Entity) {
        const hit = classifyEntityId(picked.id.id);
        if (hit) handleEntityClick(picked.id, hit);
      } else if (picked && picked.id !== undefined) {
        onAircraftClickRef.current(picked.id); // billboard.id = uçağın kendi id'si
      }
    }, Cesium.ScreenSpaceEventType.LEFT_UP);

    return () => {
      removeBoxEl();
      setGcsClass("");
      handler.destroy();
    };
  }, [viewer, selectActive, panActive, setGcsClass]); // ref'ler bağımlılık gerektirmez

  return null;
}
