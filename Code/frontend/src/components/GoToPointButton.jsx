// components/GoToPointButton.jsx
// Shared floating button anchored to a single map coordinate, used wherever a
// discoverable "jump the camera here / send selected aircraft here" action is
// needed for something that ISN'T itself an aircraft/target/marker entity
// (those have their own dedicated TargetGoToButton.jsx) — a drawing's edit
// vertex handle (DrawingEditHandlesLayer.jsx) or a hovered, unselected
// route/zone/measurement (MapWindow.jsx). `handle` only needs `{coordinate,
// label}` — the caller decides what "coordinate" means (a vertex's own
// position, or a whole shape's label anchor) and what `onGoTo` actually does
// (focus a single point, or fit an entire shape's bounding geometry).

import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { groundPointPosition, safeViewerCleanup } from "../engine/cesiumInteraction.js";
import Icon from "./icons/Icon.jsx";

export default function GoToPointButton({
  viewer,
  handle,
  onGoTo,
  selectedCount,
  commandEnabled,
  commandUnavailableReason,
  onCommandPoint,
}) {
  const elRef = useRef(null);
  const [sending, setSending] = useState(false);
  const hasSelection = selectedCount > 0;

  useEffect(() => {
    if (!viewer || !handle || !onGoTo) return;
    const update = () => {
      const el = elRef.current;
      if (!el) return;
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(
        viewer.scene,
        groundPointPosition(viewer, handle.coordinate),
      );
      if (!win) {
        el.style.display = "none";
        return;
      }
      el.style.display = "flex";
      el.style.left = `${win.x}px`;
      el.style.top = `${win.y}px`;
    };
    viewer.scene.postRender.addEventListener(update);
    update();
    return () => safeViewerCleanup(viewer, () => viewer.scene.postRender.removeEventListener(update));
  }, [viewer, handle, onGoTo]);

  if (!viewer || !handle || !onGoTo) return null;

  const stopMapGesture = (event) => event.stopPropagation();
  const disabled = hasSelection && (!commandEnabled || !onCommandPoint || sending);
  const label = hasSelection
    ? sending ? "Awaiting ACK" : commandEnabled ? `Go to Point (${selectedCount})` : "Command Link Offline"
    : "Go To";
  const title = hasSelection
    ? commandEnabled ? `Send selected aircraft to ${handle.label.toLowerCase()}` : commandUnavailableReason
    : `Focus the camera on ${handle.label.toLowerCase()}`;

  return (
    <button
      ref={elRef}
      type="button"
      className="target-goto-btn vertex-goto-btn"
      onPointerDown={stopMapGesture}
      onMouseDown={stopMapGesture}
      onClick={async (event) => {
        event.stopPropagation();
        if (disabled) return;
        if (hasSelection && onCommandPoint) {
          setSending(true);
          try { await onCommandPoint(handle.coordinate); }
          finally { setSending(false); }
          return;
        }
        onGoTo(handle.coordinate);
      }}
      disabled={disabled}
      title={title}
    >
      <Icon name={hasSelection ? "plane-send" : "locate"} size={12}/> {label}
    </button>
  );
}
