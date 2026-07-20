// components/MarkerLayer.jsx
// "Yer işareti" katmanı — sadece konum + kısa bir etiket taşıyan sade
// işaretleyiciler (Hedef'ten farklı: renk/önem derecesi yok). Şu an tek
// oluşturma yolu orta çift-tık menüsü (bkz. ContextActionMenu.jsx); bu
// bileşen sadece kalıcı işaretleri render eder.

import { memo, useEffect } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";
import { getMarkerIconCanvas } from "../engine/iconCache.js";

function MarkerLayer({ viewer, markers, visible = true, showLabels = true }) {
  useEffect(() => {
    if (!viewer || !visible) return;
    const entities = markers.map(m => viewer.entities.add({
      id: `marker-${m.id}`,
      position: latLngToCartesian(m.coordinates),
      billboard: {
        image: getMarkerIconCanvas(),
        width: 24,
        height: 24,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        // bkz. TargetLayer.jsx'in aynı konudaki yorumu — height:0 sabit
        // kalırsa eğik kamerada işaret, tıklanan gerçek noktadan yatay
        // olarak kaymış görünür.
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      },
    }));
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, markers, visible]);

  const labelItems = visible && showLabels ? markers.map(m => ({
    id: m.id, anchor: m.coordinates, label: m.properties.label || "Marker", className: "cesium-marker-label",
  })) : [];

  return <CesiumLabelOverlay viewer={viewer} items={labelItems} />;
}

// markers is already routed through useStableFilteredList in MapWindow.jsx
// — see TargetLayer.jsx's identical note.
export default memo(MarkerLayer);
