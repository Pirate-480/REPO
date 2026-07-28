import { describe, expect, it } from "vitest";
import { aircraftAddArgsFromImportRecord, parseAircraftImportPayload } from "./aircraftImport.js";

describe("aircraft-only import", () => {
  it("does not restore legacy swarmId values from an aircraft file", () => {
    const [record] = parseAircraftImportPayload(JSON.stringify([{
      name: "Imported UAV", position: [39.9, 32.8], swarmId: 2,
    }]));
    expect(aircraftAddArgsFromImportRecord(record).properties.swarmId).toBeNull();
  });
});
