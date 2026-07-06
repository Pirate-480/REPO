import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng } from "../engine/cesiumInteraction.js";
import { ENTITY_PREFIX } from "../engine/constants.js";

const DRAG_THRESHOLD_PX = 4; // middle-click: below this, treat as a click not a pan
const DOUBLE_CLICK_MS = 350;
const DOUBLE_CLICK_PX = 12;

// The part of the global mouse-interaction model (PRD §9.2, INT-001-007,
// SYS-006) that is active for every tool, always: right-click and
// middle-click/middle-drag-pan. Extracted verbatim out of MapLasso.jsx
// (R6) — same handlers, same priority order, same cleanup — so no other
// component needs to bind RIGHT_CLICK or MIDDLE_* directly.
//
// Right-click's priority order (Week 1 review finding F-1): cancelling an
// in-progress drawing ALWAYS comes first, since INT-002 requires right-click
// to cancel "regardless of the current interaction sequence depth" — only
// when nothing is actually in progress does it fall through to an object
// hit-test (an existing target/route/area opens its details panel, an
// existing measurement is deleted per RUL-005), and only when neither
// applies does it fall back to plainly ensuring Select is active.
export function useGlobalCancelAndPan({
  viewer,
  activeTool,
  setActiveTool,
  selection,
  onDirectSelectionTo,
  onOpenContextMenu,
  onOpenTargetDetails,
  onOpenRouteDetails,
  onOpenAreaDetails,
  onDeleteMeasurement,
  activeToolCancelRef,
}) {
  const activeToolRef = useRef(activeTool);
  activeToolRef.current = activeTool;

  useEffect(() => {
    if (!viewer) return undefined;
    const canvas = viewer.scene.canvas;
    const handler = new Cesium.ScreenSpaceEventHandler(canvas);

    const noCtx = (e) => e.preventDefault();
    canvas.addEventListener("contextmenu", noCtx);

    const pan = { down: null, anchor: null, dragging: false };
    let singleClickTimer = null;
    let lastMiddleClick = null;

    const pickEntityId = (position) => {
      const picked = viewer.scene.pick(position);
      if (picked && picked.id instanceof Cesium.Entity && typeof picked.id.id === "string") {
        return picked.id.id;
      }
      return null;
    };

    handler.setInputAction((e) => {
      // INT-002 takes priority: if the active tool has an in-progress
      // drawing, right-click discards it and returns to Select — full stop,
      // regardless of what else happens to be on screen. Each layer's
      // registered cancel function returns true only when it actually had
      // something pending to discard (see MeasureLayer/RouteDrawLayer/
      // AreaDrawLayer's `reset`), so a tool with nothing in progress (or no
      // tool at all) correctly falls through to the object hit-test below.
      const hadPendingDraft = activeToolCancelRef.current?.();
      if (hadPendingDraft) {
        setActiveTool("SELECT");
        return;
      }

      const id = pickEntityId(e.position);
      if (id) {
        if (id.startsWith(ENTITY_PREFIX.TARGET)) return onOpenTargetDetails(id);
        if (id.startsWith(ENTITY_PREFIX.ROUTE)) return onOpenRouteDetails(id);
        if (id.startsWith(ENTITY_PREFIX.AREA)) return onOpenAreaDetails(id);
        if (id.startsWith(ENTITY_PREFIX.MEASUREMENT)) return onDeleteMeasurement(id);
      }
      // Nothing was in progress and nothing relevant is under the cursor —
      // ensure Select is active anyway (SYS-006).
      setActiveTool("SELECT");
    }, Cesium.ScreenSpaceEventType.RIGHT_CLICK);

    handler.setInputAction((e) => {
      pan.down = { x: e.position.x, y: e.position.y };
      pan.anchor = pickGroundLatLng(viewer, e.position);
      pan.dragging = false;
    }, Cesium.ScreenSpaceEventType.MIDDLE_DOWN);

    handler.setInputAction((e) => {
      if (!pan.down) return;
      const d = Math.hypot(e.endPosition.x - pan.down.x, e.endPosition.y - pan.down.y);
      if (!pan.dragging && d < DRAG_THRESHOLD_PX) return;
      pan.dragging = true;
      const cur = pickGroundLatLng(viewer, e.endPosition);
      if (cur && pan.anchor) {
        const from = Cesium.Cartesian3.fromDegrees(pan.anchor[1], pan.anchor[0]);
        const to = Cesium.Cartesian3.fromDegrees(cur[1], cur[0]);
        const delta = Cesium.Cartesian3.subtract(from, to, new Cesium.Cartesian3());
        viewer.camera.position = Cesium.Cartesian3.add(viewer.camera.position, delta, new Cesium.Cartesian3());
      }
      if (cur) pan.anchor = cur;
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction((e) => {
      const wasDragging = pan.dragging;
      pan.down = null;
      pan.anchor = null;
      pan.dragging = false;
      if (wasDragging) return; // INT-003: middle-drag always pans, never a command

      if (activeToolRef.current !== "SELECT") return; // §9.2 table: middle click only applies to Select tool

      const pos = { x: e.position.x, y: e.position.y };
      const now = performance.now();
      if (
        lastMiddleClick &&
        now - lastMiddleClick.time < DOUBLE_CLICK_MS &&
        Math.hypot(pos.x - lastMiddleClick.pos.x, pos.y - lastMiddleClick.pos.y) < DOUBLE_CLICK_PX
      ) {
        clearTimeout(singleClickTimer);
        singleClickTimer = null;
        lastMiddleClick = null;
        const ll = pickGroundLatLng(viewer, pos);
        if (ll) onOpenContextMenu(pos, ll); // US-OPR-03
        return;
      }
      lastMiddleClick = { pos, time: now };
      singleClickTimer = setTimeout(() => {
        singleClickTimer = null;
        const ll = pickGroundLatLng(viewer, pos);
        // INT-004: only direct a UAV when a UAV is explicitly selected.
        if (ll && selection.selectedRef.current.size > 0) onDirectSelectionTo(ll);
      }, DOUBLE_CLICK_MS);
    }, Cesium.ScreenSpaceEventType.MIDDLE_UP);

    return () => {
      handler.destroy();
      canvas.removeEventListener("contextmenu", noCtx);
      if (singleClickTimer) clearTimeout(singleClickTimer);
    };
  }, [
    viewer,
    onDirectSelectionTo,
    onOpenContextMenu,
    onOpenTargetDetails,
    onOpenRouteDetails,
    onOpenAreaDetails,
    onDeleteMeasurement,
    setActiveTool,
    selection,
    activeToolCancelRef,
  ]);
}
