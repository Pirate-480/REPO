import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { getSwarmColor, SELECTED_COLOR } from "../engine/swarmColors.js";
import { worldToWindowPx, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { clusterScreenPoints } from "../engine/clustering.js";

// Renders every UAV as a Cesium entity and keeps positions updated directly
// via entity mutation at the simulation's tick rate (PRD TEL-001: bypasses
// React state entirely — no re-render is triggered by a position update).
// Also implements density/clustering (Issue #26 / UI-005): when UAV icons
// would visually overlap, they're replaced by a single "N UAVs" aggregate
// label — a screen-space port of the clustering concept found in the
// Demo_K2_UI prototype audit (that implementation was Leaflet/lat-lng-grid
// based; this one clusters in screen pixels, which is zoom/tilt-invariant).
export default function AircraftLayer({ viewer, subscribe, selectedRef, swarmMeta }) {
  const entitiesRef = useRef(new Map()); // uavId -> Cesium.Entity
  const clusterEntitiesRef = useRef([]);

  useEffect(() => {
    if (!viewer) return undefined;

    const ensureEntity = (ac) => {
      let entity = entitiesRef.current.get(ac.id);
      if (!entity) {
        entity = viewer.entities.add({
          id: ac.id,
          position: latLngToCartesian([ac.lat, ac.lon], ac.alt),
          point: {
            pixelSize: 14,
            color: Cesium.Color.fromCssColorString(getSwarmColor(ac.swarmId)),
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 1,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          label: {
            text: ac.tail,
            font: "11px monospace",
            fillColor: Cesium.Color.WHITE,
            pixelOffset: new Cesium.Cartesian2(0, -22),
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString("#000000AA"),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
        entitiesRef.current.set(ac.id, entity);
      }
      return entity;
    };

    const clearClusterEntities = () => {
      clusterEntitiesRef.current.forEach((e) => viewer.entities.remove(e));
      clusterEntitiesRef.current = [];
    };

    const onTick = (fleet) => {
      const selected = selectedRef?.current ?? new Set();
      const screenPoints = [];

      for (const ac of fleet) {
        const entity = ensureEntity(ac);
        entity.position.setValue(latLngToCartesian([ac.lat, ac.lon], ac.alt));
        const isSelected = selected.has(ac.id);
        entity.point.color = Cesium.Color.fromCssColorString(
          isSelected ? SELECTED_COLOR : getSwarmColor(ac.swarmId)
        );
        entity.point.pixelSize = isSelected ? 18 : 14;
        entity.point.outlineWidth = isSelected ? 2 : 1;

        const px = worldToWindowPx(viewer, entity.position.getValue(viewer.clock.currentTime));
        if (px) screenPoints.push({ id: ac.id, x: px.x, y: px.y, lat: ac.lat, lng: ac.lon });
      }

      const { clusters, singles } = clusterScreenPoints(screenPoints);
      const singleIds = new Set(singles.map((s) => s.id));

      // Individually-rendered UAVs: show normally.
      for (const ac of fleet) {
        const entity = entitiesRef.current.get(ac.id);
        if (!entity) continue;
        entity.show = singleIds.has(ac.id);
      }

      // Aggregate label per cluster of overlapping UAVs (UI-005).
      clearClusterEntities();
      for (const cluster of clusters) {
        const swarmIdsInCluster = new Set(
          cluster.ids.map((id) => fleet.find((a) => a.id === id)?.swarmId)
        );
        const color =
          swarmIdsInCluster.size === 1
            ? getSwarmColor([...swarmIdsInCluster][0])
            : "#FFFFFF";
        const clusterEntity = viewer.entities.add({
          position: latLngToCartesian([cluster.lat, cluster.lng]),
          point: {
            pixelSize: 20,
            color: Cesium.Color.fromCssColorString(color).withAlpha(0.85),
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 2,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          label: {
            text: `${cluster.ids.length} UAVs`,
            font: "bold 12px monospace",
            fillColor: Cesium.Color.WHITE,
            pixelOffset: new Cesium.Cartesian2(0, -24),
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString("#000000CC"),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
        clusterEntitiesRef.current.push(clusterEntity);
      }
    };

    const unsubscribe = subscribe(onTick);
    return () => {
      unsubscribe();
      clearClusterEntities();
      entitiesRef.current.forEach((e) => viewer.entities.remove(e));
      entitiesRef.current.clear();
    };
  }, [viewer, subscribe, selectedRef, swarmMeta]);

  return null;
}
