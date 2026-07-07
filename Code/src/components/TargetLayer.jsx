import { useEffect } from "react";
import * as Cesium from "cesium";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { pickGroundLatLng, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { PRIORITY_COLORS } from "../engine/swarmColors.js";
import { DRAWING_TYPE } from "../engine/constants.js";

// Target tool (PRD TGT-001-008 / Issue #23): click to place a target with a
// priority level. Editing/deleting an existing target is handled globally
// by MapLasso's right-click (and Select-tool left-click) hit-test, which
// opens TargetDetailsPanel for this entity's id.
export default function TargetLayer({ viewer, active, activeToolCancelRef, store, targets, onPlaced }) {
  const onClick = (e) => {
    const ll = pickGroundLatLng(viewer, e.position);
    if (!ll) return;
    const { id } = store.add(DRAWING_TYPE.TARGET, ll, {
      name: `Target ${store.getByType(DRAWING_TYPE.TARGET).length + 1}`,
      priority: "IMPORTANT",
      color: PRIORITY_COLORS.IMPORTANT,
      altitude: 0,
    });
    onPlaced(id);
  };

  useScreenSpaceClickHandler(viewer, active, {
    onClick,
    // Target placement is a single instant click — there's never an
    // in-progress draft to discard, so right-click should always fall
    // through to hit-testing the object under the cursor (F-1 contract).
    onCancel: () => false,
    onCancelToolRef: activeToolCancelRef,
  });

  useEffect(() => {
    if (!viewer) return undefined;
    const entities = targets.map((t) =>
      viewer.entities.add({
        id: t.id,
        position: latLngToCartesian(t.coordinates, t.properties.altitude || 0),
        point: {
          pixelSize: t.properties.priority === "CRITICAL" ? 18 : t.properties.priority === "IMPORTANT" ? 15 : 12,
          color: Cesium.Color.fromCssColorString(t.properties.color || PRIORITY_COLORS.IMPORTANT),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 1,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: t.properties.name,
          font: "11px monospace",
          fillColor: Cesium.Color.WHITE,
          pixelOffset: new Cesium.Cartesian2(0, -18),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString("#000000AA"),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      })
    );
    return () => entities.forEach((e) => viewer.entities.remove(e));
  }, [viewer, targets]);

  return null;
}
