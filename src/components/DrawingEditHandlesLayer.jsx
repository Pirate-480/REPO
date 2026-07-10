import { useEffect, useMemo, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, pickGroundLatLng, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { resolveSnapPointFromScreen } from "../engine/snapGeometry.js";

const ROUTE_HANDLE_COLOR = Cesium.Color.fromCssColorString("#00c2ff");
const ZONE_HANDLE_COLOR = Cesium.Color.fromCssColorString("#ff8a00");

function handleEntity(viewer, { id, coordinate, color, selected = false }) {
  return viewer.entities.add({
    id,
    position: latLngToCartesian(coordinate),
    point: {
      pixelSize: selected ? 17 : 13,
      color: selected ? Cesium.Color.WHITE.withAlpha(0.92) : color.withAlpha(0.72),
      outlineColor: color,
      outlineWidth: selected ? 4 : 2,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
  });
}

function parseHandleId(id) {
  if (typeof id !== "string" || !id.startsWith("edit-")) return null;
  const parts = id.split("-");
  if (parts.length < 4) return null;
  const type = parts[1];
  const index = Number(parts[parts.length - 1]);
  const drawingId = parts.slice(2, -1).join("-");
  if (!["route", "zone"].includes(type) || !drawingId || !Number.isInteger(index)) return null;
  return { type, drawingId, index };
}

function replacePoint(drawing, index, point) {
  if (!drawing?.coordinates?.[index]) return drawing?.coordinates ?? [];
  return drawing.coordinates.map((coord, coordIndex) => coordIndex === index ? point : coord);
}

export default function DrawingEditHandlesLayer({
  viewer,
  route = null,
  zone = null,
  onUpdateRoute = () => {},
  onUpdateZone = () => {},
  snapEnabled = false,
  snapCandidates = [],
}) {
  const dragRef = useRef(null);
  const selectedHandleRef = useRef(null);
  const routeRef = useRef(route);
  const zoneRef = useRef(zone);
  const onUpdateRouteRef = useRef(onUpdateRoute);
  const onUpdateZoneRef = useRef(onUpdateZone);
  const snapEnabledRef = useRef(snapEnabled);
  const snapCandidatesRef = useRef(snapCandidates);

  routeRef.current = route;
  zoneRef.current = zone;
  onUpdateRouteRef.current = onUpdateRoute;
  onUpdateZoneRef.current = onUpdateZone;
  snapEnabledRef.current = snapEnabled;
  snapCandidatesRef.current = snapCandidates;

  const handleDefs = useMemo(() => {
    const defs = [];
    route?.coordinates?.forEach((coordinate, index) => {
      defs.push({ id: `edit-route-${route.id}-${index}`, coordinate, color: ROUTE_HANDLE_COLOR });
    });
    zone?.coordinates?.forEach((coordinate, index) => {
      defs.push({ id: `edit-zone-${zone.id}-${index}`, coordinate, color: ZONE_HANDLE_COLOR });
    });
    return defs;
  }, [route, zone]);

  useEffect(() => {
    if (!viewer || handleDefs.length === 0) return;
    const entities = handleDefs.map(def => handleEntity(viewer, {
      ...def,
      selected: selectedHandleRef.current === def.id,
    }));
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, handleDefs]);

  useEffect(() => {
    if (!viewer) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    let lastMoveAt = 0;
    let previousInputsEnabled = true;

    const restoreInputs = () => {
      const controller = viewer.scene.screenSpaceCameraController;
      controller.enableInputs = previousInputsEnabled;
    };

    handler.setInputAction((event) => {
      const picked = viewer.scene.pick(event.position);
      const info = parseHandleId(picked?.id?.id ?? picked?.id);
      if (!info) return;
      const drawing = info.type === "route" ? routeRef.current : zoneRef.current;
      if (!drawing || drawing.id !== info.drawingId || !drawing.coordinates?.[info.index]) return;

      dragRef.current = { ...info };
      selectedHandleRef.current = `edit-${info.type}-${info.drawingId}-${info.index}`;
      const controller = viewer.scene.screenSpaceCameraController;
      previousInputsEnabled = controller.enableInputs;
      controller.enableInputs = false;
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    handler.setInputAction((event) => {
      const drag = dragRef.current;
      if (!drag) return;
      const now = performance.now();
      if (now - lastMoveAt < 32) return;
      lastMoveAt = now;

      const picked = pickGroundLatLng(viewer, event.endPosition);
      if (!picked) return;
      const point = resolveSnapPointFromScreen(
        viewer,
        picked,
        event.endPosition,
        snapCandidatesRef.current,
        snapEnabledRef.current,
      );
      if (drag.type === "route") {
        const current = routeRef.current;
        onUpdateRouteRef.current(drag.drawingId, replacePoint(current, drag.index, point));
      } else {
        const current = zoneRef.current;
        onUpdateZoneRef.current(drag.drawingId, replacePoint(current, drag.index, point));
      }
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction(() => {
      if (!dragRef.current) return;
      dragRef.current = null;
      selectedHandleRef.current = null;
      restoreInputs();
    }, Cesium.ScreenSpaceEventType.LEFT_UP);

    return () => {
      if (dragRef.current) restoreInputs();
      handler.destroy();
    };
  }, [viewer]);

  return null;
}
