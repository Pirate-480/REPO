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

const classifyEntityId = vi.fn(() => null);
vi.mock("../engine/cesiumInteraction.js", () => ({
  pickGroundLatLng: vi.fn(() => [39, 35]),
  classifyEntityId: (...args) => classifyEntityId(...args),
  pixelDistance: vi.fn(() => Infinity),
}));

import * as Cesium from "cesium";
import { usePointerActions } from "./usePointerActions.js";
import { INTERACTION_CONFIG } from "../config/index.js";

function makeViewer() {
  return {
    scene: {
      canvas: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
      drillPick: vi.fn(() => []),
      pick: vi.fn(() => null),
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
    onShapeHoverRef: { current: vi.fn() },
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
  classifyEntityId.mockReset().mockReturnValue(null);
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

describe("usePointerActions shape hover (GoToPointButton discoverability without selection)", () => {
  // The hook's own hoverPickThrottleMs would otherwise collapse two hover
  // picks issued close together in real time (every act() call in this
  // synchronous test body happens within microseconds of the last) — and
  // vitest's default fake timers freeze performance.now() at a fixed value
  // rather than advancing it, so even a SINGLE call would be misread as
  // "just ran" and throttled away. A monotonically-increasing spy sidesteps
  // both problems without depending on real wall-clock gaps.
  let now;
  beforeEach(() => {
    now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += INTERACTION_CONFIG.hoverPickThrottleMs + 1));
  });

  it("reports hover over a zone/route/measurement entity resolved via classifyEntityId", () => {
    const viewer = makeViewer();
    const entity = Object.assign(new Cesium.Entity(), { id: "zone-abc#border" });
    viewer.scene.drillPick.mockReturnValue([{ id: entity }]);
    classifyEntityId.mockReturnValue({ kind: "zone", rawId: "abc" });
    const { handler, onShapeHoverRef } = mount(viewer);

    act(() => {
      handler.actions.get("MOUSE_MOVE")({ endPosition: { x: 50, y: 50 } });
    });

    expect(onShapeHoverRef.current).toHaveBeenCalledWith({ kind: "zone", rawId: "abc" });
  });

  // Regression: MissionRouteLayer's live mission-route line (a real
  // pickable entity classifyEntityId doesn't recognize) can sit on top of a
  // route's own hit-line while its aircraft is actively flying it — drillPick
  // must look PAST that unclassified entity to the classifiable one
  // underneath instead of stopping at whatever is topmost.
  it("looks past an unclassified decorative entity (e.g. a live mission route line) to the classifiable one underneath", () => {
    const viewer = makeViewer();
    const decorative = Object.assign(new Cesium.Entity(), { id: "missionroute-42-planned" });
    const routeEntity = Object.assign(new Cesium.Entity(), { id: "route-1#hit" });
    viewer.scene.drillPick.mockReturnValue([{ id: decorative }, { id: routeEntity }]);
    classifyEntityId.mockImplementation((id) => (id === "route-1#hit" ? { kind: "route", rawId: "1" } : null));
    const { handler, onShapeHoverRef } = mount(viewer);

    act(() => {
      handler.actions.get("MOUSE_MOVE")({ endPosition: { x: 50, y: 50 } });
    });

    expect(onShapeHoverRef.current).toHaveBeenCalledWith({ kind: "route", rawId: "1" });
  });

  it("clears shape hover when the cursor moves off any recognized entity", () => {
    const viewer = makeViewer();
    const entity = Object.assign(new Cesium.Entity(), { id: "route-1" });
    viewer.scene.drillPick.mockReturnValueOnce([{ id: entity }]);
    classifyEntityId.mockReturnValueOnce({ kind: "route", rawId: "1" });
    const { handler, onShapeHoverRef } = mount(viewer);

    act(() => {
      handler.actions.get("MOUSE_MOVE")({ endPosition: { x: 50, y: 50 } });
    });
    expect(onShapeHoverRef.current).toHaveBeenLastCalledWith({ kind: "route", rawId: "1" });

    viewer.scene.drillPick.mockReturnValue([]);
    act(() => {
      handler.actions.get("MOUSE_MOVE")({ endPosition: { x: 400, y: 400 } });
    });
    expect(onShapeHoverRef.current).toHaveBeenLastCalledWith(null);
  });

  // Zones popup "lock down" toggle (properties.locked) — a locked zone isn't
  // click-selectable right now (see useLeftClickTool.js's isZoneLocked
  // guards), so hover-highlighting it / offering its GoTo button would be
  // misleading. Must still fall through to a classifiable entity underneath.
  it("skips hover for a LOCKED zone, but still finds a route underneath it", () => {
    const viewer = makeViewer();
    const zoneEntity = Object.assign(new Cesium.Entity(), { id: "zone-9#hit" });
    const routeEntity = Object.assign(new Cesium.Entity(), { id: "route-1#hit" });
    viewer.scene.drillPick.mockReturnValue([{ id: zoneEntity }, { id: routeEntity }]);
    classifyEntityId.mockImplementation((id) => {
      if (id === "zone-9#hit") return { kind: "zone", rawId: "9" };
      if (id === "route-1#hit") return { kind: "route", rawId: "1" };
      return null;
    });
    const lockedZone = { id: "9", properties: { locked: true } };
    const { handler, onShapeHoverRef } = mount(viewer, { zones: [lockedZone] });

    act(() => {
      handler.actions.get("MOUSE_MOVE")({ endPosition: { x: 50, y: 50 } });
    });

    expect(onShapeHoverRef.current).toHaveBeenCalledWith({ kind: "route", rawId: "1" });
  });

  it("still hovers an UNLOCKED zone (regression)", () => {
    const viewer = makeViewer();
    const zoneEntity = Object.assign(new Cesium.Entity(), { id: "zone-9#hit" });
    viewer.scene.drillPick.mockReturnValue([{ id: zoneEntity }]);
    classifyEntityId.mockReturnValue({ kind: "zone", rawId: "9" });
    const unlockedZone = { id: "9", properties: {} };
    const { handler, onShapeHoverRef } = mount(viewer, { zones: [unlockedZone] });

    act(() => {
      handler.actions.get("MOUSE_MOVE")({ endPosition: { x: 50, y: 50 } });
    });

    expect(onShapeHoverRef.current).toHaveBeenCalledWith({ kind: "zone", rawId: "9" });
  });

  it("ignores aircraft/GCS entity kinds classifyEntityId resolves but shape hover doesn't handle", () => {
    const viewer = makeViewer();
    const entity = Object.assign(new Cesium.Entity(), { id: "gcs-1" });
    viewer.scene.pick.mockReturnValue({ id: entity });
    classifyEntityId.mockReturnValue({ kind: "gcs", rawId: "1" });
    const { handler, onShapeHoverRef } = mount(viewer);

    act(() => {
      handler.actions.get("MOUSE_MOVE")({ endPosition: { x: 50, y: 50 } });
    });

    // "gcs" isn't a shape kind this hover pass handles, so the resolved
    // hoveredShape stays null — same as the un-hovered starting state, so
    // the callback (only fired on a CHANGE) is never even invoked.
    expect(onShapeHoverRef.current).not.toHaveBeenCalled();
  });
});
