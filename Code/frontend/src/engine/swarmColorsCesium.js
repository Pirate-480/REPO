// engine/swarmColorsCesium.js
// Cesium.Color object cache for swarm colors — split out from swarmColors.js
// (which stays Cesium-free: it's imported by plain-DOM UI like SidePanel/
// SwarmRosterPanel that only need the CSS color string) so only the Cesium-
// rendering layers (AircraftLayer.jsx, FleetTrailLayer.jsx, MissionRouteLayer.jsx)
// pull in the Cesium dependency.
//
// getSwarmColor already caches the CSS string, but a Cesium entity/material's
// .color is read EVERY TICK (33ms, no throttle in AircraftLayer's per-frame
// update) — re-parsing that string via Cesium.Color.fromCssColorString on
// every tick for 300+ aircraft was a real, measured main-thread cost (see
// AircraftLayer.jsx's original comment on this). Caching the parsed Color
// OBJECT per swarmId, shared across every consumer, means the parse happens
// once per swarmId for the whole app rather than once per swarmId per layer.
import * as Cesium from "cesium";
import { getSwarmColor } from "./swarmColors.js";
import { SWARM_COLOR_CACHE_MAX } from "../config/index.js";

const cache = new Map();

export function getSwarmColorCesium(swarmId) {
  let color = cache.get(swarmId);
  if (!color) {
    color = Cesium.Color.fromCssColorString(getSwarmColor(swarmId));
    if (cache.size >= SWARM_COLOR_CACHE_MAX) {
      cache.delete(cache.keys().next().value);
    }
    cache.set(swarmId, color);
  }
  return color;
}
