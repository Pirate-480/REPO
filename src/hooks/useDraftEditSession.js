// hooks/useDraftEditSession.js
// Optional staging layer in front of a drawing's normal "every edit commits
// immediately" behavior (see RouteDetailsPanel/ZoneDetailsPanel/
// MeasurementDetailsPanel/DrawingEditHandlesLayer — all of them just call
// drawingStore.update on every point drag/typed-edit/reverse). When
// `enabled` is false this hook is a transparent passthrough: `current` is
// exactly the live drawing, `applyPatch` commits straight through, matching
// the existing behavior byte-for-byte.
//
// When `enabled` is true (HUD CFG → Editing → Edit Review Mode), edits
// accumulate as a linear history of full-snapshot patches instead of
// touching drawingStore — `current` renders the draft at the current
// history position, undo/redo step through it, and nothing reaches the
// store until `applyAndCommit()` is called (normally from the old-vs-new
// comparison popup shown when the editor closes with pending changes).
// `discard()` throws the whole draft away, leaving the store exactly as it
// was before editing started.
import { useEffect, useRef, useState } from "react";

function mergeDrawing(base, patch) {
  return {
    ...base,
    ...patch,
    properties: patch.properties ? { ...base.properties, ...patch.properties } : base.properties,
  };
}

export function useDraftEditSession(liveDrawing, enabled, onCommit) {
  const [history, setHistory] = useState(() => (liveDrawing ? [liveDrawing] : []));
  const [index, setIndex] = useState(0);
  const openIdRef = useRef(liveDrawing?.id ?? null);

  // A different drawing was opened for editing (or editing just started) —
  // reset the draft to that drawing's current live state. Intentionally NOT
  // re-synced on every liveDrawing change while the SAME id stays open: once
  // a draft session has diverged from the store, further live-store changes
  // (there shouldn't be any external ones while it's being edited, but drag
  // commits when `enabled` is false for an unrelated concurrent edit
  // elsewhere are already isolated per-drawing) must never silently clobber it.
  useEffect(() => {
    if (liveDrawing && liveDrawing.id !== openIdRef.current) {
      openIdRef.current = liveDrawing.id;
      setHistory([liveDrawing]);
      setIndex(0);
    } else if (!liveDrawing) {
      // Editing closed (panel closed, Apply/Discard resolved) — without
      // clearing history too, `current` below keeps resolving to the last
      // history entry forever (openIdRef alone doesn't gate it), so the
      // draft drawing keeps rendering — and DrawingEditHandlesLayer keeps
      // showing its now-orphaned drag handles on the map — even after the
      // editor panel is gone and possibly after the drawing itself is deleted.
      openIdRef.current = null;
      setHistory([]);
      setIndex(0);
    }
  }, [liveDrawing]);

  const original = history[0] ?? liveDrawing;
  const current = enabled ? (history[index] ?? liveDrawing) : liveDrawing;

  const applyPatch = (id, patch, options = {}) => {
    const historyMode = options.historyMode ?? "append";
    if (!enabled) {
      onCommit(id, patch);
      return;
    }
    if (historyMode === "rollback") {
      setHistory(entries => entries.length > 1 ? entries.slice(0, -1) : entries);
      setIndex(currentIndex => Math.max(0, currentIndex - 1));
      return;
    }
    setHistory(h => {
      const base = historyMode === "replace" ? (h[h.length - 1] ?? liveDrawing) : (h[index] ?? liveDrawing);
      const next = mergeDrawing(base, patch);
      if (historyMode === "replace" && h.length > 1) return [...h.slice(0, -1), next];
      return [...h.slice(0, index + 1), next];
    });
    if (historyMode === "append") setIndex(i => i + 1);
  };

  const canUndo = enabled && index > 0;
  const canRedo = enabled && index < history.length - 1;
  const hasChanges = enabled && index > 0;

  const undo = () => setIndex(i => Math.max(0, i - 1));
  const redo = () => setIndex(i => Math.min(history.length - 1, i + 1));

  // Discards the whole draft (store was never touched, so this is a no-op on
  // real state — just resets the in-memory history back to the original).
  const discard = () => { setHistory(original ? [original] : []); setIndex(0); };

  // Applies the CURRENT draft position to the real store in one commit, then
  // resets the session as if editing had just started from that new state.
  const applyAndCommit = () => {
    if (!current) return;
    onCommit(current.id, current);
    setHistory([current]);
    setIndex(0);
  };

  return { current, original, applyPatch, undo, redo, canUndo, canRedo, hasChanges, discard, applyAndCommit };
}
