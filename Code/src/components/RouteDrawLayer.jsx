import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { pickGroundLatLng, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { polylineLengthMeters } from "../engine/geometry.js";

// Draw tool — polyline routes (PRD DRW-001-008 / Issue #24). Click to place
// vertices, double-click to finish; the finished route is persisted (name,
// per-vertex WGS84 + altitude, total length, reversible) and rendered.
// Editing/deleting an existing route is handled globally by MapLasso's
// right-click hit-test, which opens RouteDetailsPanel for this entity's id.
export default function RouteDrawLayer({ viewer, active, activeToolCancelRef, store, routes, onPlaced }) {
  const pointsRef = useRef([]);
  const mouseRef = useRef(null);
  const draftRef = useRef(null);

  // Returns whether there was an in-progress route to discard — see
  // MeasureLayer's identical contract for why (F-1 fix in MapLasso).
  const reset = () => {
    const hadPending = pointsRef.current.length > 0;
    pointsRef.current = [];
    return hadPending;
  };

  const onClick = (e) => {
    const ll = pickGroundLatLng(viewer, e.position);
    if (!ll) return;
    pointsRef.current = [...pointsRef.current, ll];
  };

  const finish = () => {
    const pts = pointsRef.current;
    if (pts.length >= 2) {
      const { id } = store.add("route", pts, {
        name: `Route ${store.getByType("route").length + 1}`,
        altitudes: pts.map(() => 0),
        lengthMeters: polylineLengthMeters(pts),
      });
      onPlaced(id);
    }
    reset();
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick,
    onDoubleClick: finish,
    onCancel: reset,
    onCancelToolRef: activeToolCancelRef,
  });

  useEffect(() => {
    if (!viewer || !active) return undefined;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction((e) => {
      mouseRef.current = pickGroundLatLng(viewer, e.endPosition);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    return () => handler.destroy();
  }, [viewer, active]);

  useEffect(() => {
    reset();
  }, [active]);

  // Live preview line.
  useEffect(() => {
    if (!viewer) return undefined;
    let raf;
    const tick = () => {
      const hasPoints = active && pointsRef.current.length > 0;
      if (hasPoints) {
        const pts = [...pointsRef.current];
        if (mouseRef.current) pts.push(mouseRef.current);
        const positions = pts.map((p) => latLngToCartesian(p));
        if (!draftRef.current) {
          draftRef.current = viewer.entities.add({
            polyline: {
              positions: new Cesium.CallbackProperty(() => positions, false),
              width: 3,
              material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.fromCssColorString("#00C2FF") }),
            },
          });
        }
      } else if (draftRef.current) {
        viewer.entities.remove(draftRef.current);
        draftRef.current = null;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      if (draftRef.current) {
        viewer.entities.remove(draftRef.current);
        draftRef.current = null;
      }
    };
  }, [viewer, active]);

  // Persisted routes.
  useEffect(() => {
    if (!viewer) return undefined;
    const entities = [];
    for (const r of routes) {
      const positions = r.coordinates.map((p, i) => latLngToCartesian(p, r.properties.altitudes?.[i] || 0));
      entities.push(
        viewer.entities.add({
          id: r.id,
          polyline: { positions, width: 3, material: Cesium.Color.fromCssColorString("#00C2FF") },
        })
      );
      r.coordinates.forEach((p, i) => {
        entities.push(
          viewer.entities.add({
            position: latLngToCartesian(p, r.properties.altitudes?.[i] || 0),
            point: { pixelSize: 8, color: i === 0 ? Cesium.Color.LIME : Cesium.Color.fromCssColorString("#00C2FF") },
          })
        );
      });
    }
    return () => entities.forEach((e) => viewer.entities.remove(e));
  }, [viewer, routes]);

  return null;
}
