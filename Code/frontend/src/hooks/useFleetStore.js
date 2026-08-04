// hooks/useFleetStore.js
// React binding for store/fleetStore.js — same shape as hooks/useDrawingStore.js.
import { useEffect, useMemo, useRef, useState } from "react";
import { createFleetStore } from "../store/fleetStore.js";

export function useFleetStore() {
  const storeRef = useRef(null);
  if (!storeRef.current) {
    storeRef.current = createFleetStore();
    // Digital-twin authority is backend-only: discard any browser-persisted fleet.
    storeRef.current.clear();
  }
  const store = storeRef.current;

  const entitiesRef = useRef(store.getAll());
  const [entities, setEntities] = useState(store.getAll());
  const [history, setHistory] = useState(store.getHistory());
  const [safetyRules, setSafetyRules] = useState(store.getSafetyRules());

  useEffect(() => {
    return store.subscribe((next) => {
      entitiesRef.current = next;
      setEntities(next);
      setHistory([...store.getHistory()]);
      setSafetyRules({ ...store.getSafetyRules() });
    });
  }, [store]);

  return useMemo(() => ({
    entities,
    history,
    safetyRules,
    entitiesRef,
    add: store.add,
    addMany: store.addMany,
    update: store.update,
    updateMany: store.updateMany,
    remove: store.remove,
    removeMany: store.removeMany,
    clear: store.clear,
    getById: store.getById,
    getByType: store.getByType,
    getHistory: store.getHistory,
    getSafetyRules: store.getSafetyRules,
    updateSafetyRules: store.updateSafetyRules,
    recordEvent: store.recordEvent,
    toJSON: store.toJSON,
    validateJSON: store.validateJSON,
    loadJSON: store.loadJSON,
    replaceFromAuthority: store.replaceFromAuthority,
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
  }), [entities, history, safetyRules, store]);
}
