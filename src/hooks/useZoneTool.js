// hooks/useZoneTool.js
// Yasak bölge çizim aracı: DRAW_ZONE modunun aç/kapa'sı, çizim bitince/iptal
// olunca drawingStore'a kaydetme, ve panelden düzenlenen bölgenin (editingId)
// kendi state'i. drawingStore'daki "zone" tipi kayıtların TEK sahibi bu hook.

import { useState } from "react";
import { isFillableBoundary } from "../engine/geometry.js";
import { useStableFilteredList } from "./useStableFilteredList.js";

const isZone = (d) => d.type === "zone";

export function useZoneTool({ drawingStore, interactionMode, toggle, setInteractionMode, notify = () => {} }) {
  const [editingId, setEditingId] = useState(null);

  // Stable across unrelated store mutations (a different zone/route/target/
  // measurement being added, edited or dragged) — only produces a new array
  // reference when a "zone" record was actually added/changed/removed. See
  // useStableFilteredList.js's header for why a plain useMemo on the whole
  // store array wasn't enough (that only fixed the telemetry-tick flicker,
  // not same-session cross-type drag edits).
  const items = useStableFilteredList(drawingStore.drawings, isZone);

  const onFinish = (points) => {
    if (isFillableBoundary(points)) {
      drawingStore.add("zone", points, { color: "#ff3b55", name: "", icon: "🚫", hatch: false });
    } else {
      notify("Zone not saved: the boundary does not enclose an area yet.");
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
