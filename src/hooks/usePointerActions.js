// hooks/usePointerActions.js
// Moddan bağımsız, her zaman kurulu fare eylemleri: sağ tık (entity-aware
// menü/iptal), orta tık (tek: hedefe gönder / çift: eylem menüsü / basılı-
// sürükle: harita KAYDIRMA — haritada PANLAMANIN tek yolu budur, sol tık
// artık hiçbir modda haritayı kaydırmaz) ve hedef hover tespiti (bkz.
// TargetGoToButton.jsx, bu hook'un sürdüğü onTargetHoverRef).
//
// MapLasso.jsx'ten ayrıldı (bkz. useLeftClickTool.js) — iki bağımsız
// ScreenSpaceEventHandler kurulumu tek bir dosyada birbirine karışmasın diye.
//
// ÖNEMLİ — orta-tık sürüklemenin "titreme/vibration" kök nedeni (throttle'lı
// bir önceki düzeltme bunu ÇÖZMEDİ çünkü sorun performans değil, KAYIP
// mouseup/mousemove olaylarıydı): Cesium.ScreenSpaceEventHandler SADECE
// canvas'a bağlı native mousemove/mouseup dinleyicileri kurar. Ama .side-panel
// (sol kenar, tam yükseklik), .bottom-bar (alt kenar, tam genişlik),
// .command-bar (üst, seçim varken), .swarm-summary gibi HARİTANIN ÜZERİNDE
// duran gerçek DOM panelleri canvas'ın ÇOCUĞU DEĞİL, KARDEŞİ — imleç
// sürükleme sırasında bu panellerin ÜZERİNE gelirse (harita kenarlarına doğru
// panlarken bu sık olur) mousemove/mouseup canvas'a hiç ULAŞMAZ. Sürüklemenin
// TAM ORTASINDA bu olursa panlama o karede "donar", ama daha kötüsü: eğer
// BIRAKMA (mouseup) bir panelin üzerindeyken olursa pan.down/pan.dragging
// SONSUZA DEK "true" takılı kalır — bundan sonra HİÇBİR fare tuşu basılı
// olmasa bile canvas üzerindeki HER mousemove, aktif bir sürükleme sanılıp
// kamerayı rastgele sıçratır (kullanıcının gördüğü "titreme" tam olarak budur).
// Çözüm: MIDDLE_DOWN'dan itibaren hareket/bırakma takibini canvas-kapsamlı
// Cesium handler'ından PENCERE (window) düzeyinde native dinleyicilere
// taşımak — bunlar imlecin hangi DOM öğesinin üzerinde olduğundan bağımsız,
// HER ZAMAN ateşlenir (bkz. aşağıdaki startWindowDragTracking).

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, classifyEntityId, applyCameraPanDelta, pixelDistance } from "../engine/cesiumInteraction.js";

const DOUBLE_CLICK_MS = 350; // orta tık: iki tıklama arası bu sürenin altındaysa çift tık
const DOUBLE_CLICK_PX = 12;  // ikinci tıklamanın ilkine piksel yakınlık eşiği
const DRAG_THRESHOLD_PX = 4; // bu kadar hareket ederse tık değil sürükleme (pan) sayılır
const TARGET_HOVER_MARGIN_PX = 12; // hedef noktası yarıçapı (14px) + tolerans — bkz. aşağıdaki not

export function usePointerActions({
  viewer, onTargetRef, onSelectTargetRef, onMeasurementContextRef,
  onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef, targets = [], setGcsClass,
}) {
  // Her render'da güncellenen ref — hover-tespiti efekti yeniden kurulmadan
  // (bkz. diğer *Ref desenleri) her zaman güncel hedef listesini okuyabilsin.
  const targetsRef = useRef(targets); targetsRef.current = targets;

  useEffect(() => {
    if (!viewer) return;
    const canvas = viewer.scene.canvas;
    const handler = new Cesium.ScreenSpaceEventHandler(canvas);

    const noCtx = e => e.preventDefault();
    canvas.addEventListener("contextmenu", noCtx);
    const noMiddleAutoScroll = e => { if (e.button === 1) e.preventDefault(); };
    canvas.addEventListener("mousedown", noMiddleAutoScroll);

    const pan = { down: null, anchor: null, dragging: false, pendingPos: null };
    let singleClickTimer = null;
    let lastClick = null; // { pos:{x,y}, time }
    let lastHoverPickAt = 0;
    let lastHoveredTargetId = null;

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
      // Hedef hover tespiti — "Hedefe Git" butonunun (TargetGoToButton.jsx)
      // ne zaman görüneceğini besler. Sürükleme/pan sırasında ATLANIR (hem
      // gereksiz hem de o an zaten farklı bir niyet var); ayrıca her mousemove'da
      // DEĞİL, ~20Hz'e throttle'lanarak maliyet sınırlanır.
      //
      // KASITLI OLARAK scene.pick() KULLANILMIYOR: hedef 14px'lik küçük bir
      // nokta primitive'i olduğundan Cesium'un piksel-tam hit-test'i alt-piksel
      // düzeyinde kırılgan — fare hedefin 1-2px yakınında bile olsa arada bir
      // "isabet yok" dönebiliyor (bu yüzden buton titreşip kaybolabiliyordu).
      // Bunun yerine box-select'teki (useLeftClickTool.js) AYNI "en yakın
      // varlık + margin" yaklaşımı: hedefin projekte edilmiş ekran konumuna
      // olan piksel mesafesi TARGET_HOVER_MARGIN_PX'in altındaysa hover sayılır.
      if (!pan.down) {
        const now = performance.now();
        if (now - lastHoverPickAt > 50) {
          lastHoverPickAt = now;
          let hoveredId = null;
          let bestDist = TARGET_HOVER_MARGIN_PX;
          targetsRef.current.forEach(t => {
            const d = pixelDistance(viewer, t.coordinates, e.endPosition);
            if (d <= bestDist) { bestDist = d; hoveredId = t.id; }
          });
          if (hoveredId !== lastHoveredTargetId) {
            lastHoveredTargetId = hoveredId;
            onTargetHoverRef.current(hoveredId);
          }
        }
      }

      if (!pan.down) return;
      const d = Math.hypot(e.endPosition.x - pan.down.x, e.endPosition.y - pan.down.y);
      if (!pan.dragging && d < DRAG_THRESHOLD_PX) return; // küçük titreşimler pan başlatmasın
      if (!pan.dragging) { pan.dragging = true; setGcsClass("pan-active"); }

      // KASITLI OLARAK burada pick/kamera güncellemesi YAPILMIYOR — sadece en
      // güncel fare konumu kaydediliyor. Gerçek uygulama aşağıdaki postRender
      // dinleyicisinde, render döngüsüyle AYNI hızda (kare başına bir kez)
      // yapılıyor (bkz. applyPendingPan). Bir fare olayı saniyede yüzlerce kez
      // ateşleyebilir (yüksek anket hızlı fareler) — her birinde tam bir
      // pickEllipsoid + Cartographic dönüşümü + kamera yazması çalıştırmak,
      // simülasyonun kendi 30Hz tick'iyle rekabet eden ana thread'de birikip
      // dengesiz/patlamalı biçimde işlenmesine yol açıyordu — bu da haritanın
      // fareyle DÜZGÜN akmak yerine "titreyerek" (sıçrama+durma) kaymasına
      // neden oluyordu. Kareye bağlama, Cesium'un kendi dahili kamera
      // denetleyicisinin (ScreenSpaceCameraController) hareketi TAM OLARAK
      // nasıl uyguladığıyla aynı desendir.
      pan.pendingPos = { x: e.endPosition.x, y: e.endPosition.y };
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    // Bekleyen pan hareketini kare başına EN FAZLA BİR KEZ uygula (yukarıdaki
    // not) — mousemove'un kendisi sadece en güncel konumu kaydeder.
    const applyPendingPan = () => {
      if (!pan.dragging || !pan.pendingPos || !pan.anchor) return;
      const pos = pan.pendingPos;
      pan.pendingPos = null;
      const cur = pickGroundLatLng(viewer, pos);
      // pickEllipsoid ufuk/gökyüzüne bakarken null döner — o karede hem
      // delta uygulamayı hem anchor güncellemeyi atla (aksi halde bir sonraki
      // başarılı pick, bayat bir anchor'a karşı sahte bir sıçrama hesaplar).
      if (!cur) return;
      applyCameraPanDelta(viewer, pan.anchor, cur);
      pan.anchor = cur; // her uygulamada anchor'ı sıfırla — birikim/kayma önleme
    };
    viewer.scene.postRender.addEventListener(applyPendingPan);

    handler.setInputAction((e) => {
      const wasDragging = pan.dragging;
      pan.down = null; pan.anchor = null; pan.dragging = false; pan.pendingPos = null;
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
      viewer.scene.postRender.removeEventListener(applyPendingPan);
      canvas.removeEventListener("contextmenu", noCtx);
      canvas.removeEventListener("mousedown", noMiddleAutoScroll);
      if (singleClickTimer) clearTimeout(singleClickTimer);
      setGcsClass("");
      onTargetHoverRef.current(null); // takılı kalmış bir hover butonu bırakma
    };
  }, [viewer, setGcsClass]); // ref'ler bağımlılık gerektirmez
}
