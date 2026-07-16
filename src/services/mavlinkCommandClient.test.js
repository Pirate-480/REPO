import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MavCmd,
  MavFrame,
  MavMissionResult,
  MavResult,
} from "mavlink-mappings/dist/lib/common.js";
import { decodeMavlinkBatch } from "./mavlinkDecoder.js";
import { createMavlinkCommandClient } from "./mavlinkCommandClient.js";

function commandAck(systemId, command, result = MavResult.ACCEPTED) {
  return {
    sysid: systemId,
    messageName: "COMMAND_ACK",
    message: { command, result, progress: 100 },
  };
}

describe("createMavlinkCommandClient", () => {
  afterEach(() => vi.useRealTimers());

  it("resolves a command only after the target aircraft acknowledges it", async () => {
    const sent = [];
    const events = [];
    const client = createMavlinkCommandClient({
      send: bytes => (sent.push(bytes), true),
      onEvent: event => events.push(event),
    });
    const pending = client.sendCommandLong({ targetSystem: 7, command: MavCmd.NAV_RETURN_TO_LAUNCH });
    expect(decodeMavlinkBatch(sent[0])[0].messageName).toBe("COMMAND_LONG");

    client.handleFrames([commandAck(7, MavCmd.NAV_RETURN_TO_LAUNCH)]);
    await expect(pending).resolves.toMatchObject({ ok: true, acknowledged: true, targetSystem: 7 });
    expect(events.map(event => event.type)).toEqual(["COMMAND_REQUESTED", "COMMAND_ACKNOWLEDGED"]);
    expect(events[0].commandId).toBe(events[1].commandId);
  });

  it("retries a command and rejects after its bounded timeout", async () => {
    vi.useFakeTimers();
    const send = vi.fn(() => true);
    const events = [];
    const client = createMavlinkCommandClient({
      send, ackTimeoutMs: 50, retries: 1, onEvent: event => events.push(event),
    });
    const pending = client.sendCommandLong({ targetSystem: 8, command: MavCmd.NAV_RETURN_TO_LAUNCH });
    const assertion = expect(pending).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(101);
    await assertion;
    expect(send).toHaveBeenCalledTimes(2);
    expect(events.map(event => event.type)).toEqual([
      "COMMAND_REQUESTED",
      "COMMAND_RETRYING",
      "COMMAND_TIMEOUT",
    ]);
  });

  it("uploads requested mission items and accepts the vehicle mission ACK", async () => {
    const sent = [];
    const events = [];
    const client = createMavlinkCommandClient({
      send: bytes => (sent.push(bytes), true),
      onEvent: event => events.push(event),
    });
    const pending = client.uploadMission({
      targetSystem: 9,
      items: [{
        latitude: 40.9769,
        longitude: 28.8146,
        altitudeMeters: 120,
        frame: MavFrame.GLOBAL_RELATIVE_ALT_INT,
        command: MavCmd.NAV_WAYPOINT,
      }],
    });
    expect(decodeMavlinkBatch(sent[0])[0].messageName).toBe("MISSION_COUNT");

    client.handleFrames([{ sysid: 9, messageName: "MISSION_REQUEST_INT", message: { seq: 0 } }]);
    const item = decodeMavlinkBatch(sent[1])[0];
    expect(item.messageName).toBe("MISSION_ITEM_INT");
    expect(item.message.x).toBe(409769000);
    expect(item.message.y).toBe(288146000);

    client.handleFrames([{
      sysid: 9,
      messageName: "MISSION_ACK",
      message: { type: MavMissionResult.ACCEPTED },
    }]);
    await expect(pending).resolves.toMatchObject({ ok: true, acknowledged: true, targetSystem: 9 });
    expect(events.map(event => event.type)).toEqual([
      "MISSION_UPLOAD_REQUESTED",
      "MISSION_UPLOAD_ACKNOWLEDGED",
    ]);
  });

  it("falls back to legacy MISSION_ITEM when the vehicle requests it", async () => {
    const sent = [];
    const client = createMavlinkCommandClient({ send: bytes => (sent.push(bytes), true) });
    const pending = client.uploadMission({
      targetSystem: 10,
      items: [{
        latitude: 40.5,
        longitude: 29.5,
        altitudeMeters: 100,
        frame: MavFrame.GLOBAL_RELATIVE_ALT,
        command: MavCmd.NAV_WAYPOINT,
      }],
    });
    client.handleFrames([{ sysid: 10, messageName: "MISSION_REQUEST", message: { seq: 0 } }]);
    expect(decodeMavlinkBatch(sent[1])[0].messageName).toBe("MISSION_ITEM");
    client.handleFrames([{
      sysid: 10,
      messageName: "MISSION_ACK",
      message: { type: MavMissionResult.ACCEPTED },
    }]);
    await expect(pending).resolves.toMatchObject({ ok: true });
  });
});
