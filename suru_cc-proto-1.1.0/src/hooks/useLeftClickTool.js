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

const DRAG_THRESHOLD_PX = 4;   // bu kadar hareket ederse tık değil sürükleme (box-select) sayılır
const AIRCRAFT_HIT_MARGIN_PX = 23; // billboard genişliği/2 (bkz. AircraftLayer.jsx AIRCRAFT_ICON_SIZE_PX)
const POINT_HIT_MARGIN_PX    = 10; // hedef noktası yarıçapı (bkz. TargetLayer.jsx pixelSize:14)
// Tek bir viewer.scene.pick() sadece EN ÜSTTEKİ nesneyi döner — MissionRouteLayer.jsx'in
// çizdiği (dekoratif, hiçbir tıklama semantiği olmayan) rota çizgisi tam bir
// uçağın üzerinden/yakınından geçtiğinde bu çizgi seçilip "tanınmayan entity"
// sayılıyor, ALTINDAKİ/yakınındaki uçağa hiç bakılmadan işlem durduruluyordu
// ("ilk sürü giderken ikinci sürüyü seçemiyorum" şikayetinin kök nedeni — ilk
// sürünün rota çizgisi tam o sırada haritada duruyor). drillPick, aynı pikselin
// ALTINDAKİ birden fazla nesneyi sırayla döner; tanınmayan/dekoratif olanları
// atlayıp gerçekten anlamlı bir eşleşme (bilinen entity türü ya da uçak) bulana
// kadar devam ederiz.
const MAX_DRILL_PICKS = 8;

export function useLeftClickTool({
  viewer, mode, onBoxSelectRef, onAircraftClickRef, onSelectTargetRef,
  onSelectZoneRef, onSelectRouteRef, onTargetGoToClickRef, onMarkerGoToClickRef, onRouteGoToClickRef, onClearGoToRef,
  acRef, targets = [], zones = [], routes = [],
  setGcsClass,
}) {
  const selectActive = mode === "SELECT";
  const clickOnlyActive = mode === "NORMAL";

  // Her render'da güncellenen ref'ler — drawingStore listeleri sık değişse
  // bile ScreenSpaceEventHandler'ın yeniden kurulmasını (ve olası bir
  // sürüklemenin ortasında kesilmesini) tetiklemesin diye (bkz. MapLasso.jsx'in
  // eski *Ref deseni — aynı gerekçe). Not: Yer İşaretleri için ayrı bir dizi
  // GEREKMEZ — marker tıklaması (targetler gibi) doğrudan Cesium entity id'sinden
  // (bkz. handleEntityClick) çözülür, findEntitiesInBox'un proximity taramasına dahil değil.
  const targetsRef = useRef(targets); targetsRef.current = targets;
  const zonesRef   = useRef(zones);   zonesRef.current   = zones;
  const routesRef  = useRef(routes);  routesRef.current  = routes;

  useEffect(() => {
    if (!viewer || (!selectActive && !clickOnlyActive)) return;
    const canvas = viewer.scene.canvas;
    const handler = new Cesium.ScreenSpaceEventHandler(canvas);
    let leftDown = false;
    let dragging = false;
    let startPos = null;
    let boxEl = null;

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

    // Aynı piksel altındaki TÜM nesneleri (en üstten alta) sırayla dener —
    // MissionRouteLayer.jsx'in dekoratif rota çizgisi gibi hiçbir tıklama
    // semantiği olmayan bir entity üstte çıkarsa onu atlayıp ALTINDAKİ gerçek
    // hedefi (bilinen bir entity türü ya da bir uçak billboard'u) bulur.
    // Hiçbiri bulunamazsa { hit:null, aircraftId:null } döner (gerçekten boş alan).
    const pickActionable = (position) => {
      const picks = viewer.scene.drillPick(position, MAX_DRILL_PICKS);
      for (const picked of picks) {
        if (picked?.id instanceof Cesium.Entity) {
          const hit = classifyEntityId(picked.id.id);
          if (hit) return { hit, aircraftId: null };
          continue; // tanınmayan/dekoratif entity — bir alttakine bak
        }
        if (picked && picked.id !== undefined) {
          return { hit: null, aircraftId: picked.id }; // billboard.id = uçağın kendi id'si
        }
      }
      return { hit: null, aircraftId: null };
    };

    // Hedef/bölge/rota entity'sine tıklama — "Seç" AÇIK ya da KAPALI, HER
    // MODDA aynı şekilde çalışır: bunlar detay/düzenleme panelini açan HAFİF
    // bir etkileşim, "Seç" aracının gerçek amacı olan İHA çoklu seçimi/
    // bounding-box'tan farklı. Sadece uçak billboard'una tıklama ve box-select
    // hâlâ SELECT modunu gerektiriyor. Hedefe tıklama artık seçim olsun
    // olmasın HER ZAMAN detay panelini açar VE Go-to butonunu tetikler (bkz.
    // TargetGoToButton.jsx/MarkerGoToButton.jsx — artık HOVER değil TIKLAMA
    // tabanlı, eski hover-titreme sorununu tamamen ortadan kaldırır). Yer
    // İşaretinin kendi bir detay/düzenleme paneli yok, sadece Go-to butonunu tetikler.
    const handleEntityClick = (hit) => {
      if (hit.kind === "target") {
        onSelectTargetRef.current(hit.rawId);
        onTargetGoToClickRef.current(hit.rawId);
      } else if (hit.kind === "marker") {
        onMarkerGoToClickRef.current(hit.rawId);
      } else if (hit.kind === "zone") {
        onSelectZoneRef.current(hit.rawId);
      } else if (hit.kind === "route") {
        onSelectRouteRef.current(hit.rawId);
        onRouteGoToClickRef.current(hit.rawId);
      }
    };

    handler.setInputAction((e) => {
      leftDown = true; dragging = false;
      startPos = { x: e.position.x, y: e.position.y };
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    handler.setInputAction((e) => {
      if (!leftDown) return;
      const d = Math.hypot(e.endPosition.x - startPos.x, e.endPosition.y - startPos.y);
      if (!dragging && d < DRAG_THRESHOLD_PX) return; // küçük titreşimler sürükleme başlatmasın
      dragging = true;

      if (selectActive) updateBoxEl(startPos.x, startPos.y, e.endPosition.x, e.endPosition.y);
      // clickOnlyActive (NORMAL): sürükleme kasıtlı olarak HİÇBİR ŞEY yapmaz
      // (ne pan ne box) — harita SADECE orta tıkla kaydırılır.
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction((e) => {
      leftDown = false;
      const wasDragging = dragging;
      dragging = false;

      if (clickOnlyActive) {
        if (wasDragging) return; // sürüklemeydi — kasıtlı no-op, tık semantiği yok
        // Seç kapalıyken düz bir tık uçak SEÇMEZ, AMA bir hedef/bölge/rota'ya
        // denk gelirse yine de detay panelini açar (yukarıdaki not). Tanınan
        // hiçbir şeye denk gelmeyen bir tık (boş alan) açık Go-to butonunu kapatır.
        const { hit } = pickActionable(e.position);
        if (hit) handleEntityClick(hit);
        else onClearGoToRef.current();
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
      const { hit, aircraftId } = pickActionable(e.position);
      if (hit) handleEntityClick(hit);
      else if (aircraftId != null) onAircraftClickRef.current(aircraftId); // Go-to'ya DOKUNMAZ (bkz. handleEntityClick'in dosya başı notu: önce hedefe tıklayıp sonra sürü seçmek de geçerli bir akış)
      else onClearGoToRef.current(); // gerçekten boş bir alan
    }, Cesium.ScreenSpaceEventType.LEFT_UP);

    return () => {
      removeBoxEl();
      setGcsClass("");
      handler.destroy();
    };
  }, [viewer, selectActive, clickOnlyActive, setGcsClass]); // ref'ler bağımlılık gerektirmez
}
