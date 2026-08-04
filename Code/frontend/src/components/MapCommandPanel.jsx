// components/MapCommandPanel.jsx
// Orta çift-tık eylem menüsünün (ContextActionMenu) ve ölçüm sağ-tık silme
// menüsünün (MeasurementDeleteMenu) komut mantığını barındırır — MapWindow'u
// bu iki açılır menünün "ne yapacağı" detayından kurtaran ince bir katman.

import { TARGET_IMPORTANCE_LEVELS } from "../services/TelemetryData.js";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { circlePolygon, rectanglePolygon } from "../engine/geometry.js";
import { ZONE_KIND, ZONE_KIND_DEFAULTS } from "../config/zoneKinds.js";
import ContextActionMenu from "./ContextActionMenu.jsx";
import MeasurementDeleteMenu from "./MeasurementDeleteMenu.jsx";

export default function MapCommandPanel({
  contextMenu, onCloseContextMenu, onGoToPoint,
  measureContextMenu, onCloseMeasureContextMenu, onDeleteMeasurement,
  hasSelection, drawingStore, onEditTarget, onDrawPolygonZone, onCreateLoiter,
}) {
  const handleGoToPoint = () => {
    if (!contextMenu) return;
    onGoToPoint(contextMenu.latlng);
  };
  const handleCreateLoiter = (options) => {
    if (!contextMenu) return;
    onCreateLoiter(contextMenu.latlng, options);
  };
  const handleCreateTarget = () => {
    if (!contextMenu) return;
    const preset = TARGET_IMPORTANCE_LEVELS[0];
    const id = drawingStore.add("target", contextMenu.latlng, {
      name: "", color: preset.color, importance: preset.id, altitude: 0,
      altitudeDatum: HEIGHT_DATUM.EGM96_MSL,
    });
    onEditTarget(id);
  };
  const handleCreateMarker = (label) => {
    if (!contextMenu) return;
    drawingStore.add("marker", contextMenu.latlng, { label: label || "Marker" });
  };
  // shape: "circle" | "rectangle" — kullanıcının ContextActionMenu'nün Alan
  // Tanımla → Şekil Seç adımında yaptığı seçime göre (bkz. eksikler.md #4);
  // "Çokgen" seçimi buraya hiç uğramaz, doğrudan onDrawPolygonZone'u tetikler.
  const handleCreateZone = (shape, params) => {
    if (!contextMenu) return;
    const coords = shape === "rectangle"
      ? rectanglePolygon(contextMenu.latlng, params.halfWidthM, params.halfHeightM)
      : circlePolygon(contextMenu.latlng, params.radiusMeters);
    // Same defaults a freshly-drawn No-Fly Zone gets (see zoneKinds.js) —
    // this quick-create path shouldn't drift from that single source.
    drawingStore.add("zone", coords, { ...ZONE_KIND_DEFAULTS[ZONE_KIND.RESTRICTED], name: "" });
  };

  return (
    <>
      {contextMenu && (
        <ContextActionMenu
          x={contextMenu.x}
          y={contextMenu.y}
          hasSelection={hasSelection}
          onGoToPoint={handleGoToPoint}
          onCreateTarget={handleCreateTarget}
          onCreateMarker={handleCreateMarker}
          onCreateZone={handleCreateZone}
          onDrawPolygonZone={onDrawPolygonZone}
          onCreateLoiter={handleCreateLoiter}
          onClose={onCloseContextMenu}
        />
      )}

      {measureContextMenu && (
        <MeasurementDeleteMenu
          x={measureContextMenu.x}
          y={measureContextMenu.y}
          onDelete={() => { onDeleteMeasurement(measureContextMenu.id); onCloseMeasureContextMenu(); }}
          onClose={onCloseMeasureContextMenu}
        />
      )}
    </>
  );
}
