import { memo, useEffect, useMemo, useState } from "react";
import * as Cesium from "cesium";
import { loadAirspaceData } from "../engine/airspaceData.js";
import { latLngToCartesian, removeCesiumEntities, safeViewerCleanup, safeComputeViewRectangle } from "../engine/cesiumInteraction.js";
import { AIRSPACE_LAYER_CONFIG } from "../config/index.js";
import { THEME_COLORS } from "../engine/theme.js";

const MAX_VISIBLE_AIRSPACES = AIRSPACE_LAYER_CONFIG.maxVisible;

function intersectsView(bounds, rectangle) {
  const west = Cesium.Math.toDegrees(rectangle.west);
  const south = Cesium.Math.toDegrees(rectangle.south);
  const east = Cesium.Math.toDegrees(rectangle.east);
  const north = Cesium.Math.toDegrees(rectangle.north);
  if (east >= west) return bounds.west <= east && bounds.east >= west && bounds.south <= north && bounds.north >= south;
  return (bounds.east >= west || bounds.west <= east) && bounds.south <= north && bounds.north >= south;
}

// Previously a near-but-not-identical palette (#ff453a/#ff9f0a/#64d2ff) —
// now the actual danger/warning/accent tokens, so an airspace polygon's
// color always means the same thing every other alert/selection does.
function airspaceColor(type) {
  const normalized = type.toUpperCase();
  if (normalized.includes("PROHIB") || normalized.includes("RESTRICT")) return Cesium.Color.fromCssColorString(THEME_COLORS.danger);
  if (normalized.includes("DANGER") || normalized.includes("WARNING")) return Cesium.Color.fromCssColorString(THEME_COLORS.warning);
  return Cesium.Color.fromCssColorString(THEME_COLORS.accent);
}

function ringPositions(ring) {
  return ring
    .filter(point => Number.isFinite(Number(point?.[0])) && Number.isFinite(Number(point?.[1])))
    .map(([longitude, latitude]) => latLngToCartesian([Number(latitude), Number(longitude)]));
}

function AirspaceLayer({ viewer, visible = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [visibleAirspaces, setVisibleAirspaces] = useState([]);

  useEffect(() => {
    if (!visible || data || error) return undefined;
    let cancelled = false;
    loadAirspaceData()
      .then(result => { if (!cancelled) setData(result); })
      .catch(loadError => { if (!cancelled) setError(loadError.message); });
    return () => { cancelled = true; };
  }, [visible, data, error]);

  useEffect(() => {
    if (!viewer || !visible || !data?.airspaces?.length) {
      setVisibleAirspaces([]);
      return undefined;
    }
    const recompute = () => {
      const rectangle = safeComputeViewRectangle(viewer);
      if (!rectangle) return;
      setVisibleAirspaces(data.airspaces.filter(item => intersectsView(item.bounds, rectangle)).slice(0, MAX_VISIBLE_AIRSPACES));
    };
    recompute();
    viewer.camera.moveEnd.addEventListener(recompute);
    return () => safeViewerCleanup(viewer, () => viewer.camera.moveEnd.removeEventListener(recompute));
  }, [viewer, visible, data]);

  const renderKey = useMemo(() => visibleAirspaces.map(item => item.id).join("|"), [visibleAirspaces]);

  useEffect(() => {
    if (!viewer || !visible || visibleAirspaces.length === 0) return undefined;
    const entities = [];
    for (const airspace of visibleAirspaces) {
      const outer = ringPositions(airspace.rings[0]);
      if (outer.length < 4) continue;
      const holes = airspace.rings.slice(1)
        .map(ring => ringPositions(ring))
        .filter(ring => ring.length >= 4)
        .map(positions => new Cesium.PolygonHierarchy(positions));
      const color = airspaceColor(airspace.type);
      entities.push(viewer.entities.add({
        id: `airspace-${airspace.id}`,
        name: airspace.name,
        polygon: {
          hierarchy: new Cesium.PolygonHierarchy(outer, holes),
          classificationType: Cesium.ClassificationType.BOTH,
          material: color.withAlpha(0.1),
          outline: false,
        },
      }));
      entities.push(viewer.entities.add({
        id: `airspace-${airspace.id}#border`,
        polyline: {
          positions: outer,
          clampToGround: true,
          width: 1.5,
          material: new Cesium.PolylineDashMaterialProperty({ color: color.withAlpha(0.75), dashLength: 12 }),
        },
      }));
    }
    return () => removeCesiumEntities(viewer, entities);
  }, [viewer, visible, renderKey, visibleAirspaces]);

  if (!visible || !error) return null;
  return (
    <div className="map-layer-status map-layer-status--warning">
      AIRSPACE UNAVAILABLE - Configure a published GeoJSON airspace source.
    </div>
  );
}

// Only viewer/visible as props, both trivially stable — see TargetLayer.jsx's
// identical note.
export default memo(AirspaceLayer);
