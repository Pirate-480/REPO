import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng } from "../engine/cesiumInteraction.js";

// Tracks the ground [lat,lng] under the cursor while a draw-mode tool is
// active, for live-preview rendering (RUL-006-style "update as the mouse
// moves"). This exact effect was duplicated verbatim across MeasureLayer,
// RouteDrawLayer, and AreaDrawLayer; extracted here since — unlike the
// draft-rendering raf loops, which differ meaningfully per tool — this one
// is identical in every caller and safe to share without genericizing
// anything tool-specific.
export function useHoverGroundPosition(viewer, active) {
  const mouseRef = useRef(null);

  useEffect(() => {
    if (!viewer || !active) return undefined;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction((e) => {
      mouseRef.current = pickGroundLatLng(viewer, e.endPosition);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer, active]);

  return mouseRef;
}
