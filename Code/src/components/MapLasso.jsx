import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng } from "../engine/cesiumInteraction.js";
import { haversineMeters } from "../engine/geometry.js";

const DRAG_THRESHOLD_PX = 4; // middle-click: below this, treat as a click not a pan
const CIRCLE_SELECT_MIN_M = 25; // left-drag: below this radius, treat as a plain click
const DOUBLE_CLICK_MS = 350;
const DOUBLE_CLICK_PX = 12;

// The single global mouse-interaction model (PRD §9.2, INT-001-007, SYS-006).
// Two responsibilities live here, in exactly one place each, so no other
// component ever binds RIGHT_CLICK or MIDDLE_* directly:
//
// 1. Right-click / middle-click / middle-drag-pan — active for every tool,
//    always. Right-click's priority order (per the Week 1 review, finding
//    F-1): cancelling an in-progress drawing ALWAYS comes first, since
//    INT-002 requires right-click to cancel "regardless of the current
//    interaction sequence depth" — only when nothing is actually in
//    progress does it fall through to an object hit-test (an existing
//    target/route/area opens its details panel, an existing measurement is
//    deleted per RUL-005), and only when neither applies does it fall back
//    to plainly ensuring Select is active. Object hit-testing used to run
//    unconditionally BEFORE checking for an in-progress drawing, so
//    right-clicking an unrelated existing object while mid-route (for
//    example) opened that object's panel instead of discarding the route.
// 2. Left-click / left-drag circular select — active only while the Select
//    tool itself is active, since drawing tools own left-click while active.
export default function MapLasso({
  viewer,
  activeTool,
  setActiveTool,
  fleetRef,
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

  // ── Right-click (object hit-test then cancel) + middle-click/pan — global, always on ──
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
        if (id.startsWith("target-")) return onOpenTargetDetails(id);
        if (id.startsWith("route-")) return onOpenRouteDetails(id);
        if (id.startsWith("area-")) return onOpenAreaDetails(id);
        if (id.startsWith("measurement-")) return onDeleteMeasurement(id);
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

  // ── Left-click select + true circular drag-select — only while Select is active ──
  useEffect(() => {
    if (!viewer || activeTool !== "SELECT") return undefined;
    const canvas = viewer.scene.canvas;
    const handler = new Cesium.ScreenSpaceEventHandler(canvas);
    const drag = { down: false, center: null, radius: 0, entity: null };

    handler.setInputAction((e) => {
      const ll = pickGroundLatLng(viewer, e.position);
      if (!ll) return;
      drag.down = true;
      drag.center = ll;
      drag.radius = 0;
      drag.entity = viewer.entities.add({
        position: Cesium.Cartesian3.fromDegrees(ll[1], ll[0]),
        ellipse: {
          semiMinorAxis: new Cesium.CallbackProperty(() => Math.max(drag.radius, 1), false),
          semiMajorAxis: new Cesium.CallbackProperty(() => Math.max(drag.radius, 1), false),
          material: Cesium.Color.CYAN.withAlpha(0.15),
          outline: true,
          outlineColor: Cesium.Color.CYAN,
          height: 0,
        },
      });
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    handler.setInputAction((e) => {
      if (!drag.down) return;
      const cur = pickGroundLatLng(viewer, e.endPosition);
      if (cur) drag.radius = haversineMeters(drag.center, cur);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction((e) => {
      if (!drag.down) return;
      drag.down = false;
      if (drag.entity) {
        viewer.entities.remove(drag.entity);
        drag.entity = null;
      }

      if (drag.radius > CIRCLE_SELECT_MIN_M) {
        // SEL-003: select every UAV within the dragged circular region.
        const ids = fleetRef.current
          .filter((ac) => haversineMeters(drag.center, [ac.lat, ac.lon]) <= drag.radius)
          .map((ac) => ac.id);
        if (ids.length > 0) selection.addMany(ids);
        else selection.clear();
        return;
      }

      // Not a real drag — treat as a plain click (SEL-001).
      const picked = viewer.scene.pick(e.position);
      if (picked && picked.id instanceof Cesium.Entity && typeof picked.id.id === "string") {
        const id = picked.id.id;
        if (id.startsWith("target-")) return onOpenTargetDetails(id);
        if (id.startsWith("route-")) return onOpenRouteDetails(id);
        if (id.startsWith("area-")) return onOpenAreaDetails(id);
        if (id.startsWith("measurement-")) return; // measurements: right-click-only, not left-selectable
        selection.select(id); // it's a UAV id
        return;
      }
      selection.clear();
    }, Cesium.ScreenSpaceEventType.LEFT_UP);

    return () => handler.destroy();
  }, [viewer, activeTool, fleetRef, selection, onOpenTargetDetails, onOpenRouteDetails, onOpenAreaDetails]);

  return null;
}
