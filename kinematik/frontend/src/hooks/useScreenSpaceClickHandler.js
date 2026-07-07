// hooks/useScreenSpaceClickHandler.js
// ZoneDrawLayer/RouteDrawLayer/MeasureLayer/TargetLayer'ın hepsi aynı
// iskeleti paylaşıyordu: viewer hazır + active iken tıkla/çift-tıkla/Escape
// dinleyicileri kur, active kapanınca veya unmount'ta temizle. Leaflet
// sürümündeki map.on(...)/map.off(...) çiftinin doğrudan karşılığı.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";

export function useScreenSpaceClickHandler(viewer, active, { onClick, onDoubleClick, onCancel }) {
  const onClickRef = useRef(onClick);
  onClickRef.current = onClick;
  const onDoubleClickRef = useRef(onDoubleClick);
  onDoubleClickRef.current = onDoubleClick;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!viewer || !active) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);

    if (onClickRef.current) {
      handler.setInputAction(
        (e) => onClickRef.current(e),
        Cesium.ScreenSpaceEventType.LEFT_CLICK
      );
    }
    if (onDoubleClickRef.current) {
      handler.setInputAction(
        (e) => onDoubleClickRef.current(e),
        Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK
      );
    }

    const onKey = (e) => { if (e.key === "Escape") onCancelRef.current?.(); };
    window.addEventListener("keydown", onKey);

    return () => {
      handler.destroy();
      window.removeEventListener("keydown", onKey);
    };
  }, [viewer, active]);
}
