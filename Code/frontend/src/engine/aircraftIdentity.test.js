import { describe, expect, it } from "vitest";
import { canonicalizeAircraftSelection } from "./aircraftIdentity.js";

describe("canonicalizeAircraftSelection", () => {
  it("collapses Fleet-id and MAVLink-id aliases for the same aircraft", () => {
    const configuredAircraft = [
      { id: "aircraft-1", properties: { systemId: 1 } },
      { id: "aircraft-2", properties: { systemId: 2 } },
    ];

    expect(canonicalizeAircraftSelection(
      new Set(["aircraft-1", 1, "1", 2]),
      configuredAircraft,
    )).toEqual(["aircraft-1", "aircraft-2"]);
  });
});
