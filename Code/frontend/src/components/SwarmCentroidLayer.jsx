// components/SwarmCentroidLayer.jsx
// Seçili HA'ların içinde bulunduğu her BENZERSİZ sürünün ağırlık merkezini
// (centroid — bkz. engine/swarmMath.js) haritada küçük bir "+" işaretiyle
// gösterir. DivePredictionLayer.jsx ile AYNI imperatif desen (React hiçbir
// zaman entity reconcile etmez, engine.subscribe ile her tick mutasyon).
// Auto-shows/hides with selection as before; `visible` is a separate master
// on/off (layerVisibility.swarmCentroids, defaults on) so it can still be
// turned off entirely regardless of selection, matching every other layer.

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { computeSwarmCentroid } from "../engine/swarmMath.js";
import { getSwarmColor } from "../engine/swarmColors.js";
import { latLngToCartesian, safeViewerCleanup } from "../engine/cesiumInteraction.js";

// Every selected swarm's centroid used to share one fixed color regardless
// of swarmId, making two selected swarms' "+" markers indistinguishable on
// the map — same getSwarmColor(swarmId) every other swarm-aware layer
// (AircraftLayer/FleetTrailLayer/etc.) already uses, so a swarm's centroid
// marker matches its own aircraft's color. Small set (only selected swarms,
// not every aircraft) so no per-frame Color-object cache is needed here.
const centroidColor = (swarmId) => Cesium.Color.fromCssColorString(getSwarmColor(swarmId));

export default function SwarmCentroidLayer({ viewer, engine, selection, visible = true }) {
  const entitiesBySwarmRef = useRef(new Map()); // swarmId -> Cesium.Entity

  useEffect(() => {
    if (!viewer) return;
    if (!visible) {
      entitiesBySwarmRef.current.forEach((_, swarmId) => {
        const entity = entitiesBySwarmRef.current.get(swarmId);
        if (entity) safeViewerCleanup(viewer, () => viewer.entities.remove(entity));
      });
      entitiesBySwarmRef.current.clear();
      return undefined;
    }

    const removeEntity = (swarmId) => {
      const entity = entitiesBySwarmRef.current.get(swarmId);
      if (!entity) return;
      safeViewerCleanup(viewer, () => viewer.entities.remove(entity));
      entitiesBySwarmRef.current.delete(swarmId);
    };

    const applyFrame = () => {
      const selected = selection.selectedRef.current;
      const swarmIds = new Set();
      for (const ac of engine.acRef.current) {
        if (ac?.swarmId != null && selected.has(ac.id)) swarmIds.add(ac.swarmId);
      }

      swarmIds.forEach(swarmId => {
        const centroid = computeSwarmCentroid(engine.acRef.current, swarmId);
        if (!centroid) { removeEntity(swarmId); return; }
        const pos = latLngToCartesian(centroid);

        let entity = entitiesBySwarmRef.current.get(swarmId);
        if (!entity) {
          const color = centroidColor(swarmId);
          entity = viewer.entities.add({
            id: `swarmcentroid-${swarmId}`,
            position: pos,
            point: {
              pixelSize: 16,
              color: Cesium.Color.TRANSPARENT,
              outlineColor: color,
              outlineWidth: 2,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
            label: {
              text: `+ SWARM-${swarmId} Center of Mass`,
              font: "600 11px sans-serif",
              fillColor: color,
              pixelOffset: new Cesium.Cartesian2(0, -16),
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
          });
          entitiesBySwarmRef.current.set(swarmId, entity);
        } else {
          entity.position = pos;
        }
      });

      // Artık seçimde temsil edilmeyen sürülerin işaretini kaldır.
      Array.from(entitiesBySwarmRef.current.keys()).forEach(swarmId => {
        if (!swarmIds.has(swarmId)) removeEntity(swarmId);
      });
    };

    const unsub = engine.subscribe(applyFrame);
    applyFrame();
    return () => {
      unsub();
      Array.from(entitiesBySwarmRef.current.keys()).forEach(removeEntity);
    };
  }, [viewer, engine, selection, visible]);

  return null;
}
