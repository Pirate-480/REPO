// Gesture-classifier regression coverage for the Columbus transition: this
// hook no longer moves the camera itself (Cesium's native
// screenSpaceCameraController.translateEventTypes = MIDDLE_DRAG does that —
// see engine/cesiumViewerOptions.js), it only classifies middle-button
// gestures on the same raw events. These tests exercise that classifier in
// isolation (a completed drag must suppress click dispatch; a plain click
// must still resolve to single vs. double click) without touching real
// camera state.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cesium", () => {
  class Entity {}
  class ScreenSpaceEventHandler {
    constructor(canvas) {
      this.canvas = canvas;
      this.actions = new Map();
      ScreenSpaceEventHandler.instances.push(this);
    }
    setInputAction(fn, type) { this.actions.set(type, fn); }
    removeInputAction(type) { this.actions.delete(type); }
    destroy() {}
  }
  ScreenSpaceEventHandler.instances = [];
  return {
    Entity,
    ScreenSpaceEventHandler,
    ScreenSpaceEventType: {
      RIGHT_CLICK: "RIGHT_CLICK",
      MIDDLE_DOWN: "MIDDLE_DOWN",
      MOUSE_MOVE: "MOUSE_MOVE",
      MIDDLE_UP: "MIDDLE_UP",
    },
  };
});

vi.mock("../engine/cesiumInteraction.js", () => ({
  pickGroundLatLng: vi.fn(() => [39, 35]),
  classifyEntityId: vi.fn(() => null),
  pixelDistance: vi.fn(() => Infinity),
}));

import * as Cesium from "cesium";
import { usePointerActions } from "./usePointerActions.js";

function makeViewer() {
  return {
    scene: {
      canvas: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
      drillPick: vi.fn(() => []),
    },
  };
}

function mount(viewer, overrides = {}) {
  const refs = {
    onTargetRef: { current: vi.fn() },
    onSelectTargetRef: { current: vi.fn() },
    onMeasurementContextRef: { current: vi.fn() },
    onCancelToolRef: { current: vi.fn() },
    onOpenContextMenuRef: { current: vi.fn() },
    onTargetHoverRef: { current: vi.fn() },
    onMarkerHoverRef: { current: vi.fn() },
  };
  const setGcsClass = vi.fn();
  const { unmount } = renderHook(() => usePointerActions({
    viewer, ...refs, setGcsClass, ...overrides,
  }));
  const handler = Cesium.ScreenSpaceEventHandler.instances.at(-1);
  return { handler, setGcsClass, unmount, ...refs };
}

const DOUBLE_CLICK_MS = 350;

beforeEach(() => {
  Cesium.ScreenSpaceEventHandler.instances.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("usePointerActions middle-button gesture classifier", () => {
  it("classifies a completed drag and never dispatches a target click", () => {
    const viewer = makeViewer();
    const { handler, setGcsClass, onTargetRef } = mount(viewer);

    act(() => {
      handler.actions.get("MIDDLE_DOWN")({ position: { x: 100, y: 100 } });
      handler.actions.get("MOUSE_MOVE")({ endPosition: { x: 100, y: 100 } }); // under threshold
      handler.actions.get("MOUSE_MOVE")({ endPosition: { x: 120, y: 100 } }); // crosses drag threshold
      handler.actions.get("MIDDLE_UP")({ position: { x: 120, y: 100 } });
      vi.advanceTimersByTime(DOUBLE_CLICK_MS + 10);
    });

    expect(setGcsClass).toHaveBeenCalledWith("pan-active");
    expect(setGcsClass).toHaveBeenLastCalledWith(""); // reset on MIDDLE_UP
    expect(onTargetRef.current).not.toHaveBeenCalled();
  });

  it("resolves an undragged middle click to a single target click after the double-click window", () => {
    const viewer = makeViewer();
    const { handler, onTargetRef, onOpenContextMenuRef } = mount(viewer);

    act(() => {
      handler.actions.get("MIDDLE_DOWN")({ position: { x: 200, y: 200 } });
      handler.actions.get("MIDDLE_UP")({ position: { x: 200, y: 200 } });
      vi.advanceTimersByTime(DOUBLE_CLICK_MS + 10);
    });

    expect(onTargetRef.current).toHaveBeenCalledWith([39, 35]);
    expect(onOpenContextMenuRef.current).not.toHaveBeenCalled();
  });

  it("resolves two quick undragged clicks at the same spot to a double click, not two singles", () => {
    const viewer = makeViewer();
    const { handler, onTargetRef, onOpenContextMenuRef } = mount(viewer);

    act(() => {
      handler.actions.get("MIDDLE_DOWN")({ position: { x: 200, y: 200 } });
      handler.actions.get("MIDDLE_UP")({ position: { x: 200, y: 200 } });
      vi.advanceTimersByTime(100); // well under the double-click window
      handler.actions.get("MIDDLE_DOWN")({ position: { x: 202, y: 201 } });
      handler.actions.get("MIDDLE_UP")({ position: { x: 202, y: 201 } });
      vi.advanceTimersByTime(DOUBLE_CLICK_MS + 10);
    });

    expect(onOpenContextMenuRef.current).toHaveBeenCalledWith({ x: 202, y: 201 }, [39, 35]);
    expect(onTargetRef.current).not.toHaveBeenCalled();
  });
});
