import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { getSwarmColor } from "../engine/swarmColors.js";
import { latLngToCartesian } from "../engine/cesiumInteraction.js";
import { SWARM_META } from "../engine/mockTelemetry.js";

// Swarm centre-of-mass indicator (PRD SWM-006 / §13 item 2.8, Issue #27):
// the mean lat/lon of each swarm's current members, rendered as a hollow
// ring + label — deliberately NOT a filled point, so it reads as distinct
// from individual UAV markers (solid dots, AircraftLayer.jsx) and cluster
// aggregate markers (solid dots with a count label, same file) at a glance.
// This is a swarm-level geographic centroid — unrelated to, and never
// rendered anywhere near, the per-UAV "center of gravity" simulated value
// shown in TelemetryPanel.jsx (a numeric side-panel readout, not a map
// entity), so the two cannot be visually confused with each other.
//
// Isolated entity set, own lifecycle, no interaction handlers — follows the
// same pattern as DiveProjectionLayer.jsx rather than folding into
// AircraftLayer.jsx, to keep that file's zero-diff regression guarantee
// intact (see Docs/week02/risk-and-performance-plan.md).
export default function SwarmCentroidLayer({ viewer, subscribe }) {
  const entitiesRef = useRef(new Map()); // swarmId -> Cesium.Entity

  useEffect(() => {
    if (!viewer) return undefined;

    const ensureEntity = (swarmId, cartesian) => {
      let entity = entitiesRef.current.get(swarmId);
      if (!entity) {
        const color = Cesium.Color.fromCssColorString(getSwarmColor(swarmId));
        const name = SWARM_META[swarmId]?.name ?? `Swarm ${swarmId}`;
        entity = viewer.entities.add({
          id: `centroid-${swarmId}`,
          position: cartesian,
          point: {
            pixelSize: 16,
            color: Cesium.Color.TRANSPARENT,
            outlineColor: color,
            outlineWidth: 4,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          label: {
            text: `${name} CoM`,
            font: "10px monospace",
            fillColor: color,
            pixelOffset: new Cesium.Cartesian2(0, 18),
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString("#000000AA"),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
        entitiesRef.current.set(swarmId, entity);
      }
      return entity;
    };

    const onTick = (fleet) => {
      const bySwarm = new Map();
      for (const ac of fleet) {
        if (!bySwarm.has(ac.swarmId)) bySwarm.set(ac.swarmId, []);
        bySwarm.get(ac.swarmId).push(ac);
      }

      for (const [swarmId, members] of bySwarm) {
        const meanLat = members.reduce((s, ac) => s + ac.lat, 0) / members.length;
        const meanLon = members.reduce((s, ac) => s + ac.lon, 0) / members.length;
        const cartesian = latLngToCartesian([meanLat, meanLon]);
        const entity = ensureEntity(swarmId, cartesian);
        entity.position.setValue(cartesian);
      }

      // Membership changes (e.g. an inter-swarm swap leaving a swarm with
      // zero members, which can't happen with only 2 swarms today but is
      // handled generically) remove the stale centroid rather than leaving
      // it stuck at its last position.
      for (const [swarmId, entity] of entitiesRef.current) {
        if (!bySwarm.has(swarmId)) {
          viewer.entities.remove(entity);
          entitiesRef.current.delete(swarmId);
        }
      }
    };

    const unsubscribe = subscribe(onTick);
    return () => {
      unsubscribe();
      entitiesRef.current.forEach((e) => viewer.entities.remove(e));
      entitiesRef.current.clear();
    };
  }, [viewer, subscribe]);

  return null;
}
