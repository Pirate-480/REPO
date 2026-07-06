// hooks/useZoneTool.js
// Yasak bölge çizim aracı: DRAW_ZONE modunun aç/kapa'sı, çizim bitince/iptal
// olunca drawingStore'a kaydetme, ve panelden düzenlenen bölgenin (editingId)
// kendi state'i. drawingStore'daki "zone" tipi kayıtların TEK sahibi bu hook.

import { useState } from "react";

export function useZoneTool({ drawingStore, interactionMode, toggle, setInteractionMode }) {
  const [editingId, setEditingId] = useState(null);

  const items = drawingStore.drawings.filter(d => d.type === "zone");

  const onFinish = (points) => {
    if (points && points.length >= 3) {
      drawingStore.add("zone", points, { color: "#ff3b55", name: "", icon: "🚫", hatch: false });
    }
    setInteractionMode("NORMAL");
  };

  return {
    items,
    active: interactionMode === "DRAW_ZONE",
    toggleDraw: () => toggle("DRAW_ZONE"),
    onFinish,
    onCancel: () => setInteractionMode("NORMAL"),
    editing: editingId ? items.find(d => d.id === editingId) ?? null : null,
    edit: setEditingId,
    save: (id, patch) => drawingStore.update(id, patch),
    remove: drawingStore.remove,
    closeEditing: () => setEditingId(null),
  };
}
