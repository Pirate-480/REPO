// hooks/useFleetStore.js
// React binding for store/fleetStore.js — same shape as hooks/useDrawingStore.js.
import { useEffect, useMemo, useRef, useState } from "react";
import { createFleetStore } from "../store/fleetStore.js";

export function useFleetStore() {
  const storeRef = useRef(null);
  if (!storeRef.current) storeRef.current = createFleetStore();
  const store = storeRef.current;

  const entitiesRef = useRef(store.getAll());
  const [entities, setEntities] = useState(store.getAll());

  useEffect(() => {
    return store.subscribe((next) => {
      entitiesRef.current = next;
      setEntities(next);
    });
  }, [store]);

  return useMemo(() => ({
    entities,
    entitiesRef,
    add: store.add,
    update: store.update,
    remove: store.remove,
    getById: store.getById,
    getByType: store.getByType,
    toJSON: store.toJSON,
    loadJSON: store.loadJSON,
  }), [entities, store]);
}
