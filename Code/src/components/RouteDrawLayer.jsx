import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { pickGroundLatLng, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { polylineLengthMeters } from "../engine/geometry.js";
import { DRAWING_TYPE } from "../engine/constants.js";
import { useHoverGroundPosition } from "../hooks/useHoverGroundPosition.js";

// Draw tool — polyline routes (PRD DRW-001-008 / Issue #24). Click to place
// vertices, double-click to finish; the finished route is persisted (name,
// per-vertex WGS84 + altitude, total length, reversible) and rendered.
// Editing/deleting an existing route is handled globally by MapLasso's
// right-click hit-test, which opens RouteDetailsPanel for this entity's id.
export default function RouteDrawLayer({ viewer, active, activeToolCancelRef, store, routes, onPlaced, hintDataRef }) {
  const pointsRef = useRef([]);
  const mouseRef = useHoverGroundPosition(viewer, active);
  const draftRef = useRef(null);
  // Stable container the draft polyline's CallbackProperty reads from every
  // frame — see MeasureLayer.jsx for why this can't just be a tick()-local
  // const (the callback closure is created once at entity-creation time and
  // Cesium re-invokes that same closure every frame; closing over a local
  // that's re-declared fresh on each tick() call freezes it at whatever
  // value existed the one time the entity was actually created).
  const liveRef = useRef([]);

  // Returns whether there was an in-progress route to discard — see
  // MeasureLayer's identical contract for why (F-1 fix in MapLasso).
  const reset = () => {
    const hadPending = pointsRef.current.length > 0;
    pointsRef.current = [];
    if (hintDataRef) hintDataRef.current = null;
    return hadPending;
  };

  const onClick = (e) => {
    const ll = pickGroundLatLng(viewer, e.position);
    if (!ll) return;
    pointsRef.current = [...pointsRef.current, ll];
    if (hintDataRef) {
      const pts = [...pointsRef.current];
      if (mouseRef.current) pts.push(mouseRef.current);
      const length = polylineLengthMeters(pts);
      hintDataRef.current = {
        vertexCount: pointsRef.current.length,
        liveLabel: `${(length / 1000).toFixed(2)} km`,
      };
    }
  };

  const finish = () => {
    const pts = pointsRef.current;
    if (pts.length >= 2) {
      const { id } = store.add(DRAWING_TYPE.ROUTE, pts, {
        name: `Route ${store.getByType(DRAWING_TYPE.ROUTE).length + 1}`,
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
    reset();
  }, [active]);

  // Live preview line — only runs while this tool is actually active. It
  // used to loop forever (checking `active` inside the tick and no-op'ing
  // when false) even while a different tool was selected; now the effect
  // itself doesn't start the loop at all until `active` is true, and its
  // cleanup (which already clears the draft) handles the deactivate case.
  useEffect(() => {
    if (!viewer || !active) return undefined;
    let raf;
    const tick = () => {
      const hasPoints = pointsRef.current.length > 0;
      if (hasPoints) {
        const pts = [...pointsRef.current];
        if (mouseRef.current) pts.push(mouseRef.current);
        const length = polylineLengthMeters(pts);
        if (hintDataRef) {
          hintDataRef.current = {
            vertexCount: pointsRef.current.length,
            liveLabel: `${(length / 1000).toFixed(2)} km`,
          };
        }
        liveRef.current = pts.map((p) => latLngToCartesian(p));
        if (!draftRef.current) {
          draftRef.current = viewer.entities.add({
            polyline: {
              positions: new Cesium.CallbackProperty(() => liveRef.current, false),
              width: 3,
              material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.fromCssColorString("#00C2FF") }),
            },
          });
        }
      } else if (draftRef.current) {
        viewer.entities.remove(draftRef.current);
        draftRef.current = null;
        if (hintDataRef) hintDataRef.current = null;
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
      if (hintDataRef) hintDataRef.current = null;
    };
  }, [viewer, active, mouseRef, hintDataRef]);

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
