// hooks/useDrawingStore.js
// store/drawingStore.js'i React'a bağlayan ince kanca — bkz. o dosyanın
// başlık yorumu. Sadece MapWindow/araç hook'larının fiilen çağırdığı yüzeyi
// dışa verir (add/update/remove/toJSON/loadJSON) — store'un tam API'si
// (clear/getByType dahil) doğrudan store/drawingStore.js'in kendi testlerinde
// zaten kapsanıyor.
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
    toJSON: store.toJSON,
    loadJSON: store.loadJSON,
  }), [drawings, store]);
}
