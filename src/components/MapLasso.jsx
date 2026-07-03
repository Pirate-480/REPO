// components/MapLasso.jsx — kullanıcı tercihlerine göre fare şeması:
// Sol tık:           normal seçim (tek/çoklu) VE çizim araçları (Zone/Route/
//                     Target/Measure kendi handler'larını kurar) — bu bileşen
//                     sadece "Seç" (NORMAL) modundayken sol tıkı yönetir.
//                     Sol basılı + üzerinde gezdirme = hover ile çoklu seçime
//                     EKLEME (bkz. aşağıdaki HOVER-SELECT bloğu) — dikdörtgen/
//                     dairesel bir sürükleme şekli YOK, kullanıcı tercihiyle.
// Sağ tık:            entity-aware: bir hedef/ölçüm üzerindeyse ilgili detay/
//                     silme menüsünü açar, aksi halde aktif harita aracını
//                     iptal edip "Seç" moduna döner. Moddan bağımsız HER ZAMAN
//                     aktif (çizim sırasında da çalışmalı).
// Orta tık (tek):     seçili HA varken tıklanan noktaya hedefe gönder.
// Orta çift tık:      tıklanan noktada bir eylem menüsü açar (Noktaya Git /
//                     Hedef / Yer İşareti / Alan / İptal).
// Orta basılı+sürükle: harita kaydırma (pan) — eski sağ-tık pan'ın yerini aldı.
// Tekerlek:           zoom in/out (Cesium varsayılanı, MapWindow'da yapılandırıldı).
//
// Sağ/orta tık davranışı moddan bağımsız olduğundan AYRI bir efekt/handler'da
// (her zaman kurulu) yaşar; sol tık seçim/hover mantığı ise "active" (NORMAL
// mod) prop'una bağlı ikinci bir efekt/handler'da kalır — ikisi de kendi
// ScreenSpaceEventHandler örneğini kurar, aynı canvas üzerinde bağımsız
// çalışırlar, çakışmazlar.
//
// classifyEntityId: zone/route/measurement/target prefix'li entity id'lerini
// tek bir yerden sınıflandırır — hem RIGHT_CLICK hem LEFT_UP bunu kullanır,
// böylece "bu entity ne anlama geliyor" mantığı iki yerde ayrışmaz.

import { useEffect } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, worldToWindowPx } from "../engine/cesiumInteraction.js";

const HOVER_HIT_PX      = 20;  // uçağa en yakın piksel eşiği (hover multi-select)
const DRAG_THRESHOLD_PX  = 4;   // orta tık: bu kadar hareket ederse tık değil pan sayılır
const DOUBLE_CLICK_MS    = 350; // orta tık: iki tıklama arası bu sürenin altındaysa çift tık
const DOUBLE_CLICK_PX    = 12;  // ikinci tıklamanın ilkine piksel yakınlık eşiği

function classifyEntityId(id) {
  if (typeof id !== "string") return null;
  if (id.startsWith("target-"))      return { kind: "target",      rawId: id.slice("target-".length) };
  if (id.startsWith("zone-"))        return { kind: "zone",        rawId: id.slice("zone-".length) };
  if (id.startsWith("route-"))       return { kind: "route",       rawId: id.slice("route-".length) };
  if (id.startsWith("measurement-")) return { kind: "measurement", rawId: id.slice("measurement-".length) };
  return null;
}

export default function MapLasso({
  viewer, onTargetRef, onHoverSelectRef, onAircraftClickRef, onSelectTargetRef,
  onSelectZoneRef, onSelectRouteRef, onMeasurementContextRef,
  onCancelToolRef, onOpenContextMenuRef,
  acRef, setGcsClass, active = true,
}) {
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
      if (cur && pan.anchor) {
        const from = Cesium.Cartesian3.fromDegrees(pan.anchor[1], pan.anchor[0]);
        const to   = Cesium.Cartesian3.fromDegrees(cur[1], cur[0]);
        const delta = Cesium.Cartesian3.subtract(from, to, new Cesium.Cartesian3());
        viewer.camera.position = Cesium.Cartesian3.add(viewer.camera.position, delta, new Cesium.Cartesian3());
      }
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

  // ── Sol tık — SADECE "Seç" modundayken (NORMAL) aktif: tekli seçim / hover ile çoklu ekleme / temizleme ──
  useEffect(() => {
    if (!viewer || !active) return;
    const canvas = viewer.scene.canvas;
    const handler = new Cesium.ScreenSpaceEventHandler(canvas);
    let leftDown = false;
    let dragged = false;

    // Piksel noktasına en yakın uçağı bul (hover multi-select hit-test)
    const findAcAt = (screenPos) => {
      let best = null, bestD = Infinity;
      acRef.current.forEach(ac => {
        const p = worldToWindowPx(viewer, ac.currentCoords);
        if (!p) return;
        const d = Math.hypot(p.x - screenPos.x, p.y - screenPos.y);
        if (d < HOVER_HIT_PX && d < bestD) { bestD = d; best = ac.id; }
      });
      return best;
    };

    handler.setInputAction(() => { leftDown = true; dragged = false; }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    handler.setInputAction((e) => {
      if (!leftDown) return;
      dragged = true;
      const id = findAcAt(e.endPosition);
      if (id !== null) onHoverSelectRef.current(id);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction((e) => {
      leftDown = false;
      if (dragged) return; // sürükleme zaten hover-select ile işlendi

      // Not: sol tık artık boş alana/tanınmayan bir öğeye tıklanınca seçimi
      // TEMİZLEMİYOR — seçimi iptal etmenin tek yolu sağ tık (bkz. yukarıdaki
      // RIGHT_CLICK handler'ı, onCancelToolRef zaten seçimi de temizliyor).
      const picked = viewer.scene.pick(e.position);
      if (picked && picked.id instanceof Cesium.Entity) {
        const hit = classifyEntityId(picked.id.id);
        if (hit?.kind === "target")      onSelectTargetRef.current(hit.rawId);
        else if (hit?.kind === "zone")   onSelectZoneRef.current(hit.rawId);
        else if (hit?.kind === "route")  onSelectRouteRef.current(hit.rawId);
      } else if (picked && picked.id !== undefined) {
        onAircraftClickRef.current(picked.id); // billboard.id = uçağın kendi id'si
      }
    }, Cesium.ScreenSpaceEventType.LEFT_UP);

    return () => handler.destroy();
  }, [viewer, active]); // ref'ler bağımlılık gerektirmez

  return null;
}
