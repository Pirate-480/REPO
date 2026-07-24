// hooks/useMeasureTool.js
// Cetvel (ölçüm) aracı: LINEAR/AREA/CIRCLE alt-modları arasında geçiş, DRAW_MEASURE
// modunun aç/kapa'sı ve tamamlanan ölçümün drawingStore'a kaydı. Diğer araçlardan
// farklı olarak toggle iki boyutlu (mod + alt-mod), bu yüzden generic `toggle`
// yerine kendi mantığını taşır.

import { useCallback, useState } from "react";
import { useStableFilteredList } from "./useStableFilteredList.js";

const isMeasurement = (d) => d.type === "measurement";

export function useMeasureTool({ drawingStore, interactionMode, measureMode, setMeasureMode, setInteractionMode }) {
  const [editingId, setEditingId] = useState(null);

  // See useStableFilteredList.js — stable across unrelated (different-type
  // or different-record) store mutations, including every ~30Hz commit from
  // a route/zone/target being drag-edited elsewhere.
  const items = useStableFilteredList(drawingStore.drawings, isMeasurement);

  // useCallback so MeasureLayer.jsx (a React.memo'd, otherwise mostly-idle
  // layer) can actually skip re-rendering on an unrelated telemetry tick —
  // a plain inline function here would give it a fresh reference every
  // MapWindow render, defeating the memo before it runs. Same fix already
  // applied to useZoneTool.js/useTargetTool.js/useGcsTool.js/useRouteTool.js.
  const toggleDraw = useCallback((mode) => {
    if (interactionMode === "DRAW_MEASURE" && measureMode === mode) {
      setInteractionMode("NORMAL");
    } else {
      setMeasureMode(mode);
      setInteractionMode("DRAW_MEASURE");
    }
  }, [interactionMode, measureMode, setMeasureMode, setInteractionMode]);

  const onFinish = useCallback((kind, coordinates, properties) => {
    const persistedCoordinates = coordinates.map(point => [...point]);
    drawingStore.add("measurement", persistedCoordinates, { kind, ...properties });
    setInteractionMode("NORMAL");
  }, [drawingStore, setInteractionMode]);

  const onCancel = useCallback(() => setInteractionMode("NORMAL"), [setInteractionMode]);
  const closeEditing = useCallback(() => setEditingId(null), []);
  const save = useCallback((id, patch) => drawingStore.update(id, patch), [drawingStore]);

  return {
    items,
    active: interactionMode === "DRAW_MEASURE",
    mode: measureMode,
    toggleDraw,
    onFinish,
    onCancel,
    remove: drawingStore.remove,
    // Same editing-session shape as useZoneTool/useRouteTool — lets a
    // measurement's points be drag-edited via DrawingEditHandlesLayer. A
    // CIRCLE's single coordinate is its center, so dragging it moves the
    // whole circle (its radius, set at draw time, doesn't change).
    editing: editingId ? items.find(d => d.id === editingId) ?? null : null,
    edit: setEditingId,
    save,
    closeEditing,
  };
}
