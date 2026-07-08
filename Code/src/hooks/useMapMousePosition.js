import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng } from "../engine/cesiumInteraction.js";

// Live ground position under the mouse cursor (PRD Issue #28). Registers its
// own independent Cesium.ScreenSpaceEventHandler on the same canvas that
// useGlobalCancelAndPan.js and useCircularSelect.js already each bind their
// own handler instances to — Cesium dispatches MOUSE_MOVE to every bound
// handler instance independently, so this coexists safely with those
// without needing to touch either file (confirmed by the existing pattern:
// those two hooks already run side by side today).
const READOUT_THROTTLE_MS = 100;

export function useMapMousePosition(viewer) {
  const [position, setPosition] = useState(null); // [lat, lng] | null
  const lastEmitRef = useRef(0);

  useEffect(() => {
    if (!viewer) return undefined;
    const canvas = viewer.scene.canvas;
    const handler = new Cesium.ScreenSpaceEventHandler(canvas);

    handler.setInputAction((e) => {
      const ll = pickGroundLatLng(viewer, e.endPosition);
      const now = performance.now();
      if (now - lastEmitRef.current >= READOUT_THROTTLE_MS) {
        lastEmitRef.current = now;
        setPosition(ll);
      }
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    const onLeave = () => setPosition(null);
    canvas.addEventListener("mouseleave", onLeave);

    return () => {
      handler.destroy();
      canvas.removeEventListener("mouseleave", onLeave);
    };
  }, [viewer]);

  return position;
}
