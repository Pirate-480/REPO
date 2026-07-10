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
import { pickGroundLatLng, pixelDistance, latLngToCartesian, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { centroid } from "../engine/geometry.js";
import { resolveSnapPointFromScreen } from "../engine/snapGeometry.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

const CLOSE_HIT_PX = 16;
const ZONE_COLOR = Cesium.Color.fromCssColorString("#ff3b55"); // çizim önizlemesi için sabit renk
const ZONE_CLOSE_COLOR = Cesium.Color.fromCssColorString("#4ade80");

// At least 3 geometrically distinct points (a real triangle-or-bigger ring) —
// see the CLAMP_TO_GROUND comment where this is used.
function hasValidRing(coords) {
  if (!coords || coords.length < 3) return false;
  let distinct = 0, prev = null;
  for (const p of coords) {
    if (!prev || Math.abs(p[0] - prev[0]) > 1e-9 || Math.abs(p[1] - prev[1]) > 1e-9) distinct++;
    prev = p;
  }
  return distinct >= 3;
}

export default function ZoneDrawLayer({
  viewer,
  zones,
  active,
  onFinish,
  onCancel,
  visible = true,
  showLabels = true,
  snapEnabled = false,
  snapCandidates = [],
}) {
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]); // senkron okuma — onFinish'i setState updater'ı İÇİNDE çağırmamak için
  // Fare imlecinin ANLIK konumu — MeasureLayer.jsx'in hoverPoint'iyle AYNI amaç
  // (rubber-band önizleme + "buraya tıklarsan kapanır" ipucu, aşağıya bkz.) ve
  // AYNI throttle deseni (~20Hz, ham mousemove'da pick+setState çalıştırmamak
  // için — bkz. useMapInteractions.js'teki jitter düzeltmesiyle aynı gerekçe).
  const [hoverPoint, setHoverPoint] = useState(null);
  // İmleç ilk köşeye (kapatma mesafesi içine) yeterince yakın mı — evetse
  // o köşe büyütülüp vurgulanır, kullanıcı "buraya tıklarsan çokgeni kapatır"
  // bilgisini TIKLAMADAN önce görsel olarak alır.
  const [nearClose, setNearClose] = useState(false);

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  // Mod her açıldığında temiz başla
  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
    setHoverPoint(null);
    setNearClose(false);
  }, [active]);

  useEffect(() => {
    if (!viewer || !active) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    let lastHoverAt = 0;
    handler.setInputAction((e) => {
      const now = performance.now();
      if (now - lastHoverAt < 50) return;
      lastHoverAt = now;
      const picked = pickGroundLatLng(viewer, e.endPosition);
      setHoverPoint(resolveSnapPointFromScreen(viewer, picked, e.endPosition, snapCandidates, snapEnabled));
      setNearClose(
        pointsRef.current.length >= 3 &&
        pixelDistance(viewer, pointsRef.current[0], e.endPosition) < CLOSE_HIT_PX
      );
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer, active, snapEnabled, snapCandidates]);

  const finish = () => {
    const finished = pointsRef.current;
    pointsRef.current = [];
    setPoints([]);
    setHoverPoint(null);
    setNearClose(false);
    onFinishRef.current(finished);
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick: (e) => {
      const picked = pickGroundLatLng(viewer, e.position);
      const ll = resolveSnapPointFromScreen(viewer, picked, e.position, snapCandidates, snapEnabled);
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
    if (!viewer || !visible) return;
    // CLAMP_TO_GROUND polygons crash Cesium's TerrainOffsetProperty with a
    // "cartesian has a NaN component" error when the ring has fewer than 3
    // geometrically distinct points (zero-area/degenerate) — guard against
    // it here rather than trusting every caller of drawingStore.add to only
    // ever produce valid rings.
    const entities = zones.filter(z => hasValidRing(z.coordinates)).flatMap(z => {
      const color = Cesium.Color.fromCssColorString(z.properties.color || "#ff3b55");
      const fill = viewer.entities.add({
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
                evenColor: color.withAlpha(0.26), oddColor: color.withAlpha(0.08), repeat: 12,
              })
            : color.withAlpha(0.16),
          // NOT: Cesium'da yer-yüzeyine yapıştırılmış (CLAMP_TO_GROUND) çokgenlerde
          // outline desteklenmiyor (sessizce yok sayılır) — `polygon.outline`
          // is a silent no-op here, so the crisp dashed border is drawn as a
          // SEPARATE polyline entity below (same pattern as the geofence
          // boundary in useCesiumViewer.js).
          outline: true,
          outlineColor: color,
        },
      });
      const ring = [...z.coordinates, z.coordinates[0]].map(p => latLngToCartesian(p));
      const border = viewer.entities.add({
        polyline: {
          positions: ring,
          width: 2.2,
          clampToGround: true,
          material: color.withAlpha(0.92),
        },
      });
      return [fill, border];
    });
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, zones, visible]);

  // Devam eden çizim önizlemesi — çizgi son yerleştirilen noktadan İMLECE
  // kadar uzatılır (rubber-band, MeasureLayer.jsx'teki AYNI teknik) — önceden
  // sadece YERLEŞTİRİLMİŞ noktalar arasında çizgi vardı, kullanıcı bir
  // sonraki tıkın nereye denk geleceğini önceden GÖREMİYORDU.
  useEffect(() => {
    if (!viewer || !active || points.length === 0) return;
    const entities = [];
    // Çizim önizlemesi (hem çizgi hem noktalar) de aynı height:0/derinlik-testi
    // sorunundan etkileniyordu — kullanıcı gerçek arazi üzerinde çokgen
    // köşelerine tıkladıkça HİÇBİRİNİ göremiyordu (bkz. yukarıdaki kalıcı
    // bölge yorumunun aynısı). clampToGround/CLAMP_TO_GROUND ile düzeltilir.
    const linePoints = hoverPoint && !nearClose ? [...points, hoverPoint] : points;
    if (linePoints.length > 1) {
      entities.push(viewer.entities.add({
        polyline: {
          positions: linePoints.map(p => latLngToCartesian(p)),
          width: 2.2,
          clampToGround: true,
          material: new Cesium.PolylineDashMaterialProperty({ color: ZONE_COLOR.withAlpha(0.95), dashLength: 8 }),
        },
      }));
    }
    // İmleç kapatma mesafesindeyken çizgiyi son noktadan doğrudan İLK noktaya
    // kapat (hoverPoint'e değil) — kullanıcı çokgenin TAM OLARAK nasıl
    // kapanacağını, tıklamadan önce görür.
    if (nearClose && points.length >= 3) {
      entities.push(viewer.entities.add({
        polyline: {
          positions: [points[points.length - 1], points[0]].map(p => latLngToCartesian(p)),
          width: 2.4,
          clampToGround: true,
          material: new Cesium.PolylineDashMaterialProperty({ color: ZONE_CLOSE_COLOR, dashLength: 8 }),
        },
      }));
    }
    points.forEach((p, i) => entities.push(viewer.entities.add({
      position: latLngToCartesian(p),
      point: {
        // İlk köşe HER ZAMAN biraz büyük (kapanış noktası olduğu belli olsun);
        // imleç kapatma mesafesindeyken YEŞİLE dönüp daha da büyür — "buraya
        // tıklarsan biter" sinyalini tıklamadan ÖNCE, açıkça verir.
        pixelSize: i === 0 ? (nearClose ? 16 : 12) : 10,
        color: i === 0 && nearClose ? Cesium.Color.WHITE.withAlpha(0.92) : ZONE_COLOR,
        outlineColor: i === 0 && nearClose ? ZONE_CLOSE_COLOR : Cesium.Color.WHITE.withAlpha(0.9),
        outlineWidth: i === 0 && nearClose ? 3 : 1,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    })));
    if (hoverPoint && points.length > 0 && !nearClose) {
      entities.push(viewer.entities.add({
        position: latLngToCartesian(hoverPoint),
        point: {
          pixelSize: 11,
          color: Cesium.Color.WHITE.withAlpha(0.9),
          outlineColor: ZONE_COLOR,
          outlineWidth: 3,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }));
    }
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, active, points, hoverPoint, nearClose]);

  const labelItems = visible && showLabels ? zones.map(z => ({
    id: z.id,
    anchor: centroid(z.coordinates),
    label: z.properties.name || z.id.replace("zone-", "ZONE-"),
    className: "cesium-zone-label",
  })) : [];

  return <CesiumLabelOverlay viewer={viewer} items={labelItems} />;
}
