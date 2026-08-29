import { useEffect, useMemo, useRef, useState } from "react";
import * as Cesium from "cesium";
import { groundPointPosition, pickGroundLatLng } from "../engine/cesiumInteraction.js";
import { drawingAreaIsValid } from "../engine/drawingGeometry.js";
import { boundaryWithIntersectionPoints } from "../engine/geometry.js";
import { drawingPointStyle } from "../engine/drawingMarkerStyle.js";
import { resolveSnapPointFromScreen } from "../engine/snapGeometry.js";
import { createHeightLockGroup, lockPointToSampledHeight } from "../engine/terrainSampling.js";
import GoToPointButton from "./GoToPointButton.jsx";
import { INTERACTION_CONFIG } from "../config/index.js";
import { getIdentityColors } from "../engine/theme.js";

const HANDLE_TYPES = ["route", "zone", "measurement"];
const MOVE_COMMIT_THROTTLE_MS = INTERACTION_CONFIG.moveCommitThrottleMs;

// "dragging" (actively grabbed) always wins over "pinpoint" (armed, waiting
// for a map click) — the two states can't overlap in practice since starting
// a drag isn't possible while a pinpoint capture owns the next click (see
// useLeftClickTool.js's pinpointActiveRef guard), but if they ever did, a
// hand actually on the point should read louder than an armed-but-idle target.
// `pinpointColor` is passed explicitly (not a module constant) — distinct
// from every handle/status color already in use (route/zone/measurement,
// drag-white, RTB amber, selection cyan) so a pin-on-map target is
// unmistakable regardless of drawing type — see PointCoordinateList.jsx's
// "Pin on Map" action — but it's now palette-dependent (HUD CFG), so the
// caller (a React component that can read the active palette) supplies it.
function styleForVariant(variant, color, pinpointColor) {
  if (variant === "dragging") {
    return drawingPointStyle({
      color,
      fillColor: Cesium.Color.WHITE.withAlpha(0.92),
      outlineColor: color,
      outlineWidth: 3,
      size: "dragging",
    });
  }
  if (variant === "pinpoint") {
    return drawingPointStyle({
      color: pinpointColor,
      fillColor: pinpointColor.withAlpha(0.62),
      outlineColor: pinpointColor.withAlpha(0.95),
      outlineWidth: 3,
      size: "pinpoint",
    });
  }
  return drawingPointStyle({
    color,
    fillColor: color.withAlpha(0.38),
    outlineColor: color,
    outlineWidth: 2,
    size: "handle",
  });
}

function handleEntity(viewer, { id, coordinate, color, variant = "idle" }, pinpointColor) {
  const style = styleForVariant(variant, color, pinpointColor);
  return viewer.entities.add({
    id,
    position: groundPointPosition(viewer, coordinate),
    point: style,
  });
}

// Restyles an already-existing handle entity in place — called directly from
// drag start/end and from the pinpoint-armed effect instead of relying on a
// full entity rebuild to "notice" a new visual state.
function applyHandleStyle(entry, variant, pinpointColor) {
  if (!entry) return;
  const style = styleForVariant(variant, entry.color, pinpointColor);
  entry.entity.point.pixelSize = style.pixelSize;
  entry.entity.point.color = style.color;
  entry.entity.point.outlineColor = style.outlineColor;
  entry.entity.point.outlineWidth = style.outlineWidth;
}

function parseHandleId(id) {
  if (typeof id !== "string" || !id.startsWith("edit-")) return null;
  const parts = id.split("-");
  if (parts.length < 4) return null;
  const type = parts[1];
  const index = Number(parts[parts.length - 1]);
  const drawingId = parts.slice(2, -1).join("-");
  if (!HANDLE_TYPES.includes(type) || !drawingId || !Number.isInteger(index)) return null;
  return { type, drawingId, index };
}

function replacePoint(drawing, index, point) {
  if (!drawing?.coordinates?.[index]) return drawing?.coordinates ?? [];
  return drawing.coordinates.map((coord, coordIndex) => coordIndex === index ? point : coord);
}

// A zone's ring and an AREA measurement's ring both need to stay a valid
// closed boundary while being dragged (drawingAreaIsValid) — a route
// waypoint, a LINEAR measurement point, and a CIRCLE measurement's single
// center point have no such concept. Previously only "zone" was guarded
// here; an AREA measurement could be dragged into an invalid/self-crossing
// state with no rejection and no warning, silently going invisible on the
// next render (see MeasureLayer.jsx's hasValidRing) while a Zone doing the
// exact same thing was stopped in place with a notice.
function needsBoundaryValidation(type, drawing) {
  return type === "zone" || (type === "measurement" && drawing?.properties?.kind === "AREA");
}

// components/DrawingEditHandlesLayer.jsx
// Draggable vertex handles for zones/routes/measurements, opened for editing
// via their details popup (ZoneDetailsPanel/RouteDetailsPanel/
// MeasurementDetailsPanel — all non-blocking, so the map stays interactive
// underneath). A CIRCLE measurement's single coordinate is its center, so
// dragging it just moves the whole circle — its radius (set at draw time)
// doesn't have its own handle yet (see the panel's own note on this).
//
// Two things this layer is careful about, both fixed after being identified
// as real sources of "editing feels unstable":
//   1. Entity churn — handles used to be destroyed and rebuilt from scratch
//      on every accepted drag frame (all of them, not just the one being
//      dragged), which is what caused visible flicker/jank while dragging a
//      shape with several vertices. Handles are now synced by diff: only
//      added/removed entities change; an existing handle's position is
//      updated in place, and the dragged handle's on-screen position is
//      moved every raw mouse-move (not throttled) while the heavier "commit
//      to the store" step (which re-triggers length/area recalculation and
//      the parent panel's live text) stays throttled — same rendering/data
//      split used for telemetry elsewhere in this app.
//   2. Gesture collisions — this is one of several independent
//      ScreenSpaceEventHandlers mounted on the same canvas (see
//      useLeftClickTool.js, usePointerActions.js). Without coordination, a
//      LEFT_DOWN on a vertex handle also armed useLeftClickTool's box-select
//      gesture underneath it, and canceling a drag with a right-click could
//      also trigger usePointerActions' own right-click handling (closing the
//      panel's selection or opening a measurement delete menu) a moment
//      later. useLeftClickTool now recognizes and defers to "edit-" handle
//      entities itself; `activityRef` is a small backstop specifically for
//      the right-click-cancel case, since by the time the map's RIGHT_CLICK
//      fires (on mouse-up) this layer's RIGHT_DOWN (on mouse-down) has
//      already consumed the gesture and the pick position may no longer
//      land on the handle.
// A handle id encodes {type, drawingId, index} — matches parseHandleId's own
// format exactly, so a pinpointTarget descriptor from usePinpointCapture.js
// can be compared against a handleDef's id without re-deriving it.
function handleIdFor(target) {
  if (!target) return null;
  return `edit-${target.type}-${target.drawingId}-${target.index}`;
}

export default function DrawingEditHandlesLayer({
  viewer,
  route = null,
  zone = null,
  measurement = null,
  onUpdateRoute = () => {},
  onUpdateZone = () => {},
  onUpdateMeasurement = () => {},
  snapEnabled = false,
  snapCandidates = [],
  activityRef = null,
  pinpointTarget = null,
  pinpointActiveRef = null,
  onResolvePinpoint = null,
  onInvalidZone = () => {},
  geometryMode,
  enforceBoundaryRules = true,
  onGoToPoint = null,
  selectedCount = 0,
  commandEnabled = false,
  commandUnavailableReason = "MAVLink command link unavailable",
  onCommandPoint = null,
  colorPalette = "muted",
  // drawingMarkerStyle.js's POINT_SIZES is a live binding kept in sync by
  // MapWindow.jsx (see engine/drawingLineStyle.js's header comment for the
  // pattern) — this prop's job is triggering the sync effect below to
  // re-run and restyle already-rendered handles at the new size.
  lineThickness = "normal",
}) {
  // Recomputed only when the HUD CFG palette actually changes (getIdentityColors
  // + Cesium.Color.fromCssColorString aren't free to redo every render).
  const identityColors = useMemo(() => {
    const palette = getIdentityColors(colorPalette);
    return {
      route: Cesium.Color.fromCssColorString(palette.phaseRoute),
      zone: Cesium.Color.fromCssColorString(palette.handleZone),
      measurement: Cesium.Color.fromCssColorString(palette.handleMeasure),
      pinpoint: Cesium.Color.fromCssColorString(palette.handlePinpoint),
    };
  }, [colorPalette]);
  const dragRef = useRef(null);
  const selectedHandleRef = useRef(null);
  const [hoveredHandleId, setHoveredHandleId] = useState(null);
  const entitiesByIdRef = useRef(new Map()); // handle id -> { entity, color }
  const pinpointHandleIdRef = useRef(null);
  const pinpointTargetRef = useRef(pinpointTarget); pinpointTargetRef.current = pinpointTarget;
  const onResolvePinpointRef = useRef(onResolvePinpoint); onResolvePinpointRef.current = onResolvePinpoint;
  const drawingRefs = {
    route: useRef(route),
    zone: useRef(zone),
    measurement: useRef(measurement),
  };
  const onUpdateRefs = {
    route: useRef(onUpdateRoute),
    zone: useRef(onUpdateZone),
    measurement: useRef(onUpdateMeasurement),
  };
  const snapEnabledRef = useRef(snapEnabled);
  const snapCandidatesRef = useRef(snapCandidates);
  const onInvalidZoneRef = useRef(onInvalidZone);
  // Mirrors identityColors.pinpoint for the imperative ScreenSpaceEventHandler
  // effect below, which deliberately does NOT depend on colorPalette (that
  // effect owns live drag state — tearing it down/rebuilding on every
  // palette switch would risk dropping an in-progress drag). Same
  // ref-mirror pattern already used for onInvalidZoneRef/snapEnabledRef above.
  const pinpointColorRef = useRef(identityColors.pinpoint);

  drawingRefs.route.current = route;
  drawingRefs.zone.current = zone;
  drawingRefs.measurement.current = measurement;
  onUpdateRefs.route.current = onUpdateRoute;
  onUpdateRefs.zone.current = onUpdateZone;
  onUpdateRefs.measurement.current = onUpdateMeasurement;
  snapEnabledRef.current = snapEnabled;
  snapCandidatesRef.current = snapCandidates;
  onInvalidZoneRef.current = onInvalidZone;
  pinpointColorRef.current = identityColors.pinpoint;

  const handleDefs = useMemo(() => {
    const defs = [];
    route?.coordinates?.forEach((coordinate, index) => {
      defs.push({ id: `edit-route-${route.id}-${index}`, coordinate, color: identityColors.route, label: `Waypoint ${index + 1}` });
    });
    zone?.coordinates?.forEach((coordinate, index) => {
      defs.push({ id: `edit-zone-${zone.id}-${index}`, coordinate, color: identityColors.zone, label: `Vertex ${index + 1}` });
    });
    measurement?.coordinates?.forEach((coordinate, index) => {
      const label = measurement.properties?.kind === "CIRCLE" ? "Center" : `Point ${index + 1}`;
      defs.push({ id: `edit-measurement-${measurement.id}-${index}`, coordinate, color: identityColors.measurement, label });
    });
    return defs;
  }, [route, zone, measurement, identityColors]);
  const handleDefsById = useMemo(() => new Map(handleDefs.map(def => [def.id, def])), [handleDefs]);

  useEffect(() => {
    if (hoveredHandleId && !handleDefsById.has(hoveredHandleId)) setHoveredHandleId(null);
  }, [handleDefsById, hoveredHandleId]);

  // Sync Cesium point entities to match handleDefs by diff — add/remove only
  // what changed, update existing handles' positions in place. This is the
  // fix for the flicker described above: dragging one vertex no longer
  // touches the other N-1 handles' entities at all.
  useEffect(() => {
    if (!viewer || viewer.isDestroyed?.()) return;
    const nextIds = new Set(handleDefs.map(d => d.id));
    const map = entitiesByIdRef.current;
    const cancelledRef = { current: false };
    const heightLocks = createHeightLockGroup(viewer);

    for (const [id, entry] of map) {
      if (!nextIds.has(id)) {
        viewer.entities.remove(entry.entity);
        map.delete(id);
      }
    }

    handleDefs.forEach(def => {
      const existing = map.get(def.id);
      let entity;
      const variant = selectedHandleRef.current === def.id ? "dragging"
        : pinpointHandleIdRef.current === def.id ? "pinpoint"
        : "idle";
      if (existing) {
        entity = existing.entity;
        entity.position = groundPointPosition(viewer, def.coordinate);
        // Unconditional restyle (not just on def.color changing): this
        // effect only re-runs when handleDefs OR lineThickness actually
        // change (see the dependency array below), both rare/operator-
        // initiated, so there's no meaningful cost to always re-applying —
        // and a thickness-only change never touches def.color, so a
        // color-change guard here would silently skip resizing already-
        // rendered handles until they happened to be added/removed again.
        applyHandleStyle(existing, variant, pinpointColorRef.current);
        existing.color = def.color;
      } else {
        entity = handleEntity(viewer, { ...def, variant }, pinpointColorRef.current);
        map.set(def.id, { entity, color: def.color });
      }
      // The handle actively being dragged is driven live, per-mousemove, by
      // moveHandleVisual below — an async sample resolving mid-drag would
      // yank it away from the cursor. Every OTHER handle (idle, or just
      // released) converges to the exact same height its drawing's own
      // permanently clamped border/route/measurement line renders at, and
      // KEEPS converging as the operator zooms in further (heightLocks —
      // see terrainSampling.js#createHeightLockGroup) instead of freezing at
      // whatever LOD happened to be loaded the moment this handle appeared.
      if (selectedHandleRef.current !== def.id) {
        lockPointToSampledHeight(viewer, entity, def.coordinate, cancelledRef);
        heightLocks.track(entity, def.coordinate);
      }
    });
    return () => {
      cancelledRef.current = true;
      heightLocks.dispose();
    };
  }, [viewer, handleDefs, lineThickness]);

  // Pin-on-map arms a specific vertex ahead of the actual map click (see
  // PointCoordinateList.jsx's "Pin on Map" + usePinpointCapture.js) — restyle
  // that one handle to make it unambiguous which point is about to move, and
  // revert the previous target (if any) the same way a drag's start/end does.
  useEffect(() => {
    const map = entitiesByIdRef.current;
    const previousId = pinpointHandleIdRef.current;
    if (previousId && previousId !== selectedHandleRef.current) {
      applyHandleStyle(map.get(previousId), "idle", pinpointColorRef.current);
    }
    const nextId = handleIdFor(pinpointTarget);
    pinpointHandleIdRef.current = nextId;
    if (nextId && nextId !== selectedHandleRef.current) {
      applyHandleStyle(map.get(nextId), "pinpoint", pinpointColorRef.current);
    }
  }, [pinpointTarget]);

  // True-unmount cleanup only — the effect above already removes handles
  // whenever handleDefs shrinks (editing closed for one drawing, or a vertex
  // is deleted), so this is just a backstop for when the whole layer goes away.
  useEffect(() => () => {
    const map = entitiesByIdRef.current;
    if (viewer && !viewer.isDestroyed?.()) {
      for (const { entity } of map.values()) viewer.entities.remove(entity);
    }
    map.clear();
  }, [viewer]);

  // If the editing target changes (a different drawing opened, or the panel
  // closed) while a drag is still technically in progress, the gesture
  // belongs to a drawing that's no longer being edited — drop it instead of
  // letting a stray MOUSE_MOVE keep writing to it or leaving camera inputs
  // disabled indefinitely.
  useEffect(() => {
    const drag = dragRef.current;
    if (!drag) return;
    const current = drawingRefs[drag.type].current;
    if (current?.id === drag.drawingId) return;
    dragRef.current = null;
    selectedHandleRef.current = null;
    if (viewer && !viewer.isDestroyed?.()) {
      viewer.scene.screenSpaceCameraController.enableInputs = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route?.id, zone?.id, measurement?.id]);

  useEffect(() => {
    if (!viewer) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    let lastMoveAt = 0;
    let lastHoverAt = 0;
    let lastPoint = null;
    let rejectedInvalidPoint = false;
    let previousInputsEnabled = true;

    const restoreInputs = () => {
      const controller = viewer.scene.screenSpaceCameraController;
      controller.enableInputs = previousInputsEnabled;
    };

    const commit = (info, point) => {
      const current = drawingRefs[info.type].current;
      // The drawing may have been deleted, or editing switched to a
      // different one of the same type, between this event being queued and
      // handled — never write a stale gesture's point onto whatever
      // drawing happens to occupy that ref slot now.
      if (!current || current.id !== info.drawingId) return;
      const coordinates = replacePoint(current, info.index, point);
      if (needsBoundaryValidation(info.type, current) && !drawingAreaIsValid(coordinates, geometryMode, enforceBoundaryRules)) return false;
      const historyMode = info.hasCommitted ? "replace" : "append";
      onUpdateRefs[info.type].current(info.drawingId, coordinates, { historyMode });
      info.hasCommitted = true;
      return true;
    };

    const moveHandleVisual = (point) => {
      const entry = entitiesByIdRef.current.get(selectedHandleRef.current);
      if (entry) entry.entity.position = groundPointPosition(viewer, point);
    };

    const pickHandleInfo = (screenPosition) => {
      if (!screenPosition) return null;
      const picks = viewer.scene.drillPick(screenPosition, 6);
      for (const pick of picks) {
        const info = parseHandleId(pick?.id?.id ?? pick?.id);
        if (info) return info;
      }
      return null;
    };

    const setHoveredHandle = (screenPosition) => {
      const info = pickHandleInfo(screenPosition);
      const id = info ? `edit-${info.type}-${info.drawingId}-${info.index}` : null;
      setHoveredHandleId(current => current === id ? current : id);
    };

    // Shared by right-click-cancel and the window-blur safety net below —
    // reverts the dragged point to where it started and fully releases the
    // drag. A pinpoint-drag (see LEFT_DOWN below) never wrote to the store
    // mid-drag, so there's nothing to revert there — just drop the gesture
    // and restyle back to "pinpoint" (still armed, ready to try again)
    // instead of "idle" (which would wrongly suggest the pinpoint capture
    // itself got cancelled — it didn't, only this one drag attempt did).
    const cancelDrag = () => {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.isPinpointDrag) {
        moveHandleVisual(drag.originalPoint);
        applyHandleStyle(entitiesByIdRef.current.get(selectedHandleRef.current), "pinpoint", pinpointColorRef.current);
      } else {
        if (drag.hasCommitted) {
          onUpdateRefs[drag.type].current(
            drag.drawingId,
            replacePoint(drawingRefs[drag.type].current, drag.index, drag.originalPoint),
            { historyMode: "rollback" },
          );
        }
        moveHandleVisual(drag.originalPoint);
        applyHandleStyle(entitiesByIdRef.current.get(selectedHandleRef.current), "idle", pinpointColorRef.current);
      }
      dragRef.current = null;
      selectedHandleRef.current = null;
      lastPoint = null;
      rejectedInvalidPoint = false;
      restoreInputs();
    };

    handler.setInputAction((event) => {
      // A vertex handle sits exactly on top of its drawing's own invisible,
      // much-wider "#hit" companion line (see RouteDrawLayer/ZoneDrawLayer/
      // MeasureLayer — added specifically to make the thin line itself easier
      // to click) — a single scene.pick() at that pixel can resolve to
      // whichever of the two Cesium happens to consider "on top", which in
      // practice was very often the line, not the point. That silently
      // dropped the drag before it started: LEFT_DOWN would find an entity,
      // fail to recognize it as a handle, and do nothing — the exact "grabbing
      // a waypoint doesn't reliably work" symptom. drillPick looks past the
      // top hit for an actual "edit-" handle at this pixel instead of trusting
      // pick order.
      const info = pickHandleInfo(event.position);
      if (!info) return;

      // A pinpoint capture (see usePinpointCapture.js) owns the very next
      // click entirely — grabbing a DIFFERENT handle underneath it would
      // start an ordinary drag at the same time PinpointCaptureLayer resolves
      // the click as the picked location, two conflicting edits from one
      // gesture. The one exception: the handle the pinpoint is ARMED for is
      // unambiguous to drag directly instead of clicking elsewhere — same
      // point, so there's nothing to conflict with. activityRef is set
      // immediately (not just on release) so PinpointCaptureLayer's own
      // LEFT_CLICK — which Cesium fires on the same mouse-up regardless of
      // how much the mouse moved in between — never double-resolves this
      // gesture (mousedown always precedes mouseup, so the flag is
      // guaranteed to be set before that click fires).
      const isPinpointTarget = pinpointActiveRef?.current &&
        `edit-${info.type}-${info.drawingId}-${info.index}` === handleIdFor(pinpointTargetRef.current);
      if (pinpointActiveRef?.current && !isPinpointTarget) return;
      if (isPinpointTarget && activityRef) activityRef.current = true;

      const drawing = drawingRefs[info.type].current;
      if (!drawing || drawing.id !== info.drawingId || !drawing.coordinates?.[info.index]) return;

      // originalPoint is captured so a right-click mid-drag (see RIGHT_DOWN
      // below) can revert the point instead of committing wherever the mouse
      // happened to be when the user changed their mind.
      dragRef.current = {
        ...info,
        originalPoint: drawing.coordinates[info.index],
        isPinpointDrag: isPinpointTarget,
        hasCommitted: false,
        // Computed once per drag, not per mousemove — which type/drawingId
        // to exclude never changes mid-gesture, so re-filtering the full
        // snap candidate list (every route/zone/target/marker/measurement
        // point in the app) on every raw mousemove was pure waste.
        candidates: snapCandidatesRef.current.filter(c => !(c.type === info.type && c.sourceId === info.drawingId)),
      };
      lastPoint = null;
      rejectedInvalidPoint = false;
      setHoveredHandleId(null);
      selectedHandleRef.current = `edit-${info.type}-${info.drawingId}-${info.index}`;
      applyHandleStyle(entitiesByIdRef.current.get(selectedHandleRef.current), "dragging", pinpointColorRef.current);
      const controller = viewer.scene.screenSpaceCameraController;
      previousInputsEnabled = controller.enableInputs;
      controller.enableInputs = false;
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    // Right-click cancels an in-progress drag by restoring the point it
    // started from — the same "right-click backs out of what you're doing"
    // convention as the rest of the map (RIGHT_CLICK cancels the active
    // draw tool; this is the drag-specific equivalent). activityRef tells
    // usePointerActions' own RIGHT_CLICK handler (which fires a moment later,
    // on mouse-up) that this gesture has already been fully handled.
    handler.setInputAction(() => {
      if (!dragRef.current) return;
      cancelDrag();
      if (activityRef) activityRef.current = true;
    }, Cesium.ScreenSpaceEventType.RIGHT_DOWN);

    handler.setInputAction((event) => {
      const drag = dragRef.current;
      if (!drag) {
        // Hover-only path (deciding whether to show the GoTo button and
        // which handle to highlight) — throttled to the same ~20Hz every
        // other hover-detection pass in this app uses (ZoneDrawLayer/
        // MeasureLayer's own cursor tracking, usePointerActions' target/
        // marker hover). This one was the odd one out: it ran a full
        // drillPick (up to 6 objects) on EVERY raw native mousemove with no
        // throttle at all, so just moving the cursor anywhere near a
        // route/zone/measurement made the GoTo button noticeably laggy to
        // reposition and, on a high-poll-rate mouse, cost real frame time
        // even when nothing was being dragged. A real drag's own handling
        // below is untouched — grabbing a handle must stay instant.
        const now = performance.now();
        if (now - lastHoverAt < 50) return;
        lastHoverAt = now;
        setHoveredHandle(event.endPosition);
        return;
      }

      const picked = pickGroundLatLng(viewer, event.endPosition);
      if (!picked) return;
      // Exclude the dragged drawing's OWN other vertices from snap
      // candidates — snapping a vertex onto a sibling vertex of the same
      // shape would silently collapse a segment (zero-length edge), which
      // is never what "snap to nearby geometry" is meant to do here.
      // (Filtered once at LEFT_DOWN — see dragRef.current.candidates.)
      const point = resolveSnapPointFromScreen(
        viewer, picked, event.endPosition, drag.candidates, snapEnabledRef.current,
      );

      const current = drawingRefs[drag.type].current;
      const nextCoordinates = replacePoint(current, drag.index, point);
      if (needsBoundaryValidation(drag.type, current) && !drawingAreaIsValid(nextCoordinates, geometryMode, enforceBoundaryRules)) {
        rejectedInvalidPoint = true;
        return;
      }
      rejectedInvalidPoint = false;

      lastPoint = point;
      // The dragged point's own on-screen position updates on every raw
      // mouse-move — this is what the eye tracks, so it must never wait on
      // the throttle below.
      moveHandleVisual(point);

      // A pinpoint-drag never writes to the store mid-drag — see LEFT_UP
      // below, which resolves the whole pinpoint capture in one shot instead
      // (the same "one commit, on release" contract a plain click-to-pinpoint
      // already has). Visual feedback above is enough during the drag itself.
      if (drag.isPinpointDrag) return;

      const now = performance.now();
      if (now - lastMoveAt < MOVE_COMMIT_THROTTLE_MS) return;
      lastMoveAt = now;
      commit(drag, point);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction(() => {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.isPinpointDrag) {
        // Resolves through the SAME callback a plain pinpoint click would —
        // applies the point via the panel's own commitPoint and cleanly
        // exits pinpoint mode (clears the armed target/highlight).
        if (lastPoint) onResolvePinpointRef.current?.(lastPoint);
        applyHandleStyle(entitiesByIdRef.current.get(selectedHandleRef.current), "idle", pinpointColorRef.current);
      } else {
        // Guarantee the committed position is exactly where the mouse was
        // released, not up-to-32ms stale from the last throttled tick.
        const committedOk = lastPoint ? commit(drag, lastPoint) : false;
        // Dragging a vertex can introduce a brand new self-crossing that
        // didn't exist when the shape was first drawn — same treatment as
        // ZoneDrawLayer.jsx/MeasureLayer.jsx's own finish() (see
        // boundaryWithIntersectionPoints in geometry.js). Only safe to run
        // once the gesture is FULLY over: splicing a point in mid-drag would
        // shift every later index out from under drag.index while the
        // MOUSE_MOVE handler above is still using it to target this same
        // vertex. boundaryWithIntersectionPoints is idempotent and a no-op
        // when nothing crosses, so this is safe to call after every drag,
        // not just ones that happen to end near another edge.
        if (committedOk && lastPoint && needsBoundaryValidation(drag.type, drawingRefs[drag.type].current)) {
          const settled = replacePoint(drawingRefs[drag.type].current, drag.index, lastPoint);
          const withCrossings = boundaryWithIntersectionPoints(settled);
          if (withCrossings.length !== settled.length) {
            onUpdateRefs[drag.type].current(drag.drawingId, withCrossings, { historyMode: "replace" });
          }
        }
        applyHandleStyle(entitiesByIdRef.current.get(selectedHandleRef.current), "idle", pinpointColorRef.current);
      }
      if (rejectedInvalidPoint) {
        onInvalidZoneRef.current(drag.type === "zone"
          ? "Zone vertex stopped before the boundary lost its last enclosed area."
          : "Measurement vertex stopped before the boundary lost its last enclosed area.");
      }
      dragRef.current = null;
      selectedHandleRef.current = null;
      lastPoint = null;
      rejectedInvalidPoint = false;
      restoreInputs();
    }, Cesium.ScreenSpaceEventType.LEFT_UP);

    // Mouse released outside the browser window (alt-tab, OS-level focus
    // change) never delivers a LEFT_UP/RIGHT_DOWN to the canvas — without
    // this, camera inputs would stay disabled and the drag would be stuck
    // "active" until the next unrelated LEFT_DOWN happened to overwrite it.
    window.addEventListener("blur", cancelDrag);

    // REGRESSION (reported: a handle stuck rendering in its larger "dragging"
    // state after a drag that never visibly ended): Cesium's LEFT_UP is scoped
    // to the CANVAS element itself. If the
    // mouse is released while positioned over a SIBLING DOM element that
    // overlaps the map — most commonly one of the non-blocking
    // SidebarPopup-based detail panels (RouteDetailsPanel/ZoneDetailsPanel/
    // MeasurementDetailsPanel, all deliberately rendered ON TOP of the map
    // per SidebarPopup.jsx so their own drag handles stay usable at the same
    // time) — the mouseup event target is that panel, not the canvas, so
    // Cesium's own handler never fires and `dragRef.current` is left set
    // forever: the grabbed handle stays styled "dragging" (bigger) until an
    // unrelated future gesture happens to overwrite it, exactly the
    // inconsistent-vertex-size symptom reported.
    // BUBBLE phase deliberately (NOT capture): a release actually on the
    // canvas must let Cesium's own native-event listener run FIRST and
    // properly commit+clear dragRef.current — this handler only needs to
    // catch the case where that never happened at all (mouseup target was
    // never the canvas, so Cesium's handler was never invoked), the same
    // safety-net role the blur listener above plays for OS-focus loss.
    // Nothing in the panel stack calls stopPropagation() on mouseup (only
    // SidebarPopup's own resize-grip stops mousedown), so this always sees
    // the event once it bubbles to window.
    const onWindowMouseUp = () => { if (dragRef.current) cancelDrag(); };
    window.addEventListener("mouseup", onWindowMouseUp);

    return () => {
      if (dragRef.current) restoreInputs();
      window.removeEventListener("blur", cancelDrag);
      window.removeEventListener("mouseup", onWindowMouseUp);
      handler.destroy();
    };
  }, [viewer, activityRef, geometryMode, enforceBoundaryRules]);

  const pinpointHandleId = handleIdFor(pinpointTarget);
  const goToHandle = handleDefsById.get(hoveredHandleId ?? pinpointHandleId) ?? null;

  return (
    <GoToPointButton
      viewer={viewer}
      handle={goToHandle}
      onGoTo={onGoToPoint}
      selectedCount={selectedCount}
      commandEnabled={commandEnabled}
      commandUnavailableReason={commandUnavailableReason}
      onCommandPoint={onCommandPoint}
    />
  );
}
