import { describe, expect, it } from "vitest";
import { createDrawingStore } from "./drawingStore.js";
import { createFleetStore } from "./fleetStore.js";

describe("authoritative store projection", () => {
  it("replaces fleet and drawings without creating local audit events or echo metadata", () => {
    const fleetStore = createFleetStore([]);
    const drawingStore = createDrawingStore();
    const sources = [];
    fleetStore.subscribe((_, metadata) => sources.push(metadata.source));
    drawingStore.subscribe((_, metadata) => sources.push(metadata.source));

    fleetStore.replaceFromAuthority({
      version: 3,
      entities: [{
        id: "aircraft-9",
        type: "aircraft",
        position: [41, 29],
        properties: { systemId: 9 },
      }],
      history: [],
      safetyRules: {},
    });
    drawingStore.replaceFromAuthority([
      { id: "target-7", type: "target", coordinates: [41, 29], properties: {} },
    ]);

    expect(fleetStore.getById("aircraft-9").properties.systemId).toBe(9);
    expect(drawingStore.getByType("target")).toHaveLength(1);
    expect(fleetStore.getHistory()).toEqual([]);
    expect(drawingStore.getHistory()).toEqual([]);
    expect(sources).toEqual(["authority", "authority"]);
  });
});
