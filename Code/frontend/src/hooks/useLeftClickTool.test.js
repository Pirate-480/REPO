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
      // parentElement — SELECT-mode box-select drag renders a plain DOM
      // rubber-band div into it (updateBoxEl/ensureBoxEl); the click-only
      // tests above never drag, but the box-select tests below do.
      canvas: { addEventListener: vi.fn(), removeEventListener: vi.fn(), parentElement: { appendChild: vi.fn() } },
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

  // A taxiing/parked/just-landed aircraft sits ON or right next to its own
  // route for most of the route's length, so a click aimed at the route
  // very often lands on the aircraft's billboard first. The aircraft is a
  // raw Cesium.BillboardCollection pick (AircraftLayer.jsx) — never a
  // Cesium.Entity — so it must not short-circuit pickInteractiveEntity the
  // way it used to ("clicking a route does nothing once an aircraft has
  // been sent to fly it, even after deselecting the aircraft — the
  // billboard is still physically there regardless of selection state").
  it("looks past an aircraft billboard sitting on/near its own route to open the route underneath", () => {
    const viewer = makeViewer();
    const routeEntity = Object.assign(new Cesium.Entity(), { id: "route-1#hit" });
    viewer.scene.drillPick.mockReturnValue([{ id: 42 }, { id: routeEntity }]);
    classifyEntityId.mockImplementation((id) => (id === "route-1#hit" ? { kind: "route", rawId: "1" } : null));
    const { handler, onSelectRouteRef, onAircraftClickRef } = mount(viewer);

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 10, y: 10 } });
      handler.actions.get("LEFT_UP")({ position: { x: 10, y: 10 } });
    });

    expect(onSelectRouteRef.current).toHaveBeenCalledWith("1");
    expect(onAircraftClickRef.current).not.toHaveBeenCalled();
  });

  // Real swarms in this app run 50+ aircraft; sending a whole selected swarm
  // to a taxi/route mission lands them tightly clustered, often at/near the
  // exact same pixel as the route itself. drillPick used to be capped at 8 —
  // once that many stacked aircraft billboards were drilled through, a route
  // sitting under the 9th+ one was never reached, so this kept reproducing
  // ("still hitting the same annoying error… when there's a plane in hand")
  // even after the single/couple-billboard case was fixed above.
  it("looks past MANY stacked aircraft billboards (a whole selected swarm) to find the route underneath", () => {
    const viewer = makeViewer();
    const routeEntity = Object.assign(new Cesium.Entity(), { id: "route-1#hit" });
    const swarmBillboards = Array.from({ length: 50 }, (_, i) => ({ id: i }));
    viewer.scene.drillPick.mockReturnValue([...swarmBillboards, { id: routeEntity }]);
    classifyEntityId.mockImplementation((id) => (id === "route-1#hit" ? { kind: "route", rawId: "1" } : null));
    const { handler, onSelectRouteRef, onAircraftClickRef } = mount(viewer);

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 10, y: 10 } });
      handler.actions.get("LEFT_UP")({ position: { x: 10, y: 10 } });
    });

    expect(onSelectRouteRef.current).toHaveBeenCalledWith("1");
    expect(onAircraftClickRef.current).not.toHaveBeenCalled();
    // No depth limit passed to drillPick — this is the actual fix; without
    // it Cesium's own default (unlimited) wouldn't be exercised by this test.
    expect(viewer.scene.drillPick).toHaveBeenCalledWith({ x: 10, y: 10 });
  });

  it("still selects the aircraft (SELECT mode) when nothing classifiable sits underneath its billboard", () => {
    const viewer = makeViewer();
    viewer.scene.drillPick.mockReturnValue([{ id: 42 }]);
    const { handler, onAircraftClickRef } = mount(viewer, { mode: "SELECT" });

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 10, y: 10 } });
      handler.actions.get("LEFT_UP")({ position: { x: 10, y: 10 } });
    });

    expect(onAircraftClickRef.current).toHaveBeenCalledWith(42, false);
  });

  // Zones popup "lock down" toggle (properties.locked) — a locked zone must
  // not open its own popup via a stray click either, same as box-select
  // below. Clicking through it should still resolve to whatever's actually
  // underneath (or nothing).
  it("looks past a LOCKED zone entity to open the route underneath it", () => {
    const viewer = makeViewer();
    const zoneEntity = Object.assign(new Cesium.Entity(), { id: "zone-9#hit" });
    const routeEntity = Object.assign(new Cesium.Entity(), { id: "route-1#hit" });
    viewer.scene.drillPick.mockReturnValue([{ id: zoneEntity }, { id: routeEntity }]);
    classifyEntityId.mockImplementation((id) => {
      if (id === "zone-9#hit") return { kind: "zone", rawId: "9" };
      if (id === "route-1#hit") return { kind: "route", rawId: "1" };
      return null;
    });
    const lockedZone = { id: "9", coordinates: [[1, 2]], properties: { locked: true } };
    const { handler, onSelectRouteRef, onSelectZoneRef } = mount(viewer, { zones: [lockedZone] });

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 10, y: 10 } });
      handler.actions.get("LEFT_UP")({ position: { x: 10, y: 10 } });
    });

    expect(onSelectRouteRef.current).toHaveBeenCalledWith("1");
    expect(onSelectZoneRef.current).not.toHaveBeenCalled();
  });

  it("still opens an UNLOCKED zone on click (regression)", () => {
    const viewer = makeViewer();
    const zoneEntity = Object.assign(new Cesium.Entity(), { id: "zone-9#hit" });
    viewer.scene.drillPick.mockReturnValue([{ id: zoneEntity }]);
    classifyEntityId.mockImplementation((id) => (id === "zone-9#hit" ? { kind: "zone", rawId: "9" } : null));
    const unlockedZone = { id: "9", coordinates: [[1, 2]], properties: {} };
    const { handler, onSelectZoneRef } = mount(viewer, { zones: [unlockedZone] });

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 10, y: 10 } });
      handler.actions.get("LEFT_UP")({ position: { x: 10, y: 10 } });
    });

    expect(onSelectZoneRef.current).toHaveBeenCalledWith("9");
  });

  // Same "lock down" mechanism, GCS stations (GcsLayer.jsx renders them as
  // real Cesium.Entity ids "gcs-<id>", same as zones/routes — see
  // isHitLocked's "gcs" branch).
  it("looks past a LOCKED gcs station entity to open the route underneath it", () => {
    const viewer = makeViewer();
    const gcsEntity = Object.assign(new Cesium.Entity(), { id: "gcs-5#hit" });
    const routeEntity = Object.assign(new Cesium.Entity(), { id: "route-1#hit" });
    viewer.scene.drillPick.mockReturnValue([{ id: gcsEntity }, { id: routeEntity }]);
    classifyEntityId.mockImplementation((id) => {
      if (id === "gcs-5#hit") return { kind: "gcs", rawId: "5" };
      if (id === "route-1#hit") return { kind: "route", rawId: "1" };
      return null;
    });
    const lockedGcs = { id: "5", properties: { locked: true } };
    const { handler, onSelectRouteRef, onSelectGcsRef } = mount(viewer, { gcs: [lockedGcs] });

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 10, y: 10 } });
      handler.actions.get("LEFT_UP")({ position: { x: 10, y: 10 } });
    });

    expect(onSelectRouteRef.current).toHaveBeenCalledWith("1");
    expect(onSelectGcsRef.current).not.toHaveBeenCalled();
  });

  it("still opens an UNLOCKED gcs station on click (regression)", () => {
    const viewer = makeViewer();
    const gcsEntity = Object.assign(new Cesium.Entity(), { id: "gcs-5#hit" });
    viewer.scene.drillPick.mockReturnValue([{ id: gcsEntity }]);
    classifyEntityId.mockImplementation((id) => (id === "gcs-5#hit" ? { kind: "gcs", rawId: "5" } : null));
    const unlockedGcs = { id: "5", properties: {} };
    const { handler, onSelectGcsRef } = mount(viewer, { gcs: [unlockedGcs] });

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 10, y: 10 } });
      handler.actions.get("LEFT_UP")({ position: { x: 10, y: 10 } });
    });

    expect(onSelectGcsRef.current).toHaveBeenCalledWith("5");
  });
});

describe("useLeftClickTool box-select (SELECT mode) — locked zones", () => {
  it("skips a locked zone's id when box-selecting aircraft parked inside/near it", () => {
    const viewer = makeViewer();
    const lockedZone = { id: "z1", coordinates: [[1, 2]], properties: { locked: true } };
    const acRef = { current: [{ id: "ac1", currentCoords: [10, 20, 30] }] };
    const { handler, onBoxSelectRef } = mount(viewer, { mode: "SELECT", zones: [lockedZone], acRef });

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 0, y: 0 } });
      handler.actions.get("MOUSE_MOVE")({ endPosition: { x: 50, y: 50 } });
      handler.actions.get("LEFT_UP")({ position: { x: 50, y: 50 } });
    });

    expect(onBoxSelectRef.current).toHaveBeenCalledWith(
      expect.objectContaining({ aircraftIds: ["ac1"], zoneId: null }),
    );
  });

  it("still includes an UNLOCKED zone's id when box-selecting over it (regression)", () => {
    const viewer = makeViewer();
    const zone = { id: "z1", coordinates: [[1, 2]], properties: {} };
    const { handler, onBoxSelectRef } = mount(viewer, { mode: "SELECT", zones: [zone] });

    act(() => {
      handler.actions.get("LEFT_DOWN")({ position: { x: 0, y: 0 } });
      handler.actions.get("MOUSE_MOVE")({ endPosition: { x: 50, y: 50 } });
      handler.actions.get("LEFT_UP")({ position: { x: 50, y: 50 } });
    });

    expect(onBoxSelectRef.current).toHaveBeenCalledWith(
      expect.objectContaining({ zoneId: "z1" }),
    );
  });
});
