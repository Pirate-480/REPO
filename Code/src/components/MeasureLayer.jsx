import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { pickGroundLatLng, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { haversineMeters, polylineLengthMeters, polygonAreaM2, circleAreaM2 } from "../engine/geometry.js";
import { formatMeters, formatM2 } from "../utils/format.js";

export const MEASURE_MODES = ["LINEAR", "CIRCLE", "AREA"];

// Ruler tool (PRD RUL-001-007 / Issue #22): linear distance, circular area,
// and polygon area measurement, with a live preview while placing vertices
// and a persisted, labeled result. Deletion of a finished measurement is
// handled globally by MapLasso's right-click hit-test (RUL-005).
export default function MeasureLayer({ viewer, active, mode, activeToolCancelRef, store, measurements }) {
  const pointsRef = useRef([]);
  const centerRef = useRef(null);
  const mouseRef = useRef(null);
  const draftRef = useRef({ line: null, polygon: null, ellipse: null, points: [] });

  // Returns whether there was actually an in-progress measurement to
  // discard — MapLasso's right-click handler needs this to decide whether
  // to stop at "cancelled" or fall through to hit-testing an object (F-1).
  const reset = () => {
    const hadPending = pointsRef.current.length > 0 || centerRef.current !== null;
    pointsRef.current = [];
    centerRef.current = null;
    return hadPending;
  };

  const finishLinear = () => {
    const pts = pointsRef.current;
    if (pts.length >= 2) {
      const length = polylineLengthMeters(pts);
      store.add("measurement", pts, { kind: "LINEAR", valueLabel: formatMeters(length) });
    }
    reset();
  };

  const finishArea = () => {
    const pts = pointsRef.current;
    if (pts.length >= 3) {
      const area = polygonAreaM2(pts);
      store.add("measurement", pts, { kind: "AREA", valueLabel: formatM2(area) });
    }
    reset();
  };

  const onClick = (e) => {
    const ll = pickGroundLatLng(viewer, e.position);
    if (!ll) return;
    if (mode === "CIRCLE") {
      if (!centerRef.current) {
        centerRef.current = ll;
      } else {
        const radius = haversineMeters(centerRef.current, ll);
        // A second click on (or effectively on) the center point yields a
        // zero/near-zero radius. Cesium's EllipseGeometry normalizes a
        // vector derived from the radius internally and throws a fatal
        // "normalized result is not a number" DeveloperError for a zero
        // radius, which stops the whole render loop — so a degenerate
        // circle must never reach the store.
        if (radius >= 1) {
          const area = circleAreaM2(radius);
          store.add("measurement", [centerRef.current], {
            kind: "CIRCLE",
            radiusMeters: radius,
            valueLabel: formatM2(area),
          });
        }
        reset();
      }
      return;
    }
    pointsRef.current = [...pointsRef.current, ll];
  };

  const onDoubleClick = () => {
    if (mode === "LINEAR") finishLinear();
    else if (mode === "AREA") finishArea();
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick,
    onDoubleClick,
    onCancel: reset,
    onCancelToolRef: activeToolCancelRef,
  });

  // Track mouse position for the live preview (RUL-006).
  useEffect(() => {
    if (!viewer || !active) return undefined;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction((e) => {
      mouseRef.current = pickGroundLatLng(viewer, e.endPosition);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer, active]);

  // Reset any in-progress draft when the tool deactivates or mode switches.
  useEffect(() => {
    reset();
  }, [active, mode]);

  // Imperative draft preview, driven by a lightweight animation loop so
  // mouse movement never triggers a React re-render (PERF-006 spirit).
  useEffect(() => {
    if (!viewer) return undefined;
    let raf;
    const draft = draftRef.current;

    const clearDraft = () => {
      if (draft.line) viewer.entities.remove(draft.line);
      if (draft.polygon) viewer.entities.remove(draft.polygon);
      if (draft.ellipse) viewer.entities.remove(draft.ellipse);
      draft.line = draft.polygon = draft.ellipse = null;
    };

    const tick = () => {
      if (!active) {
        clearDraft();
        raf = requestAnimationFrame(tick);
        return;
      }

      if (mode === "CIRCLE" && centerRef.current) {
        const radius = mouseRef.current ? haversineMeters(centerRef.current, mouseRef.current) : 1;
        if (!draft.ellipse) {
          draft.ellipse = viewer.entities.add({
            position: latLngToCartesian(centerRef.current),
            ellipse: {
              semiMinorAxis: new Cesium.CallbackProperty(() => Math.max(radius, 1), false),
              semiMajorAxis: new Cesium.CallbackProperty(() => Math.max(radius, 1), false),
              material: Cesium.Color.YELLOW.withAlpha(0.15),
              outline: true,
              outlineColor: Cesium.Color.YELLOW,
            },
            label: {
              text: formatM2(circleAreaM2(radius)),
              font: "12px monospace",
              fillColor: Cesium.Color.YELLOW,
              pixelOffset: new Cesium.Cartesian2(0, -14),
              showBackground: true,
            },
          });
        } else {
          draft.ellipse.label.text = formatM2(circleAreaM2(radius));
        }
      } else if (draft.ellipse) {
        viewer.entities.remove(draft.ellipse);
        draft.ellipse = null;
      }

      if ((mode === "LINEAR" || mode === "AREA") && pointsRef.current.length > 0) {
        const pts = [...pointsRef.current];
        if (mouseRef.current) pts.push(mouseRef.current);
        const positions = pts.map((p) => latLngToCartesian(p));
        if (mode === "AREA" && pts.length >= 3) {
          if (!draft.polygon) {
            draft.polygon = viewer.entities.add({
              polygon: {
                hierarchy: new Cesium.CallbackProperty(() => new Cesium.PolygonHierarchy(positions), false),
                material: Cesium.Color.YELLOW.withAlpha(0.15),
                outline: true,
                outlineColor: Cesium.Color.YELLOW,
              },
            });
          }
        } else if (draft.polygon) {
          viewer.entities.remove(draft.polygon);
          draft.polygon = null;
        }
        if (!draft.line) {
          draft.line = viewer.entities.add({
            polyline: {
              positions: new Cesium.CallbackProperty(() => positions, false),
              width: 2,
              material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.YELLOW }),
            },
          });
        }
      } else if (draft.line) {
        viewer.entities.remove(draft.line);
        draft.line = null;
      }

      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      clearDraft();
    };
  }, [viewer, active, mode]);

  // Persisted, finished measurements.
  useEffect(() => {
    if (!viewer) return undefined;
    const entities = measurements.map((m) => {
      if (m.properties.kind === "CIRCLE") {
        return viewer.entities.add({
          id: m.id,
          position: latLngToCartesian(m.coordinates[0]),
          ellipse: {
            // Math.max guards against any degenerate zero-radius entry that
            // may already be sitting in localStorage from before this was
            // validated at creation time (see the onClick CIRCLE branch above).
            semiMinorAxis: Math.max(m.properties.radiusMeters, 1),
            semiMajorAxis: Math.max(m.properties.radiusMeters, 1),
            material: Cesium.Color.LIME.withAlpha(0.12),
            outline: true,
            outlineColor: Cesium.Color.LIME,
          },
          label: {
            text: m.properties.valueLabel,
            font: "12px monospace",
            fillColor: Cesium.Color.LIME,
            showBackground: true,
            pixelOffset: new Cesium.Cartesian2(0, -14),
          },
        });
      }
      const positions = m.coordinates.map((p) => latLngToCartesian(p));
      const midpoint = m.coordinates[Math.floor(m.coordinates.length / 2)];
      const shape =
        m.properties.kind === "AREA"
          ? {
              polygon: {
                hierarchy: new Cesium.PolygonHierarchy(positions),
                material: Cesium.Color.LIME.withAlpha(0.12),
                outline: true,
                outlineColor: Cesium.Color.LIME,
              },
            }
          : {
              polyline: { positions, width: 2, material: Cesium.Color.LIME },
            };
      return viewer.entities.add({
        id: m.id,
        position: latLngToCartesian(midpoint),
        label: {
          text: m.properties.valueLabel,
          font: "12px monospace",
          fillColor: Cesium.Color.LIME,
          showBackground: true,
          pixelOffset: new Cesium.Cartesian2(0, -14),
        },
        ...shape,
      });
    });
    return () => entities.forEach((e) => viewer.entities.remove(e));
  }, [viewer, measurements]);

  return null;
}
