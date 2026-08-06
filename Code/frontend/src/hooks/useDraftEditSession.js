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
//
// Everything below is backed by REFS (historyRef/indexRef), not useState
// values closed over per-render, and every derived value (current,
// original, hasChanges, canUndo, canRedo) is exposed as a GETTER rather
// than a plain property. This is not a style choice — it fixes a real,
// confirmed-in-production bug: a details panel's "Save" button calls
// onSave(...) [= applyPatch] then onClose() SYNCHRONOUSLY, back-to-back in
// the SAME click handler (see MapWindow.jsx's closeReviewedEditor, and
// ZoneDetailsPanel.jsx/RouteDetailsPanel.jsx's handleSave). onClose's own
// closure — `onClose={() => closeReviewedEditor(kind, session, ...)}` —
// captures `session` (this hook's returned object) from the render BEFORE
// that click, i.e. BEFORE onSave's applyPatch call. If `current`/
// `hasChanges`/`applyAndCommit` were plain values/closures baked into that
// object at render time (the original implementation), every one of them
// would still reflect the PRE-edit state when read/called moments later in
// the same handler — not just `hasChanges` silently skipping the review
// modal for the first edit in a session, but even worse: if the modal DID
// happen to appear (e.g. a later edit in the same session) and the operator
// clicked "Apply", `pendingReview.session.applyAndCommit()` was ALSO a
// stale closure that committed the STALE pre-edit `current` — the operator
// changed a color/pattern, saw the review modal, hit Apply, and the change
// still silently never persisted. A plain ref write (unlike setState) is
// visible immediately, synchronously, in the SAME tick, and a getter
// re-evaluates on every access — so even a `session` object captured from
// an old render reads these fresh off the SAME persistent
// historyRef/indexRef, regardless of which render produced that particular
// object reference.
import { useEffect, useReducer, useRef } from "react";

function mergeDrawing(base, patch) {
  return {
    ...base,
    ...patch,
    properties: patch.properties ? { ...base.properties, ...patch.properties } : base.properties,
  };
}

export function useDraftEditSession(liveDrawing, enabled, onCommit) {
  const historyRef = useRef(liveDrawing ? [liveDrawing] : []);
  const indexRef = useRef(0);
  const openIdRef = useRef(liveDrawing?.id ?? null);
  // Purely to make React re-render so UI consumers (Undo/Redo buttons, the
  // map's live-draft preview swap) reflect a ref mutation — the refs
  // themselves are already synchronously accurate the instant they're
  // written, independent of whether/when this fires.
  const [, forceRender] = useReducer(x => x + 1, 0);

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
      historyRef.current = [liveDrawing];
      indexRef.current = 0;
      forceRender();
    } else if (!liveDrawing) {
      // Editing closed (panel closed, Apply/Discard resolved) — without
      // clearing history too, `current` below keeps resolving to the last
      // history entry forever (openIdRef alone doesn't gate it), so the
      // draft drawing keeps rendering — and DrawingEditHandlesLayer keeps
      // showing its now-orphaned drag handles on the map — even after the
      // editor panel is gone and possibly after the drawing itself is deleted.
      openIdRef.current = null;
      historyRef.current = [];
      indexRef.current = 0;
      forceRender();
    }
  }, [liveDrawing]);

  const getOriginal = () => historyRef.current[0] ?? liveDrawing;
  const getCurrent = () => (enabled ? (historyRef.current[indexRef.current] ?? liveDrawing) : liveDrawing);

  const applyPatch = (id, patch, options = {}) => {
    const historyMode = options.historyMode ?? "append";
    if (!enabled) {
      onCommit(id, patch);
      return;
    }
    const h = historyRef.current;
    const index = indexRef.current;
    if (historyMode === "rollback") {
      historyRef.current = h.length > 1 ? h.slice(0, -1) : h;
      indexRef.current = Math.max(0, index - 1);
      forceRender();
      return;
    }
    const base = historyMode === "replace" ? (h[h.length - 1] ?? liveDrawing) : (h[index] ?? liveDrawing);
    const next = mergeDrawing(base, patch);
    if (historyMode === "replace" && h.length > 1) {
      historyRef.current = [...h.slice(0, -1), next];
    } else {
      historyRef.current = [...h.slice(0, index + 1), next];
      if (historyMode === "append") indexRef.current = index + 1;
    }
    forceRender();
  };

  const undo = () => {
    indexRef.current = Math.max(0, indexRef.current - 1);
    forceRender();
  };
  const redo = () => {
    indexRef.current = Math.min(historyRef.current.length - 1, indexRef.current + 1);
    forceRender();
  };

  // Discards the whole draft (store was never touched, so this is a no-op on
  // real state — just resets the in-memory history back to the original).
  const discard = () => {
    const original = getOriginal();
    historyRef.current = original ? [original] : [];
    indexRef.current = 0;
    forceRender();
  };

  // Applies the CURRENT draft position to the real store in one commit, then
  // resets the session as if editing had just started from that new state.
  const applyAndCommit = () => {
    const current = getCurrent();
    if (!current) return;
    onCommit(current.id, current);
    historyRef.current = [current];
    indexRef.current = 0;
    forceRender();
  };

  return {
    get current() { return getCurrent(); },
    get original() { return getOriginal(); },
    applyPatch, undo, redo,
    get canUndo() { return enabled && indexRef.current > 0; },
    get canRedo() { return enabled && indexRef.current < historyRef.current.length - 1; },
    get hasChanges() { return enabled && indexRef.current > 0; },
    discard, applyAndCommit,
  };
}
