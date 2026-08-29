import { describe, expect, it } from "vitest";
import { normalizeTimelineTasks, timelineMenuCommands } from "./timelineCommands.js";

describe("timeline command definitions", () => {
  it("keeps all twelve specified task types addressable", () => {
    const commands = timelineMenuCommands();

    expect(commands).toHaveLength(12);
    expect(commands.every(command => command.commandType)).toBe(true);
  });

  it("normalizes a durable backend task into a renderable command", () => {
    const [command] = normalizeTimelineTasks([{
      id: "1234567890abcdef",
      task_type_id: "ROTA_TAKIP",
      command_type: "FOLLOW_ROUTE",
      aircraft_ids: [17, 18],
      params: { waypoints: [[41, 29], [41.1, 29.1]] },
      status: "QUEUED",
      scheduled_at: 2_000,
      duration_seconds: 600,
      created_at: 1_900,
      updated_at: 1_900,
      started_at: null,
      completed_at: null,
    }]);

    expect(command.timelineId).toBe("task:1234567890abcdef");
    expect(command.aircraftIds).toEqual([17, 18]);
    expect(command.issuedAt).toBe(2_000_000);
    expect(command.durationMs).toBe(600_000);
    expect(command.origin).toBe("task");
  });

  it("carries stateVersion and waitReason through from a durable task", () => {
    const [waiting] = normalizeTimelineTasks([{
      id: "1234567890abcdef",
      task_type_id: "ROTA_TAKIP",
      command_type: "FOLLOW_ROUTE",
      aircraft_ids: [17, 18],
      params: {},
      status: "WAITING",
      wait_reason: "Waiting for task abc123 to clear its scheduling conflict.",
      state_version: 3,
      scheduled_at: 2_000,
      duration_seconds: 600,
    }]);

    expect(waiting.stateVersion).toBe(3);
    expect(waiting.waitReason).toBe("Waiting for task abc123 to clear its scheduling conflict.");
  });

  it("defaults stateVersion/waitReason to null when the backend omits them", () => {
    const [command] = normalizeTimelineTasks([{
      id: "1234567890abcdef",
      task_type_id: "ROTA_TAKIP",
      command_type: "FOLLOW_ROUTE",
      aircraft_ids: [17, 18],
      params: {},
      status: "QUEUED",
      scheduled_at: 2_000,
      duration_seconds: 600,
    }]);

    expect(command.stateVersion).toBeNull();
    expect(command.waitReason).toBeNull();
  });
});
