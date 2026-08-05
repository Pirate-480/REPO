import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useTaxiNodePickTool } from "./useTaxiNodePickTool.js";

function renderTaxiPickTool() {
  let interactionMode = "NORMAL";
  const setInteractionMode = vi.fn(mode => { interactionMode = mode; });
  const view = renderHook(() => useTaxiNodePickTool({ interactionMode, setInteractionMode }));
  return { view, setInteractionMode, sync: () => view.rerender() };
}

describe("useTaxiNodePickTool", () => {
  it("start() activates picking and seeds context", () => {
    const { view, sync } = renderTaxiPickTool();
    act(() => { view.result.current.start({ airportId: "TR-MARMARA-01", destinationCandidateIds: new Set(["HOLD-09"]) }); });
    sync();
    expect(view.result.current.active).toBe(true);
    expect(view.result.current.context).toEqual({ airportId: "TR-MARMARA-01", destinationCandidateIds: new Set(["HOLD-09"]) });
    expect(view.result.current.pickedNodeIds).toEqual([]);
  });

  it("onNodeClick appends nodes in click order and ignores repeat clicks on the same node", () => {
    const { view } = renderTaxiPickTool();
    act(() => { view.result.current.start({}); });
    act(() => { view.result.current.onNodeClick("A1"); });
    act(() => { view.result.current.onNodeClick("A2"); });
    act(() => { view.result.current.onNodeClick("A1"); }); // duplicate, no-op
    expect(view.result.current.pickedNodeIds).toEqual(["A1", "A2"]);
  });

  it("undoLast removes only the most recently picked node", () => {
    const { view } = renderTaxiPickTool();
    act(() => { view.result.current.start({}); });
    act(() => { view.result.current.onNodeClick("A1"); });
    act(() => { view.result.current.onNodeClick("A2"); });
    act(() => { view.result.current.undoLast(); });
    expect(view.result.current.pickedNodeIds).toEqual(["A1"]);
  });

  it("finishPicking derives destination_node_id as the last pick and waypoint_node_ids as the rest", () => {
    const { view } = renderTaxiPickTool();
    act(() => { view.result.current.start({}); });
    act(() => { view.result.current.onNodeClick("A1"); });
    act(() => { view.result.current.onNodeClick("A2"); });
    act(() => { view.result.current.onNodeClick("HOLD-09"); });
    act(() => { view.result.current.finishPicking(); });
    expect(view.result.current.pendingSelection).toEqual({ destination_node_id: "HOLD-09", waypoint_node_ids: ["A1", "A2"] });
  });

  it("finishPicking is a no-op with zero picked nodes", () => {
    const { view } = renderTaxiPickTool();
    act(() => { view.result.current.start({}); });
    act(() => { view.result.current.finishPicking(); });
    expect(view.result.current.pendingSelection).toBeNull();
  });

  it("confirmPendingSelection publishes result, clears picking state, and exits the mode", () => {
    const { view, sync, setInteractionMode } = renderTaxiPickTool();
    act(() => { view.result.current.start({}); });
    act(() => { view.result.current.onNodeClick("HOLD-09"); });
    act(() => { view.result.current.finishPicking(); });
    act(() => { view.result.current.confirmPendingSelection(); });
    sync();
    expect(view.result.current.result).toEqual({ destination_node_id: "HOLD-09", waypoint_node_ids: [] });
    expect(view.result.current.pendingSelection).toBeNull();
    expect(view.result.current.pickedNodeIds).toEqual([]);
    expect(view.result.current.active).toBe(false);
    expect(setInteractionMode).toHaveBeenLastCalledWith("NORMAL");
  });

  it("consumeResult clears a published result", () => {
    const { view } = renderTaxiPickTool();
    act(() => { view.result.current.start({}); });
    act(() => { view.result.current.onNodeClick("HOLD-09"); });
    act(() => { view.result.current.finishPicking(); });
    act(() => { view.result.current.confirmPendingSelection(); });
    act(() => { view.result.current.consumeResult(); });
    expect(view.result.current.result).toBeNull();
  });

  it("continueEditingPendingSelection resumes picking without losing prior picks", () => {
    const { view, sync } = renderTaxiPickTool();
    act(() => { view.result.current.start({}); });
    act(() => { view.result.current.onNodeClick("A1"); });
    act(() => { view.result.current.onNodeClick("HOLD-09"); });
    act(() => { view.result.current.finishPicking(); });
    expect(view.result.current.pendingSelection).not.toBeNull();
    act(() => { view.result.current.continueEditingPendingSelection(); });
    sync();
    expect(view.result.current.pendingSelection).toBeNull();
    expect(view.result.current.pickedNodeIds).toEqual(["A1", "HOLD-09"]);
    expect(view.result.current.active).toBe(true);
  });

  it("cancel clears everything and exits the mode", () => {
    const { view, sync } = renderTaxiPickTool();
    act(() => { view.result.current.start({ airportId: "TR-MARMARA-01" }); });
    act(() => { view.result.current.onNodeClick("A1"); });
    act(() => { view.result.current.cancel(); });
    sync();
    expect(view.result.current.active).toBe(false);
    expect(view.result.current.context).toBeNull();
    expect(view.result.current.pickedNodeIds).toEqual([]);
    expect(view.result.current.pendingSelection).toBeNull();
  });
});
