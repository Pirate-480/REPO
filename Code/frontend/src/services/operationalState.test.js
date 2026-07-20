import { describe, expect, it } from "vitest";
import { MavCmd, MissionState } from "mavlink-mappings/dist/lib/common.js";
import { decodedFrame, globalPositionMessage } from "../test/mavlinkFixtures.js";
import { createOperationalState, OPERATIONAL_MISSION_STATUS } from "./operationalState.js";

function frame(messageName, message, systemId = 1) {
  return { sysid: systemId, compid: 1, version: 2, messageName, message };
}

const waypoints = [
  { latitude: 40, longitude: 29, altitudeMeters: 100 },
  { latitude: 40, longitude: 29.01, altitudeMeters: 100 },
];

describe("createOperationalState", () => {
  it("keeps upload and start acknowledgement distinct from active vehicle state", () => {
    const state = createOperationalState();
    state.registerMissionUpload(1, waypoints, {}, 100);
    expect(state.getMissions()[0].status).toBe(OPERATIONAL_MISSION_STATUS.UPLOAD_REQUESTED);

    state.applyCommandLifecycle({
      type: "MISSION_UPLOAD_ACKNOWLEDGED", kind: "MISSION_UPLOAD", commandId: "UP-1",
      targetSystem: 1, status: "ACKNOWLEDGED", receivedAt: 200,
    });
    expect(state.getMissions()[0].status).toBe(OPERATIONAL_MISSION_STATUS.UPLOADED);

    state.applyCommandLifecycle({
      type: "COMMAND_REQUESTED", kind: "COMMAND", commandId: "START-1",
      targetSystem: 1, command: MavCmd.MISSION_START, status: "PENDING", receivedAt: 300,
    });
    state.applyCommandLifecycle({
      type: "COMMAND_ACKNOWLEDGED", kind: "COMMAND", commandId: "START-1",
      targetSystem: 1, command: MavCmd.MISSION_START, status: "ACKNOWLEDGED", receivedAt: 400,
    });
    expect(state.getMissions()[0].status).toBe(OPERATIONAL_MISSION_STATUS.START_ACCEPTED);
    expect(state.getMissions()[0].activeWaypoint).toBeNull();

    state.reconcileFrames([
      decodedFrame(globalPositionMessage({ lat: 400000000, lon: 290000000 })),
      frame("MISSION_CURRENT", { seq: 0, total: 2, missionState: MissionState.ACTIVE, missionId: 7 }),
    ], 500);
    const mission = state.getMissions()[0];
    expect(mission.status).toBe(OPERATIONAL_MISSION_STATUS.ACTIVE);
    expect(mission.activeWaypoint.coordinate).toEqual([40, 29]);
    expect(state.aircraftById.get(1).mission.id).toBe(mission.id);
  });

  it("advances reached items, ignores duplicates and completes only on evidence", () => {
    const state = createOperationalState();
    state.registerMissionUpload(1, waypoints, {}, 100);
    state.reconcileFrames([
      decodedFrame(globalPositionMessage({ lat: 400000000, lon: 290000000 })),
      frame("MISSION_CURRENT", { seq: 0, total: 2, missionState: MissionState.ACTIVE }),
    ], 200);
    state.reconcileFrames([frame("MISSION_ITEM_REACHED", { seq: 0 })], 300);
    state.reconcileFrames([frame("MISSION_ITEM_REACHED", { seq: 0 })], 350);
    expect(state.getMissions()[0]).toMatchObject({
      status: OPERATIONAL_MISSION_STATUS.ACTIVE,
      currentSequence: 1,
      reachedSequences: [0],
    });
    expect(state.getMissions()[0].activeWaypoint.coordinate).toEqual([40, 29.01]);

    state.reconcileFrames([frame("MISSION_CURRENT", {
      seq: 0, total: 2, missionState: MissionState.ACTIVE,
    })], 400);
    expect(state.getMissions()[0].currentSequence).toBe(1);

    state.reconcileFrames([frame("MISSION_ITEM_REACHED", { seq: 1 })], 500);
    expect(state.getMissions()[0]).toMatchObject({
      status: OPERATIONAL_MISSION_STATUS.COMPLETED,
      progress: 1,
      activeWaypoint: null,
    });
    expect(state.events.filter(event => event.type === "WAYPOINT_REACHED")).toHaveLength(2);
  });

  it("marks telemetry and adherence unavailable when updates become stale", () => {
    const state = createOperationalState();
    state.registerMissionUpload(1, waypoints, {}, 100);
    state.reconcileFrames([
      decodedFrame(globalPositionMessage({ lat: 400000000, lon: 290000000 })),
      frame("MISSION_CURRENT", { seq: 1, total: 2, missionState: MissionState.ACTIVE }),
    ], 1000);
    state.refresh(7000);
    const aircraft = state.aircraftById.get(1);
    expect(aircraft.telemetry).toMatchObject({ stale: true, connectionState: "STALE" });
    expect(aircraft.navigation).toMatchObject({ level: "UNAVAILABLE", reason: "TELEMETRY_STALE" });
  });

  it("records mission rejection without exposing guidance", () => {
    const state = createOperationalState();
    state.registerMissionUpload(1, waypoints, {}, 100);
    state.applyCommandLifecycle({
      type: "MISSION_UPLOAD_REJECTED", kind: "MISSION_UPLOAD", commandId: "UP-2",
      targetSystem: 1, status: "REJECTED", result: 1, receivedAt: 200,
    });
    expect(state.getMissions()[0]).toMatchObject({
      status: OPERATIONAL_MISSION_STATUS.REJECTED,
      activeWaypoint: null,
    });
  });
});
