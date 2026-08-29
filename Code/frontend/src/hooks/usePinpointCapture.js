// hooks/usePinpointCapture.js
// One-shot "click the map to set a location" capture, shared as a single
// instance across whichever details panel (Route/Zone/Measurement) requests
// it — arming a new pinpoint always replaces/cancels any still-pending one
// rather than letting two panels listen at once. PinpointCaptureLayer.jsx
// consumes the next map click while `active`; useLeftClickTool/
// usePointerActions defer to it the same way they defer to an active vertex
// drag, so a pinpoint request never also triggers a stray box-select, entity
// click, or tool cancel underneath it.
//
// `target` identifies WHICH vertex is being relocated ({type, drawingId,
// index}) — DrawingEditHandlesLayer reads it to render that one handle in a
// distinct color while the pick is pending, so it's unambiguous which point
// is about to move, the same way a drag already visually marks the point
// it's holding.
import { useCallback, useRef, useState } from "react";

export function usePinpointCapture() {
  const [active, setActive] = useState(false);
  const [label, setLabel] = useState("");
  const [target, setTarget] = useState(null);
  const callbackRef = useRef(null);
  const activeRef = useRef(false);
  activeRef.current = active;

  const request = useCallback((onPick, pointLabel = "", pointTarget = null) => {
    callbackRef.current = onPick;
    setLabel(pointLabel);
    setTarget(pointTarget);
    setActive(true);
  }, []);

  const cancel = useCallback(() => {
    callbackRef.current = null;
    setActive(false);
    setTarget(null);
  }, []);

  const resolve = useCallback((latlng) => {
    const cb = callbackRef.current;
    if (!cb) return false;
    const accepted = cb(latlng);
    if (accepted === false) return false;
    callbackRef.current = null;
    setActive(false);
    setTarget(null);
    return true;
  }, []);

  return { active, activeRef, label, target, request, cancel, resolve };
}
