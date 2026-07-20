// hooks/useInteractionMode.js
// Haritanın sol-tık davranışını belirleyen tek, karşılıklı-dışlayıcı mod:
// NORMAL | SELECT | DRAW_ZONE | DRAW_ROUTE | DRAW_TARGET | DRAW_MEASURE.
// Her çizim aracı hook'u (useZoneTool, useRouteTool, ...) kendi modunu aç/kapa
// yapmak için `toggle(mode)`'u kullanır — "aynı moddaysa NORMAL'e dön, değilse
// bu moda geç" deseni beş araçta da birebir aynıydı, burada tek yerde yaşar.

import { useState } from "react";

export function useInteractionMode() {
  const [interactionMode, setInteractionMode] = useState("NORMAL");
  const [measureMode, setMeasureMode] = useState("LINEAR"); // LINEAR | AREA | CIRCLE

  const toggle = (mode) => setInteractionMode(m => m === mode ? "NORMAL" : mode);

  return { interactionMode, setInteractionMode, measureMode, setMeasureMode, toggle };
}
