// hooks/useDrawingStore.js
// store/drawingStore.js'i React'a bağlayan ince kanca. İş mantığı (id üretimi,
// JSON serileştirme) saf store'da yaşar; bu kanca sadece iki okuma yüzeyi sunar:
//   - drawings    → React state, panel/liste render'ı için (değişiklikte re-render)
//   - drawingsRef → senkron ref, motor/geometri hesapları için (her tick okunabilir)

import { useEffect, useMemo, useRef, useState } from "react";
import { createDrawingStore } from "../store/drawingStore.js";

export function useDrawingStore(initial) {
  const storeRef = useRef(null);
  if (!storeRef.current) storeRef.current = createDrawingStore(initial);
  const store = storeRef.current;

  const drawingsRef = useRef(store.getAll());
  const [drawings, setDrawings] = useState(store.getAll());

  useEffect(() => {
    return store.subscribe((next) => {
      drawingsRef.current = next;
      setDrawings(next);
    });
  }, [store]);

  return useMemo(() => ({
    drawings,
    drawingsRef,
    add: store.add,
    update: store.update,
    remove: store.remove,
    clear: store.clear,
    getByType: store.getByType,
    toJSON: store.toJSON,
    loadJSON: store.loadJSON,
  }), [drawings, store]);
}
