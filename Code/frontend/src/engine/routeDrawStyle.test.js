import { describe, expect, it, vi } from "vitest";

vi.mock("cesium", () => ({
  Color: { fromCssColorString: (css) => ({ css }) },
}));

const { colorForRoute, labelForRoute, COMMAND_TYPE_STYLE, ROUTE_COLOR } = await import("./routeDrawStyle.js");

describe("routeDrawStyle commandType color/label resolution", () => {
  it("resolves each command type to its own distinct color and label", () => {
    for (const commandType of ["TAXI", "TAKEOFF", "CLIMB", "LANDING"]) {
      const route = { properties: { commandType } };
      expect(colorForRoute(route)).toBe(COMMAND_TYPE_STYLE[commandType].color);
      expect(labelForRoute(route)).toBe(COMMAND_TYPE_STYLE[commandType].label);
    }
  });

  it("falls back to the plain Route color/label when commandType is absent or unrecognized", () => {
    expect(labelForRoute({ properties: {} })).toBe("ROUTE");
    expect(labelForRoute({ properties: { commandType: "NOT_A_REAL_TYPE" } })).toBe("ROUTE");
    expect(labelForRoute(undefined)).toBe("ROUTE");
    expect(colorForRoute({ properties: {} })).toBe(ROUTE_COLOR);
    expect(colorForRoute(undefined)).toBe(ROUTE_COLOR);
  });

  it("every command-type color is distinct from every other and from the default", () => {
    const colors = [
      ROUTE_COLOR,
      COMMAND_TYPE_STYLE.TAXI.color,
      COMMAND_TYPE_STYLE.TAKEOFF.color,
      COMMAND_TYPE_STYLE.CLIMB.color,
      COMMAND_TYPE_STYLE.LANDING.color,
    ];
    expect(new Set(colors).size).toBe(colors.length);
  });
});
