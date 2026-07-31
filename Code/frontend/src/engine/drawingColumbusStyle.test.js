import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as Cesium from "cesium";
import { describe, expect, it } from "vitest";
import { groundPointPosition } from "./cesiumInteraction.js";
import { drawingAreaIsValid, drawingVisiblePath } from "./drawingGeometry.js";
import {
  DASH_LENGTH, DRAWING_Z_INDEX, GROUND_DRAWING_ARC_TYPE,
  groundPolygonGranularity, HAFF_PRECISION_DASH_PATTERN, dashedLineMaterial,
} from "./drawingLineStyle.js";
import { drawingPointStyle } from "./drawingMarkerStyle.js";

const INTERACTIVE_DRAWING_FILES = [
  "../components/ZoneDrawLayer.jsx",
  "../components/RouteDrawLayer.jsx",
  "../components/MeasureLayer.jsx",
  "../components/DrawingEditHandlesLayer.jsx",
];

describe("Columbus drawing marker contract", () => {
  it("renders vertices as stable point primitives with readable edit targets", () => {
    const color = Cesium.Color.CYAN;
    const vertex = drawingPointStyle({ color, size: "vertex" });
    const handle = drawingPointStyle({ color, size: "handle" });
    const dragging = drawingPointStyle({ color, size: "dragging" });

    expect(vertex.heightReference).toBe(Cesium.HeightReference.NONE);
    expect(vertex.disableDepthTestDistance).toBe(Number.POSITIVE_INFINITY);
    expect(handle.pixelSize).toBeGreaterThan(vertex.pixelSize);
    expect(dragging.pixelSize).toBeGreaterThan(handle.pixelSize);
  });

  it("places an interactive point at the currently loaded terrain height", () => {
    const height = 412.5;
    const viewer = {
      scene: {
        globe: {
          getHeight: () => height,
        },
      },
    };

    const position = groundPointPosition(viewer, [39, 35]);
    const cartographic = Cesium.Cartographic.fromCartesian(position);

    expect(Cesium.Math.toDegrees(cartographic.latitude)).toBeCloseTo(39, 7);
    expect(Cesium.Math.toDegrees(cartographic.longitude)).toBeCloseTo(35, 7);
    expect(cartographic.height).toBeCloseTo(height, 4);
  });

  it("uses one explicit HAFF precision dash-dot-dot pattern", () => {
    const material = dashedLineMaterial(Cesium.Color.ORANGE);
    const value = material.getValue(Cesium.JulianDate.now());

    expect(value.dashLength).toBe(DASH_LENGTH);
    expect(value.dashPattern).toBe(HAFF_PRECISION_DASH_PATTERN);
  });

  it("keeps operational validation strict while retaining a safe visible fallback", () => {
    const persistedCoordinates = [[39, 35], [Number.NaN, 35.5], [40, 36], [39, 35]];

    expect(drawingAreaIsValid(persistedCoordinates, "LEGACY", true)).toBe(false);
    expect(drawingVisiblePath(persistedCoordinates)).toEqual([[39, 35], [40, 36]]);
  });

  it("orders fills, borders, measurements, routes, and live work deterministically", () => {
    expect(DRAWING_Z_INDEX.zoneFill).toBeLessThan(DRAWING_Z_INDEX.zoneBorder);
    expect(DRAWING_Z_INDEX.zoneBorder).toBeLessThan(DRAWING_Z_INDEX.measurementFill);
    expect(DRAWING_Z_INDEX.measurementFill).toBeLessThan(DRAWING_Z_INDEX.measurementLine);
    expect(DRAWING_Z_INDEX.measurementLine).toBeLessThan(DRAWING_Z_INDEX.routeLine);
    expect(DRAWING_Z_INDEX.routeLine).toBeLessThan(DRAWING_Z_INDEX.liveLine);
  });

  it("scales ground-fill tessellation to each boundary's own size, bounded at both ends", () => {
    expect(GROUND_DRAWING_ARC_TYPE).toBe(Cesium.ArcType.GEODESIC);

    const toMeters = granularity => granularity * Cesium.Ellipsoid.WGS84.maximumRadius;

    // A tiny boundary (a few hundred meters across) gets fine tessellation —
    // well under a kilometer per segment, so its fill's chord approximation
    // stays visually indistinguishable from its own clamped border line.
    const tinyBoundary = [[39, 35], [39.001, 35], [39.001, 35.001], [39, 35.001]];
    expect(toMeters(groundPolygonGranularity(tinyBoundary))).toBeLessThan(1000);

    // A huge boundary (thousands of km across) is CAPPED, not tessellated
    // proportionally forever — otherwise one accidentally-huge shape could
    // generate an unbounded mesh.
    const hugeBoundary = [[10, 20], [10, 100], [60, 100], [60, 20]];
    expect(toMeters(groundPolygonGranularity(hugeBoundary))).toBeLessThanOrEqual(10_000);

    // A degenerate/empty boundary falls back to a safe default instead of
    // computing garbage from a zero-length diagonal.
    expect(groundPolygonGranularity([])).toBeGreaterThan(0);
  });

  it("keeps every live drawing and edit-handle owner off ground-clamped points", () => {
    for (const relativePath of INTERACTIVE_DRAWING_FILES) {
      const source = readFileSync(resolve(__dirname, relativePath), "utf8");
      expect(source, `${relativePath} must use explicit terrain-height point positions`)
        .toContain("groundPointPosition");
      expect(source, `${relativePath} must not restore globe-era clamped point markers`)
        .not.toContain("HeightReference.CLAMP_TO_GROUND");
    }
  });

  it("keeps saved zones and measurements visible even when a record is not fillable", () => {
    for (const relativePath of [
      "../components/ZoneDrawLayer.jsx",
      "../components/MeasureLayer.jsx",
    ]) {
      const source = readFileSync(resolve(__dirname, relativePath), "utf8");
      expect(source).toContain("drawingVisiblePath");
      expect(source).toContain("DRAWING_Z_INDEX");
    }
  });

  it("applies the shared ground contract to zone and area-ruler fill plus border", () => {
    for (const relativePath of [
      "../components/ZoneDrawLayer.jsx",
      "../components/MeasureLayer.jsx",
    ]) {
      const source = readFileSync(resolve(__dirname, relativePath), "utf8");
      expect(source).toContain("GROUND_DRAWING_ARC_TYPE");
      expect(source).toContain("groundPolygonGranularity");
    }
  });
});
