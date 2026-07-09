import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng } from "../engine/cesiumInteraction.js";
import { ENTITY_PREFIX } from "../engine/constants.js";

const DRAG_THRESHOLD_PX = 4; // middle-click: below this, treat as a click not a pan
const DOUBLE_CLICK_MS = 350;
const DOUBLE_CLICK_PX = 12;

// The part of the global mouse-interaction model (PRD §9.2, INT-001-007,
// SYS-006) that is active for every tool, always: right-click and
// middle-click/middle-drag-pan, plus an Escape-key cancel shortcut. Extracted
// verbatim out of MapLasso.jsx (R6) — same handlers, same priority order,
// same cleanup — so no other component needs to bind RIGHT_CLICK or
// MIDDLE_* directly.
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
  onOpenMarkerDetails,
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

    // Escape as a keyboard-only equivalent to right-click's cancel step
    // (not its object-hit-test step — a key press has no cursor position to
    // hit-test against). Right-click remains the PRD-specified mechanism
    // (INT-002/SYS-006); this is purely an added convenience for the many
    // users whose first instinct to back out of an in-progress action is
    // the keyboard, not the mouse.
    const onKeyDown = (e) => {
      if (e.key !== "Escape") return;
      const hadPendingDraft = activeToolCancelRef.current?.();
      if (hadPendingDraft) setActiveTool("SELECT");
    };
    window.addEventListener("keydown", onKeyDown);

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
        if (id.startsWith(ENTITY_PREFIX.MARKER)) return onOpenMarkerDetails(id);
        if (id.startsWith(ENTITY_PREFIX.MEASUREMENT)) return onDeleteMeasurement(id, e.position.x, e.position.y);
      }
      // Nothing was in progress and nothing relevant is under the cursor —
      // clear selection (Right click to deselect) and ensure Select is active (SYS-006).
      selection.clear();
      setActiveTool("SELECT");
    }, Cesium.ScreenSpaceEventType.RIGHT_CLICK);

    handler.setInputAction((e) => {
      pan.down = { x: e.position.x, y: e.position.y };
      // The world-space ground point grabbed at drag-start — fixed for the
      // WHOLE gesture (see MOUSE_MOVE below for why this must never be
      // reassigned mid-drag). undefined when the ray doesn't hit the
      // ellipsoid (e.g. middle-click near the horizon).
      pan.anchor = viewer.camera.pickEllipsoid(e.position, viewer.scene.globe.ellipsoid);
      pan.dragging = false;
    }, Cesium.ScreenSpaceEventType.MIDDLE_DOWN);

    handler.setInputAction((e) => {
      if (!pan.down) return;
      const d = Math.hypot(e.endPosition.x - pan.down.x, e.endPosition.y - pan.down.y);
      if (!pan.dragging && d < DRAG_THRESHOLD_PX) return;
      pan.dragging = true;
      if (!pan.anchor) return; // nothing valid was grabbed at drag-start

      // Rotate the camera (position AND orientation together) around the
      // globe center so the grabbed ground point (pan.anchor) tracks the
      // cursor — NOT a straight-line translation of camera.position. That
      // was the previous implementation, and it caused a visible
      // "vibration" while panning: translating position in a straight
      // Cartesian line does not preserve the camera's fixed pitch/heading
      // relative to the LOCAL surface normal, which changes as the camera
      // moves across a curved globe. Re-picking the ground every frame from
      // an already slightly-misoriented camera compounds that error frame
      // over frame — a classic feedback-loop oscillation. A rotation
      // applied identically to position/direction/up/right keeps the
      // camera's orientation relative to the surface exactly consistent, so
      // there's nothing to accumulate.
      //
      // Just as important: `pan.anchor` is intentionally never reassigned
      // during the drag (unlike the old per-frame anchor reset it replaces).
      // Every frame recomputes the FULL rotation from the camera's current
      // (already-correct) state to the one fixed grabbed point — so a bad
      // or skipped frame (e.g. a momentary off-globe pick) can't leave any
      // lasting drift; the next good frame just self-corrects from scratch.
      const cur = viewer.camera.pickEllipsoid(e.endPosition, viewer.scene.globe.ellipsoid);
      if (!cur) return;

      const axis = Cesium.Cartesian3.cross(cur, pan.anchor, new Cesium.Cartesian3());
      const axisLength = Cesium.Cartesian3.magnitude(axis);
      if (axisLength < Cesium.Math.EPSILON10) return; // cur ≈ anchor already — nothing to rotate

      Cesium.Cartesian3.normalize(axis, axis);
      const angle = Cesium.Cartesian3.angleBetween(cur, pan.anchor);
      const rotation = Cesium.Matrix3.fromQuaternion(Cesium.Quaternion.fromAxisAngle(axis, angle));

      viewer.camera.position = Cesium.Matrix3.multiplyByVector(rotation, viewer.camera.position, new Cesium.Cartesian3());
      viewer.camera.direction = Cesium.Matrix3.multiplyByVector(rotation, viewer.camera.direction, new Cesium.Cartesian3());
      viewer.camera.up = Cesium.Matrix3.multiplyByVector(rotation, viewer.camera.up, new Cesium.Cartesian3());
      viewer.camera.right = Cesium.Matrix3.multiplyByVector(rotation, viewer.camera.right, new Cesium.Cartesian3());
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
      window.removeEventListener("keydown", onKeyDown);
      if (singleClickTimer) clearTimeout(singleClickTimer);
    };
  }, [
    viewer,
    onDirectSelectionTo,
    onOpenContextMenu,
    onOpenTargetDetails,
    onOpenRouteDetails,
    onOpenAreaDetails,
    onOpenMarkerDetails,
    onDeleteMeasurement,
    setActiveTool,
    selection,
    activeToolCancelRef,
  ]);
}
