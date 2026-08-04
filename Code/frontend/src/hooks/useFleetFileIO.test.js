import { describe, expect, it } from "vitest";
import { describeFleetImport } from "./useFleetFileIO.js";

describe("describeFleetImport", () => {
  it("reports aircraft separately from other workspace records", () => {
    const fleetEntities = [
      ...Array.from({ length: 500 }, (_, index) => ({ id: `aircraft-${index + 1}`, type: "aircraft" })),
      ...Array.from({ length: 10 }, (_, index) => ({ id: `swarm-${index + 1}`, type: "swarm" })),
      ...Array.from({ length: 10 }, (_, index) => ({ id: `gcs-${index + 1}`, type: "gcs" })),
    ];

    expect(describeFleetImport({
      fileName: "fleet-500-uav-10-airports.json",
      fleetEntities,
      drawingCount: 10,
    })).toBe(
      "Imported 500 aircraft, 10 swarms, 10 GCS stations, and 10 map drawings from fleet-500-uav-10-airports.json",
    );
  });
});
