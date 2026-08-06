import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDraftEditSession } from "./useDraftEditSession.js";

const DRAWING = {
  id: "zone-1",
  type: "zone",
  coordinates: [[0, 0], [0, 1], [1, 0]],
  properties: {},
};

describe("useDraftEditSession drag history", () => {
  it("coalesces one drag into one undo step", () => {
    const { result } = renderHook(() => useDraftEditSession(DRAWING, true, () => {}));

    act(() => result.current.applyPatch(DRAWING.id, { coordinates: [[0, 0], [0, 2], [1, 0]] }));
    act(() => result.current.applyPatch(
      DRAWING.id,
      { coordinates: [[0, 0], [0, 3], [1, 0]] },
      { historyMode: "replace" },
    ));

    expect(result.current.current.coordinates[1]).toEqual([0, 3]);
    act(() => result.current.undo());
    expect(result.current.current.coordinates).toEqual(DRAWING.coordinates);
  });

  it("removes a cancelled drag from review history", () => {
    const { result } = renderHook(() => useDraftEditSession(DRAWING, true, () => {}));

    act(() => result.current.applyPatch(DRAWING.id, { coordinates: [[0, 0], [0, 2], [1, 0]] }));
    act(() => result.current.applyPatch(DRAWING.id, {}, { historyMode: "rollback" }));

    expect(result.current.current.coordinates).toEqual(DRAWING.coordinates);
    expect(result.current.hasChanges).toBe(false);
  });
});

// Regression coverage for a real, confirmed-in-production bug: a details
// panel's "Save" button calls onSave(...) [= applyPatch] then onClose()
// SYNCHRONOUSLY, back-to-back in the SAME click handler (see
// ZoneDetailsPanel.jsx/RouteDetailsPanel.jsx's handleSave, and
// MapWindow.jsx's closeReviewedEditor, which reads `session.hasChanges`
// to decide whether to show the review-comparison modal or just close).
// `act()` in every test above flushes React's state updates before the
// NEXT statement runs, which is exactly what real usage does NOT do —
// `onClose()` runs synchronously, in the same tick as `onSave()`, before
// React has re-rendered. These tests deliberately do NOT wrap each call in
// its own separate `act()` the way the tests above do, to faithfully
// reproduce that same-tick ordering.
describe("useDraftEditSession — same-tick save-then-close (no interleaved render)", () => {
  it("hasChanges is true immediately after the FIRST applyPatch in a session, read in the same synchronous call as a real onSave-then-onClose handler would", () => {
    const { result } = renderHook(() => useDraftEditSession(DRAWING, true, () => {}));

    // Capture `session` once, exactly like MapWindow.jsx's
    // `onClose={() => closeReviewedEditor(kind, session, ...)}` closure
    // captures it from render — then call applyPatch and read
    // session.hasChanges from THAT SAME captured reference, with no
    // intervening act()/render, mirroring one synchronous click handler.
    const session = result.current;
    act(() => {
      session.applyPatch(DRAWING.id, { properties: { color: "#ff00ff" } });
      // This is the part that used to fail: reading .hasChanges off the
      // SAME `session` object, in the SAME synchronous block, immediately
      // after applyPatch — before this act() has flushed a re-render.
      expect(session.hasChanges).toBe(true);
    });
  });

  it("a captured pre-click session reference still reports hasChanges via the live ref, not a value frozen when it was returned", () => {
    const { result } = renderHook(() => useDraftEditSession(DRAWING, true, () => {}));
    const staleSessionFromBeforeAnyEdits = result.current;
    expect(staleSessionFromBeforeAnyEdits.hasChanges).toBe(false);

    act(() => {
      staleSessionFromBeforeAnyEdits.applyPatch(DRAWING.id, { properties: { color: "#ff00ff" } });
      expect(staleSessionFromBeforeAnyEdits.hasChanges).toBe(true);
    });
  });

  // The DEEPER half of this bug: it wasn't just hasChanges. MapWindow.jsx's
  // EditComparisonModal calls `pendingReview.session.applyAndCommit()` on
  // "Apply Changes" — `pendingReview.session` is the SAME stale-captured
  // object from closeReviewedEditor. If `current`/`applyAndCommit` were
  // plain per-render values/closures (the original implementation), Apply
  // would commit the STALE pre-edit drawing — the operator would see the
  // review modal (once hasChanges was fixed), click Apply, and the edit
  // would STILL silently vanish. current/original/applyAndCommit must all
  // resolve the LATEST staged draft even when invoked via an old reference.
  it("applyAndCommit (called via a stale pre-edit session reference) commits the LATEST staged patch, not the pre-edit drawing", () => {
    const committed = [];
    const { result } = renderHook(() => useDraftEditSession(DRAWING, true, (id, patch) => committed.push({ id, patch })));
    const staleSessionFromBeforeAnyEdits = result.current;

    act(() => {
      staleSessionFromBeforeAnyEdits.applyPatch(DRAWING.id, { properties: { color: "#123456" } });
      // Same object reference as before the edit — this is exactly
      // `pendingReview.session` in the real app.
      staleSessionFromBeforeAnyEdits.applyAndCommit();
    });

    expect(committed).toHaveLength(1);
    expect(committed[0].patch.properties.color).toBe("#123456");
  });

  it("current (read off a stale pre-edit session reference) reflects the latest staged draft, not a value frozen at that render", () => {
    const { result } = renderHook(() => useDraftEditSession(DRAWING, true, () => {}));
    const staleSessionFromBeforeAnyEdits = result.current;

    act(() => {
      staleSessionFromBeforeAnyEdits.applyPatch(DRAWING.id, { properties: { color: "#123456" } });
      expect(staleSessionFromBeforeAnyEdits.current.properties.color).toBe("#123456");
    });
  });
});
