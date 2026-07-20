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
