import { useEffect } from "react";
import * as Cesium from "cesium";
import { removeCesiumEntities, safeViewerCleanup } from "../engine/cesiumInteraction.js";

const GRID_COLOR = Cesium.Color.fromCssColorString("#94a3b8");
const EQUATOR_COLOR = Cesium.Color.fromCssColorString("#22d3ee");
const MERIDIAN_COLOR = Cesium.Color.fromCssColorString("#a78bfa");
const MAX_LINES_PER_AXIS = 72;

// "Nice" 1-2-5 step sequence, extended down to ~0.36m of longitude at the
// equator (0.000001deg) so the grid keeps refining all the way to
// ground-level zoom instead of bottoming out and disappearing. Extended up
// to 30deg to match the old top-end (globe-scale) behaviour.
const NICE_DEGREE_STEPS = [
  0.000001, 0.000002, 0.000005, 0.00001, 0.00002, 0.00005, 0.0001, 0.0002, 0.0005,
  0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30,
];
const TARGET_LINES_ACROSS = 8; // aim for roughly this many lines across the shorter view axis

// Continuous, span-proportional spacing rather than a fixed camera-height
// table — the old table bottomed out at 0.1deg below 8,000m and never
// refined further, so at low-altitude/close-in zoom the viewport (often well
// under 0.1deg wide) could contain zero or one line and the grid effectively
// vanished. Deriving spacing straight from the actual visible degree-span
// keeps line density roughly constant at every zoom level with no
// discontinuous "pop" at fixed breakpoints.
function spacingForSpan(spanDegrees) {
  const raw = spanDegrees / TARGET_LINES_ACROSS;
  for (const step of NICE_DEGREE_STEPS) {
    if (step >= raw) return step;
  }
  return NICE_DEGREE_STEPS[NICE_DEGREE_STEPS.length - 1];
}

function valuesBetween(minimum, maximum, spacing) {
  const first = Math.ceil((minimum - 1e-9) / spacing) * spacing;
  const values = [];
  for (let value = first; value <= maximum + 1e-9 && values.length < MAX_LINES_PER_AXIS; value += spacing) {
    values.push(Number(value.toFixed(8)));
  }
  return values;
}

function longitudeRanges(west, east) {
  return east >= west ? [[west, east]] : [[west, 180], [-180, east]];
}

function lineCoordinates(fixedValue, start, end, latitudeLine, spacing) {
  const sampleStep = Math.max(0.1, Math.min(2, spacing / 2));
  const segmentCount = Math.min(180, Math.max(1, Math.ceil(Math.abs(end - start) / sampleStep)));
  const values = Array.from(
    { length: segmentCount + 1 },
    (_, index) => start + ((end - start) * index) / segmentCount,
  );
  return values.flatMap(value => latitudeLine ? [value, fixedValue] : [fixedValue, value]);
}

function decimalsForSpacing(spacing) {
  if (spacing >= 1) return 0;
  return Math.min(6, Math.ceil(-Math.log10(spacing)));
}

function coordinateLabel(value, latitude, spacing) {
  const hemisphere = latitude ? value < 0 ? "S" : "N" : value < 0 ? "W" : "E";
  return `${Math.abs(value).toFixed(decimalsForSpacing(spacing))} deg ${hemisphere}`;
}

export default function GraticuleLayer({ viewer, visible = false, showLabels = true }) {
  useEffect(() => {
    if (!viewer || !visible) return undefined;
    let entities = [];

    const rebuild = () => {
      removeCesiumEntities(viewer, entities);
      entities = [];
      const rectangle = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
      if (!rectangle) return;
      const west = Cesium.Math.toDegrees(rectangle.west);
      const east = Cesium.Math.toDegrees(rectangle.east);
      const south = Math.max(-85, Cesium.Math.toDegrees(rectangle.south));
      const north = Math.min(85, Cesium.Math.toDegrees(rectangle.north));
      const height = Math.max(0, viewer.camera.positionCartographic.height);
      const latSpan = north - south;
      const lonSpanRaw = east - west;
      const lonSpan = lonSpanRaw >= 0 ? lonSpanRaw : 360 + lonSpanRaw;
      const spacing = spacingForSpan(Math.max(1e-7, Math.min(latSpan, lonSpan)));
      const ranges = longitudeRanges(west, east);
      const longitudes = ranges.flatMap(([rangeWest, rangeEast]) => valuesBetween(rangeWest, rangeEast, spacing));
      const latitudes = valuesBetween(south, north, spacing);

      for (const latitude of latitudes) {
        for (const [rangeWest, rangeEast] of ranges) {
          entities.push(viewer.entities.add({
            id: `graticule-lat-${latitude}-${rangeWest}`,
            polyline: {
              positions: Cesium.Cartesian3.fromDegreesArray(lineCoordinates(latitude, rangeWest, rangeEast, true, spacing)),
              clampToGround: true,
              width: Math.abs(latitude) < 1e-8 ? 1.25 : 0.75,
              material: (Math.abs(latitude) < 1e-8 ? EQUATOR_COLOR : GRID_COLOR).withAlpha(0.42),
            },
          }));
        }
      }

      for (const longitude of longitudes) {
        entities.push(viewer.entities.add({
          id: `graticule-lon-${longitude}`,
          polyline: {
            positions: Cesium.Cartesian3.fromDegreesArray(lineCoordinates(longitude, south, north, false, spacing)),
            clampToGround: true,
            width: Math.abs(longitude) < 1e-8 ? 1.25 : 0.75,
            material: (Math.abs(longitude) < 1e-8 ? MERIDIAN_COLOR : GRID_COLOR).withAlpha(0.42),
          },
        }));
      }

      if (showLabels && height < 5_000_000) {
        const labelColor = GRID_COLOR.withAlpha(0.9);
        const labelLongitudes = longitudes.filter((_, index) => index % 2 === 0).slice(0, 24);
        const labelLatitudes = latitudes.filter((_, index) => index % 2 === 0).slice(0, 24);
        const centerLongitude = ranges[0][0] + (ranges[0][1] - ranges[0][0]) * 0.08;
        const centerLatitude = south + (north - south) * 0.08;

        for (const latitude of labelLatitudes) {
          entities.push(viewer.entities.add({
            position: Cesium.Cartesian3.fromDegrees(centerLongitude, latitude),
            label: {
              text: coordinateLabel(latitude, true, spacing), font: "10px monospace", fillColor: labelColor,
              showBackground: true, backgroundColor: Cesium.Color.BLACK.withAlpha(0.55),
              backgroundPadding: new Cesium.Cartesian2(3, 2),
              heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
              horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
            },
          }));
        }
        for (const longitude of labelLongitudes) {
          entities.push(viewer.entities.add({
            position: Cesium.Cartesian3.fromDegrees(longitude, centerLatitude),
            label: {
              text: coordinateLabel(longitude, false, spacing), font: "10px monospace", fillColor: labelColor,
              showBackground: true, backgroundColor: Cesium.Color.BLACK.withAlpha(0.55),
              backgroundPadding: new Cesium.Cartesian2(3, 2),
              heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
              verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
            },
          }));
        }
      }
      viewer.scene.requestRender();
    };

    rebuild();
    viewer.camera.moveEnd.addEventListener(rebuild);
    return () => safeViewerCleanup(viewer, () => {
      viewer.camera.moveEnd.removeEventListener(rebuild);
      removeCesiumEntities(viewer, entities);
    });
  }, [viewer, visible, showLabels]);

  return null;
}
