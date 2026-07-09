import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { pickGroundLatLng, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { haversineMeters, polygonAreaM2, circleAreaM2, circlePolygon } from "../engine/geometry.js";
import { DRAWING_TYPE } from "../engine/constants.js";
import { useHoverGroundPosition } from "../hooks/useHoverGroundPosition.js";
import { formatM2 } from "../utils/format.js";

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
export default function AreaDrawLayer({ viewer, active, subMode, activeToolCancelRef, store, areas, onPlaced, hintDataRef }) {
  const pointsRef = useRef([]);
  const centerRef = useRef(null);
  const mouseRef = useHoverGroundPosition(viewer, active);
  const draftRef = useRef({ shape: null, live: { radius: 1, positions: [] } });

  // Returns whether there was an in-progress area to discard — see
  // MeasureLayer's identical contract for why (F-1 fix in MapLasso).
  const reset = () => {
    const hadPending = pointsRef.current.length > 0 || centerRef.current !== null;
    pointsRef.current = [];
    centerRef.current = null;
    if (hintDataRef) hintDataRef.current = null;
    return hadPending;
  };

  const updateHint = () => {
    if (!hintDataRef) return;
    if (subMode === "CIRCLE") {
      const rad = mouseRef.current && centerRef.current ? haversineMeters(centerRef.current, mouseRef.current) : 0;
      hintDataRef.current = {
        vertexCount: centerRef.current ? 1 : 0,
        liveLabel: centerRef.current ? `Radius: ${rad.toFixed(0)}m` : null,
      };
    } else {
      const pts = [...pointsRef.current];
      if (mouseRef.current) pts.push(mouseRef.current);
      const area = pts.length >= 3 ? polygonAreaM2(pts) : 0;
      hintDataRef.current = {
        vertexCount: pointsRef.current.length,
        liveLabel: pts.length >= 3 ? `Area: ${formatM2(area)}` : null,
      };
    }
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
          const { id } = store.add(DRAWING_TYPE.AREA, [centerRef.current], {
            shape: "circle",
            radiusMeters: radius,
            name: `Area ${store.getByType(DRAWING_TYPE.AREA).length + 1}`,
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
    updateHint();
  };

  const finishPolygon = () => {
    const pts = pointsRef.current;
    if (pts.length >= 3) {
      const { id } = store.add(DRAWING_TYPE.AREA, pts, {
        shape: "polygon",
        name: `Area ${store.getByType(DRAWING_TYPE.AREA).length + 1}`,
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
    reset();
  }, [active, subMode]);

  // Live preview — only runs while this tool is active (it used to keep
  // looping forever, even while a different tool was selected, checking
  // `active` inside the tick and no-op'ing; now the effect itself doesn't
  // start the loop until `active` is true, and its cleanup — which already
  // clears the draft — covers deactivation).
  useEffect(() => {
    if (!viewer || !active) return undefined;
    let raf;
    const tick = () => {
      const draft = draftRef.current;
      updateHint();
      if (subMode === "CIRCLE" && centerRef.current) {
        const radius = mouseRef.current ? haversineMeters(centerRef.current, mouseRef.current) : 1;
        // draft.live is a stable container the CallbackProperty callbacks
        // read from every frame — see MeasureLayer.jsx for why a tick()
        // local const would freeze the entity at its creation-time value.
        draft.live.radius = Math.max(radius, 1);
        if (!draft.shape) {
          draft.shape = viewer.entities.add({
            position: latLngToCartesian(centerRef.current),
            ellipse: {
              semiMinorAxis: new Cesium.CallbackProperty(() => draft.live.radius, false),
              semiMajorAxis: new Cesium.CallbackProperty(() => draft.live.radius, false),
              material: Cesium.Color.fromCssColorString(DEFAULT_COLOR).withAlpha(0.2),
              outline: true,
              outlineColor: Cesium.Color.fromCssColorString(DEFAULT_COLOR),
            },
          });
        }
      } else if (subMode === "POLYGON" && pointsRef.current.length >= 2) {
        const pts = [...pointsRef.current];
        if (mouseRef.current) pts.push(mouseRef.current);
        draft.live.positions = pts.map((p) => latLngToCartesian(p));
        if (!draft.shape) {
          draft.shape = viewer.entities.add({
            polygon: {
              hierarchy: new Cesium.CallbackProperty(() => new Cesium.PolygonHierarchy(draft.live.positions), false),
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
      if (hintDataRef) hintDataRef.current = null;
    };
  }, [viewer, active, subMode, mouseRef, hintDataRef]);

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
