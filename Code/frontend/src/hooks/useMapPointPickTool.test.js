import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useMapPointPickTool } from "./useMapPointPickTool.js";

function fakePinpoint() {
  let active = false;
  let callback = null;
  return {
    get active() { return active; },
    request: vi.fn((cb) => { callback = cb; active = true; }),
    resolve: (latlng) => { const cb = callback; callback = null; active = false; cb?.(latlng); },
    cancel: () => { callback = null; active = false; },
  };
}

describe("useMapPointPickTool", () => {
  it("start() arms the shared pinpoint capture with the given label", () => {
    const pinpoint = fakePinpoint();
    const { result } = renderHook(() => useMapPointPickTool(pinpoint, "the target"));
    act(() => { result.current.start(); });
    expect(pinpoint.request).toHaveBeenCalledTimes(1);
    expect(pinpoint.request.mock.calls[0][1]).toBe("the target");
    expect(result.current.active).toBe(true);
  });

  it("resolving the pinpoint publishes the picked point as result and clears active", () => {
    const pinpoint = fakePinpoint();
    const { result, rerender } = renderHook(() => useMapPointPickTool(pinpoint, "the target"));
    act(() => { result.current.start(); });
    act(() => { pinpoint.resolve({ lat: 41.1, lon: 29.2 }); });
    rerender();
    expect(result.current.result).toEqual({ lat: 41.1, lon: 29.2 });
    expect(result.current.active).toBe(false);
  });

  it("consumeResult clears a published result", () => {
    const pinpoint = fakePinpoint();
    const { result } = renderHook(() => useMapPointPickTool(pinpoint, "the target"));
    act(() => { result.current.start(); });
    act(() => { pinpoint.resolve({ lat: 41.1, lon: 29.2 }); });
    act(() => { result.current.consumeResult(); });
    expect(result.current.result).toBeNull();
  });

  it("a cancel elsewhere (Esc, or another panel taking over the shared pinpoint) clears this tool's active without a result", () => {
    const pinpoint = fakePinpoint();
    const { result, rerender } = renderHook(() => useMapPointPickTool(pinpoint, "the target"));
    act(() => { result.current.start(); });
    expect(result.current.active).toBe(true);
    act(() => { pinpoint.cancel(); });
    rerender();
    expect(result.current.active).toBe(false);
    expect(result.current.result).toBeNull();
  });
});
