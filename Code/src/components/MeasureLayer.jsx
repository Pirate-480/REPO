import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { pickGroundLatLng, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { haversineMeters, polylineLengthMeters, polygonAreaM2, circleAreaM2 } from "../engine/geometry.js";
import { formatMeters, formatM2 } from "../utils/format.js";
import { DRAWING_TYPE } from "../engine/constants.js";
import { useHoverGroundPosition } from "../hooks/useHoverGroundPosition.js";

export const MEASURE_MODES = ["LINEAR", "CIRCLE", "AREA"];

// Ruler tool (PRD RUL-001-007 / Issue #22): linear distance, circular area,
// and polygon area measurement, with a live preview while placing vertices
// and a persisted, labeled result. Deletion of a finished measurement is
// handled globally by MapLasso's right-click hit-test (RUL-005).
export default function MeasureLayer({ viewer, active, mode, activeToolCancelRef, store, measurements, hintDataRef }) {
  const pointsRef = useRef([]);
  const centerRef = useRef(null);
  const mouseRef = useHoverGroundPosition(viewer, active);
  // `live` holds the CURRENT tick's data that entity CallbackProperty
  // callbacks read from. This container itself never changes identity
  // (draftRef is a stable ref), only its contents are overwritten each
  // frame — critical, because a CallbackProperty's callback closure is
  // created ONCE (when the entity is first added) and Cesium re-invokes
  // that SAME closure every render frame. Earlier this closed over a
  // tick()-local `const positions`, which is a fresh binding every call —
  // so the very first closure ever created kept returning that one frozen
  // snapshot forever, and the draft line/shape stopped tracking the mouse
  // after the first frame it existed. Reading through a stable, externally
  // mutated container is the correct pattern here.
  const draftRef = useRef({
    line: null,
    polygon: null,
    ellipse: null,
    live: { positions: [], radius: 1 },
  });

  // Returns whether there was actually an in-progress measurement to
  // discard — MapLasso's right-click handler needs this to decide whether
  // to stop at "cancelled" or fall through to hit-testing an object (F-1).
  const reset = () => {
    const hadPending = pointsRef.current.length > 0 || centerRef.current !== null;
    pointsRef.current = [];
    centerRef.current = null;
    if (hintDataRef) hintDataRef.current = null;
    return hadPending;
  };

  const updateHint = () => {
    if (!hintDataRef) return;
    if (mode === "CIRCLE") {
      const rad = mouseRef.current && centerRef.current ? haversineMeters(centerRef.current, mouseRef.current) : 0;
      hintDataRef.current = {
        vertexCount: centerRef.current ? 1 : 0,
        liveLabel: centerRef.current ? `Radius: ${rad.toFixed(0)}m (Area: ${formatM2(circleAreaM2(rad))})` : null,
      };
    } else if (mode === "LINEAR") {
      const pts = [...pointsRef.current];
      if (mouseRef.current) pts.push(mouseRef.current);
      const len = pts.length >= 2 ? polylineLengthMeters(pts) : 0;
      hintDataRef.current = {
        vertexCount: pointsRef.current.length,
        liveLabel: pts.length >= 2 ? `Length: ${formatMeters(len)}` : null,
      };
    } else if (mode === "AREA") {
      const pts = [...pointsRef.current];
      if (mouseRef.current) pts.push(mouseRef.current);
      const area = pts.length >= 3 ? polygonAreaM2(pts) : 0;
      hintDataRef.current = {
        vertexCount: pointsRef.current.length,
        liveLabel: pts.length >= 3 ? `Area: ${formatM2(area)}` : null,
      };
    }
  };

  const finishLinear = () => {
    const pts = pointsRef.current;
    if (pts.length >= 2) {
      const length = polylineLengthMeters(pts);
      store.add(DRAWING_TYPE.MEASUREMENT, pts, { kind: "LINEAR", valueLabel: formatMeters(length) });
    }
    reset();
  };

  const finishArea = () => {
    const pts = pointsRef.current;
    if (pts.length >= 3) {
      const area = polygonAreaM2(pts);
      store.add(DRAWING_TYPE.MEASUREMENT, pts, { kind: "AREA", valueLabel: formatM2(area) });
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
          store.add(DRAWING_TYPE.MEASUREMENT, [centerRef.current], {
            kind: "CIRCLE",
            radiusMeters: radius,
            valueLabel: formatM2(area),
          });
        }
        reset();
      }
      return;
    }
    const last = pointsRef.current[pointsRef.current.length - 1];
    if (last && haversineMeters(last, ll) < 2) return;

    pointsRef.current = [...pointsRef.current, ll];
    updateHint();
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

  // Reset any in-progress draft when the tool deactivates or mode switches.
  useEffect(() => {
    reset();
  }, [active, mode]);

  // Imperative draft preview, driven by a lightweight animation loop so
  // mouse movement never triggers a React re-render (PERF-006 spirit). Only
  // runs while this tool is active — it used to keep looping forever (with
  // an internal `if (!active)` no-op check) even while a different tool was
  // selected; now the effect doesn't start the loop until `active` is true,
  // and its cleanup (which already clears the draft) covers deactivation.
  useEffect(() => {
    if (!viewer || !active) return undefined;
    let raf;
    const draft = draftRef.current;

    const clearDraft = () => {
      if (draft.line) viewer.entities.remove(draft.line);
      if (draft.polygon) viewer.entities.remove(draft.polygon);
      if (draft.ellipse) viewer.entities.remove(draft.ellipse);
      draft.line = draft.polygon = draft.ellipse = null;
    };

    const tick = () => {
      updateHint();
      if (mode === "CIRCLE" && centerRef.current) {
        const radius = mouseRef.current ? haversineMeters(centerRef.current, mouseRef.current) : 1;
        draft.live.radius = Math.max(radius, 1);
        if (!draft.ellipse) {
          draft.ellipse = viewer.entities.add({
            position: latLngToCartesian(centerRef.current),
            ellipse: {
              // Callbacks read draft.live (a stable, externally-mutated
              // container) instead of closing over this call's `radius`
              // const — a closure created once here would otherwise freeze
              // at its creation-time value forever, since Cesium re-invokes
              // the SAME closure every render frame rather than asking this
              // component for a fresh one.
              semiMinorAxis: new Cesium.CallbackProperty(() => draft.live.radius, false),
              semiMajorAxis: new Cesium.CallbackProperty(() => draft.live.radius, false),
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
        draft.live.positions = positions;
        draft.live.lastPosition = positions[positions.length - 1];

        if (mode === "AREA" && pts.length >= 3) {
          const areaLabel = formatM2(polygonAreaM2(pts));
          if (!draft.polygon) {
            draft.polygon = viewer.entities.add({
              position: new Cesium.CallbackProperty(() => draft.live.lastPosition, false),
              polygon: {
                hierarchy: new Cesium.CallbackProperty(() => new Cesium.PolygonHierarchy(draft.live.positions), false),
                material: Cesium.Color.YELLOW.withAlpha(0.15),
                outline: true,
                outlineColor: Cesium.Color.YELLOW,
              },
              // RUL-006: live area readout while placing vertices, matching
              // the live-updating label CIRCLE mode already had — this used
              // to only appear once the shape was finished, giving no
              // feedback during the most uncertain part of drawing it.
              label: {
                text: areaLabel,
                font: "12px monospace",
                fillColor: Cesium.Color.YELLOW,
                pixelOffset: new Cesium.Cartesian2(0, -14),
                showBackground: true,
              },
            });
          } else {
            draft.polygon.label.text = areaLabel;
          }
        } else if (draft.polygon) {
          viewer.entities.remove(draft.polygon);
          draft.polygon = null;
        }

        if (!draft.line) {
          const lineLabel = mode === "LINEAR" ? formatMeters(polylineLengthMeters(pts)) : null;
          draft.line = viewer.entities.add({
            position: mode === "LINEAR" ? new Cesium.CallbackProperty(() => draft.live.lastPosition, false) : undefined,
            polyline: {
              positions: new Cesium.CallbackProperty(() => draft.live.positions, false),
              width: 2,
              material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.YELLOW }),
            },
            // RUL-006: same live readout for LINEAR mode's running distance.
            // AREA mode's own label lives on draft.polygon above once it has
            // enough vertices to actually be a polygon; before that (1-2
            // points) there's no meaningful area to show yet.
            label:
              mode === "LINEAR"
                ? {
                    text: lineLabel,
                    font: "12px monospace",
                    fillColor: Cesium.Color.YELLOW,
                    pixelOffset: new Cesium.Cartesian2(0, -14),
                    showBackground: true,
                  }
                : undefined,
          });
        } else if (mode === "LINEAR") {
          draft.line.label.text = formatMeters(polylineLengthMeters(pts));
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
  }, [viewer, active, mode, mouseRef]);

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
