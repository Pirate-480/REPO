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

export default function RouteDrawLayer({ viewer, routes = [], active, onFinish, onCancel }) {
  const [points, setPoints] = useState([]);
  const pointsRef = useRef([]);

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  useEffect(() => {
    if (active) { pointsRef.current = []; setPoints([]); }
  }, [active]);

  const finish = () => {
    const finished = pointsRef.current;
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

  useEffect(() => {
    if (!viewer || !active || points.length === 0) return;
    const entities = [];
    if (points.length > 1) {
      entities.push(viewer.entities.add({
        polyline: {
          positions: points.map(p => latLngToCartesian(p)),
          width: 3,
          clampToGround: true,
          material: ROUTE_COLOR.withAlpha(0.85),
        },
      }));
    }
    points.forEach((p, i) => entities.push(viewer.entities.add({
      position: latLngToCartesian(p),
      point: { pixelSize: i === 0 ? 10 : 7, color: ROUTE_COLOR, heightReference: Cesium.HeightReference.CLAMP_TO_GROUND },
    })));
    return () => entities.forEach(e => viewer.entities.remove(e));
  }, [viewer, active, points]);

  // Kalıcı (kaydedilmiş) rotalar — mod ne olursa olsun her zaman render edilir.
  // clampToGround: true — bkz. ZoneDrawLayer.jsx'in CLAMP_TO_GROUND yorumu,
  // aynı height:0/derinlik-testi görünmezliği rotalarda da geçerliydi.
  useEffect(() => {
    if (!viewer) return;
    const entities = routes.map(r => viewer.entities.add({
      id: `route-${r.id}`,
      polyline: {
        positions: r.coordinates.map(p => latLngToCartesian(p)),
        width: 3,
        clampToGround: true,
        material: ROUTE_COLOR.withAlpha(0.6),
      },
    }));
    return () => entities.forEach(e => viewer.entities.remove(e));
  }, [viewer, routes]);

  const labelItems = routes.map(r => ({
    id: r.id,
    anchor: r.coordinates[0],
    label: r.properties.name || "Rota",
    className: "cesium-target-label",
  }));

  return <CesiumLabelOverlay viewer={viewer} items={labelItems} />;
}
