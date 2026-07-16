// components/TargetPingLayer.jsx
// Hedefe gönderim "ping" işaretçisi — seçili İHA'lar bir noktaya gönderildiğinde
// o noktada beliren tek billboard. Filo hedefe varınca (show=false) kaybolur.

import { useEffect, useRef } from "react";
import { getTargetIconCanvas } from "../engine/iconCache.js";
import { latLngToCartesian } from "../engine/cesiumInteraction.js";

export default function TargetPingLayer({ viewer, coord, show }) {
  const entityRef = useRef(null);

  useEffect(() => {
    if (!viewer) return;
    if (entityRef.current) {
      viewer.entities.remove(entityRef.current);
      entityRef.current = null;
    }
    if (coord && show) {
      entityRef.current = viewer.entities.add({
        position: latLngToCartesian(coord),
        billboard: {
          image: getTargetIconCanvas(),
          width: 32, height: 32,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
    }
  }, [viewer, coord, show]);

  return null;
}
