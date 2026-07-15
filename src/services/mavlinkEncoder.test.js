import { describe, expect, it } from "vitest";
import { CommandInt, MavCmd, MavFrame } from "mavlink-mappings/dist/lib/common.js";
import { decodeMavlinkBatch } from "./mavlinkDecoder.js";
import { encodeMavlinkV2 } from "./mavlinkEncoder.js";

describe("encodeMavlinkV2", () => {
  it("encodes a precise COMMAND_INT frame that round-trips through the production decoder", () => {
    const message = new CommandInt();
    message.targetSystem = 7;
    message.targetComponent = 1;
    message.frame = MavFrame.GLOBAL_RELATIVE_ALT_INT;
    message.command = MavCmd.DO_REPOSITION;
    message._param1 = -1;
    message._param2 = 1;
    message._param4 = Number.NaN;
    message._param5 = 409769000;
    message._param6 = 288146000;
    message._param7 = 150;

    const [frame] = decodeMavlinkBatch(encodeMavlinkV2(message, {
      sequence: 42,
      systemId: 254,
      componentId: 190,
    }));

    expect(frame).toMatchObject({
      version: 2,
      sequence: 42,
      sysid: 254,
      compid: 190,
      messageName: "COMMAND_INT",
    });
    expect(frame.message.targetSystem).toBe(7);
    expect(frame.message._param5).toBe(409769000);
    expect(frame.message._param6).toBe(288146000);
    expect(frame.message._param4).toBeNaN();
  });
});
