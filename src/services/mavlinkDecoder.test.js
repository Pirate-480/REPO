import { describe, expect, it } from "vitest";
import { common, minimal } from "mavlink-mappings";
import { AutopilotVersion } from "mavlink-mappings/dist/lib/standard.js";
import { decodeMavlinkBatch, MAVLINK_DIALECT_SUPPORT } from "./mavlinkDecoder.js";
import { globalPositionMessage, mavlinkFrame } from "../test/mavlinkFixtures.js";

function concatFrames(frames) {
  return Buffer.concat(frames.map(frame => Buffer.from(frame)));
}

describe("decodeMavlinkBatch", () => {
  it("decodes a MAVLink 2 GLOBAL_POSITION_INT frame", () => {
    const [frame] = decodeMavlinkBatch(mavlinkFrame(globalPositionMessage(), { systemId: 7, sequence: 12 }));
    expect(frame.sysid).toBe(7);
    expect(frame.sequence).toBe(12);
    expect(frame.version).toBe(2);
    expect(frame.message).toBeInstanceOf(common.GlobalPositionInt);
    expect(frame.message.lat).toBe(409769000);
  });

  it("accepts MAVLink 1 as a compatibility fallback", () => {
    const [frame] = decodeMavlinkBatch(mavlinkFrame(globalPositionMessage(), { version: 1 }));
    expect(frame.version).toBe(1);
    expect(frame.messageName).toBe("GLOBAL_POSITION_INT");
  });

  it("decodes supported messages without filtering them by current consumers", () => {
    const heartbeat = new minimal.Heartbeat();
    Object.assign(heartbeat, {
      type: 1,
      autopilot: 3,
      baseMode: 0,
      customMode: 0,
      systemStatus: 4,
      mavlinkVersion: 3,
    });
    const messages = decodeMavlinkBatch(concatFrames([
      mavlinkFrame(heartbeat, { sequence: 0 }),
      mavlinkFrame(globalPositionMessage(), { sequence: 1 }),
    ]));
    expect(messages.map(frame => frame.messageName)).toEqual(["HEARTBEAT", "GLOBAL_POSITION_INT"]);
  });

  it("decodes standard-dialect vehicle capability reports", () => {
    const version = new AutopilotVersion();
    version.capabilities = 1n;
    version.flightSwVersion = 0x01020304;
    const [frame] = decodeMavlinkBatch(mavlinkFrame(version));
    expect(frame.messageName).toBe("AUTOPILOT_VERSION");
    expect(frame.message.capabilities).toBe(1n);
    expect(frame.message.flightSwVersion).toBe(0x01020304);
  });

  it("resynchronizes after a CRC-corrupted frame", () => {
    const frames = [1, 2, 3].map(systemId => Buffer.from(mavlinkFrame(globalPositionMessage(), { systemId })));
    frames[1][12] ^= 0xff;
    const decoded = decodeMavlinkBatch(concatFrames(frames));
    expect(decoded.map(frame => frame.sysid)).toEqual([1, 3]);
  });

  it("finds valid frames after unrelated bytes and ignores incomplete tails", () => {
    const valid = Buffer.from(mavlinkFrame(globalPositionMessage()));
    expect(decodeMavlinkBatch(Buffer.concat([Buffer.from([0, 17, 34]), valid]))).toHaveLength(1);
    expect(decodeMavlinkBatch(valid.subarray(0, valid.length - 3))).toEqual([]);
  });

  it("reports both protocol fallbacks and all configured dialects", () => {
    expect(MAVLINK_DIALECT_SUPPORT.protocolVersions).toEqual([2, 1]);
    expect(MAVLINK_DIALECT_SUPPORT.dialects).toEqual(expect.arrayContaining(["minimal", "standard", "common", "ardupilotmega"]));
    expect(MAVLINK_DIALECT_SUPPORT.decodedMessageCount).toBeGreaterThan(100);
  });
});
