// hooks/usePointerActions.js
// Always-on pointer actions for the Cesium map:
// - right click: entity-aware menu/cancel
// - middle click: send selected swarm, double-click action menu, drag to pan
// - mouse move: target hover detection when not panning

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, classifyEntityId, applyCameraPanDelta, pixelDistance } from "../engine/cesiumInteraction.js";

const DOUBLE_CLICK_MS = 350;
const DOUBLE_CLICK_PX = 12;
const DRAG_THRESHOLD_PX = 4;
const TARGET_HOVER_MARGIN_PX = 12;
const MIDDLE_BUTTON = 1;

export function usePointerActions({
  viewer, onTargetRef, onSelectTargetRef, onMeasurementContextRef,
  onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef, targets = [], setGcsClass,
}) {
  const targetsRef = useRef(targets);
  targetsRef.current = targets;

  useEffect(() => {
    if (!viewer) return;

    const canvas = viewer.scene.canvas;
    const screenSpaceHandler = new Cesium.ScreenSpaceEventHandler(canvas);
    const listenerOptions = { capture: true, passive: false };

    const pan = { down: null, anchor: null, dragging: false, pendingPos: null, tracking: false, pointerId: null };
    let singleClickTimer = null;
    let lastClick = null;
    let lastHoverPickAt = 0;
    let lastHoveredTargetId = null;

    const suppressEvent = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };

    const suppressContextMenu = (event) => event.preventDefault();

    const suppressMiddleDefault = (event) => {
      if (event.button === MIDDLE_BUTTON) suppressEvent(event);
    };

    const canvasPositionFromMouse = (event) => {
      const rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };

    const clearPendingSingleClick = () => {
      if (singleClickTimer) {
        clearTimeout(singleClickTimer);
        singleClickTimer = null;
      }
    };

    const resetPan = () => {
      pan.down = null;
      pan.anchor = null;
      pan.dragging = false;
      pan.pendingPos = null;
      pan.pointerId = null;
      setGcsClass("");
    };

    const applyPendingPan = () => {
      if (!pan.dragging || !pan.pendingPos || !pan.anchor) return;

      const nextPosition = pan.pendingPos;
      pan.pendingPos = null;

      const currentGroundPoint = pickGroundLatLng(viewer, nextPosition);
      if (!currentGroundPoint) return;

      applyCameraPanDelta(viewer, pan.anchor, currentGroundPoint);
      pan.anchor = currentGroundPoint;
    };

    function stopWindowDragTracking() {
      if (!pan.tracking) return;

      window.removeEventListener("mousemove", handleWindowMouseMove, true);
      window.removeEventListener("mouseup", handleWindowMouseUp, true);
      window.removeEventListener("pointermove", handleWindowPointerMove, true);
      window.removeEventListener("pointerup", handleWindowPointerUp, true);
      window.removeEventListener("pointercancel", handleWindowPointerCancel, true);
      window.removeEventListener("blur", handleWindowBlur, true);
      pan.tracking = false;
    }

    function finishMiddleInteraction(event) {
      if (event) suppressEvent(event);
      if (!pan.down) return;

      const wasDragging = pan.dragging;
      if (wasDragging) applyPendingPan();

      const clickPosition = event ? canvasPositionFromMouse(event) : pan.down;
      resetPan();
      stopWindowDragTracking();

      if (wasDragging || !clickPosition) return;

      const now = performance.now();
      const isDoubleClick = lastClick &&
        now - lastClick.time < DOUBLE_CLICK_MS &&
        Math.hypot(clickPosition.x - lastClick.pos.x, clickPosition.y - lastClick.pos.y) < DOUBLE_CLICK_PX;

      if (isDoubleClick) {
        clearPendingSingleClick();
        lastClick = null;
        const latLng = pickGroundLatLng(viewer, clickPosition);
        if (latLng) onOpenContextMenuRef.current(clickPosition, latLng);
        return;
      }

      lastClick = { pos: clickPosition, time: now };
      singleClickTimer = setTimeout(() => {
        singleClickTimer = null;
        const latLng = pickGroundLatLng(viewer, clickPosition);
        if (latLng) onTargetRef.current(latLng);
      }, DOUBLE_CLICK_MS);
    }

    function handleWindowMouseMove(event) {
      if (!pan.down) return;

      suppressEvent(event);
      updatePanPosition(canvasPositionFromMouse(event));
    }

    function handleWindowMouseUp(event) {
      if (event.button === MIDDLE_BUTTON) finishMiddleInteraction(event);
    }

    function handleWindowPointerMove(event) {
      if (!pan.down || event.pointerId !== pan.pointerId) return;
      suppressEvent(event);
      updatePanPosition(canvasPositionFromMouse(event));
    }

    function handleWindowPointerUp(event) {
      if (event.pointerId !== pan.pointerId) return;
      finishMiddleInteraction(event);
    }

    function handleWindowPointerCancel(event) {
      if (event.pointerId !== pan.pointerId) return;
      suppressEvent(event);
      resetPan();
      stopWindowDragTracking();
    }

    function updatePanPosition(nextPosition) {
      const distanceFromDown = Math.hypot(nextPosition.x - pan.down.x, nextPosition.y - pan.down.y);

      if (!pan.dragging && distanceFromDown < DRAG_THRESHOLD_PX) return;

      if (!pan.dragging) {
        clearPendingSingleClick();
        lastClick = null;
        pan.dragging = true;
        setGcsClass("pan-active");
      }

      pan.pendingPos = nextPosition;
    }

    function handleWindowBlur() {
      resetPan();
      stopWindowDragTracking();
    }

    function startWindowDragTracking() {
      if (pan.tracking) return;

      window.addEventListener("mousemove", handleWindowMouseMove, listenerOptions);
      window.addEventListener("mouseup", handleWindowMouseUp, listenerOptions);
      window.addEventListener("pointermove", handleWindowPointerMove, listenerOptions);
      window.addEventListener("pointerup", handleWindowPointerUp, listenerOptions);
      window.addEventListener("pointercancel", handleWindowPointerCancel, listenerOptions);
      window.addEventListener("blur", handleWindowBlur, true);
      pan.tracking = true;
    }

    function startMiddleInteraction(event) {
      if (event.button !== MIDDLE_BUTTON) return;
      if (pan.down) {
        suppressEvent(event);
        return;
      }

      suppressEvent(event);
      pan.down = canvasPositionFromMouse(event);
      pan.anchor = pickGroundLatLng(viewer, pan.down);
      pan.dragging = false;
      pan.pendingPos = null;
      pan.pointerId = event.pointerId ?? null;

      if (event.pointerId != null && canvas.setPointerCapture) {
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          // Pointer capture can fail if the browser has already ended the pointer.
        }
      }

      startWindowDragTracking();
    }

    function handleCanvasPointerDown(event) {
      startMiddleInteraction(event);
    }

    function handleCanvasMouseDown(event) {
      startMiddleInteraction(event);
    }

    canvas.addEventListener("contextmenu", suppressContextMenu);
    canvas.addEventListener("pointerdown", handleCanvasPointerDown, listenerOptions);
    canvas.addEventListener("mousedown", handleCanvasMouseDown, listenerOptions);
    canvas.addEventListener("auxclick", suppressMiddleDefault, listenerOptions);
    window.addEventListener("auxclick", suppressMiddleDefault, listenerOptions);

    screenSpaceHandler.setInputAction((event) => {
      const picked = viewer.scene.pick(event.position);
      const hit = picked?.id instanceof Cesium.Entity ? classifyEntityId(picked.id.id) : null;

      if (hit?.kind === "target") {
        onSelectTargetRef.current(hit.rawId);
        return;
      }

      if (hit?.kind === "measurement") {
        onMeasurementContextRef.current(hit.rawId, event.position);
        return;
      }

      onCancelToolRef.current();
    }, Cesium.ScreenSpaceEventType.RIGHT_CLICK);

    screenSpaceHandler.setInputAction((event) => {
      if (pan.down) return;

      const now = performance.now();
      if (now - lastHoverPickAt <= 50) return;
      lastHoverPickAt = now;

      let hoveredId = null;
      let nearestDistance = TARGET_HOVER_MARGIN_PX;

      targetsRef.current.forEach((target) => {
        const distance = pixelDistance(viewer, target.coordinates, event.endPosition);
        if (distance <= nearestDistance) {
          nearestDistance = distance;
          hoveredId = target.id;
        }
      });

      if (hoveredId !== lastHoveredTargetId) {
        lastHoveredTargetId = hoveredId;
        onTargetHoverRef.current(hoveredId);
      }
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    viewer.scene.postRender.addEventListener(applyPendingPan);

    return () => {
      screenSpaceHandler.destroy();
      viewer.scene.postRender.removeEventListener(applyPendingPan);
      stopWindowDragTracking();
      canvas.removeEventListener("contextmenu", suppressContextMenu);
      canvas.removeEventListener("pointerdown", handleCanvasPointerDown, true);
      canvas.removeEventListener("mousedown", handleCanvasMouseDown, true);
      canvas.removeEventListener("auxclick", suppressMiddleDefault, true);
      window.removeEventListener("auxclick", suppressMiddleDefault, true);
      clearPendingSingleClick();
      resetPan();
      onTargetHoverRef.current(null);
    };
  }, [viewer, setGcsClass]);
}
