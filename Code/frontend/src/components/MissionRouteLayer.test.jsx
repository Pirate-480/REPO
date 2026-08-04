import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cesium", () => {
  const color = { withAlpha: () => color };
  return {
    Cartesian2: class Cartesian2 {
      constructor(x, y) {
        this.x = x;
        this.y = y;
      }
    },
    Color: {
      WHITE: color,
      fromCssColorString: () => color,
    },
    PolylineDashMaterialProperty: class PolylineDashMaterialProperty {
      constructor(options) {
        this.options = options;
      }
    },
  };
});

vi.mock("../engine/cesiumInteraction.js", () => ({
  latLngToCartesian: point => point,
  removeCesiumEntities: (viewer, entities) => {
    for (const entity of entities) viewer.entities.remove(entity);
  },
}));

import MissionRouteLayer from "./MissionRouteLayer.jsx";

afterEach(cleanup);

describe("MissionRouteLayer synchronized route projection", () => {
  it("renders shared routes, refreshes a same-length update, and removes cleared routes", () => {
    const entities = {
      add: vi.fn(specification => ({ specification })),
      remove: vi.fn(),
    };
    const viewer = { entities };
    const engine = {
      missionRoutesRef: { current: [] },
      subscribe: vi.fn(() => () => {}),
    };
    const sharedRoute = {
      key: "shared-mission",
      routeSignature: "31:first",
      waypoints: [[40, 29, 100], [41, 30, 110]],
    };

    const rendered = render(
      <MissionRouteLayer viewer={viewer} engine={engine} synchronizedRoutes={[sharedRoute]} />,
    );

    expect(entities.add).toHaveBeenCalledTimes(1);
    expect(entities.add.mock.calls[0][0].id).toBe("missionroute-shared-mission-planned");

    rendered.rerender(
      <MissionRouteLayer
        viewer={viewer}
        engine={engine}
        synchronizedRoutes={[{
          ...sharedRoute,
          routeSignature: "31:updated",
          waypoints: [[40, 29, 100], [42, 31, 120]],
        }]}
      />,
    );

    expect(entities.remove).toHaveBeenCalledTimes(1);
    expect(entities.add).toHaveBeenCalledTimes(2);
    expect(entities.add.mock.calls[1][0].polyline.positions.at(-1)).toEqual([42, 31, 120]);

    rendered.rerender(
      <MissionRouteLayer viewer={viewer} engine={engine} synchronizedRoutes={[]} />,
    );

    expect(entities.remove).toHaveBeenCalledTimes(2);
  });

  it("merges this client's own engine routes with synchronized routes, own entries winning on key collision", () => {
    const entities = { add: vi.fn(specification => ({ specification })), remove: vi.fn() };
    const viewer = { entities };
    const engine = {
      missionRoutesRef: {
        current: [{
          key: "own-mission",
          // A non-collinear bend at the middle point so simplifyRoute's
          // perpendicular-distance filter keeps all three points — a
          // straight-line run would collapse to just the two endpoints.
          waypoints: [[40, 29, 100], [41, 32, 100], [42, 31, 100]],
        }],
      },
      subscribe: vi.fn(() => () => {}),
    };
    const synchronizedRoutes = [
      { key: "own-mission", waypoints: [[0, 0, 0], [1, 1, 0]] }, // should be ignored — own engine route wins
      { key: "other-operator-mission", waypoints: [[50, 10, 200], [51, 11, 200]] },
    ];

    render(<MissionRouteLayer viewer={viewer} engine={engine} synchronizedRoutes={synchronizedRoutes} />);

    expect(entities.add).toHaveBeenCalledTimes(2);
    const ownCall = entities.add.mock.calls.find(call => call[0].id === "missionroute-own-mission-planned");
    const otherCall = entities.add.mock.calls.find(call => call[0].id === "missionroute-other-operator-mission-planned");
    expect(ownCall[0].polyline.positions).toEqual([[40, 29, 100], [41, 32, 100], [42, 31, 100]]);
    expect(otherCall).toBeTruthy();
  });

  it("disables depth testing for ground-hugging (Taxi/Takeoff) routes but not flight routes", () => {
    const entities = { add: vi.fn(specification => ({ specification })), remove: vi.fn() };
    const viewer = { entities };
    const engine = { missionRoutesRef: { current: [] }, subscribe: vi.fn(() => () => {}) };
    const routes = [
      { key: "taxi-mission", commandType: "TAXI", waypoints: [[40, 29, 100], [41, 30, 100]] },
      { key: "flight-mission", commandType: "GOTO_POINT", waypoints: [[40, 29, 300], [41, 30, 300]] },
    ];

    render(<MissionRouteLayer viewer={viewer} engine={engine} synchronizedRoutes={routes} />);

    const taxiCall = entities.add.mock.calls.find(call => call[0].id === "missionroute-taxi-mission-planned");
    const flightCall = entities.add.mock.calls.find(call => call[0].id === "missionroute-flight-mission-planned");
    expect(taxiCall[0].polyline.disableDepthTestDistance).toBe(Number.POSITIVE_INFINITY);
    expect(flightCall[0].polyline.disableDepthTestDistance).toBeUndefined();
  });
});
