// components/GcsLayer.jsx
// Ground Control Station map layer — mirrors TargetLayer.jsx's shape exactly
// (declarative viewer.entities.add per record, id-prefixed for MapLasso's
// shared click routing, permanent CesiumLabelOverlay labels) since a GCS is,
// like a target, a static point placed by a click and rarely updated — the
// imperative 30Hz BillboardCollection pattern AircraftLayer.jsx uses would be
// the wrong tool here (see engine/iconCache.js's header comment on the two
// established marker patterns in this codebase).
import { memo, useEffect } from "react";
import * as Cesium from "cesium";
import { pickGroundLatLng, latLngToCartesian, removeCesiumEntities } from "../engine/cesiumInteraction.js";
import { sampleTerrainHeight, TERRAIN_SAMPLE_STATUS } from "../engine/terrainSampling.js";
import { useScreenSpaceClickHandler } from "../hooks/useScreenSpaceClickHandler.js";
import { getGcsIconCanvas } from "../engine/iconCache.js";
import CesiumLabelOverlay from "./CesiumLabelOverlay.jsx";
import { THEME_COLORS } from "../engine/theme.js";

const EARTH_RADIUS_METERS = 6_378_137;

function coverageRing([latitude, longitude], radiusMeters, segments = 72) {
  const latitudeRadians = Cesium.Math.toRadians(latitude);
  const longitudeRadians = Cesium.Math.toRadians(longitude);
  const angularDistance = radiusMeters / EARTH_RADIUS_METERS;
  const positions = [];
  for (let index = 0; index <= segments; index += 1) {
    const bearing = (index / segments) * Cesium.Math.TWO_PI;
    const ringLatitude = Math.asin(
      Math.sin(latitudeRadians) * Math.cos(angularDistance)
      + Math.cos(latitudeRadians) * Math.sin(angularDistance) * Math.cos(bearing),
    );
    const ringLongitude = longitudeRadians + Math.atan2(
      Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitudeRadians),
      Math.cos(angularDistance) - Math.sin(latitudeRadians) * Math.sin(ringLatitude),
    );
    positions.push(Cesium.Cartesian3.fromRadians(ringLongitude, ringLatitude));
  }
  return positions;
}

// Maps a GCS record's configured operational state + live wsStatus into one
// of the five icon states — WARNING/CRITICAL are reserved for validation
// findings (over-capacity assignment, coverage conflicts, etc.), driven by
// the conflict engine rather than this layer, via `conflictBySubjectId`.
function resolveIconState(gcs, wsStatus, hasCriticalConflict, hasWarningConflict) {
  const opState = gcs.properties.operationalState || "ACTIVE";
  if (opState === "INACTIVE") return "INACTIVE";
  if (hasCriticalConflict) return "CRITICAL";
  if (wsStatus !== "OPEN") return "DISCONNECTED";
  if (hasWarningConflict) return "WARNING";
  return "ACTIVE";
}

function GcsLayer({
  viewer, stations, active, onMapClick, onCancel, visible = true, showLabels = true,
  showCoverage = true, wsStatus = "IDLE", selectedGcsId = null,
  conflictSeverityById = {},
}) {
  useScreenSpaceClickHandler(viewer, active, {
    onClick: (e) => {
      const ll = pickGroundLatLng(viewer, e.position);
      if (ll) onMapClick(ll);
    },
    onCancel,
  });

  useEffect(() => {
    if (!viewer || !visible) return;
    let cancelled = false;
    const entities = stations.map(gcs => {
      const severity = conflictSeverityById[gcs.id];
      const state = resolveIconState(gcs, wsStatus, severity === "critical", severity === "warning");
      const backup = gcs.properties.designation === "BACKUP";
      const selected = gcs.id === selectedGcsId;
      const position = latLngToCartesian(gcs.position);
      const entity = {
        id: `gcs-${gcs.id}`,
        position,
        billboard: {
          image: getGcsIconCanvas(state, { selected, backup }),
          width: 30,
          height: 30,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        },
      };
      const coverageRadius = Number(gcs.properties.coverageRadiusMeters);
      if (showCoverage && Number.isFinite(coverageRadius) && coverageRadius > 0) {
        entity.ellipse = {
          semiMajorAxis: coverageRadius,
          semiMinorAxis: coverageRadius,
          height: 0,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          material: Cesium.Color.fromCssColorString(THEME_COLORS.success).withAlpha(0.06),
          outline: false,
        };
        entity.polyline = {
          positions: coverageRing(gcs.position, coverageRadius),
          width: 1,
          clampToGround: true,
          material: Cesium.Color.fromCssColorString(THEME_COLORS.success).withAlpha(0.55),
        };
      }
      return viewer.entities.add(entity);
    });
    // A GCS marker never moves on its own, so lock it to the real sampled
    // terrain height once known instead of leaving it on CLAMP_TO_GROUND
    // forever — see TargetLayer.jsx/AirportLayer.jsx's identical fix for why
    // continuous re-clamping visibly drifts during a zoom. The coverage
    // ellipse/ring stay on CLAMP_TO_GROUND (they're area geometry, not a
    // single point, so they don't exhibit the same visible per-frame snap).
    entities.forEach((entity, index) => {
      sampleTerrainHeight(viewer, stations[index].position).then(result => {
        if (cancelled || result.status !== TERRAIN_SAMPLE_STATUS.AVAILABLE) return;
        entity.position = latLngToCartesian(stations[index].position, result.ellipsoidHeightMeters);
        entity.billboard.heightReference = Cesium.HeightReference.NONE;
      });
    });
    return () => {
      cancelled = true;
      removeCesiumEntities(viewer, entities);
    };
  }, [viewer, stations, visible, showCoverage, wsStatus, selectedGcsId, conflictSeverityById]);

  const labelItems = visible && showLabels ? stations.map(gcs => ({
    id: gcs.id,
    anchor: gcs.position,
    label: `GCS: ${gcs.properties.callsign || gcs.properties.name || gcs.id.toUpperCase()}`,
    className: "cesium-target-label",
  })) : [];

  return <CesiumLabelOverlay viewer={viewer} items={labelItems}/>;
}

// See TargetLayer.jsx's identical note — stable stations (useGcsTool.js now
// routes through useStableFilteredList) and stable onMapClick/onCancel
// (useCallback) are what make this memo actually skip re-invocation on an
// unrelated telemetry tick, rather than being a no-op.
export default memo(GcsLayer);
