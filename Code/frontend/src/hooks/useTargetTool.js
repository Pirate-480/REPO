// hooks/useTargetTool.js
// Hedef ekleme aracı: DRAW_TARGET modunun aç/kapa'sı, haritaya tıklanınca yeni
// hedefi drawingStore'a ekleyip düzenleme panelini otomatik açması, ve
// drawingStore'daki "target" tipi kayıtların düzenleme/silme akışı.

import { useCallback, useState } from "react";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { TARGET_IMPORTANCE_LEVELS } from "../services/TelemetryData.js";
import { useStableFilteredList } from "./useStableFilteredList.js";

const isTarget = (d) => d.type === "target";

export function useTargetTool({ drawingStore, interactionMode, toggle, setInteractionMode }) {
  const [editingId, setEditingId] = useState(null);

  // See useStableFilteredList.js — stable across unrelated (different-type
  // or different-record) store mutations, including every ~30Hz commit from
  // a route/zone/measurement being drag-edited elsewhere.
  const items = useStableFilteredList(drawingStore.drawings, isTarget);

  // useCallback so TargetLayer.jsx (a React.memo'd, otherwise-static
  // declarative layer) can actually skip re-rendering when nothing it
  // cares about changed — a plain inline function here would give it a
  // fresh reference every time MapWindow re-renders (up to 5Hz from
  // useThrottledSnapshot alone), defeating the memo before it even runs.
  const onMapClick = useCallback((latlng) => {
    const preset = TARGET_IMPORTANCE_LEVELS[0];
    const id = drawingStore.add("target", latlng, {
      name: "", color: preset.color, importance: preset.id, altitude: 0,
      altitudeDatum: HEIGHT_DATUM.EGM96_MSL,
    });
    setInteractionMode("NORMAL");
    setEditingId(id);
  }, [drawingStore, setInteractionMode]);

  const onCancel = useCallback(() => setInteractionMode("NORMAL"), [setInteractionMode]);
  const toggleDraw = useCallback(() => toggle("DRAW_TARGET"), [toggle]);
  const closeEditing = useCallback(() => setEditingId(null), []);
  const save = useCallback((id, patch) => drawingStore.update(id, patch), [drawingStore]);

  return {
    items,
    active: interactionMode === "DRAW_TARGET",
    toggleDraw,
    onMapClick,
    onCancel,
    editing: editingId ? items.find(d => d.id === editingId) ?? null : null,
    edit: setEditingId,
    save,
    remove: drawingStore.remove,
    closeEditing,
  };
}
