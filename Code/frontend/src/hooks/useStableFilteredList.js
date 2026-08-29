// hooks/useStableFilteredList.js
// `drawingStore.drawings` is ONE shared array covering every drawing type —
// add/update/remove on the store always reassigns that top-level array, so
// `drawings.filter(d => d.type === "route")` produces a brand-new array
// reference on EVERY store mutation, even one to an unrelated zone or
// measurement. Each tool hook (useZoneTool/useRouteTool/useTargetTool/
// useMeasureTool) memoized that filter against `drawingStore.drawings`
// itself, which only guards against the array being untouched — not against
// a same-type-irrelevant change. The result: dragging a single zone vertex
// calls drawingStore.update() up to ~30x/sec, and every one of those commits
// gave RouteDrawLayer/MeasureLayer/TargetLayer a "new" `routes`/`measurements`/
// `targets` array, retriggering their full tear-down-and-rebuild Cesium
// entity effects for EVERY drawing of that type, EVERY tick, regardless of
// which drawing (or type) actually changed — the real source of the reported
// "editing feels unstable/janky" complaints, not the drag mechanics itself.
//
// Fix: keep filtering on every render (cheap), but only hand out a NEW array
// reference when the filtered CONTENTS actually differ — same length, same
// elements in the same order. Individual drawing objects keep their own
// identity across unrelated store updates (drawingStore.update only replaces
// the one record being patched), so this correctly returns the previous,
// still-valid reference for every type that wasn't touched by this commit.
import { useRef } from "react";

export function useStableFilteredList(list, predicate) {
  const ref = useRef([]);
  const next = list.filter(predicate);
  const prev = ref.current;
  const same = prev.length === next.length && prev.every((item, i) => item === next[i]);
  if (!same) ref.current = next;
  return ref.current;
}
