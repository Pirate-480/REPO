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

import { memo, useEffect } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, latLngToCartesian, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { createHeightLockGroup, lockPointToSampledHeight } from "../engine/terrainSampling.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { getTargetIconCanvas } from "../engine/iconCache.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

function TargetLayer({ viewer, targets, active, onMapClick, onCancel, visible = true, showLabels = true }) {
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
    const cancelledRef = { current: false };
    const heightLocks = createHeightLockGroup(viewer);
    const entities = targets.map(t => viewer.entities.add({
      id: `target-${t.id}`,
      position: latLngToCartesian(t.coordinates),
      billboard: {
        image: getTargetIconCanvas(t.properties.color),
        width: 32,
        height: 32,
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
    // Targets never move, so once the real terrain height is known there's no
    // reason to keep re-clamping every frame — see AirportLayer.jsx's
    // identical fix and its comment on why CLAMP_TO_GROUND alone visibly
    // drifts (re-samples whatever terrain LOD happens to be loaded THAT
    // frame) as finer tiles stream in during a zoom. lockPointToSampledHeight
    // does the initial fixed-level lock; heightLocks (createHeightLockGroup,
    // same mechanism ZoneDrawLayer.jsx uses for saved vertices) keeps
    // re-converging the point onto the currently-rendered LOD as the camera
    // settles/finer tiles stream in, so it doesn't lag behind and visibly
    // drift sideways under the oblique camera at extreme zoom.
    entities.forEach((entity, index) => {
      lockPointToSampledHeight(viewer, entity, targets[index].coordinates, cancelledRef);
      heightLocks.track(entity, targets[index].coordinates);
    });
    return () => {
      cancelledRef.current = true;
      heightLocks.dispose();
      removeCesiumEntities(viewer, entities);
    };
  }, [viewer, targets, visible]);

  const labelItems = visible && showLabels ? targets.map(t => ({
    id: t.id,
    anchor: t.coordinates,
    label: t.properties.name ? `TARGET: ${t.properties.name}` : "TARGET",
    className: "cesium-target-label",
  })) : [];

  return <CesiumLabelOverlay viewer={viewer} items={labelItems} />;
}

// Declarative/prop-driven only (no direct store subscription) — React.memo
// lets a telemetry-driven MapWindow re-render (up to 5Hz) skip re-invoking
// this component entirely when targets/active/visible/showLabels/the two
// callbacks haven't actually changed. Depends on onMapClick/onCancel being
// stable references (useTargetTool.js wraps them in useCallback for exactly
// this reason) and `targets` being stable (useStableFilteredList).
export default memo(TargetLayer);
