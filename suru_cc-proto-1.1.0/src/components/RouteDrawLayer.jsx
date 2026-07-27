// components/RouteDrawLayer.jsx
// Özel rota çizimi — "DRAW_ROUTE" modundayken haritaya sırayla tıklanan
// noktalar birer waypoint olarak biriktirilir (ZoneDrawLayer/MeasureLayer ile
// aynı tıkla-ekle deseni). Çift tıklayınca (en az 2 nokta varken) onFinish
// (waypoints) çağrılır — HA'lar bu noktaları sırayla takip eder.
//
// Kalıcı (kaydedilmiş) rotalar da bu bileşen tarafından render edilir — id'ler
// "route-" önekiyle etiketlenir, MapLasso bu öneki tıklama yönlendirmesinde
// tanır (RouteDetailsPanel'i açmak için).

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

const ROUTE_COLOR = Cesium.Color.fromCssColorString("#00c2ff");
const DUPLICATE_POINT_EPSILON_DEG = 1e-7; // ekvator yakınında ~1 cm

export function dedupeRoutePoints(points) {
  return points.reduce((out, point) => {
    const previous = out[out.length - 1];
    if (!previous
      || Math.abs(previous[0] - point[0]) > DUPLICATE_POINT_EPSILON_DEG
      || Math.abs(previous[1] - point[1]) > DUPLICATE_POINT_EPSILON_DEG) {
      out.push(point);
    }
    return out;
  }, []);
}

export default function RouteDrawLayer({ viewer, routes = [], active, onFinish, onCancel }) {
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]);

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
  }, [active]);

  const finish = () => {
    // Cesium'da LEFT_DOUBLE_CLICK, iki LEFT_CLICK'ten sonra gelir. Son
    // koordinat iki kez birikse bile bunu burada tek checkpoint'e indir;
    // aksi halde backend'e sifir uzunluklu son bacak gidiyordu.
    const finished = dedupeRoutePoints(pointsRef.current);
    pointsRef.current = [];
    setPoints([]);
    if (finished.length >= 2) onFinishRef.current(finished);
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick: (e) => {
      const ll = pickGroundLatLng(viewer, e.position);
      if (!ll) return;
      const next = [...pointsRef.current, ll];
      pointsRef.current = next;
      setPoints(next);
    },
    onDoubleClick: () => { if (pointsRef.current.length >= 2) finish(); },
    onCancel,
  });

  // Numbered vertex marker — shared shape for both the live drawing preview
  // and saved routes (see below), matching the design system's "numbered
  // point = path vertex" convention (precision mission-planning needs to see
  // vertex ORDER, not just position — bkz. design.md "Route/Path Drafting:
  // Show numbered points").
  const numberedPoint = (position, index, { pixelSize = 9, alpha = 1 } = {}) => ({
    position,
    point: {
      pixelSize: index === 0 ? pixelSize + 3 : pixelSize,
      color: ROUTE_COLOR.withAlpha(alpha),
      outlineColor: Cesium.Color.WHITE.withAlpha(alpha),
      outlineWidth: 1,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
    label: {
      text: String(index + 1),
      font: "700 10px sans-serif",
      fillColor: Cesium.Color.WHITE.withAlpha(alpha),
      pixelOffset: new Cesium.Cartesian2(0, -14),
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
  });

  useEffect(() => {
    if (!viewer || !active || points.length === 0) return;
    const entities = [];
    if (points.length > 1) {
      entities.push(viewer.entities.add({
        polyline: {
          positions: points.map(p => latLngToCartesian(p)),
          width: 3,
          clampToGround: true,
          material: new Cesium.PolylineDashMaterialProperty({ color: ROUTE_COLOR.withAlpha(0.85), dashLength: 16 }),
        },
      }));
    }
    points.forEach((p, i) => entities.push(viewer.entities.add(numberedPoint(latLngToCartesian(p), i))));
    return () => { if (!viewer.isDestroyed()) entities.forEach(e => viewer.entities.remove(e)); };
  }, [viewer, active, points]);

  // Kalıcı (kaydedilmiş) rotalar — mod ne olursa olsun her zaman render edilir.
  // clampToGround: true — bkz. ZoneDrawLayer.jsx'in CLAMP_TO_GROUND yorumu,
  // aynı height:0/derinlik-testi görünmezliği rotalarda da geçerliydi.
  // Her köşe kendi numaralı noktasıyla da render edilir (çizim önizlemesiyle
  // AYNI numaralandırma) — kaydedilmiş bir rotanın waypoint sırası, sadece
  // isim etiketine bakarak değil haritanın kendisinden de doğrulanabilsin.
  useEffect(() => {
    if (!viewer) return;
    const entities = [];
    routes.filter(r => r.properties?.showDraft !== false).forEach(r => {
      entities.push(viewer.entities.add({
        id: `route-${r.id}`,
        polyline: {
          positions: r.coordinates.map(p => latLngToCartesian(p)),
          width: 3,
          clampToGround: true,
          material: new Cesium.PolylineDashMaterialProperty({ color: ROUTE_COLOR.withAlpha(0.75), dashLength: 16 }),
        },
      }));
      r.coordinates.forEach((p, i) => entities.push(viewer.entities.add(
        numberedPoint(latLngToCartesian(p), i, { pixelSize: 6, alpha: 0.75 })
      )));
    });
    return () => { if (!viewer.isDestroyed()) entities.forEach(e => viewer.entities.remove(e)); };
  }, [viewer, routes]);

  const labelItems = routes.filter(r => r.properties?.showDraft !== false).map(r => ({
    id: r.id,
    anchor: r.coordinates[0],
    label: r.properties.name || "Route",
    className: "cesium-target-label",
  }));

  return <CesiumLabelOverlay viewer={viewer} items={labelItems} />;
}
