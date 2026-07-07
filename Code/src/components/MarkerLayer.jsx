import { useEffect } from "react";
import * as Cesium from "cesium";
import { latLngToCartesian } from "../engine/cesiumInteraction.js";

const MARKER_COLOR = "#00E676";

// Marker — a saved reference point (PRD Glossary "Marker", SAVE-003,
// US-OPR-03) with just a name and a location, distinct from Target (which
// carries a priority level and is placed by its own click-to-place tool).
// The only creation path is the middle-double-click context menu's "Define
// Marker" (App.jsx); there is no dedicated Marker tool/mode. Editing/deleting
// an existing marker is handled the same way as every other drawing type —
// globally, by MapLasso's right-click (and Select-tool left-click) hit-test.
export default function MarkerLayer({ viewer, markers }) {
  useEffect(() => {
    if (!viewer) return undefined;
    const entities = markers.map((m) =>
      viewer.entities.add({
        id: m.id,
        position: latLngToCartesian(m.coordinates),
        point: {
          pixelSize: 10,
          color: Cesium.Color.fromCssColorString(MARKER_COLOR),
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 1.5,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: m.properties.name,
          font: "11px monospace",
          fillColor: Cesium.Color.fromCssColorString(MARKER_COLOR),
          pixelOffset: new Cesium.Cartesian2(0, -16),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString("#000000AA"),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      })
    );
    return () => entities.forEach((e) => viewer.entities.remove(e));
  }, [viewer, markers]);

  return null;
}
