import { memo, useEffect } from "react";
import * as Cesium from "cesium";
import { removeCesiumEntities } from "../engine/cesiumInteraction.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";

const COLORS = {
  apron: Cesium.Color.fromCssColorString("#172126"),
  apronEdge: Cesium.Color.fromCssColorString("#8da0a8"),
  stand: Cesium.Color.fromCssColorString("#b9c2bd"),
  taxiSurface: Cesium.Color.fromCssColorString("#12191c"),
  taxiCenter: Cesium.Color.fromCssColorString("#d7aa45"),
  runwaySurface: Cesium.Color.fromCssColorString("#161d20"),
  runwayEdge: Cesium.Color.fromCssColorString("#d5dcda"),
  runwayMarking: Cesium.Color.fromCssColorString("#eef2ef"),
};

const cartesian = point => Cesium.Cartesian3.fromDegrees(point.lon, point.lat, point.alt ?? 0);
const line = points => points.map(cartesian);

function offsetMeters(point, eastMeters, northMeters) {
  const latRadians = Cesium.Math.toRadians(point.lat);
  return {
    ...point,
    lat: point.lat + northMeters / 111_320,
    lon: point.lon + eastMeters / (111_320 * Math.max(Math.cos(latRadians), 0.01)),
  };
}

function perpendicularOffsets(start, end, meters) {
  const latRadians = Cesium.Math.toRadians((start.lat + end.lat) / 2);
  const east = (end.lon - start.lon) * 111_320 * Math.cos(latRadians);
  const north = (end.lat - start.lat) * 111_320;
  const length = Math.hypot(east, north) || 1;
  return { east: -north / length * meters, north: east / length * meters };
}

function groupedStandRows(slots) {
  const rows = new Map();
  for (const slot of slots ?? []) {
    const key = slot.point.lat.toFixed(5);
    const row = rows.get(key) ?? [];
    row.push(slot.point);
    rows.set(key, row);
  }
  return [...rows.values()].filter(row => row.length > 1).map(row =>
    [...row].sort((a, b) => a.lon - b.lon)
  );
}

/** Backend-owned static infrastructure. Operational IDs and geometry stay
 * unchanged; this layer only gives them restrained aerodrome cartography. */
function GroundInfrastructureLayer({ viewer, sites = [], visible = true, showLabels = true }) {
  useEffect(() => {
    if (!viewer || !visible) return;
    const entities = [];
    const addPolyline = (id, points, width, material) => entities.push(viewer.entities.add({
      id,
      polyline: { positions: line(points), width, clampToGround: true, material },
    }));

    for (const site of sites) {
      for (const zone of site.staging_zones ?? []) {
        entities.push(viewer.entities.add({
          id: `ground-staging-${zone.staging_zone_id}`,
          polygon: {
            hierarchy: line(zone.boundary),
            height: 0,
            material: COLORS.apron.withAlpha(0.14),
            outline: true,
            outlineColor: COLORS.apronEdge.withAlpha(0.5),
            classificationType: Cesium.ClassificationType.BOTH,
          },
        }));

        // Keep all 64 backend slots, but present them as apron stand rows
        // instead of bright game-like collectible dots.
        groupedStandRows(zone.parking_slots).forEach((row, index) => {
          addPolyline(
            `ground-stand-row-${zone.staging_zone_id}-${index}`,
            [offsetMeters(row[0], -8, 0), offsetMeters(row[row.length - 1], 8, 0)],
            1,
            COLORS.stand.withAlpha(0.42),
          );
        });
      }

      const nodes = Object.fromEntries((site.taxi_nodes ?? []).map(node => [node.node_id, node.point]));
      for (const segment of site.taxi_segments ?? []) {
        const start = nodes[segment.from_node_id];
        const end = nodes[segment.to_node_id];
        if (!start || !end) continue;
        addPolyline(`ground-taxi-surface-${segment.segment_id}`, [start, end], 10, COLORS.taxiSurface.withAlpha(0.56));
        addPolyline(`ground-taxi-center-${segment.segment_id}`, [start, end], 1.5, COLORS.taxiCenter.withAlpha(0.88));
      }

      for (const runway of site.runways ?? []) {
        const start = runway.threshold_a;
        const end = runway.threshold_b;
        const side = perpendicularOffsets(start, end, 12);
        const left = [offsetMeters(start, side.east, side.north), offsetMeters(end, side.east, side.north)];
        const right = [offsetMeters(start, -side.east, -side.north), offsetMeters(end, -side.east, -side.north)];
        const thresholdStart = [offsetMeters(start, side.east, side.north), offsetMeters(start, -side.east, -side.north)];
        const thresholdEnd = [offsetMeters(end, side.east, side.north), offsetMeters(end, -side.east, -side.north)];

        addPolyline(`ground-runway-surface-${runway.runway_id}`, [start, end], 24, COLORS.runwaySurface.withAlpha(0.5));
        addPolyline(`ground-runway-left-${runway.runway_id}`, left, 1.2, COLORS.runwayEdge.withAlpha(0.72));
        addPolyline(`ground-runway-right-${runway.runway_id}`, right, 1.2, COLORS.runwayEdge.withAlpha(0.72));
        addPolyline(
          `ground-runway-center-${runway.runway_id}`,
          [start, end],
          1.5,
          new Cesium.PolylineDashMaterialProperty({ color: COLORS.runwayMarking.withAlpha(0.8), dashLength: 18 }),
        );
        addPolyline(`ground-runway-threshold-a-${runway.runway_id}`, thresholdStart, 2.2, COLORS.runwayMarking.withAlpha(0.85));
        addPolyline(`ground-runway-threshold-b-${runway.runway_id}`, thresholdEnd, 2.2, COLORS.runwayMarking.withAlpha(0.85));
      }
    }
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, sites, visible]);

  const labels = !visible || !showLabels ? [] : sites.flatMap(site => [
    ...site.staging_zones.map(zone => ({
      id: `ground-staging-label-${zone.staging_zone_id}`,
      anchor: (() => { const point = zone.parking_slots[0]?.point ?? zone.boundary[0]; return [point.lat, point.lon]; })(),
      label: `APRON · ${zone.name.toUpperCase()}`,
      className: "cesium-ground-label",
    })),
    ...site.runways.map(runway => ({
      id: `ground-runway-label-${runway.runway_id}`,
      anchor: [runway.threshold_a.lat, runway.threshold_a.lon],
      label: `${runway.runway_id} · ${Math.round(runway.heading_deg).toString().padStart(3, "0")}°`,
      className: "cesium-ground-label cesium-ground-label--runway",
    })),
  ]);
  return <CesiumLabelOverlay viewer={viewer} items={labels}/>;
}

export default memo(GroundInfrastructureLayer);