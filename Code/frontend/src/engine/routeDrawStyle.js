// engine/routeDrawStyle.js
// commandType -> color/label for the drawingStore "route" type shared by
// Follow Route (commandType: null) and Taxi/Takeoff/Climb (bkz.
// hooks/useRouteTool.js'in commandType yorumu, components/RouteDrawLayer.jsx).
// Split out from RouteDrawLayer.jsx so this tiny, Cesium-Color-only mapping
// can be imported (and unit-tested) without pulling in that component's full
// rendering dependency tree (terrainSampling/snapGeometry/drawingLineStyle/...).
//
// Palette-aware (HUD CFG's "Route/Handle Color Palette" picker, see
// engine/theme.js's IDENTITY_PALETTES) — every lookup takes a paletteId, so
// callers must thread the active `colorPalette` through rather than relying
// on a fixed color computed once at module load. `styleFor` caches the
// built Cesium.Color objects per palette id — bounded to exactly the known
// palette count (currently 3), never grows past that regardless of what a
// caller passes in, since unrecognized ids are normalized to "muted" before
// being used as the cache key.
import * as Cesium from "cesium";
import { IDENTITY_PALETTES, getIdentityColors } from "./theme.js";

const styleCache = new Map();

function buildStyle(paletteId) {
  const palette = getIdentityColors(paletteId);
  return {
    routeColor: Cesium.Color.fromCssColorString(palette.phaseRoute),
    commandTypeStyle: {
      TAXI: { color: Cesium.Color.fromCssColorString(palette.phaseTaxi), label: "TAXI" },
      TAKEOFF: { color: Cesium.Color.fromCssColorString(palette.phaseTakeoff), label: "TAKEOFF" },
      CLIMB: { color: Cesium.Color.fromCssColorString(palette.phaseClimb), label: "CLIMB" },
      LANDING: { color: Cesium.Color.fromCssColorString(palette.phaseLanding), label: "LANDING" },
    },
  };
}

function styleFor(paletteId) {
  const key = IDENTITY_PALETTES[paletteId] ? paletteId : "muted";
  if (!styleCache.has(key)) styleCache.set(key, buildStyle(key));
  return styleCache.get(key);
}

export function routeColorFor(paletteId) {
  return styleFor(paletteId).routeColor;
}

export function commandTypeStyleFor(paletteId) {
  return styleFor(paletteId).commandTypeStyle;
}

export function colorForRoute(route, paletteId) {
  const style = styleFor(paletteId);
  return style.commandTypeStyle[route?.properties?.commandType]?.color ?? style.routeColor;
}

export function labelForRoute(route, paletteId) {
  return styleFor(paletteId).commandTypeStyle[route?.properties?.commandType]?.label ?? "ROUTE";
}
