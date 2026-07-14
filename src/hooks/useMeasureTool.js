// hooks/useMeasureTool.js
// Cetvel (ölçüm) aracı: LINEAR/AREA/CIRCLE alt-modları arasında geçiş, DRAW_MEASURE
// modunun aç/kapa'sı ve tamamlanan ölçümün drawingStore'a kaydı. Diğer araçlardan
// farklı olarak toggle iki boyutlu (mod + alt-mod), bu yüzden generic `toggle`
// yerine kendi mantığını taşır.

import { useState } from "react";
import { useStableFilteredList } from "./useStableFilteredList.js";

const isMeasurement = (d) => d.type === "measurement";

export function useMeasureTool({ drawingStore, interactionMode, measureMode, setMeasureMode, setInteractionMode }) {
  const [editingId, setEditingId] = useState(null);

  // See useStableFilteredList.js — stable across unrelated (different-type
  // or different-record) store mutations, including every ~30Hz commit from
  // a route/zone/target being drag-edited elsewhere.
  const items = useStableFilteredList(drawingStore.drawings, isMeasurement);

  const toggleDraw = (mode) => {
    if (interactionMode === "DRAW_MEASURE" && measureMode === mode) {
      setInteractionMode("NORMAL");
    } else {
      setMeasureMode(mode);
      setInteractionMode("DRAW_MEASURE");
    }
  };

  const onFinish = (kind, coordinates, properties) => {
    drawingStore.add("measurement", coordinates, { kind, ...properties });
    setInteractionMode("NORMAL");
  };

  return {
    items,
    active: interactionMode === "DRAW_MEASURE",
    mode: measureMode,
    toggleDraw,
    onFinish,
    onCancel: () => setInteractionMode("NORMAL"),
    remove: drawingStore.remove,
    // Same editing-session shape as useZoneTool/useRouteTool — lets a
    // measurement's points be drag-edited via DrawingEditHandlesLayer. A
    // CIRCLE's single coordinate is its center, so dragging it moves the
    // whole circle (its radius, set at draw time, doesn't change).
    editing: editingId ? items.find(d => d.id === editingId) ?? null : null,
    edit: setEditingId,
    save: (id, patch) => drawingStore.update(id, patch),
    closeEditing: () => setEditingId(null),
  };
}
