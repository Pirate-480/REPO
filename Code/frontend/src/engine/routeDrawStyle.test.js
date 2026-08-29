import { describe, expect, it, vi } from "vitest";

vi.mock("cesium", () => ({
  Color: { fromCssColorString: (css) => ({ css }) },
}));

const { colorForRoute, labelForRoute, commandTypeStyleFor, routeColorFor } = await import("./routeDrawStyle.js");

describe("routeDrawStyle commandType color/label resolution", () => {
  it("resolves each command type to its own distinct color and label", () => {
    const style = commandTypeStyleFor("muted");
    for (const commandType of ["TAXI", "TAKEOFF", "CLIMB", "LANDING"]) {
      const route = { properties: { commandType } };
      expect(colorForRoute(route, "muted")).toBe(style[commandType].color);
      expect(labelForRoute(route, "muted")).toBe(style[commandType].label);
    }
  });

  it("falls back to the plain Route color/label when commandType is absent or unrecognized", () => {
    expect(labelForRoute({ properties: {} }, "muted")).toBe("ROUTE");
    expect(labelForRoute({ properties: { commandType: "NOT_A_REAL_TYPE" } }, "muted")).toBe("ROUTE");
    expect(labelForRoute(undefined, "muted")).toBe("ROUTE");
    expect(colorForRoute({ properties: {} }, "muted")).toBe(routeColorFor("muted"));
    expect(colorForRoute(undefined, "muted")).toBe(routeColorFor("muted"));
  });

  it("every command-type color is distinct from every other and from the default", () => {
    const style = commandTypeStyleFor("muted");
    const colors = [
      routeColorFor("muted"),
      style.TAXI.color,
      style.TAKEOFF.color,
      style.CLIMB.color,
      style.LANDING.color,
    ];
    expect(new Set(colors).size).toBe(colors.length);
  });

  it("resolves consistently per palette and returns stable (cached) references for the same palette id", () => {
    const styleA = commandTypeStyleFor("classic");
    const styleB = commandTypeStyleFor("classic");
    expect(styleA).toBe(styleB);
    expect(routeColorFor("classic")).toBe(routeColorFor("classic"));
  });

  it("different palettes resolve to different colors for the same command type", () => {
    const muted = commandTypeStyleFor("muted");
    const classic = commandTypeStyleFor("classic");
    expect(muted.TAXI.color).not.toEqual(classic.TAXI.color);
  });

  it("an unrecognized palette id falls back to muted instead of throwing", () => {
    expect(commandTypeStyleFor("not-a-real-palette")).toEqual(commandTypeStyleFor("muted"));
    expect(routeColorFor(undefined)).toEqual(routeColorFor("muted"));
  });
});
