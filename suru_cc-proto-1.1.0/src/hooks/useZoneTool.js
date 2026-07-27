// hooks/useZoneTool.js
// Yasak bölge çizim aracı: DRAW_ZONE modunun aç/kapa'sı, çizim bitince/iptal
// olunca drawingStore'a kaydetme, ve panelden düzenlenen bölgenin (editingId)
// kendi state'i. drawingStore'daki "zone" tipi kayıtların TEK sahibi bu hook.

import { useMemo, useState } from "react";

export function useZoneTool({ drawingStore, interactionMode, toggle, setInteractionMode }) {
  const [editingId, setEditingId] = useState(null);

  // useMemo ŞART: filter() her çağrıda yeni bir dizi referansı üretir —
  // memoize edilmezse ZoneDrawLayer'ın entity-rebuild efekti (routes/zones
  // referansına bağlı) MapWindow'un her throttled re-render'ında (bkz.
  // useThrottledSnapshot, ~5Hz) yeniden tetiklenir ve TÜM köşe noktaları
  // silinip yeniden kurulur — ekranda "yanıp sönme/büyüyüp küçülme" olarak
  // görünen gereksiz flicker'ın kök nedeni buydu.
  const items = useMemo(
    () => drawingStore.drawings.filter(d => d.type === "zone"),
    [drawingStore.drawings]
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
