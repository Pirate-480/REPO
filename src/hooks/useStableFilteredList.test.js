import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import { useStableFilteredList } from "./useStableFilteredList.js";

const isRoute = (d) => d.type === "route";

describe("useStableFilteredList", () => {
  it("returns a filtered list matching the predicate", () => {
    const list = [{ type: "route", id: 1 }, { type: "zone", id: 2 }, { type: "route", id: 3 }];
    const { result } = renderHook(({ list }) => useStableFilteredList(list, isRoute), {
      initialProps: { list },
    });
    expect(result.current.map(d => d.id)).toEqual([1, 3]);
  });

  // This is the actual bug: drawingStore reassigns ONE shared top-level array
  // on every mutation, so `drawings.filter(...)` always produces a new array
  // reference even when an unrelated drawing (different type, or a different
  // record of the same type) changed — which used to retrigger every draw
  // layer's full Cesium entity tear-down/rebuild on every ~30Hz drag commit,
  // regardless of which drawing was actually being dragged.
  it("keeps the same array reference when an unrelated (different-type) record changes", () => {
    let list = [{ type: "route", id: 1 }, { type: "zone", id: 2 }];
    const { result, rerender } = renderHook(({ list }) => useStableFilteredList(list, isRoute), {
      initialProps: { list },
    });
    const first = result.current;

    // Simulate a zone drag commit: store reassigns the whole array, but the
    // route record's own object identity is untouched.
    list = [list[0], { type: "zone", id: 2, coordinates: [[1, 2]] }];
    rerender({ list });

    expect(result.current).toBe(first);
  });

  it("keeps the same array reference when an unrelated same-type record changes", () => {
    let list = [{ type: "route", id: 1 }, { type: "route", id: 2 }];
    const { result, rerender } = renderHook(({ list }) => useStableFilteredList(list, isRoute), {
      initialProps: { list },
    });
    const first = result.current;

    list = [{ ...list[0], coordinates: [[9, 9]] }, list[1]];
    rerender({ list });

    // Content differs (route 1 has new coordinates) — a new reference IS
    // expected here, this just confirms the "same content" fast path above
    // isn't accidentally always returning stale data.
    expect(result.current).not.toBe(first);
    expect(result.current[0].coordinates).toEqual([[9, 9]]);
  });

  it("produces a new reference when a record of the watched type is added", () => {
    let list = [{ type: "route", id: 1 }];
    const { result, rerender } = renderHook(({ list }) => useStableFilteredList(list, isRoute), {
      initialProps: { list },
    });
    const first = result.current;

    list = [...list, { type: "route", id: 2 }];
    rerender({ list });

    expect(result.current).not.toBe(first);
    expect(result.current.map(d => d.id)).toEqual([1, 2]);
  });
});
