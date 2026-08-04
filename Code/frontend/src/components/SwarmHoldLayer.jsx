// components/SwarmHoldLayer.jsx
// Leave Swarm ile ayrılan uçak(lar)ın gerçekte uçtuğu bekleme (holding
// pattern) dairesini haritada gösterir — backend'in GERÇEK begin_hold
// merkez/yarıçapından (bkz. kinematik/physics.py#SwarmEngine.leave_swarm),
// istemci tahmini DEĞİL. DiveTrajectoryLayer.jsx ile AYNI "komut
// issue edilince donmuş bir görsel bırak" deseni.
//
// holdCentersByAircraft: Map<aircraftId, {latitude, longitude, radius_m}>

import { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian, safeViewerCleanup } from "../engine/cesiumInteraction.js";

const HOLD_COLOR = Cesium.Color.fromCssColorString("#7fd4ff");

export default function SwarmHoldLayer({ viewer, holdCentersByAircraft }) {
  const entitiesByIdRef = useRef(new Map()); // aircraftId -> Cesium.Entity

  useEffect(() => {
    if (!viewer) return;

    const removeEntity = (id) => {
      const entity = entitiesByIdRef.current.get(id);
      if (!entity) return;
      safeViewerCleanup(viewer, () => viewer.entities.remove(entity));
      entitiesByIdRef.current.delete(id);
    };

    const activeIds = new Set();
    for (const [aircraftId, center] of holdCentersByAircraft ?? new Map()) {
      if (!center || !Number.isFinite(center.latitude) || !Number.isFinite(center.longitude)) continue;
      activeIds.add(aircraftId);
      const position = latLngToCartesian([center.latitude, center.longitude]);
      const radius = Number(center.radius_m) || 0;

      let entity = entitiesByIdRef.current.get(aircraftId);
      if (!entity) {
        entity = viewer.entities.add({
          id: `swarm-hold-${aircraftId}`,
          position,
          ellipse: {
            semiMajorAxis: radius,
            semiMinorAxis: radius,
            material: HOLD_COLOR.withAlpha(0.12),
            outline: true,
            outlineColor: HOLD_COLOR.withAlpha(0.8),
            outlineWidth: 2,
            height: 0,
          },
          point: {
            pixelSize: 6,
            color: HOLD_COLOR,
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 1,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          label: {
            text: "HOLDING",
            font: "600 11px sans-serif",
            fillColor: Cesium.Color.WHITE,
            showBackground: true,
            backgroundColor: HOLD_COLOR.withAlpha(0.75),
            backgroundPadding: new Cesium.Cartesian2(5, 2),
            pixelOffset: new Cesium.Cartesian2(0, -16),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
        entitiesByIdRef.current.set(aircraftId, entity);
      } else {
        entity.position = position;
        entity.ellipse.semiMajorAxis = radius;
        entity.ellipse.semiMinorAxis = radius;
      }
    }

    Array.from(entitiesByIdRef.current.keys()).forEach(id => {
      if (!activeIds.has(id)) removeEntity(id);
    });
  }, [viewer, holdCentersByAircraft]);

  useEffect(() => () => {
    if (!viewer) return;
    Array.from(entitiesByIdRef.current.values()).forEach(
      entity => safeViewerCleanup(viewer, () => viewer.entities.remove(entity)),
    );
    entitiesByIdRef.current.clear();
  }, [viewer]);

  return null;
}
