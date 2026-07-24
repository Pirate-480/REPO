import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import MissionTimelineView from "./MissionTimelineView.jsx";

vi.mock("@proxy/backendMissionClient.js", () => ({
  fetchTimelineTasks: vi.fn().mockResolvedValue([]),
  createTimelineTask: vi.fn(),
  updateTimelineTask: vi.fn(),
  cancelTimelineTask: vi.fn(),
  claimTimelineTask: vi.fn(),
  completeTimelineTask: vi.fn(),
}));

afterEach(cleanup);

const AIRCRAFT = [
  { id: 17, name: "UAV-017", swarmId: 4, currentCoords: [41.01, 29.02] },
  { id: 18, name: "UAV-018", swarmId: 4, currentCoords: [41.02, 29.03] },
];

function renderTimeline(command = null) {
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

  it("right-clicking a lane exposes real commands and disables Phase 2 commands", () => {
    const { container } = renderTimeline();
    fireEvent.contextMenu(container.querySelector(".mission-timeline__lane-plot"), {
      clientX: 500,
      clientY: 220,
    });

    expect(screen.getByRole("button", { name: "GTP Going to Point" }).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "TXI Taxi, Phase 2" }).disabled).toBe(true);
  });
});
