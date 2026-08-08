// engine/routeDrawStyle.js
// commandType -> color/label for the drawingStore "route" type shared by
// Follow Route (commandType: null) and Taxi/Takeoff/Climb (bkz.
// hooks/useRouteTool.js'in commandType yorumu, components/RouteDrawLayer.jsx).
// Split out from RouteDrawLayer.jsx so this tiny, Cesium-Color-only mapping
// can be imported (and unit-tested) without pulling in that component's full
// rendering dependency tree (terrainSampling/snapGeometry/drawingLineStyle/...).
import * as Cesium from "cesium";

export const ROUTE_COLOR = Cesium.Color.fromCssColorString("#00c2ff");

export const COMMAND_TYPE_STYLE = {
  TAXI: { color: Cesium.Color.fromCssColorString("#f5a623"), label: "TAXI" },
  TAKEOFF: { color: Cesium.Color.fromCssColorString("#8bc34a"), label: "TAKEOFF" },
  CLIMB: { color: Cesium.Color.fromCssColorString("#b388ff"), label: "CLIMB" },
  LANDING: { color: Cesium.Color.fromCssColorString("#ff6b4a"), label: "LANDING" },
};

export function colorForRoute(route) {
  return COMMAND_TYPE_STYLE[route?.properties?.commandType]?.color ?? ROUTE_COLOR;
}

export function labelForRoute(route) {
  return COMMAND_TYPE_STYLE[route?.properties?.commandType]?.label ?? "ROUTE";
}
