import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createTimelineTask } from "@proxy/backendMissionClient.js";
import MissionTimelineView from "./MissionTimelineView.jsx";

vi.mock("@proxy/backendMissionClient.js", () => ({
  fetchTimelineTasks: vi.fn().mockResolvedValue([]),
  createTimelineTask: vi.fn(),
  updateTimelineTask: vi.fn(),
  cancelTimelineTask: vi.fn(),
  claimTimelineTask: vi.fn(),
  completeTimelineTask: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const AIRCRAFT = [
  { id: 17, name: "UAV-017", swarmId: 4, currentCoords: [41.01, 29.02] },
  { id: 18, name: "UAV-018", swarmId: 4, currentCoords: [41.02, 29.03] },
];

function renderTimeline(command = null, missionConstraints = {}) {
  const records = command
    ? [{
        key: "MAVLINK:mission-1:session",
        missionId: "mission-1",
        aircraftIds: [17, 18],
        startedAt: Date.now() - 60_000,
        commands: [command],
      }]
    : [];
  return render(
    <MissionTimelineView
      open
      aircraft={AIRCRAFT}
      timeline={{ records, version: 1 }}
      selectedIds={new Set()}
      commandCapabilities={{ target: true, route: true, rtb: true, loiter: true }}
      missionConstraints={missionConstraints}
      onDispatchCommand={vi.fn()}
      onClose={vi.fn()}
    />,
  );
}

describe("MissionTimelineView", () => {
  it("opens backend command details with the mapped UAV assignment", () => {
    renderTimeline({
      id: "command-1",
      mission_id: "mission-1",
      command_type: "GOTO_POINT",
      aircraft_ids: [17, 18],
      params: { goal: { lat: 41.1, lon: 29.2 } },
      status: "EXECUTING",
      issued_at: Date.now() / 1000 - 30,
      started_at: Date.now() / 1000 - 20,
      completed_at: null,
    });

    fireEvent.click(screen.getByRole("button", { name: "GTP Going to Point EXECUTING" }));

    expect(screen.getByText("EXECUTING", { selector: ".command-detail__status strong" })).toBeTruthy();
    expect(screen.getByText("UAV-017, UAV-018")).toBeTruthy();
    expect(screen.getByText("41.10000, 29.20000")).toBeTruthy();
  });

  it("right-clicking a lane exposes every command as available", () => {
    const { container } = renderTimeline();
    fireEvent.contextMenu(container.querySelector(".mission-timeline__lane-plot"), {
      clientX: 500,
      clientY: 220,
    });

    expect(screen.getByRole("button", { name: "GTP Going to Point" }).disabled).toBe(false);
    // TAXI/TAKEOFF/CLIMB need a drawn path — the menu hands off to the map's
    // draw tool for these instead of collecting lat/lon fields (see
    // TimelineContextMenu.jsx's PATH_DRAW_COMMAND_TYPES), but the button
    // itself is enabled just like every other command now.
    expect(screen.getByRole("button", { name: "TXI Taxi" }).disabled).toBe(false);
    // JOIN_SWARM/LEAVE_SWARM/IMMEDIATE_DIVE only need an id list/single
    // point, which the existing form already collects — unlocked now that
    // flight-state legality checking exists on the backend (Phase 1).
    expect(screen.getByRole("button", { name: "LEV Leaving Swarm" }).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "DVE Diving Now" }).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "JON Joining Swarm" }).disabled).toBe(false);
  });

  it("records mission constraints on queued commands for retry and duplication", async () => {
    createTimelineTask.mockResolvedValue({
      id: "task-constraint",
      task_type_id: "NOKTAYA_GIT",
      command_type: "GOTO_POINT",
      aircraft_ids: [17, 18],
      params: {},
      scheduled_at: Date.now() / 1000 + 60,
      duration_seconds: 300,
      status: "QUEUED",
    });
    const { container } = renderTimeline(null, {
      checkpointMode: "PASS_THROUGH",
      checkpointCaptureRadiusM: 425,
      missionCeilingMsl: null,
    });

    fireEvent.contextMenu(container.querySelector(".mission-timeline__lane-plot"), {
      clientX: 500,
      clientY: 220,
    });
    fireEvent.click(screen.getByRole("button", { name: "GTP Going to Point" }));
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    await waitFor(() => expect(createTimelineTask).toHaveBeenCalledWith(
      expect.objectContaining({
        params: {
          checkpoint_mode: "PASS_THROUGH",
          checkpoint_capture_radius_m: 425,
          mission_ceiling_msl: null,
          coordinate: [41.015, 29.025],
        },
      }),
    ));
  });
});
