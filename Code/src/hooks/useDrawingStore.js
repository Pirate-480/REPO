import { useEffect, useState } from "react";
import { drawingStore } from "../store/drawingStore.js";

// Bridges the framework-agnostic drawingStore into React state for panels
// that need to re-render on changes (SidePanel-equivalent lists, etc).
export function useDrawingStore() {
  const [drawings, setDrawings] = useState(() => drawingStore.getAll());

  useEffect(() => drawingStore.subscribe(setDrawings), []);

  return { drawings, store: drawingStore };
}
