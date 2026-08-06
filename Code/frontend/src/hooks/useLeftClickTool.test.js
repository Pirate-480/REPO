// Regression coverage for pickInteractiveEntity: a mission's own live route
// line (MissionRouteLayer, disableDepthTestDistance set) is a real pickable
// Cesium entity whose id ("missionroute-...") classifyEntityId doesn't
// recognize. Before this fix, a plain scene.pick() could resolve to that
// decorative line instead of the route underneath, silently swallowing a
// click meant to open the route's details panel — "clicking a route
// directly on the map no longer works once its aircraft is actively flying
// it." drillPick must look past any such unclassified entity to the first
// one underneath that resolves to something real.
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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
      LEFT_DOWN: "LEFT_DOWN", MOUSE_MOVE: "MOUSE_MOVE", LEFT_UP: "LEFT_UP",
    },
  };
});

const classifyEntityId = vi.fn(() => null);
vi.mock("../engine/cesiumInteraction.js", () => ({
  worldToWindowPx: vi.fn(() => ({ x: 0, y: 0 })),
  aircraftDisplayHeight: vi.fn(() => 0),
  classifyEntityId: (...args) => classifyEntityId(...args),
}));

import * as Cesium from "cesium";
import { useLeftClickTool } from "./useLeftClickTool.js";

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
    onBoxSelectRef: { current: vi.fn() },
    onAircraftClickRef: { current: vi.fn() },
    onAirportClickRef: { current: vi.fn() },
    onSelectTargetRef: { current: vi.fn() },
    onSelectZoneRef: { current: vi.fn() },
    onSelectRouteRef: { current: vi.fn() },
    onSelectMeasurementRef: { current: vi.fn() },
    onSelectGcsRef: { current: vi.fn() },
  };
  const acRef = { current: [] };
  const { unmount } = renderHook(() => useLeftClickTool({
    viewer, mode: "NORMAL", acRef, targets: [], zones: [], routes: [],
    setGcsClass: vi.fn(), pinpointActiveRef: { current: false },
    ...refs, ...overrides,
  }));
  const handler = Cesium.ScreenSpaceEventHandler.instances.at(-1);
  return { handler, unmount, ...refs };
}

afterEach(() => {
  Cesium.ScreenSpaceEventHandler.instances.length = 0;
  classifyEntityId.mockReset().mockReturnValue(null);
});

describe("useLeftClickTool click routing (NORMAL mode)", () => {
  it("looks past an unclassified decorative entity (e.g. a live mission route line) to open the route underneath", () => {
    const viewer = makeViewer();
    const decorative = Object.assign(new Cesium.Entity(), { id: "missionroute-42-planned" });
    const routeEntity = Object.assign(new Cesium.Entity(), { id: "route-1#hit" });
    viewer.scene.drillPick.mockReturnValue([{ id: decorative }, { id: routeEntity }]);
    classifyEntityId.mockImplementation((id) => (id === "route-1#hit" ? { kind: "route", rawId: "1" } : null));
    const { handler, onSelectRouteRef } = mount(viewer);

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 10, y: 10 } });
      handler.actions.get("LEFT_UP")({ position: { x: 10, y: 10 } });
    });

    expect(onSelectRouteRef.current).toHaveBeenCalledWith("1");
  });

  it("does nothing when every picked entity is unclassified (no route/zone/etc. underneath)", () => {
    const viewer = makeViewer();
    const decorative = Object.assign(new Cesium.Entity(), { id: "missionroute-42-planned" });
    viewer.scene.drillPick.mockReturnValue([{ id: decorative }]);
    const { handler, onSelectRouteRef, onAircraftClickRef } = mount(viewer);

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 10, y: 10 } });
      handler.actions.get("LEFT_UP")({ position: { x: 10, y: 10 } });
    });

    expect(onSelectRouteRef.current).not.toHaveBeenCalled();
    expect(onAircraftClickRef.current).not.toHaveBeenCalled();
  });

  it("still opens a route when it is the ONLY (topmost) entity picked", () => {
    const viewer = makeViewer();
    const routeEntity = Object.assign(new Cesium.Entity(), { id: "route-1#hit" });
    viewer.scene.drillPick.mockReturnValue([{ id: routeEntity }]);
    classifyEntityId.mockReturnValue({ kind: "route", rawId: "1" });
    const { handler, onSelectRouteRef } = mount(viewer);

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 10, y: 10 } });
      handler.actions.get("LEFT_UP")({ position: { x: 10, y: 10 } });
    });

    expect(onSelectRouteRef.current).toHaveBeenCalledWith("1");
  });
});
