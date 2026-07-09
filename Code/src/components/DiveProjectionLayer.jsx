import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian } from "../engine/cesiumInteraction.js";
import { diveProjectionPoint } from "../engine/telemetryMath.js";

// Toggleable 25°-below-heading dive projection for the selected UAV (PRD
// Issue #28). A fully isolated entity set (own ids never shared with
// ENTITY_PREFIX, own lifecycle) — not registered as a "tool" in the
// activeTool state machine, since it's an always-available overlay tied to
// selection rather than a drawing/interaction mode, so it can't interfere
// with right-click cancel priority or any draw tool's click handler.
//
// Uses the same "stable mutable container read by CallbackProperty"
// pattern as MeasureLayer/RouteDrawLayer/AreaDrawLayer (see Docs/week01) —
// `liveRef.current.positions` is reassigned every tick and the
// CallbackProperty reads from that container, not a tick-local const, so
// the line never freezes.
//
// Purely a geometric projection: this project has no real terrain (flat
// EllipsoidTerrainProvider), so the endpoint is never presented as a real
// impact/elevation prediction.
export default function DiveProjectionLayer({ viewer, subscribe, selectedRef, enabled }) {
  const lineRef = useRef(null);
  const pointRef = useRef(null);
  const liveRef = useRef({ positions: [] });

  useEffect(() => {
    if (!viewer) return undefined;

    const cleanup = () => {
      if (lineRef.current) {
        viewer.entities.remove(lineRef.current);
        lineRef.current = null;
      }
      if (pointRef.current) {
        viewer.entities.remove(pointRef.current);
        pointRef.current = null;
      }
    };

    const ensureEntities = () => {
      if (!lineRef.current) {
        lineRef.current = viewer.entities.add({
          polyline: {
            positions: new Cesium.CallbackProperty(() => liveRef.current.positions, false),
            width: 2,
            material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.ORANGE }),
          },
        });
      }
      if (!pointRef.current) {
        pointRef.current = viewer.entities.add({
          position: new Cesium.CallbackProperty(() => liveRef.current.positions[1] ?? null, false),
          point: {
            pixelSize: 10,
            color: Cesium.Color.ORANGE,
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 1,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          label: {
            text: "Dive projection (simulated — no terrain data)",
            font: "10px monospace",
            fillColor: Cesium.Color.ORANGE,
            pixelOffset: new Cesium.Cartesian2(0, -16),
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString("#000000AA"),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
      }
    };

    const onTick = (fleet) => {
      const selected = selectedRef?.current ?? new Set();
      if (!enabled || selected.size !== 1) {
        cleanup();
        return;
      }
      const id = [...selected][0];
      const ac = fleet.find((a) => a.id === id);
      if (!ac) {
        cleanup();
        return;
      }
      const { groundPoint, endAlt } = diveProjectionPoint(ac);
      liveRef.current.positions = [
        latLngToCartesian([ac.lat, ac.lon], ac.alt),
        latLngToCartesian(groundPoint, endAlt),
      ];
      ensureEntities();
    };

    const unsubscribe = subscribe(onTick);
    return () => {
      unsubscribe();
      cleanup();
    };
  }, [viewer, subscribe, selectedRef, enabled]);

  return null;
}
