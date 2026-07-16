// components/MarkerGoToButton.jsx
// TargetGoToButton.jsx'in Yer İşareti karşılığı — bir Yer İşareti'ne
// TIKLANINCA (hover DEĞİL) VE seçili bir sürü varken beliren "Yer İşaretine
// Git" butonu. Aynı "sürüyü bir lat/lng'e gönder" yolunu (onGoTo →
// onTargetRef.current) kullanır — hedef/yer işareti/serbest nokta arasında
// engine seviyesinde hiçbir fark yok, sadece koordinatın kaynağı değişiyor.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, groundElevationMeters } from "../engine/cesiumInteraction.js";
import Icon from "./icons/Icon.jsx";

export default function MarkerGoToButton({ viewer, markers, activeMarkerId, hasSelection, onGoTo }) {
  const elRef = useRef(null);
  const marker = hasSelection && activeMarkerId != null
    ? markers.find(m => m.id === activeMarkerId) ?? null
    : null;

  useEffect(() => {
    if (!viewer || !marker) return;
    const update = () => {
      const el = elRef.current;
      if (!el) return;
      // TargetGoToButton.jsx / CesiumLabelOverlay.jsx'teki AYNI düzeltme —
      // height:0 yerine gerçek arazi yüksekliği kullanmak, eğik kamerada
      // butonun görsel noktadan yatay olarak kaymasını önler.
      const markerHeight = groundElevationMeters(viewer, marker.coordinates) ?? 0;
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, latLngToCartesian(marker.coordinates, markerHeight));
      if (!win) { el.style.display = "none"; return; }
      el.style.display = "flex";
      el.style.left = `${win.x}px`;
      el.style.top = `${win.y}px`;
    };
    viewer.scene.postRender.addEventListener(update);
    update();
    return () => { if (!viewer.isDestroyed()) viewer.scene.postRender.removeEventListener(update); };
  }, [viewer, marker]);

  if (!marker) return null;

  return (
    <button
      ref={elRef}
      className="target-goto-btn"
      onMouseDown={e => e.stopPropagation()} // haritanın sol-tık pan/seçim mantığıyla çakışmasın
      onClick={() => onGoTo(marker.coordinates)}
      title="Send selected swarm to this marker"
    >
      <Icon name="marker-pin" size={14}/> Go to Marker
    </button>
  );
}
