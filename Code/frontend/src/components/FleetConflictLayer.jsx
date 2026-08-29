import { useEffect, useMemo, useRef } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian } from "../engine/cesiumInteraction.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";
import { THEME_COLORS } from "../engine/theme.js";

const SEVERITY_RANK = { info: 1, warning: 2, critical: 3 };

function isCoordinate(value) {
  return Array.isArray(value)
    && value.length === 2
    && Number.isFinite(value[0])
    && Number.isFinite(value[1]);
}

function centroid(points) {
  if (!Array.isArray(points) || points.length === 0) return null;
  const valid = points.filter(isCoordinate);
  if (valid.length === 0) return null;
  return [
    valid.reduce((sum, point) => sum + point[0], 0) / valid.length,
    valid.reduce((sum, point) => sum + point[1], 0) / valid.length,
  ];
}

function conflictColor(severity) {
  return severity === "critical"
    ? Cesium.Color.fromCssColorString(THEME_COLORS.danger)
    : severity === "warning"
      ? Cesium.Color.fromCssColorString(THEME_COLORS.warning)
      : Cesium.Color.fromCssColorString(THEME_COLORS.info);
}

function subjectPosition(subjectId, fleetById, aircraftById, zoneById) {
  const fleetEntity = fleetById.get(subjectId);
  const fleetPosition = fleetEntity?.properties?.startPosition ?? fleetEntity?.position;
  if (isCoordinate(fleetPosition)) return fleetPosition;
  const aircraft = aircraftById.get(subjectId);
  if (isCoordinate(aircraft?.currentCoords)) return aircraft.currentCoords;
  return centroid(zoneById.get(subjectId)?.coordinates);
}

export default function FleetConflictLayer({
  viewer,
  conflicts = [],
  fleetEntities = [],
  aircraft = [],
  zones = [],
  visible = true,
}) {
  const dataSourceRef = useRef(null);
  const aircraftRef = useRef(aircraft);
  aircraftRef.current = aircraft;

  useEffect(() => {
    if (!viewer) return undefined;
    const dataSource = new Cesium.CustomDataSource("fleet-conflicts");
    viewer.dataSources.add(dataSource);
    dataSourceRef.current = dataSource;
    return () => {
      if (!viewer.isDestroyed()) viewer.dataSources.remove(dataSource, true);
      dataSourceRef.current = null;
    };
  }, [viewer]);

  useEffect(() => {
    const dataSource = dataSourceRef.current;
    if (!dataSource) return;
    dataSource.show = visible;
    dataSource.entities.removeAll();
    if (!visible) return;

    const fleetById = new Map();
    for (const entity of fleetEntities) {
      fleetById.set(entity.id, entity);
      if (entity.type === "aircraft" && entity.properties?.systemId != null) {
        fleetById.set(entity.properties.systemId, entity);
      }
    }
    const aircraftById = new Map();
    for (const member of aircraftRef.current) {
      aircraftById.set(member.id, member);
      if (member.fleetEntityId) aircraftById.set(member.fleetEntityId, member);
    }
    const zoneById = new Map(zones.map(zone => [zone.id, zone]));
    const zoneSeverity = new Map();

    for (const conflict of conflicts.slice(0, 150)) {
      const color = conflictColor(conflict.severity);
      const points = [...new Set(conflict.subjectIds ?? [])]
        .map(subjectId => subjectPosition(subjectId, fleetById, aircraftById, zoneById))
        .filter(isCoordinate);

      for (const subjectId of conflict.subjectIds ?? []) {
        if (!zoneById.has(subjectId)) continue;
        const previous = zoneSeverity.get(subjectId);
        if (!previous || SEVERITY_RANK[conflict.severity] > SEVERITY_RANK[previous]) {
          zoneSeverity.set(subjectId, conflict.severity);
        }
      }

      if (points.length >= 2) {
        const pair = points.slice(0, 2);
        dataSource.entities.add({
          id: `fleet-conflict-line-${conflict.id}`,
          polyline: {
            positions: pair.map(point => latLngToCartesian(point)),
            width: conflict.severity === "critical" ? 3 : 2,
            clampToGround: true,
            material: new Cesium.PolylineDashMaterialProperty({ color, dashLength: 10 }),
            depthFailMaterial: new Cesium.PolylineDashMaterialProperty({ color: color.withAlpha(0.55), dashLength: 10 }),
          },
        });
      } else if (points.length === 1) {
        dataSource.entities.add({
          id: `fleet-conflict-point-${conflict.id}`,
          position: latLngToCartesian(points[0]),
          point: {
            pixelSize: conflict.severity === "critical" ? 12 : 10,
            color: Cesium.Color.BLACK,
            outlineColor: color,
            outlineWidth: 3,
            heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
      }
    }

    for (const [zoneId, severity] of zoneSeverity) {
      const zone = zoneById.get(zoneId);
      if (!zone?.coordinates?.length) continue;
      const ring = [...zone.coordinates, zone.coordinates[0]];
      const color = conflictColor(severity);
      dataSource.entities.add({
        id: `fleet-conflict-zone-${zoneId}`,
        polyline: {
          positions: ring.map(point => latLngToCartesian(point)),
          width: severity === "critical" ? 4 : 3,
          clampToGround: true,
          material: new Cesium.PolylineDashMaterialProperty({ color, dashLength: 12 }),
          depthFailMaterial: new Cesium.PolylineDashMaterialProperty({ color: color.withAlpha(0.6), dashLength: 12 }),
        },
      });
    }
  }, [conflicts, fleetEntities, viewer, visible, zones]);

  // Conflict text labels used to be native Cesium `label:` entities inside
  // the effect above — a true 3D billboard with zero collision avoidance
  // against every OTHER label on the map (GCS/zone/measurement labels all
  // moved to this DOM-overlay approach earlier; this layer was missed).
  // Densely-packed conflicts (a crowded staging zone with several
  // BOUNDARY_MARGIN warnings) rendered as an illegible pile of overlapping
  // text. Routed through the same CesiumLabelOverlay every other text label
  // in the app uses instead, so it gets the same collision declutter for
  // free. The line/point/zone-outline geometry above stays as native Cesium
  // entities — only text labels need decluttering, not shapes.
  const labelItems = useMemo(() => {
    if (!visible) return [];
    const fleetById = new Map();
    for (const entity of fleetEntities) {
      fleetById.set(entity.id, entity);
      if (entity.type === "aircraft" && entity.properties?.systemId != null) {
        fleetById.set(entity.properties.systemId, entity);
      }
    }
    const aircraftById = new Map();
    for (const member of aircraft) {
      aircraftById.set(member.id, member);
      if (member.fleetEntityId) aircraftById.set(member.fleetEntityId, member);
    }
    const zoneById = new Map(zones.map(zone => [zone.id, zone]));

    return conflicts.slice(0, 150).flatMap(conflict => {
      const points = [...new Set(conflict.subjectIds ?? [])]
        .map(subjectId => subjectPosition(subjectId, fleetById, aircraftById, zoneById))
        .filter(isCoordinate);
      if (points.length < 2) return [];
      const midpoint = centroid(points.slice(0, 2));
      if (!midpoint) return [];
      return [{
        id: `fleet-conflict-label-${conflict.id}`,
        anchor: midpoint,
        label: conflict.rule.replaceAll("_", " "),
        className: `cesium-conflict-label cesium-conflict-label--${conflict.severity}`,
      }];
    });
  }, [conflicts, fleetEntities, aircraft, zones, visible]);

  return <CesiumLabelOverlay viewer={viewer} items={labelItems} />;
}
