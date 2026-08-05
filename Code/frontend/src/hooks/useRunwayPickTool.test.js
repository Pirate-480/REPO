import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useRunwayPickTool } from "./useRunwayPickTool.js";

function renderRunwayPickTool() {
  let interactionMode = "NORMAL";
  const setInteractionMode = vi.fn(mode => { interactionMode = mode; });
  const view = renderHook(() => useRunwayPickTool({ interactionMode, setInteractionMode }));
  return { view, setInteractionMode, sync: () => view.rerender() };
}

describe("useRunwayPickTool", () => {
  it("start() activates picking and seeds context", () => {
    const { view, sync } = renderRunwayPickTool();
    act(() => { view.result.current.start({ selectableRunwayIds: new Set(["RWY-09-27"]) }); });
    sync();
    expect(view.result.current.active).toBe(true);
    expect(view.result.current.context).toEqual({ selectableRunwayIds: new Set(["RWY-09-27"]) });
  });

  it("onRunwayClick stages a pending selection immediately and exits the mode", () => {
    const { view, sync, setInteractionMode } = renderRunwayPickTool();
    act(() => { view.result.current.start({}); });
    act(() => { view.result.current.onRunwayClick("RWY-09-27"); });
    sync();
    expect(view.result.current.pendingSelection).toEqual({ runway_id: "RWY-09-27" });
    expect(view.result.current.active).toBe(false);
    expect(setInteractionMode).toHaveBeenLastCalledWith("NORMAL");
  });

  it("confirmPendingSelection publishes result and clears pending state", () => {
    const { view } = renderRunwayPickTool();
    act(() => { view.result.current.start({}); });
    act(() => { view.result.current.onRunwayClick("RWY-09-27"); });
    act(() => { view.result.current.confirmPendingSelection(); });
    expect(view.result.current.result).toEqual({ runway_id: "RWY-09-27" });
    expect(view.result.current.pendingSelection).toBeNull();
  });

  it("consumeResult clears a published result", () => {
    const { view } = renderRunwayPickTool();
    act(() => { view.result.current.start({}); });
    act(() => { view.result.current.onRunwayClick("RWY-09-27"); });
    act(() => { view.result.current.confirmPendingSelection(); });
    act(() => { view.result.current.consumeResult(); });
    expect(view.result.current.result).toBeNull();
  });

  it("continueEditingPendingSelection clears the pending pick and re-enters picking mode", () => {
    const { view, sync } = renderRunwayPickTool();
    act(() => { view.result.current.start({}); });
    act(() => { view.result.current.onRunwayClick("RWY-09-27"); });
    act(() => { view.result.current.continueEditingPendingSelection(); });
    sync();
    expect(view.result.current.pendingSelection).toBeNull();
    expect(view.result.current.active).toBe(true);
  });

  it("cancel clears everything and exits the mode", () => {
    const { view, sync } = renderRunwayPickTool();
    act(() => { view.result.current.start({ selectableRunwayIds: new Set(["RWY-09-27"]) }); });
    act(() => { view.result.current.cancel(); });
    sync();
    expect(view.result.current.active).toBe(false);
    expect(view.result.current.context).toBeNull();
    expect(view.result.current.pendingSelection).toBeNull();
  });
});
