// hooks/usePointerActions.js
// Always-on map actions: right-click cancel/details, middle-click commands,
// middle-drag panning, and target hover detection.
//
// Middle-drag panning is NOT done here — Cesium's own Columbus-native
// translation (screenSpaceCameraController.enableTranslate +
// translateEventTypes = MIDDLE_DRAG, set once in useCesiumViewer.js via
// engine/cesiumViewerOptions.js#applyColumbusTranslateController) moves the
// camera directly off the same raw browser mouse events. This hook only
// CLASSIFIES the gesture on those same MIDDLE_DOWN/MOUSE_MOVE/MIDDLE_UP
// events — single click vs. double click vs. drag — so a completed drag
// never also dispatches a target/context-menu click, and toggles the
// "pan-active" cursor class while dragging. The former globe-rotation pan
// math (rotating camera position/direction/up/right about an ECEF anchor)
// was 3D-only and has been removed; there is nothing to adapt for Columbus
// because Cesium now owns the actual camera movement.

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

export function usePointerActions({
  viewer, onTargetRef, onSelectTargetRef, onMeasurementContextRef,
  onCancelToolRef, onOpenContextMenuRef, onTargetHoverRef, onMarkerHoverRef, onShapeHoverRef,
  targets = [], markers = [], zones = [], setGcsClass,
  editHandleActivityRef = null, pinpointActiveRef = null,
}) {
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const markersRef = useRef(markers);
  markersRef.current = markers;
  const zonesRef = useRef(zones);
  zonesRef.current = zones;

  useEffect(() => {
    if (!viewer) return;

    const canvas = viewer.scene.canvas;
    const screenSpaceHandler = new Cesium.ScreenSpaceEventHandler(canvas);

    const suppressContextMenu = (event) => event.preventDefault();
    canvas.addEventListener("contextmenu", suppressContextMenu);

    const pan = { down: null, dragging: false };
    let singleClickTimer = null;
    let lastClick = null;
    let lastHoverPickAt = 0;
    let lastHoveredTargetId = null;
    let lastHoveredMarkerId = null;
    let lastHoveredShapeKey = null;

    const clearPendingSingleClick = () => {
      if (!singleClickTimer) return;
      clearTimeout(singleClickTimer);
      singleClickTimer = null;
    };

    const resetPan = () => {
      pan.down = null;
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
      pan.dragging = false;
    }, Cesium.ScreenSpaceEventType.MIDDLE_DOWN);

    screenSpaceHandler.setInputAction((event) => {
      if (pan.down) {
        // Cesium's own screenSpaceCameraController already moves the camera
        // for this drag (enableTranslate + MIDDLE_DRAG, set once in
        // useCesiumViewer.js) — this branch only tracks drag state so a
        // completed drag suppresses the pending single/double-click below
        // and toggles the "pan-active" cursor class. No camera math here.
        const distanceFromDown = Math.hypot(event.endPosition.x - pan.down.x, event.endPosition.y - pan.down.y);
        if (!pan.dragging && distanceFromDown < DRAG_THRESHOLD_PX) return;

        if (!pan.dragging) {
          clearPendingSingleClick();
          lastClick = null;
          pan.dragging = true;
          setGcsClass("pan-active");
        }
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

      // Route/zone/measurement GoTo discoverability without first selecting
      // the shape — see components/GoToPointButton.jsx and MapWindow.jsx's
      // hoveredShape wiring. Skipped entirely when a target/marker already
      // matched above (their distance-based hit margin is generous and takes
      // visual priority over a shape's own hit-line at the same pixel).
      // scene.pick already resolves to each shape's dedicated wide invisible
      // "#hit" companion line (see ZoneDrawLayer/RouteDrawLayer/MeasureLayer),
      // the same pick path clicking to select already relies on. drillPick,
      // not a single pick — a mission's own live route line (MissionRouteLayer,
      // disableDepthTestDistance set, drawn right along the SAME path as its
      // saved drawingStore route) is a real pickable entity with an id
      // classifyEntityId doesn't recognize; a single pick() could resolve to
      // THAT line instead of the route underneath, silently killing hover-
      // highlight for a route whose aircraft is actively flying it (see
      // useLeftClickTool.js's identical fix/comment for the click-path twin
      // of this bug).
      let hoveredShape = null;
      if (hoveredTargetId == null && hoveredMarkerId == null) {
        const picks = viewer.scene.drillPick(event.endPosition, 8);
        for (const picked of picks) {
          const hit = picked?.id instanceof Cesium.Entity ? classifyEntityId(picked.id.id) : null;
          if (!hit || (hit.kind !== "zone" && hit.kind !== "route" && hit.kind !== "measurement")) continue;
          // A locked zone (Zones popup "lock down" toggle — see
          // useLeftClickTool.js's identical guard) shouldn't hover-highlight
          // or offer its GoTo button either — it isn't selectable by click
          // right now, so hinting that it is would be misleading.
          if (hit.kind === "zone" && zonesRef.current.find(z => z.id === hit.rawId)?.properties?.locked) continue;
          hoveredShape = hit;
          break;
        }
      }
      const shapeKey = hoveredShape ? `${hoveredShape.kind}:${hoveredShape.rawId}` : null;
      if (shapeKey !== lastHoveredShapeKey) {
        lastHoveredShapeKey = shapeKey;
        onShapeHoverRef?.current?.(hoveredShape);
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
      onShapeHoverRef?.current?.(null);
    };
  }, [viewer, setGcsClass]);
}
