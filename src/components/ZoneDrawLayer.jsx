// components/ZoneDrawLayer.jsx
// Yasak bölge (çokgen) çizimi ve render'ı. "DRAW_ZONE" modundayken haritaya
// sırayla tıklanan noktaları biriktirir, ilk noktaya yakın tıklanınca veya
// çift tıklanınca çokgeni kapatıp onFinish'i (MapWindow → drawingStore.add)
// çağırır. Mevcut bölgeler her zaman (mod ne olursa olsun) kendi renk/tarama
// ayarlarıyla çokgen olarak render edilir — Cesium entity'leri imperatif
// olarak kurulur. id'ler "zone-" önekiyle etiketlenir, MapLasso bu öneki
// tıklama yönlendirmesinde tanır (ZoneDetailsPanel'i açmak için).

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, pixelDistance, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { centroid } from "../engine/geometry.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

const CLOSE_HIT_PX = 16;
const ZONE_COLOR = Cesium.Color.fromCssColorString("#ff3b55"); // çizim önizlemesi için sabit renk

export default function ZoneDrawLayer({ viewer, zones, active, onFinish, onCancel }) {
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]); // senkron okuma — onFinish'i setState updater'ı İÇİNDE çağırmamak için

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  // Mod her açıldığında temiz başla
  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
  }, [active]);

  const finish = () => {
    const finished = pointsRef.current;
    pointsRef.current = [];
    setPoints([]);
    onFinishRef.current(finished);
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick: (e) => {
      const ll = pickGroundLatLng(viewer, e.position);
      if (!ll) return;
      if (pointsRef.current.length >= 3 && pixelDistance(viewer, pointsRef.current[0], e.position) < CLOSE_HIT_PX) {
        finish();
        return;
      }
      const next = [...pointsRef.current, ll];
      pointsRef.current = next;
      setPoints(next);
    },
    onDoubleClick: () => { if (pointsRef.current.length >= 3) finish(); },
    onCancel,
  });

  // Kalıcı bölgeler — mod ne olursa olsun her zaman render edilir
  useEffect(() => {
    if (!viewer) return;
    const entities = zones.map(z => {
      const color = Cesium.Color.fromCssColorString(z.properties.color || "#ff3b55");
      return viewer.entities.add({
        id: `zone-${z.id}`,
        polygon: {
          hierarchy: z.coordinates.map(p => latLngToCartesian(p)),
          // height:0 (deniz seviyesi) sabitti — Türkiye geneli gerçek arazi
          // verisi + depthTestAgainstTerrain (bkz. cesiumProviders.js) eklenene
          // kadar bu zaten "yer seviyesi" demekti. Artık dağlık/tepelik her
          // yerde gerçek arazi height:0'ın ÜSTÜNDE olduğundan bölge, arazinin
          // ALTINDA kalıp derinlik testiyle tamamen gizleniyordu — haritada
          // sadece etiket/ikon (CesiumLabelOverlay, bir Cesium entity'si
          // DEĞİL, ekran-uzayı HTML overlay'i olduğundan derinlik testinden
          // etkilenmiyor) görünüyor, dairenin/çokgenin kendisi hiç görünmüyordu
          // ("alan böyle tanımlanmaz" şikâyeti). CLAMP_TO_GROUND, çokgeni
          // (temsili yüksekliğinden bağımsız) doğrudan GERÇEK arazi yüzeyine
          // "yapıştırır" — height artık anlamsız, kaldırıldı.
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          // Taktiksel yarı-saydam dolgu — TAM EKRAN kaplayan koyu/siyah bir
          // overlay değil, bölgenin kendi rengiyle düşük alfalı bir dolgu
          // (0.2 sabit alfa, taralı modda da ortalama benzer yoğunluk).
          material: z.properties.hatch
            ? Cesium.Material.fromType("Stripe", {
                evenColor: color.withAlpha(0.3), oddColor: color.withAlpha(0.1), repeat: 12,
              })
            : color.withAlpha(0.2),
          // NOT: Cesium'da yer-yüzeyine yapıştırılmış (CLAMP_TO_GROUND) çokgenlerde
          // outline desteklenmiyor (sessizce yok sayılır) — dolgu görünürlüğü
          // (asıl sorun) buna değer, kenar çizgisi kaybı kabul edilebilir.
          outline: true,
          outlineColor: color,
        },
      });
    });
    return () => entities.forEach(e => viewer.entities.remove(e));
  }, [viewer, zones]);

  // Devam eden çizim önizlemesi
  useEffect(() => {
    if (!viewer || !active || points.length === 0) return;
    const entities = [];
    // Çizim önizlemesi (hem çizgi hem noktalar) de aynı height:0/derinlik-testi
    // sorunundan etkileniyordu — kullanıcı gerçek arazi üzerinde çokgen
    // köşelerine tıkladıkça HİÇBİRİNİ göremiyordu (bkz. yukarıdaki kalıcı
    // bölge yorumunun aynısı). clampToGround/CLAMP_TO_GROUND ile düzeltilir.
    if (points.length > 1) {
      entities.push(viewer.entities.add({
        polyline: {
          positions: points.map(p => latLngToCartesian(p)),
          width: 2,
          clampToGround: true,
          material: new Cesium.PolylineDashMaterialProperty({ color: ZONE_COLOR, dashLength: 8 }),
        },
      }));
    }
    points.forEach((p, i) => entities.push(viewer.entities.add({
      position: latLngToCartesian(p),
      point: { pixelSize: i === 0 ? 10 : 7, color: ZONE_COLOR, heightReference: Cesium.HeightReference.CLAMP_TO_GROUND },
    })));
    return () => entities.forEach(e => viewer.entities.remove(e));
  }, [viewer, active, points]);

  const labelItems = zones.map(z => ({
    id: z.id,
    anchor: centroid(z.coordinates),
    label: `${z.properties.icon || "🚫"} ${z.properties.name || ""}`.trim(),
    className: "cesium-target-label",
  }));

  return <CesiumLabelOverlay viewer={viewer} items={labelItems} />;
}
