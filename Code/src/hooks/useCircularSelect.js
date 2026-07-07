import { useEffect } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng } from "../engine/cesiumInteraction.js";
import { haversineMeters } from "../engine/geometry.js";
import { ENTITY_PREFIX } from "../engine/constants.js";

const CIRCLE_SELECT_MIN_M = 25; // left-drag: below this radius, treat as a plain click

// The part of the global mouse-interaction model that's only active while
// Select is the active tool: plain left-click selection (SEL-001) and true
// circular drag-select (SEL-003). Extracted verbatim out of MapLasso.jsx
// (R6) — drawing tools own left-click while they themselves are active, so
// this hook only binds anything while `activeTool === "SELECT"`.
export function useCircularSelect({
  viewer,
  activeTool,
  fleetRef,
  selection,
  onOpenTargetDetails,
  onOpenRouteDetails,
  onOpenAreaDetails,
  onOpenMarkerDetails,
}) {
  useEffect(() => {
    if (!viewer || activeTool !== "SELECT") return undefined;
    const canvas = viewer.scene.canvas;
    const handler = new Cesium.ScreenSpaceEventHandler(canvas);
    const drag = { down: false, center: null, radius: 0, entity: null };

    handler.setInputAction((e) => {
      const ll = pickGroundLatLng(viewer, e.position);
      if (!ll) return;
      drag.down = true;
      drag.center = ll;
      drag.radius = 0;
      drag.entity = viewer.entities.add({
        position: Cesium.Cartesian3.fromDegrees(ll[1], ll[0]),
        ellipse: {
          semiMinorAxis: new Cesium.CallbackProperty(() => Math.max(drag.radius, 1), false),
          semiMajorAxis: new Cesium.CallbackProperty(() => Math.max(drag.radius, 1), false),
          material: Cesium.Color.CYAN.withAlpha(0.15),
          outline: true,
          outlineColor: Cesium.Color.CYAN,
          height: 0,
        },
      });
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    handler.setInputAction((e) => {
      if (!drag.down) return;
      const cur = pickGroundLatLng(viewer, e.endPosition);
      if (cur) drag.radius = haversineMeters(drag.center, cur);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction((e) => {
      if (!drag.down) return;
      drag.down = false;
      if (drag.entity) {
        viewer.entities.remove(drag.entity);
        drag.entity = null;
      }

      if (drag.radius > CIRCLE_SELECT_MIN_M) {
        // SEL-003: select every UAV within the dragged circular region.
        const ids = fleetRef.current
          .filter((ac) => haversineMeters(drag.center, [ac.lat, ac.lon]) <= drag.radius)
          .map((ac) => ac.id);
        if (ids.length > 0) selection.addMany(ids);
        else selection.clear();
        return;
      }

      // Not a real drag — treat as a plain click (SEL-001).
      const picked = viewer.scene.pick(e.position);
      if (picked && picked.id instanceof Cesium.Entity && typeof picked.id.id === "string") {
        const id = picked.id.id;
        if (id.startsWith(ENTITY_PREFIX.TARGET)) return onOpenTargetDetails(id);
        if (id.startsWith(ENTITY_PREFIX.ROUTE)) return onOpenRouteDetails(id);
        if (id.startsWith(ENTITY_PREFIX.AREA)) return onOpenAreaDetails(id);
        if (id.startsWith(ENTITY_PREFIX.MARKER)) return onOpenMarkerDetails(id);
        if (id.startsWith(ENTITY_PREFIX.MEASUREMENT)) return; // measurements: right-click-only, not left-selectable
        selection.select(id); // it's a UAV id
        return;
      }
      selection.clear();
    }, Cesium.ScreenSpaceEventType.LEFT_UP);

    return () => handler.destroy();
  }, [viewer, activeTool, fleetRef, selection, onOpenTargetDetails, onOpenRouteDetails, onOpenAreaDetails, onOpenMarkerDetails]);
}
