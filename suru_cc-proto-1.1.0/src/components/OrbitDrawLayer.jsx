// components/OrbitDrawLayer.jsx
// "Çember At" komutunun ikinci (kenar noktası) tıklamasını toplar — merkez
// zaten belirlenmiş (bkz. useOrbitTool.js#start, orta çift-tık menüsünün
// açıldığı nokta). Önizleme dairesi mouseCoord'u izler (useMapInteractions.js'in
// zaten ~5Hz throttled izlediği fare konumu) — ekstra bir mouse-move
// dinleyicisi EKLEMEZ.

import { useEffect } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { circlePolygon, haversineMeters } from "../engine/geometry.js";
import { formatDistanceMeters } from "../engine/formatters.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

const ORBIT_COLOR = Cesium.Color.fromCssColorString("#ffb020");

export default function OrbitDrawLayer({ viewer, active, center, mouseCoord, onFinish, onCancel }) {
  useScreenSpaceClickHandler(viewer, active, {
    onClick: (e) => {
      const ll = pickGroundLatLng(viewer, e.position);
      if (ll) onFinish(ll);
    },
    onCancel,
  });

  const previewPoint = active && center ? mouseCoord : null;
  const radiusMeters = previewPoint ? haversineMeters(center, previewPoint) : 0;

  useEffect(() => {
    if (!viewer || !previewPoint || radiusMeters < 1) return;
    const ring = circlePolygon(center, radiusMeters);
    const entities = [
      viewer.entities.add({
        polyline: {
          positions: [...ring, ring[0]].map(p => latLngToCartesian(p)),
          width: 2,
          clampToGround: true,
          material: new Cesium.PolylineDashMaterialProperty({ color: ORBIT_COLOR.withAlpha(0.85), dashLength: 12 }),
        },
      }),
      viewer.entities.add({
        position: latLngToCartesian(center),
        point: {
          pixelSize: 8,
          color: ORBIT_COLOR,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 1,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }),
    ];
    return () => { if (!viewer.isDestroyed()) entities.forEach(e => viewer.entities.remove(e)); };
  }, [viewer, center, previewPoint, radiusMeters]);

  const labelItems = previewPoint ? [{
    id: "orbit-radius-preview",
    anchor: center,
    label: `⟳ ${formatDistanceMeters(radiusMeters)} — click to set orbit`,
    className: "cesium-target-label",
  }] : [];

  return <CesiumLabelOverlay viewer={viewer} items={labelItems} />;
}
