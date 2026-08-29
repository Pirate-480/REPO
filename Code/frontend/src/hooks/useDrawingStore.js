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
  if (!storeRef.current) storeRef.current = createDrawingStore(initial, { persist: true });
  const store = storeRef.current;

  const drawingsRef = useRef(store.getAll());
  const [drawings, setDrawings] = useState(store.getAll());
  // Every mutation that changes `drawings` has already pushed to the store's
  // in-memory audit log by the time notify() fires, so re-reading it here in
  // the same subscription callback keeps history in lockstep with drawings
  // without a second listener.
  const [history, setHistory] = useState(store.getHistory());

  useEffect(() => {
    return store.subscribe((next) => {
      drawingsRef.current = next;
      setDrawings(next);
      setHistory(store.getHistory());
    });
  }, [store]);

  return useMemo(() => ({
    drawings,
    drawingsRef,
    history,
    add: store.add,
    update: store.update,
    updateMany: store.updateMany,
    remove: store.remove,
    removeMany: store.removeMany,
    clear: store.clear,
    toJSON: store.toJSON,
    validateJSON: store.validateJSON,
    loadJSON: store.loadJSON,
    replaceFromAuthority: store.replaceFromAuthority,
    subscribe: store.subscribe,
  }), [drawings, history, store]);
}
