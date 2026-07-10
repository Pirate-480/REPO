// components/TargetLayer.jsx
// "Hedef" aracı — DRAW_TARGET modundayken haritaya tıklanan noktaya yeni bir
// hedef ekler (MapWindow → drawingStore.add). Mevcut hedefler her zaman (mod ne
// olursa olsun) önem seviyesine göre renklendirilmiş nokta olarak render edilir;
// üzerine tıklama seçimi MapLasso'nun ortak scene.pick() yönlendirmesinden
// gelir (bkz. MapLasso.jsx — tek <canvas>'ta ayrı DOM node'ları olmadığından
// tüm tıklama yönlendirmesi tek yerde toplanmalı).
//
// Not: Leaflet sürümünde etiketler sadece hover'da görünen <Tooltip>'ti;
// Cesium entity'lerinde yerleşik bir hover-tooltip karşılığı olmadığından
// (ekran-uzayı pick + DOM senkronizasyonu ek karmaşıklık getirir) burada
// kalıcı (her zaman görünen) etiketlere basitleştirildi — MeasureLayer'daki
// permanent tooltip'lerle aynı CesiumLabelOverlay mekanizması kullanılıyor.

import { useEffect } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, latLngToCartesian, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

export default function TargetLayer({ viewer, targets, active, onMapClick, onCancel, visible = true, showLabels = true }) {
  useScreenSpaceClickHandler(viewer, active, {
    onClick: (e) => {
      const ll = pickGroundLatLng(viewer, e.position);
      if (ll) onMapClick(ll);
    },
    onCancel,
  });

  // Kalıcı hedef noktaları — id'ler "target-" önekiyle etiketlenir, MapLasso
  // bu öneki tıklama yönlendirmesinde tanır.
  useEffect(() => {
    if (!viewer || !visible) return;
    const entities = targets.map(t => viewer.entities.add({
      id: `target-${t.id}`,
      position: latLngToCartesian(t.coordinates),
      point: {
        pixelSize: 14,
        color: Cesium.Color.fromCssColorString(t.properties.color).withAlpha(0.55),
        outlineColor: Cesium.Color.fromCssColorString(t.properties.color),
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        // height:0 sabitti — derinlik testi kapalı olduğundan (yukarıdaki
        // satır) nokta hiçbir zaman "gizlenmiyordu" ama gerçek arazi
        // yüksekliğinden bağımsız her zaman deniz seviyesinde render
        // ediliyordu; eğik kamerada bu, noktanın tıklanan yerden yatay
        // olarak kaymış görünmesine yol açıyordu (bkz. CesiumLabelOverlay.jsx'in
        // aynı konudaki yorumu).
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      },
    }));
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, targets, visible]);

  const labelItems = visible && showLabels ? targets.map(t => ({
    id: t.id,
    anchor: t.coordinates,
    label: t.properties.name ? `TARGET: ${t.properties.name}` : "TARGET",
    className: "cesium-target-label",
  })) : [];

  return <CesiumLabelOverlay viewer={viewer} items={labelItems} />;
}
