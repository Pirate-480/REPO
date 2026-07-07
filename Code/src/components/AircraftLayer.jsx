import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { getSwarmColor, SELECTED_COLOR } from "../engine/swarmColors.js";
import { worldToWindowPx, latLngToCartesian } from "../engine/cesiumInteraction.js";
import { clusterScreenPoints } from "../engine/clustering.js";

// How often clustering (screen-projection + the O(n²) grouping pass) is
// recomputed. On-screen density only changes with camera movement/zoom, not
// with the 30Hz telemetry rate, so paying that cost on every position tick
// was wasted work — at 250 UAVs, 30Hz clustering would mean 62,500 pairwise
// distance checks every 33ms. Slowing this down alone doesn't fix the O(n²)
// algorithm itself (still a real scaling risk — see Docs/week01 clean-code
// notes), but it cuts both the grouping cost and the cluster-entity churn
// below by roughly the same factor this interval is slower than the tick.
const CLUSTER_RECOMPUTE_MS = 150;

// Renders every UAV as a Cesium entity and keeps positions updated directly
// via entity mutation at the simulation's tick rate (PRD TEL-001: bypasses
// React state entirely — no re-render is triggered by a position update).
// Also implements density/clustering (Issue #26 / UI-005): when UAV icons
// would visually overlap, they're replaced by a single "N UAVs" aggregate
// label — a screen-space port of the clustering concept found in the
// Demo_K2_UI prototype audit (that implementation was Leaflet/lat-lng-grid
// based; this one clusters in screen pixels, which is zoom/tilt-invariant).
//
// Two cadences, deliberately separate:
//   - Position/color/selection-highlight: every tick (30Hz) — must stay
//     smooth, this is what the operator is actually watching move.
//   - Clustering: throttled to CLUSTER_RECOMPUTE_MS (see above) — reuses
//     the same tick's freshly-computed Cartesian3 per UAV instead of
//     re-evaluating each entity's position property a second time (R10).
export default function AircraftLayer({ viewer, subscribe, selectedRef, swarmMeta }) {
  const entitiesRef = useRef(new Map()); // uavId -> Cesium.Entity
  const clusterEntitiesRef = useRef(new Map()); // sorted-member-key -> Cesium.Entity
  const lastClusterRecomputeRef = useRef(0);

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

    // Diffs the new cluster set against the previous recompute's entities
    // instead of destroying and recreating everything every time (R3): a
    // cluster whose exact UAV membership is unchanged just gets its
    // position/label/color updated in place, so a stable cluster never
    // flickers, and only clusters that genuinely appear/disappear/change
    // membership cause an add/remove.
    const applyClustering = (clusters, fleetById) => {
      const nextKeys = new Set();
      for (const cluster of clusters) {
        const key = [...cluster.ids].sort().join(",");
        nextKeys.add(key);

        const swarmIdsInCluster = new Set(cluster.ids.map((id) => fleetById.get(id)?.swarmId));
        const color =
          swarmIdsInCluster.size === 1 ? getSwarmColor([...swarmIdsInCluster][0]) : "#FFFFFF";
        const labelText = `${cluster.ids.length} UAVs`;
        const position = latLngToCartesian([cluster.lat, cluster.lng]);

        const existing = clusterEntitiesRef.current.get(key);
        if (existing) {
          existing.position.setValue(position);
          existing.label.text = labelText;
          existing.point.color = Cesium.Color.fromCssColorString(color).withAlpha(0.85);
        } else {
          const entity = viewer.entities.add({
            position,
            point: {
              pixelSize: 20,
              color: Cesium.Color.fromCssColorString(color).withAlpha(0.85),
              outlineColor: Cesium.Color.WHITE,
              outlineWidth: 2,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
            label: {
              text: labelText,
              font: "bold 12px monospace",
              fillColor: Cesium.Color.WHITE,
              pixelOffset: new Cesium.Cartesian2(0, -24),
              showBackground: true,
              backgroundColor: Cesium.Color.fromCssColorString("#000000CC"),
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
          });
          clusterEntitiesRef.current.set(key, entity);
        }
      }

      // Remove clusters that no longer exist (membership changed or the
      // UAVs are no longer overlapping).
      for (const [key, entity] of clusterEntitiesRef.current) {
        if (!nextKeys.has(key)) {
          viewer.entities.remove(entity);
          clusterEntitiesRef.current.delete(key);
        }
      }
    };

    const onTick = (fleet) => {
      const selected = selectedRef?.current ?? new Set();

      // Fast path (every tick, 30Hz): position + selected-state highlight.
      // Caches each UAV's freshly-computed Cartesian3 so the slower
      // clustering pass below can reuse it (R10) instead of re-fetching the
      // position via a second Cesium property evaluation.
      const positionCache = new Map();
      for (const ac of fleet) {
        const entity = ensureEntity(ac);
        const cartesian = latLngToCartesian([ac.lat, ac.lon], ac.alt);
        entity.position.setValue(cartesian);
        positionCache.set(ac.id, cartesian);

        const isSelected = selected.has(ac.id);
        entity.point.color = Cesium.Color.fromCssColorString(
          isSelected ? SELECTED_COLOR : getSwarmColor(ac.swarmId)
        );
        entity.point.pixelSize = isSelected ? 18 : 14;
        entity.point.outlineWidth = isSelected ? 2 : 1;
      }

      // Slow path: density/clustering, throttled to CLUSTER_RECOMPUTE_MS.
      const now = performance.now();
      if (now - lastClusterRecomputeRef.current < CLUSTER_RECOMPUTE_MS) return;
      lastClusterRecomputeRef.current = now;

      const screenPoints = [];
      for (const ac of fleet) {
        const px = worldToWindowPx(viewer, positionCache.get(ac.id));
        if (px) screenPoints.push({ id: ac.id, x: px.x, y: px.y, lat: ac.lat, lng: ac.lon });
      }

      const { clusters, singles } = clusterScreenPoints(screenPoints);
      const singleIds = new Set(singles.map((s) => s.id));

      // Individually-rendered UAVs: show normally; clustered ones hide
      // behind the aggregate label applied below.
      for (const ac of fleet) {
        const entity = entitiesRef.current.get(ac.id);
        if (entity) entity.show = singleIds.has(ac.id);
      }

      const fleetById = new Map(fleet.map((ac) => [ac.id, ac]));
      applyClustering(clusters, fleetById);
    };

    const unsubscribe = subscribe(onTick);
    return () => {
      unsubscribe();
      clusterEntitiesRef.current.forEach((e) => viewer.entities.remove(e));
      clusterEntitiesRef.current.clear();
      entitiesRef.current.forEach((e) => viewer.entities.remove(e));
      entitiesRef.current.clear();
    };
  }, [viewer, subscribe, selectedRef, swarmMeta]);

  return null;
}
