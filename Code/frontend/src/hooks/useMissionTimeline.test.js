import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useMissionTimeline } from "./useMissionTimeline.js";

function makeMission(id) {
  return { id, status: "ACTIVE", target: [0, 0], progress: 0, aircraftIds: [] };
}

describe("useMissionTimeline", () => {
  it("prunes recordsRef by count (MAX_RECORDS = 500), preferring terminal records over still-ACTIVE ones", () => {
    // aircraft #1 starts a long-lived TRIP record BEFORE any of the missions
    // below - a naive oldest-first eviction would drop it first, since it's
    // the earliest-inserted record of the whole test. Numeric id matters:
    // the trip-ownership check parses it back via Number(aircraftId).
    const movingAircraft = [{ id: 1, moving: true, currentCoords: [0, 0], name: "A", targetCoords: [1, 1] }];

    const { result, rerender } = renderHook(
      ({ missions }) => useMissionTimeline({ aircraft: movingAircraft, missions, source: "MAVLINK" }),
      { initialProps: { missions: [] } },
    );
    expect(result.current.records).toHaveLength(1);
    expect(result.current.records[0].recordType).toBe("TRIP");

    // Churn through more than MAX_RECORDS distinct missions - each new one
    // replaces the last in the `missions` prop, so the previous mission's
    // record flips to INTERRUPTED (terminal) on the very next render.
    for (let i = 0; i <= 520; i += 1) {
      rerender({ missions: [makeMission(i)] });
    }

    const records = result.current.records;
    expect(records.length).toBeLessThanOrEqual(500);
    // The still-ACTIVE trip survives eviction...
    expect(records.some(r => r.recordType === "TRIP" && r.status === "ACTIVE")).toBe(true);
    // ...while the earliest terminal MISSION records were evicted instead.
    expect(records.some(r => r.missionId === 0)).toBe(false);
    expect(records.some(r => r.missionId === 520)).toBe(true);
  });
});
