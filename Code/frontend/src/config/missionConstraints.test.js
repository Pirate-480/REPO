import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M,
  checkpointCaptureRadiusError,
  missionCeilingMslError,
  missionConstraintsFromRecord,
  missionConstraintsPayload,
  missionConstraintsRecord,
} from "./missionConstraints.js";

describe("mission constraints", () => {
  it.each([
    ["", "at least"],
    ["not-a-number", "number"],
    [0, "at least"],
    [-10, "at least"],
    [5_001, "not exceed"],
  ])("rejects invalid checkpoint capture radius %j", (radius, expectedMessage) => {
    expect(checkpointCaptureRadiusError(radius)).toContain(expectedMessage);
  });

  it("uses the backend-supported checkpoint defaults without adding a ceiling", () => {
    expect(missionConstraintsPayload()).toEqual({
      checkpoint_mode: "PASS_THROUGH",
      checkpoint_capture_radius_m: DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M,
    });
  });

  it("serializes configured checkpoint and optional MSL ceiling values exactly", () => {
    expect(missionConstraintsPayload({
      checkpointMode: "PASS_THROUGH",
      checkpointCaptureRadiusM: "325",
      missionCeilingMsl: "1200",
    })).toEqual({
      checkpoint_mode: "PASS_THROUGH",
      checkpoint_capture_radius_m: 325,
      mission_ceiling_msl: 1200,
    });
  });

  it("omits a cleared ceiling and rejects invalid MSL values", () => {
    expect(missionConstraintsPayload({ missionCeilingMsl: "" })).not.toHaveProperty("mission_ceiling_msl");
    expect(missionCeilingMslError(0)).toContain("greater than 0");
    expect(missionCeilingMslError(-1)).toContain("greater than 0");
    expect(missionCeilingMslError("not-a-number")).toContain("number");
    expect(missionCeilingMslError(3_049)).toContain("service ceiling");
  });

  it("rejects enum values not accepted by the backend", () => {
    expect(() => missionConstraintsPayload({ checkpointMode: "STOP_AT_CHECKPOINT" }))
      .toThrow("Unsupported checkpoint mode");
  });

  it("records an explicit null ceiling so duplicated commands preserve omission", () => {
    expect(missionConstraintsRecord({
      checkpointCaptureRadiusM: 375,
      missionCeilingMsl: null,
    })).toEqual({
      checkpoint_mode: "PASS_THROUGH",
      checkpoint_capture_radius_m: 375,
      mission_ceiling_msl: null,
    });
  });

  it("restores recorded constraints instead of adopting newer operator defaults", () => {
    expect(missionConstraintsFromRecord(
      {
        checkpoint_mode: "PASS_THROUGH",
        checkpoint_capture_radius_m: 400,
        mission_ceiling_msl: null,
      },
      {
        checkpointCaptureRadiusM: 250,
        missionCeilingMsl: 1200,
      },
    )).toEqual({
      checkpointMode: "PASS_THROUGH",
      checkpointCaptureRadiusM: 400,
      missionCeilingMsl: null,
    });
  });
});
