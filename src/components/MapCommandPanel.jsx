// components/MapCommandPanel.jsx
// Orta çift-tık eylem menüsünün (ContextActionMenu) ve ölçüm sağ-tık silme
// menüsünün (MeasurementDeleteMenu) komut mantığını barındırır — MapWindow'u
// bu iki açılır menünün "ne yapacağı" detayından kurtaran ince bir katman.

import { TARGET_IMPORTANCE_LEVELS } from "../services/TelemetryData.js";
import { circlePolygon } from "../engine/geometry.js";
import ContextActionMenu from "./ContextActionMenu.jsx";
import MeasurementDeleteMenu from "./MeasurementDeleteMenu.jsx";

export default function MapCommandPanel({
  contextMenu, onCloseContextMenu, onGoToPoint,
  measureContextMenu, onCloseMeasureContextMenu, onDeleteMeasurement,
  hasSelection, drawingStore, onEditTarget,
}) {
  const handleGoToPoint = () => {
    if (!contextMenu) return;
    onGoToPoint(contextMenu.latlng);
  };
  const handleCreateTarget = () => {
    if (!contextMenu) return;
    const preset = TARGET_IMPORTANCE_LEVELS[0];
    const id = drawingStore.add("target", contextMenu.latlng, { name: "", color: preset.color, importance: preset.id, altitude: 0 });
    onEditTarget(id);
  };
  const handleCreateMarker = (label) => {
    if (!contextMenu) return;
    drawingStore.add("marker", contextMenu.latlng, { label: label || "İşaret" });
  };
  const handleCreateZone = (radiusMeters) => {
    if (!contextMenu) return;
    drawingStore.add("zone", circlePolygon(contextMenu.latlng, radiusMeters), { color: "#ff3b55", name: "", icon: "🚫", hatch: false });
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
