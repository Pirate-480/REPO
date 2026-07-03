import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { pickGroundLatLng, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { haversineMeters, polygonAreaM2, circleAreaM2, circlePolygon } from "../engine/geometry.js";

const DEFAULT_COLOR = "#7FE07F";

function areaMaterial(colorHex, hatch) {
  const color = Cesium.Color.fromCssColorString(colorHex).withAlpha(0.25);
  if (hatch) {
    return new Cesium.StripeMaterialProperty({
      evenColor: color,
      oddColor: Cesium.Color.TRANSPARENT,
      repeat: 12,
    });
  }
  return color;
}

// Draw tool — polygon and circle areas (PRD DRW-009-017, Issue #24).
// `subMode` is "POLYGON" or "CIRCLE"; both produce a drawingStore "area"
// entry (distinguished by properties.shape) with name/color/icon/hatch/size.
// Editing/deleting is handled globally by MapLasso's right-click hit-test.
export default function AreaDrawLayer({ viewer, active, subMode, activeToolCancelRef, store, areas, onPlaced }) {
  const pointsRef = useRef([]);
  const centerRef = useRef(null);
  const mouseRef = useRef(null);
  const draftRef = useRef({ shape: null });

  // Returns whether there was an in-progress area to discard — see
  // MeasureLayer's identical contract for why (F-1 fix in MapLasso).
  const reset = () => {
    const hadPending = pointsRef.current.length > 0 || centerRef.current !== null;
    pointsRef.current = [];
    centerRef.current = null;
    return hadPending;
  };

  const onClick = (e) => {
    const ll = pickGroundLatLng(viewer, e.position);
    if (!ll) return;
    if (subMode === "CIRCLE") {
      if (!centerRef.current) {
        centerRef.current = ll;
      } else {
        const radius = haversineMeters(centerRef.current, ll);
        // See MeasureLayer's identical guard: a zero/near-zero radius here
        // produces a degenerate Cesium EllipseGeometry that throws a fatal
        // "normalized result is not a number" DeveloperError and halts
        // rendering entirely, so it must never reach the store.
        if (radius >= 1) {
          const { id } = store.add("area", [centerRef.current], {
            shape: "circle",
            radiusMeters: radius,
            name: `Area ${store.getByType("area").length + 1}`,
            color: DEFAULT_COLOR,
            icon: "●",
            hatch: false,
            sizeM2: circleAreaM2(radius),
          });
          onPlaced(id);
        }
        reset();
      }
      return;
    }
    pointsRef.current = [...pointsRef.current, ll];
  };

  const finishPolygon = () => {
    const pts = pointsRef.current;
    if (pts.length >= 3) {
      const { id } = store.add("area", pts, {
        shape: "polygon",
        name: `Area ${store.getByType("area").length + 1}`,
        color: DEFAULT_COLOR,
        icon: "▲",
        hatch: false,
        sizeM2: polygonAreaM2(pts),
      });
      onPlaced(id);
    }
    reset();
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick,
    onDoubleClick: subMode === "POLYGON" ? finishPolygon : undefined,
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
  }, [active, subMode]);

  // Live preview.
  useEffect(() => {
    if (!viewer) return undefined;
    let raf;
    const tick = () => {
      const draft = draftRef.current;
      if (active && subMode === "CIRCLE" && centerRef.current) {
        const radius = mouseRef.current ? haversineMeters(centerRef.current, mouseRef.current) : 1;
        if (!draft.shape) {
          draft.shape = viewer.entities.add({
            position: latLngToCartesian(centerRef.current),
            ellipse: {
              semiMinorAxis: new Cesium.CallbackProperty(() => Math.max(radius, 1), false),
              semiMajorAxis: new Cesium.CallbackProperty(() => Math.max(radius, 1), false),
              material: Cesium.Color.fromCssColorString(DEFAULT_COLOR).withAlpha(0.2),
              outline: true,
              outlineColor: Cesium.Color.fromCssColorString(DEFAULT_COLOR),
            },
          });
        }
      } else if (active && subMode === "POLYGON" && pointsRef.current.length >= 2) {
        const pts = [...pointsRef.current];
        if (mouseRef.current) pts.push(mouseRef.current);
        const positions = pts.map((p) => latLngToCartesian(p));
        if (!draft.shape) {
          draft.shape = viewer.entities.add({
            polygon: {
              hierarchy: new Cesium.CallbackProperty(() => new Cesium.PolygonHierarchy(positions), false),
              material: Cesium.Color.fromCssColorString(DEFAULT_COLOR).withAlpha(0.2),
              outline: true,
              outlineColor: Cesium.Color.fromCssColorString(DEFAULT_COLOR),
            },
          });
        }
      } else if (draft.shape) {
        viewer.entities.remove(draft.shape);
        draft.shape = null;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      if (draftRef.current.shape) {
        viewer.entities.remove(draftRef.current.shape);
        draftRef.current.shape = null;
      }
    };
  }, [viewer, active, subMode]);

  // Persisted areas.
  useEffect(() => {
    if (!viewer) return undefined;
    const entities = areas.map((a) => {
      const material = areaMaterial(a.properties.color, a.properties.hatch);
      if (a.properties.shape === "circle") {
        return viewer.entities.add({
          id: a.id,
          position: latLngToCartesian(a.coordinates[0]),
          ellipse: {
            // Guards any degenerate zero-radius entry already in
            // localStorage from before this was validated at creation time.
            semiMinorAxis: Math.max(a.properties.radiusMeters, 1),
            semiMajorAxis: Math.max(a.properties.radiusMeters, 1),
            material,
            outline: true,
            outlineColor: Cesium.Color.fromCssColorString(a.properties.color),
          },
          label: {
            text: `${a.properties.icon} ${a.properties.name}`,
            font: "11px monospace",
            fillColor: Cesium.Color.WHITE,
            showBackground: true,
            pixelOffset: new Cesium.Cartesian2(0, -14),
          },
        });
      }
      const positions = a.coordinates.map((p) => latLngToCartesian(p));
      return viewer.entities.add({
        id: a.id,
        polygon: {
          hierarchy: new Cesium.PolygonHierarchy(positions),
          material,
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString(a.properties.color),
        },
        position: latLngToCartesian(a.coordinates[0]),
        label: {
          text: `${a.properties.icon} ${a.properties.name}`,
          font: "11px monospace",
          fillColor: Cesium.Color.WHITE,
          showBackground: true,
          pixelOffset: new Cesium.Cartesian2(0, -14),
        },
      });
    });
    return () => entities.forEach((e) => viewer.entities.remove(e));
  }, [viewer, areas]);

  return null;
}
