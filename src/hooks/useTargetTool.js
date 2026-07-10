// hooks/useTargetTool.js
// Hedef ekleme aracı: DRAW_TARGET modunun aç/kapa'sı, haritaya tıklanınca yeni
// hedefi drawingStore'a ekleyip düzenleme panelini otomatik açması, ve
// drawingStore'daki "target" tipi kayıtların düzenleme/silme akışı.

import { useMemo, useState } from "react";
import { TARGET_IMPORTANCE_LEVELS } from "../services/TelemetryData.js";

export function useTargetTool({ drawingStore, interactionMode, toggle, setInteractionMode }) {
  const [editingId, setEditingId] = useState(null);

  // Memoized against the stable `drawings` array — see useZoneTool.js's
  // comment on the same pattern (fixes TargetLayer re-creating every target
  // entity on every ~200ms telemetry tick).
  const items = useMemo(
    () => drawingStore.drawings.filter(d => d.type === "target"),
    [drawingStore.drawings],
  );

  const onMapClick = (latlng) => {
    const preset = TARGET_IMPORTANCE_LEVELS[0];
    const id = drawingStore.add("target", latlng, { name: "", color: preset.color, importance: preset.id, altitude: 0 });
    setInteractionMode("NORMAL");
    setEditingId(id);
  };

  return {
    items,
    active: interactionMode === "DRAW_TARGET",
    toggleDraw: () => toggle("DRAW_TARGET"),
    onMapClick,
    onCancel: () => setInteractionMode("NORMAL"),
    editing: editingId ? items.find(d => d.id === editingId) ?? null : null,
    edit: setEditingId,
    save: (id, patch) => drawingStore.update(id, patch),
    remove: drawingStore.remove,
    closeEditing: () => setEditingId(null),
  };
}
