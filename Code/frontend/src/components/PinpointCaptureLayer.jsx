// components/PinpointCaptureLayer.jsx
// Consumes exactly the next map click while a pinpoint request (see
// usePinpointCapture.js) is active — left-click resolves it at the clicked
// ground location, right-click/Escape cancels, matching this app's
// "right-click always backs out" convention everywhere else. Renders a small
// on-map hint so the otherwise-invisible "waiting for a click" state is
// discoverable, not just a changed cursor.
//
// `activityRef`: DrawingEditHandlesLayer.jsx sets this the instant a drag
// starts directly on the armed handle (LEFT_DOWN, which always precedes this
// LEFT_CLICK for the same physical gesture) — that drag's own LEFT_UP is what
// resolves the pinpoint in that case, so this handler must NOT also resolve
// it a second time for the same click.
import { useEffect } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng } from "../engine/cesiumInteraction.js";

export default function PinpointCaptureLayer({ viewer, active, label, onPick, onCancel, activityRef = null }) {
  useEffect(() => {
    if (!viewer || !active) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);

    handler.setInputAction((event) => {
      if (activityRef?.current) { activityRef.current = false; return; }
      const latlng = pickGroundLatLng(viewer, event.position);
      if (latlng) onPick(latlng);
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    handler.setInputAction(() => onCancel(), Cesium.ScreenSpaceEventType.RIGHT_DOWN);

    const onKey = (e) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);

    return () => {
      handler.destroy();
      window.removeEventListener("keydown", onKey);
    };
  }, [viewer, active, onPick, onCancel]);

  if (!active) return null;

  return (
    <div className="pinpoint-hint">
      <span className="pinpoint-hint__dot"/>
      Click the map — or drag the highlighted point — to set {label || "the new location"} — Right-click or Esc to cancel
    </div>
  );
}
