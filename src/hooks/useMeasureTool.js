// hooks/useMeasureTool.js
// Cetvel (ölçüm) aracı: LINEAR/AREA/CIRCLE alt-modları arasında geçiş, DRAW_MEASURE
// modunun aç/kapa'sı ve tamamlanan ölçümün drawingStore'a kaydı. Diğer araçlardan
// farklı olarak toggle iki boyutlu (mod + alt-mod), bu yüzden generic `toggle`
// yerine kendi mantığını taşır.

export function useMeasureTool({ drawingStore, interactionMode, measureMode, setMeasureMode, setInteractionMode }) {
  const items = drawingStore.drawings.filter(d => d.type === "measurement");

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
  };
}
