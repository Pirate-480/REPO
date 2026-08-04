// components/GroundPhaseDrawLayer.jsx
// Shared drawing layer for Taxi/Takeoff/Climb — click-to-add-point, same
// interaction shell as RouteDrawLayer.jsx (click, double-click/Enter to
// finish, Backspace to undo, Esc to cancel, snap-to-geometry), deliberately
// SIMPLER in one respect: these three commands are one-shot dispatches, not
// persisted/editable drawingStore entities (see useGroundPhaseTool.js's
// header comment), so this layer never renders a "saved" state — only the
// live draw-in-progress preview. The backend-authoritative planned route is
// rendered afterward by MissionRouteLayer.jsx (generic across every active
// mission, no per-command wiring needed) once the mission is dispatched.
// `color`/`label` give each phase its own distinct, non-flight-route
// styling (spec 1's "dedicated style different from flight routes").
// `maxPoints` (Takeoff=2) auto-finishes the instant the last allowed point
// is placed, without waiting for a double-click/Enter.

import { memo, useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import {
  groundPointPosition, pickGroundLatLng, pixelDistance, latLngToCartesian, removeCesiumEntities,
} from "../engine/cesiumInteraction.js";
import { drawingPointStyle } from "../engine/drawingMarkerStyle.js";
import {
  DRAWING_Z_INDEX, GROUND_DRAWING_ARC_TYPE, OPEN_EDGE_WIDTH, dashedLineMaterial,
} from "../engine/drawingLineStyle.js";
import { isValidLine } from "../engine/geometry.js";
import { resolveSnapPointFromScreen } from "../engine/snapGeometry.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

// Her fazın kendi rengi — spec 1'in "dedicated style different from flight
// routes" isteği (bkz. dosya başı yorumu). ROUTE_COLOR (#00c2ff, cyan) ile
// ÇAKIŞMAYAN, birbirinden de ayırt edilebilir bir palet.
const PHASE_STYLE = {
  TAXI: { color: Cesium.Color.fromCssColorString("#f5a623"), label: "TAXI" },
  TAKEOFF: { color: Cesium.Color.fromCssColorString("#8bc34a"), label: "TAKEOFF" },
  CLIMB: { color: Cesium.Color.fromCssColorString("#b388ff"), label: "CLIMB" },
};

const M_PER_DEG_LAT = 111_320;

function segmentDistanceM([lat1, lon1], [lat2, lon2]) {
  const cosLat = Math.cos((lat1 * Math.PI) / 180);
  const dLat = (lat2 - lat1) * M_PER_DEG_LAT;
  const dLon = (lon2 - lon1) * M_PER_DEG_LAT * cosLat;
  return Math.hypot(dLat, dLon);
}

function pathLengthM(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += segmentDistanceM(points[i - 1], points[i]);
  return total;
}

function GroundPhaseDrawLayer({
  viewer, active, phase, maxPoints = null, onFinish, onCancel,
  snapEnabled = false, snapCandidates = [], initialPoints = null,
}) {
  const [points, setPoints] = useState([]);
  const [hoverPoint, setHoverPoint] = useState(null);
  const pointsRef = useRef([]);
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const { color: phaseColor, label } = PHASE_STYLE[phase];

  // See RouteDrawLayer.jsx's identical initialPointsRef — resumes a
  // "Continue editing" draw session (RouteConfirmModal.jsx) with its prior
  // points instead of starting empty; read only at the `active` edge.
  const initialPointsRef = useRef(initialPoints);
  initialPointsRef.current = initialPoints;

  useEffect(() => {
    if (active) {
      const seed = initialPointsRef.current ?? [];
      pointsRef.current = seed;
      setPoints(seed);
    }
    setHoverPoint(null);
  }, [active]);

  useEffect(() => {
    if (!viewer || !active) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    let lastHoverAt = 0;
    handler.setInputAction((e) => {
      const now = performance.now();
      if (now - lastHoverAt < 50) return;
      lastHoverAt = now;
      const picked = pickGroundLatLng(viewer, e.endPosition);
      setHoverPoint(resolveSnapPointFromScreen(viewer, picked, e.endPosition, snapCandidates, snapEnabled));
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer, active, snapEnabled, snapCandidates]);

  const finish = (candidatePoints = pointsRef.current) => {
    const finished = candidatePoints;
    pointsRef.current = [];
    setPoints([]);
    setHoverPoint(null);
    if (isValidLine(finished)) onFinishRef.current(finished);
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick: (e) => {
      const picked = pickGroundLatLng(viewer, e.position);
      const ll = resolveSnapPointFromScreen(viewer, picked, e.position, snapCandidates, snapEnabled);
      if (!ll) return;
      const next = [...pointsRef.current, ll];
      pointsRef.current = next;
      setPoints(next);
      if (maxPoints != null && next.length >= maxPoints) finish(next);
    },
    onDoubleClick: (e) => {
      if (maxPoints != null) return; // auto-finishes on click count instead
      const picked = pickGroundLatLng(viewer, e.position);
      const resolved = resolveSnapPointFromScreen(viewer, picked, e.position, snapCandidates, snapEnabled);
      const finalPoints = [...pointsRef.current];
      while (finalPoints.length && pixelDistance(viewer, finalPoints[finalPoints.length - 1], e.position) < 8) {
        finalPoints.pop();
      }
      if (resolved) finalPoints.push(resolved);
      if (finalPoints.length >= 2) finish(finalPoints);
    },
    onCancel,
  });

  const undoLastPoint = () => {
    const next = pointsRef.current.slice(0, -1);
    pointsRef.current = next;
    setPoints(next);
  };

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        undoLastPoint();
      } else if (event.key === "Enter" && pointsRef.current.length >= 2 && maxPoints == null) {
        event.preventDefault();
        finish();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, maxPoints]);

  const numberedPoint = (position, index, { activeVertex = false, count = 0 } = {}) => {
    const isEndpoint = index === 0 || (!activeVertex && count > 1 && index === count - 1);
    const markerSize = activeVertex ? 13 : (isEndpoint ? 12 : 10);
    return {
      position,
      point: drawingPointStyle({
        color: phaseColor,
        fillColor: activeVertex ? Cesium.Color.WHITE.withAlpha(0.92) : phaseColor.withAlpha(0.28),
        outlineColor: phaseColor,
        outlineWidth: activeVertex ? 3 : 2,
        size: activeVertex ? "active" : isEndpoint ? "endpoint" : "vertex",
      }),
      label: {
        text: String(index + 1),
        font: `800 ${markerSize >= 13 ? 11 : 10}px monospace`,
        fillColor: activeVertex ? phaseColor : Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK.withAlpha(0.75),
        outlineWidth: 2,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
        verticalOrigin: Cesium.VerticalOrigin.CENTER,
        heightReference: Cesium.HeightReference.NONE,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    };
  };

  useEffect(() => {
    if (!viewer || !active || points.length === 0) return;
    const entities = [];
    const linePoints = hoverPoint && points.length > 0 && (maxPoints == null || points.length < maxPoints)
      ? [...points, hoverPoint]
      : points;
    if (linePoints.length > 1) {
      const positions = linePoints.map(p => latLngToCartesian(p));
      entities.push(viewer.entities.add({
        polyline: {
          positions, width: 1.25, clampToGround: true, arcType: GROUND_DRAWING_ARC_TYPE,
          zIndex: DRAWING_Z_INDEX.liveLine - 1, material: phaseColor.withAlpha(0.46),
        },
      }));
      entities.push(viewer.entities.add({
        polyline: {
          positions, width: OPEN_EDGE_WIDTH, clampToGround: true, arcType: GROUND_DRAWING_ARC_TYPE,
          zIndex: DRAWING_Z_INDEX.liveLine, material: dashedLineMaterial(phaseColor, 0.82),
        },
      }));
    }
    entities.push(...points.map((p, i) => viewer.entities.add(
      numberedPoint(groundPointPosition(viewer, p), i, { activeVertex: i === points.length - 1, count: points.length }),
    )));
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, active, points, hoverPoint, maxPoints]);

  if (!active) return null;

  // Live cumulative path length (drawn points + the point about to be
  // placed) — most useful for Takeoff, where MIN_TAKEOFF_DISTANCE_M (150m)
  // rejects a too-short runway leg only AFTER dispatch; seeing the distance
  // live lets the operator correct the draw before hitting that error.
  const previewPoints = hoverPoint && (maxPoints == null || points.length < maxPoints)
    ? [...points, hoverPoint]
    : points;
  const liveLengthM = previewPoints.length > 1 ? pathLengthM(previewPoints) : null;
  const liveLabelItems = liveLengthM != null ? [{
    id: "ground-phase-live-length", anchor: hoverPoint ?? points[points.length - 1],
    label: `${Math.round(liveLengthM).toLocaleString()} m`,
    className: "cesium-measure-label cesium-measure-label--live",
  }] : [];

  return (
    <>
      <CesiumLabelOverlay viewer={viewer} items={liveLabelItems} />
      <div className="zone-draw-controls" onPointerDown={event => event.stopPropagation()}>
        <div className="zone-draw-controls__status">
          <span>{label}</span>
          <strong>{points.length}{maxPoints != null ? ` / ${maxPoints}` : ""} {points.length === 1 ? "POINT" : "POINTS"}</strong>
        </div>
        <button type="button" onClick={undoLastPoint} disabled={points.length === 0} title="Undo last point (Backspace)">
          Undo
        </button>
        {maxPoints == null && (
          <button type="button" className="zone-draw-controls__close" onClick={() => finish()} disabled={points.length < 2} title="Finish (Enter, or double-click on the map)">
            Finish {label}
          </button>
        )}
        <button type="button" className="zone-draw-controls__cancel" onClick={onCancel} title="Cancel drawing (Esc)">
          Cancel
        </button>
      </div>
    </>
  );
}

export default memo(GroundPhaseDrawLayer);
