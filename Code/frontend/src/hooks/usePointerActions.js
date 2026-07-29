// hooks/usePointerActions.js
// Always-on map actions: right-click cancel/details, middle-click commands,
// middle-drag panning, and target hover detection.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, classifyEntityId, pixelDistance } from "../engine/cesiumInteraction.js";
import { INTERACTION_CONFIG } from "../config/index.js";

const DOUBLE_CLICK_MS = INTERACTION_CONFIG.doubleClickMs;
const DOUBLE_CLICK_PX = INTERACTION_CONFIG.doubleClickPx;
// Shared verbatim with useLeftClickTool.js's identical constant — see
// config/index.js's INTERACTION_CONFIG comment.
const DRAG_THRESHOLD_PX = INTERACTION_CONFIG.dragThresholdPx;
const TARGET_HOVER_MARGIN_PX = INTERACTION_CONFIG.targetHoverMarginPx;

function rotateCameraToKeepGroundAnchor(viewer, anchor, screenPosition) {
  const currentGroundPoint = viewer.camera.pickEllipsoid(screenPosition, viewer.scene.globe.ellipsoid);
  if (!currentGroundPoint) return;

  const rotationAxis = Cesium.Cartesian3.cross(currentGroundPoint, anchor, new Cesium.Cartesian3());
  if (Cesium.Cartesian3.magnitude(rotationAxis) < Cesium.Math.EPSILON10) return;

  Cesium.Cartesian3.normalize(rotationAxis, rotationAxis);
  const angle = Cesium.Cartesian3.angleBetween(currentGroundPoint, anchor);
  const rotation = Cesium.Matrix3.fromQuaternion(Cesium.Quaternion.fromAxisAngle(rotationAxis, angle));

  viewer.camera.position = Cesium.Matrix3.multiplyByVector(rotation, viewer.camera.position, new Cesium.Cartesian3());
  viewer.camera.direction = Cesium.Matrix3.multiplyByVector(rotation, viewer.camera.direction, new Cesium.Cartesian3());
  viewer.camera.up = Cesium.Matrix3.multiplyByVector(rotation, viewer.camera.up, new Cesium.Cartesian3());
  viewer.camera.right = Cesium.Matrix3.multiplyByVector(rotation, viewer.camera.right, new Cesium.Cartesian3());
}

export function usePointerActions({
  viewer, onTargetRef, onSelectTargetRef, onMeasurementContextRef,
  onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef, onMarkerHoverRef, targets = [], markers = [], setGcsClass,
  editHandleActivityRef = null, pinpointActiveRef = null,
}) {
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const markersRef = useRef(markers);
  markersRef.current = markers;

  useEffect(() => {
    if (!viewer) return;

    const canvas = viewer.scene.canvas;
    const screenSpaceHandler = new Cesium.ScreenSpaceEventHandler(canvas);

    const suppressContextMenu = (event) => event.preventDefault();
    canvas.addEventListener("contextmenu", suppressContextMenu);

    const pan = { down: null, anchor: null, dragging: false };
    let singleClickTimer = null;
    let lastClick = null;
    let lastHoverPickAt = 0;
    let lastHoveredTargetId = null;
    let lastHoveredMarkerId = null;

    const clearPendingSingleClick = () => {
      if (!singleClickTimer) return;
      clearTimeout(singleClickTimer);
      singleClickTimer = null;
    };

    const resetPan = () => {
      pan.down = null;
      pan.anchor = null;
      pan.dragging = false;
      setGcsClass("");
    };

    const finishMiddleClick = (position) => {
      const now = performance.now();
      const isDoubleClick = lastClick &&
        now - lastClick.time < DOUBLE_CLICK_MS &&
        Math.hypot(position.x - lastClick.pos.x, position.y - lastClick.pos.y) < DOUBLE_CLICK_PX;

      if (isDoubleClick) {
        clearPendingSingleClick();
        lastClick = null;
        const latLng = pickGroundLatLng(viewer, position);
        if (latLng) onOpenContextMenuRef.current(position, latLng);
        return;
      }

      lastClick = { pos: position, time: now };
      singleClickTimer = setTimeout(() => {
        singleClickTimer = null;
        const latLng = pickGroundLatLng(viewer, position);
        if (latLng) onTargetRef.current(latLng);
      }, DOUBLE_CLICK_MS);
    };

    screenSpaceHandler.setInputAction((event) => {
      // A DrawingEditHandlesLayer drag that was just cancelled via
      // right-click already fully handled this gesture (reverted the point) —
      // without this, the RIGHT_CLICK synthesized a moment later on mouse-up
      // could still land on the drawing's own geometry underneath the handle
      // and additionally cancel the active tool/selection, or — for a
      // measurement — pop open its delete-confirmation menu right after the
      // user only meant to cancel one point's drag.
      if (editHandleActivityRef?.current) {
        editHandleActivityRef.current = false;
        return;
      }
      // A pinpoint capture request's own RIGHT_DOWN (PinpointCaptureLayer)
      // already cancelled it a moment ago — don't also run this handler's
      // pick/cancel-tool logic for the same right-click.
      if (pinpointActiveRef?.current) return;
      // drillPick — see DrawingEditHandlesLayer.jsx's LEFT_DOWN comment: a
      // handle can be shadowed by its drawing's own wide invisible hit-line
      // at the same pixel, so a single pick() can miss the handle entirely.
      const picks = viewer.scene.drillPick(event.position, 6);
      if (picks.some(p => p?.id instanceof Cesium.Entity && typeof p.id.id === "string" && p.id.id.startsWith("edit-"))) {
        return;
      }
      const picked = picks[0] ?? null;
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
      pan.down = { x: event.position.x, y: event.position.y };
      pan.anchor = viewer.camera.pickEllipsoid(event.position, viewer.scene.globe.ellipsoid);
      pan.dragging = false;
    }, Cesium.ScreenSpaceEventType.MIDDLE_DOWN);

    screenSpaceHandler.setInputAction((event) => {
      if (pan.down) {
        const distanceFromDown = Math.hypot(event.endPosition.x - pan.down.x, event.endPosition.y - pan.down.y);
        if (!pan.dragging && distanceFromDown < DRAG_THRESHOLD_PX) return;

        if (!pan.dragging) {
          clearPendingSingleClick();
          lastClick = null;
          pan.dragging = true;
          setGcsClass("pan-active");
        }

        if (pan.anchor) rotateCameraToKeepGroundAnchor(viewer, pan.anchor, event.endPosition);
        return;
      }

      const now = performance.now();
      if (now - lastHoverPickAt <= INTERACTION_CONFIG.hoverPickThrottleMs) return;
      lastHoverPickAt = now;

      let hoveredTargetId = null;
      let hoveredMarkerId = null;
      let nearestDistance = TARGET_HOVER_MARGIN_PX;

      targetsRef.current.forEach((target) => {
        const distance = pixelDistance(viewer, target.coordinates, event.endPosition);
        if (distance <= nearestDistance) {
          nearestDistance = distance;
          hoveredTargetId = target.id;
          hoveredMarkerId = null;
        }
      });

      markersRef.current.forEach((marker) => {
        const distance = pixelDistance(viewer, marker.coordinates, event.endPosition);
        if (distance <= nearestDistance) {
          nearestDistance = distance;
          hoveredTargetId = null;
          hoveredMarkerId = marker.id;
        }
      });

      if (hoveredTargetId !== lastHoveredTargetId) {
        lastHoveredTargetId = hoveredTargetId;
        onTargetHoverRef.current(hoveredTargetId);
      }
      if (hoveredMarkerId !== lastHoveredMarkerId) {
        lastHoveredMarkerId = hoveredMarkerId;
        onMarkerHoverRef?.current?.(hoveredMarkerId);
      }
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    screenSpaceHandler.setInputAction((event) => {
      const wasDragging = pan.dragging;
      resetPan();
      if (wasDragging) return;
      finishMiddleClick({ x: event.position.x, y: event.position.y });
    }, Cesium.ScreenSpaceEventType.MIDDLE_UP);

    return () => {
      screenSpaceHandler.destroy();
      canvas.removeEventListener("contextmenu", suppressContextMenu);
      clearPendingSingleClick();
      resetPan();
      onTargetHoverRef.current(null);
      onMarkerHoverRef?.current?.(null);
    };
  }, [viewer, setGcsClass]);
}
