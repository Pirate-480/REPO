import { useEffect } from "react";
import * as Cesium from "cesium";
import { removeCesiumEntities, safeViewerCleanup } from "../engine/cesiumInteraction.js";

const GRID_COLOR = Cesium.Color.fromCssColorString("#94a3b8");
const EQUATOR_COLOR = Cesium.Color.fromCssColorString("#22d3ee");
const MERIDIAN_COLOR = Cesium.Color.fromCssColorString("#a78bfa");
const MAX_LINES_PER_AXIS = 72;

function spacingForCameraHeight(heightMeters) {
  if (heightMeters > 12_000_000) return 30;
  if (heightMeters > 5_000_000) return 15;
  if (heightMeters > 2_000_000) return 10;
  if (heightMeters > 700_000) return 5;
  if (heightMeters > 250_000) return 2;
  if (heightMeters > 80_000) return 1;
  if (heightMeters > 25_000) return 0.5;
  if (heightMeters > 8_000) return 0.2;
  return 0.1;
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

function coordinateLabel(value, latitude) {
  const hemisphere = latitude ? value < 0 ? "S" : "N" : value < 0 ? "W" : "E";
  return `${Math.abs(value).toFixed(Math.abs(value) < 1 ? 1 : 0)} deg ${hemisphere}`;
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
      const spacing = spacingForCameraHeight(height);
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
              text: coordinateLabel(latitude, true), font: "10px monospace", fillColor: labelColor,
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
              text: coordinateLabel(longitude, false), font: "10px monospace", fillColor: labelColor,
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
