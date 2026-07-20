import { memo, useEffect } from "react";
import * as Cesium from "cesium";
import { safeViewerCleanup } from "../engine/cesiumInteraction.js";

const GRID_COLOR = Cesium.Color.fromCssColorString("#94a3b8");
const EQUATOR_COLOR = Cesium.Color.fromCssColorString("#22d3ee");
const MERIDIAN_COLOR = Cesium.Color.fromCssColorString("#a78bfa");
const GRID_LINE_COLOR = GRID_COLOR.withAlpha(0.42);
const EQUATOR_LINE_COLOR = EQUATOR_COLOR.withAlpha(0.5);
const MERIDIAN_LINE_COLOR = MERIDIAN_COLOR.withAlpha(0.5);
const LABEL_FILL_COLOR = GRID_COLOR.withAlpha(0.9);
const LABEL_BACKGROUND_COLOR = Cesium.Color.BLACK.withAlpha(0.55);
const HIDDEN_POSITIONS = [Cesium.Cartesian3.ZERO, Cesium.Cartesian3.ZERO];
const LINE_MATERIAL_KIND = Object.freeze({
  GRID: "grid",
  EQUATOR: "equator",
  MERIDIAN: "meridian",
});

const MAX_LINES_PER_AXIS = 72;
const MAX_LABELS_PER_AXIS = 24;
const TARGET_LINES_ACROSS = 8;
const LABEL_VISIBILITY_HEIGHT_METERS = 5_000_000;
const UPDATE_THROTTLE_MS = 90;
const GRID_MIN_HEIGHT_METERS = 5000;
const GRID_HEIGHT_TO_CAMERA_RATIO = 0.015;

// "Nice" 1-2-5 step sequence, extended down to ~0.36m of longitude at the
// equator (0.000001deg) so the grid keeps refining all the way to
// ground-level zoom instead of bottoming out and disappearing.
const NICE_DEGREE_STEPS = [
  0.000001, 0.000002, 0.000005, 0.00001, 0.00002, 0.00005, 0.0001, 0.0002, 0.0005,
  0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30,
];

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

function lineCoordinatesWithHeight(fixedValue, start, end, latitudeLine, spacing, heightMeters) {
  const sampleStep = Math.max(0.1, Math.min(2, spacing / 2));
  const segmentCount = Math.min(180, Math.max(1, Math.ceil(Math.abs(end - start) / sampleStep)));
  const coordinates = [];
  for (let index = 0; index <= segmentCount; index += 1) {
    const value = start + ((end - start) * index) / segmentCount;
    if (latitudeLine) coordinates.push(value, fixedValue, heightMeters);
    else coordinates.push(fixedValue, value, heightMeters);
  }
  return coordinates;
}

function decimalsForSpacing(spacing) {
  if (spacing >= 1) return 0;
  return Math.min(6, Math.ceil(-Math.log10(spacing)));
}

function coordinateLabel(value, latitude, spacing) {
  const hemisphere = latitude ? value < 0 ? "S" : "N" : value < 0 ? "W" : "E";
  return `${Math.abs(value).toFixed(decimalsForSpacing(spacing))} deg ${hemisphere}`;
}

function colorForLineMaterial(kind) {
  if (kind === LINE_MATERIAL_KIND.EQUATOR) return EQUATOR_LINE_COLOR;
  if (kind === LINE_MATERIAL_KIND.MERIDIAN) return MERIDIAN_LINE_COLOR;
  return GRID_LINE_COLOR;
}

function createLineMaterial(kind) {
  return Cesium.Material.fromType(Cesium.Material.ColorType, {
    color: Cesium.Color.clone(colorForLineMaterial(kind)),
  });
}

function materialKindForLine(value, latitudeLine) {
  if (Math.abs(value) >= 1e-8) return LINE_MATERIAL_KIND.GRID;
  return latitudeLine ? LINE_MATERIAL_KIND.EQUATOR : LINE_MATERIAL_KIND.MERIDIAN;
}

function lineWidthForValue(value) {
  return Math.abs(value) < 1e-8 ? 1.25 : 0.75;
}

function gridHeightForCamera(cameraHeightMeters) {
  return Math.max(GRID_MIN_HEIGHT_METERS, cameraHeightMeters * GRID_HEIGHT_TO_CAMERA_RATIO);
}

function gridSignature({ spacing, ranges, south, north, showLabels, labelable }) {
  const rangeKeys = ranges.map(([west, east]) => `${Math.floor(west / spacing)}:${Math.ceil(east / spacing)}`);
  return [
    spacing,
    Math.floor(south / spacing),
    Math.ceil(north / spacing),
    showLabels ? 1 : 0,
    labelable ? 1 : 0,
    ...rangeKeys,
  ].join("|");
}

function computeGridSnapshot(viewer, showLabels) {
  const rectangle = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
  if (!rectangle) return null;

  const west = Cesium.Math.toDegrees(rectangle.west);
  const east = Cesium.Math.toDegrees(rectangle.east);
  const south = Math.max(-85, Cesium.Math.toDegrees(rectangle.south));
  const north = Math.min(85, Cesium.Math.toDegrees(rectangle.north));
  const cameraHeight = Math.max(0, viewer.camera.positionCartographic.height);
  const latSpan = Math.max(1e-7, north - south);
  const lonSpanRaw = east - west;
  const lonSpan = Math.max(1e-7, lonSpanRaw >= 0 ? lonSpanRaw : 360 + lonSpanRaw);
  const spacing = spacingForSpan(Math.min(latSpan, lonSpan));
  const ranges = longitudeRanges(west, east);
  const longitudes = ranges.flatMap(([rangeWest, rangeEast]) => valuesBetween(rangeWest, rangeEast, spacing));
  const latitudes = valuesBetween(south, north, spacing);
  const labelable = showLabels && cameraHeight < LABEL_VISIBILITY_HEIGHT_METERS;

  return {
    west,
    east,
    south,
    north,
    cameraHeight,
    spacing,
    ranges,
    longitudes,
    latitudes,
    labelable,
    signature: gridSignature({ spacing, ranges, south, north, showLabels, labelable }),
  };
}

function ensurePolyline(collection, index, materialKinds, materialKind) {
  while (collection.length <= index) {
    const addedIndex = collection.length;
    const addedMaterialKind = addedIndex === index ? materialKind : LINE_MATERIAL_KIND.GRID;
    collection.add({
      positions: HIDDEN_POSITIONS,
      width: 0.75,
      show: false,
      material: createLineMaterial(addedMaterialKind),
    });
    materialKinds[addedIndex] = addedMaterialKind;
  }
  const line = collection.get(index);
  if (materialKinds[index] !== materialKind) {
    line.material = createLineMaterial(materialKind);
    materialKinds[index] = materialKind;
  }
  return line;
}

function ensureLabel(collection, index) {
  while (collection.length <= index) {
    collection.add({
      position: Cesium.Cartesian3.ZERO,
      text: "",
      show: false,
      font: "10px monospace",
      fillColor: LABEL_FILL_COLOR,
      showBackground: true,
      backgroundColor: LABEL_BACKGROUND_COLOR,
      backgroundPadding: new Cesium.Cartesian2(3, 2),
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
  }
  return collection.get(index);
}

function hideUnused(collection, usedCount) {
  for (let index = usedCount; index < collection.length; index += 1) {
    collection.get(index).show = false;
  }
}

function updateLabel(label, position, text, verticalOrigin) {
  label.position = position;
  label.text = text;
  label.font = "10px monospace";
  label.fillColor = LABEL_FILL_COLOR;
  label.showBackground = true;
  label.backgroundColor = LABEL_BACKGROUND_COLOR;
  label.backgroundPadding = new Cesium.Cartesian2(3, 2);
  label.disableDepthTestDistance = Number.POSITIVE_INFINITY;
  label.horizontalOrigin = Cesium.HorizontalOrigin.LEFT;
  label.verticalOrigin = verticalOrigin;
  label.show = true;
}

function renderGrid(viewer, polylines, labels, lineMaterialKinds, snapshot) {
  const gridHeight = gridHeightForCamera(snapshot.cameraHeight);
  let lineIndex = 0;

  for (const latitude of snapshot.latitudes) {
    for (const [rangeWest, rangeEast] of snapshot.ranges) {
      const line = ensurePolyline(polylines, lineIndex, lineMaterialKinds, materialKindForLine(latitude, true));
      line.positions = Cesium.Cartesian3.fromDegreesArrayHeights(
        lineCoordinatesWithHeight(latitude, rangeWest, rangeEast, true, snapshot.spacing, gridHeight),
      );
      line.width = lineWidthForValue(latitude);
      line.show = true;
      lineIndex += 1;
    }
  }

  for (const longitude of snapshot.longitudes) {
    const line = ensurePolyline(polylines, lineIndex, lineMaterialKinds, materialKindForLine(longitude, false));
    line.positions = Cesium.Cartesian3.fromDegreesArrayHeights(
      lineCoordinatesWithHeight(longitude, snapshot.south, snapshot.north, false, snapshot.spacing, gridHeight),
    );
    line.width = lineWidthForValue(longitude);
    line.show = true;
    lineIndex += 1;
  }

  hideUnused(polylines, lineIndex);

  let labelIndex = 0;
  if (snapshot.labelable) {
    const labelLongitudes = snapshot.longitudes.filter((_, index) => index % 2 === 0).slice(0, MAX_LABELS_PER_AXIS);
    const labelLatitudes = snapshot.latitudes.filter((_, index) => index % 2 === 0).slice(0, MAX_LABELS_PER_AXIS);
    const firstRange = snapshot.ranges[0];
    const labelLongitude = firstRange[0] + (firstRange[1] - firstRange[0]) * 0.08;
    const labelLatitude = snapshot.south + (snapshot.north - snapshot.south) * 0.08;
    const labelHeight = gridHeight + 10;

    for (const latitude of labelLatitudes) {
      updateLabel(
        ensureLabel(labels, labelIndex),
        Cesium.Cartesian3.fromDegrees(labelLongitude, latitude, labelHeight),
        coordinateLabel(latitude, true, snapshot.spacing),
        Cesium.VerticalOrigin.CENTER,
      );
      labelIndex += 1;
    }

    for (const longitude of labelLongitudes) {
      updateLabel(
        ensureLabel(labels, labelIndex),
        Cesium.Cartesian3.fromDegrees(longitude, labelLatitude, labelHeight),
        coordinateLabel(longitude, false, snapshot.spacing),
        Cesium.VerticalOrigin.BOTTOM,
      );
      labelIndex += 1;
    }
  }
  hideUnused(labels, labelIndex);
  viewer.scene.requestRender();
}

function GraticuleLayer({ viewer, visible = false, showLabels = true }) {
  useEffect(() => {
    if (!viewer || !visible) return undefined;

    const polylines = new Cesium.PolylineCollection();
    const labels = new Cesium.LabelCollection({ scene: viewer.scene });
    viewer.scene.primitives.add(polylines);
    viewer.scene.primitives.add(labels);

    let lastSignature = null;
    let timer = null;
    const lineMaterialKinds = [];

    const updateGrid = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const snapshot = computeGridSnapshot(viewer, showLabels);
      if (!snapshot || snapshot.signature === lastSignature) return;
      lastSignature = snapshot.signature;
      renderGrid(viewer, polylines, labels, lineMaterialKinds, snapshot);
    };
    const queueUpdate = () => {
      if (timer) return;
      timer = setTimeout(updateGrid, UPDATE_THROTTLE_MS);
    };

    updateGrid();
    viewer.camera.changed.addEventListener(queueUpdate);
    viewer.camera.moveEnd.addEventListener(updateGrid);

    return () => safeViewerCleanup(viewer, () => {
      if (timer) clearTimeout(timer);
      viewer.camera.changed.removeEventListener(queueUpdate);
      viewer.camera.moveEnd.removeEventListener(updateGrid);
      viewer.scene.primitives.remove(polylines);
      viewer.scene.primitives.remove(labels);
      lineMaterialKinds.length = 0;
    });
  }, [viewer, visible, showLabels]);

  return null;
}

// Only viewer/visible/showLabels as props, all trivially stable — see
// TargetLayer.jsx's identical note.
export default memo(GraticuleLayer);
