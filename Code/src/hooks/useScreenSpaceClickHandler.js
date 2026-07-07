import { useEffect } from "react";
import * as Cesium from "cesium";

// Shared click/double-click wiring for draw-mode layers (Ruler, Target,
// Route, Zone, Circle). Only active while `active` is true, so tools don't
// compete for the same left-click while inactive.
//
// Right-click is deliberately NOT bound here. PRD SYS-006/INT-002 require
// right-click to always cancel the active tool, but issues #22/#23 also
// require right-click ON AN EXISTING OBJECT to open a contextual
// delete/edit action — two behaviors on the same mouse event. Binding
// RIGHT_CLICK independently in every layer risks both firing at once. The
// resolution (see Docs/prototypes/audit): exactly one global right-click
// handler (in MapLasso) always tries to cancel an in-progress drawing
// FIRST, via `onCancelToolRef`, and only falls through to the object
// hit-test when nothing was actually pending to cancel.
//
// `onCancel` must return `true` when it discarded real in-progress state,
// and a falsy value when there was nothing pending — MapLasso relies on
// this return value to decide whether right-click should stop at
// "cancelled" or fall through to hit-testing the object under the cursor.
export function useScreenSpaceClickHandler(viewer, active, { onClick, onDoubleClick, onCancel, onCancelToolRef }) {
  useEffect(() => {
    // Only touch the shared ref while THIS layer is the active one — an
    // inactive layer must never clobber whatever the active layer just
    // registered (a real bug risk if every layer wrote null unconditionally
    // on every render, since effect order across sibling layers isn't tied
    // to which tool is actually active).
    if (!onCancelToolRef || !active) return undefined;
    onCancelToolRef.current = onCancel ?? null;
    return () => {
      if (onCancelToolRef.current === onCancel) onCancelToolRef.current = null;
    };
  }, [active, onCancel, onCancelToolRef]);

  useEffect(() => {
    if (!viewer || !active) return undefined;
    const canvas = viewer.scene.canvas;
    const handler = new Cesium.ScreenSpaceEventHandler(canvas);

    handler.setInputAction((e) => {
      onClick?.(e);
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    if (onDoubleClick) {
      handler.setInputAction((e) => {
        onDoubleClick?.(e);
      }, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    }

    const onKeyDown = (e) => {
      if (e.key === "Enter") {
        onDoubleClick?.();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      handler.destroy();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [viewer, active, onClick, onDoubleClick]);
}
