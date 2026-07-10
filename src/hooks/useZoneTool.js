// hooks/useZoneTool.js
// Yasak bölge çizim aracı: DRAW_ZONE modunun aç/kapa'sı, çizim bitince/iptal
// olunca drawingStore'a kaydetme, ve panelden düzenlenen bölgenin (editingId)
// kendi state'i. drawingStore'daki "zone" tipi kayıtların TEK sahibi bu hook.

import { useMemo, useState } from "react";

export function useZoneTool({ drawingStore, interactionMode, toggle, setInteractionMode }) {
  const [editingId, setEditingId] = useState(null);

  // .filter() always returns a new array reference — memoized against the
  // (otherwise stable) drawings array so ZoneDrawLayer's effect doesn't see
  // a "changed" items list, and re-create every zone entity, on every ~200ms
  // telemetry tick (bkz. useThrottledSnapshot) even when nothing was drawn.
  // That was the map's visible zone/route flicker.
  const items = useMemo(
    () => drawingStore.drawings.filter(d => d.type === "zone"),
    [drawingStore.drawings],
  );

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
