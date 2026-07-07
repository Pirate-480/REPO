import { useCallback, useMemo, useRef, useState } from "react";

// Selection state for UAVs (PRD SEL-001-007). Set-based, with a ref kept in
// sync so the 30fps render loop can read current selection without
// depending on React state (avoiding a re-render on every animation frame).
// The returned object is memoized so components that take the whole object
// as an effect dependency (MapLasso) don't tear down and rebuild their
// Cesium event handlers on every unrelated App re-render.
export function useSelection() {
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const selectedRef = useRef(selectedIds);
  selectedRef.current = selectedIds;

  const select = useCallback((id) => {
    const next = new Set([id]);
    selectedRef.current = next;
    setSelectedIds(next);
  }, []);

  const toggle = useCallback((id) => {
    const next = new Set(selectedRef.current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selectedRef.current = next;
    setSelectedIds(next);
  }, []);

  const addMany = useCallback((ids) => {
    const next = new Set(selectedRef.current);
    ids.forEach((id) => next.add(id));
    selectedRef.current = next;
    setSelectedIds(next);
  }, []);

  const clear = useCallback(() => {
    const next = new Set();
    selectedRef.current = next;
    setSelectedIds(next);
  }, []);

  return useMemo(
    () => ({ selectedIds, selectedRef, select, toggle, addMany, clear }),
    [selectedIds, selectedRef, select, toggle, addMany, clear]
  );
}
