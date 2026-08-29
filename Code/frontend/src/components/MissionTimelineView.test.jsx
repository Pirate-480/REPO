import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  cancelTimelineTask, claimTimelineTask, completeTimelineTask, createTimelineTask, fetchTimelineTasks, updateTimelineTask,
} from "@proxy/backendMissionClient.js";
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

// For task-origin commands (durable backend tasks polled via fetchTimelineTasks),
// as opposed to renderTimeline's backend-record-origin commands above.
//
// persistFetch defaults to true: the component's polling effect re-runs
// itself (and issues an extra immediate fetch) the moment taskCommands.length
// changes, so a one-shot mockResolvedValueOnce gets consumed by that second
// fetch and the task vanishes from the DOM before a test can interact with
// it. Pass persistFetch:false only for a READY task, where letting the mock
// answer forever would re-arm the auto-dispatch effect into an infinite
// claim/complete loop once dispatchQueued's own refreshTasks call lands.
function renderWithTasks(tasks, { onDispatchCommand = vi.fn(), persistFetch = true } = {}) {
  if (persistFetch) {
    fetchTimelineTasks.mockResolvedValue(tasks);
  } else {
    fetchTimelineTasks.mockResolvedValueOnce(tasks);
  }
  return render(
    <MissionTimelineView
      open
      aircraft={AIRCRAFT}
      timeline={{ records: [], version: 1 }}
      selectedIds={new Set()}
      commandCapabilities={{ target: true, route: true, rtb: true, loiter: true }}
      missionConstraints={{}}
      onDispatchCommand={onDispatchCommand}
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

  it("generates a client_command_id for every newly queued task, so a dropped response can be retried idempotently", async () => {
    createTimelineTask.mockResolvedValue({
      id: "task-idempotent",
      task_type_id: "NOKTAYA_GIT",
      command_type: "GOTO_POINT",
      aircraft_ids: [17, 18],
      params: {},
      scheduled_at: Date.now() / 1000 + 60,
      duration_seconds: 300,
      status: "QUEUED",
    });
    const { container } = renderTimeline();

    fireEvent.contextMenu(container.querySelector(".mission-timeline__lane-plot"), {
      clientX: 500,
      clientY: 220,
    });
    fireEvent.click(screen.getByRole("button", { name: "GTP Going to Point" }));
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    await waitFor(() => expect(createTimelineTask).toHaveBeenCalled());
    const [payload] = createTimelineTask.mock.calls.at(-1);
    expect(typeof payload.client_command_id).toBe("string");
    expect(payload.client_command_id.length).toBeGreaterThan(0);
  });

  it("renders a WAITING task as editable and surfaces its wait_reason in the tooltip", async () => {
    renderWithTasks([{
      id: "task-waiting-1234",
      task_type_id: "ROTA_TAKIP",
      command_type: "FOLLOW_ROUTE",
      aircraft_ids: [17],
      params: {},
      status: "WAITING",
      wait_reason: "Waiting for task abc123de to clear its scheduling conflict.",
      state_version: 2,
      scheduled_at: Date.now() / 1000 + 120,
      duration_seconds: 300,
    }]);

    const block = await screen.findByRole("button", { name: "RTE Route Following WAITING" });
    expect(block.title).toContain("Waiting for task abc123de to clear its scheduling conflict.");
    expect(block.title).toContain("drag to reschedule or reassign");
  });

  it("cancels a task using its current stateVersion, so a stale cancel can't clobber a newer state", async () => {
    renderWithTasks([{
      id: "task-cancel-1234",
      task_type_id: "NOKTAYA_GIT",
      command_type: "GOTO_POINT",
      aircraft_ids: [17],
      params: { coordinate: [41.05, 29.05] },
      status: "QUEUED",
      state_version: 4,
      scheduled_at: Date.now() / 1000 + 120,
      duration_seconds: 300,
    }]);

    fireEvent.click(await screen.findByRole("button", { name: "GTP Going to Point QUEUED" }));
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));

    await waitFor(() => expect(cancelTimelineTask).toHaveBeenCalledWith(
      "task-cancel-1234", undefined, { expectedStateVersion: 4 },
    ));
  });

  it("claims a READY task with its stateVersion, then completes it with the freshly claimed stateVersion", async () => {
    claimTimelineTask.mockResolvedValue({
      id: "task-ready-1234",
      task_type_id: "NOKTAYA_GIT",
      command_type: "GOTO_POINT",
      aircraft_ids: [17],
      params: { coordinate: [41.05, 29.05] },
      status: "DISPATCHING",
      state_version: 2,
      scheduled_at: Date.now() / 1000 - 5,
      duration_seconds: 300,
    });
    completeTimelineTask.mockResolvedValue({ id: "task-ready-1234", status: "COMPLETED" });
    renderWithTasks([{
      id: "task-ready-1234",
      task_type_id: "NOKTAYA_GIT",
      command_type: "GOTO_POINT",
      aircraft_ids: [17],
      params: { coordinate: [41.05, 29.05] },
      status: "READY",
      state_version: 1,
      scheduled_at: Date.now() / 1000 - 5,
      duration_seconds: 300,
    }], { persistFetch: false });

    await waitFor(() => expect(claimTimelineTask).toHaveBeenCalledWith(
      "task-ready-1234", undefined, { expectedStateVersion: 1 },
    ));
    await waitFor(() => expect(completeTimelineTask).toHaveBeenCalledWith(
      "task-ready-1234", expect.objectContaining({ expected_state_version: 2 }),
    ));
  });

  it("rescopes a dragged command's swarm_id to the lane it's dropped onto, instead of keeping its stale original scope", async () => {
    // jsdom implements neither of these — beginDrag/endDrag call them
    // unconditionally, so a bare fireEvent.pointerDown would throw.
    if (!Element.prototype.setPointerCapture) {
      Element.prototype.setPointerCapture = () => {};
      Element.prototype.releasePointerCapture = () => {};
    }
    const originalElementFromPoint = document.elementFromPoint;

    try {
      const { container } = renderWithTasks([{
        id: "task-drag-1234",
        task_type_id: "SURUDEN_AYRIL",
        command_type: "LEAVE_SWARM",
        aircraft_ids: [17],
        swarm_id: 4,
        params: {},
        status: "QUEUED",
        state_version: 1,
        scheduled_at: Date.now() / 1000 + 120,
        duration_seconds: 300,
      }]);

      // Expand SWARM-4 so aircraft 18's own individual lane renders as a
      // drop target distinct from the swarm's own parent lane.
      fireEvent.click(container.querySelector(".mission-timeline__lane.is-swarm .mission-timeline__lane-label"));
      const dropLaneEl = await screen.findByText("UAV-018").then(el => el.closest(".mission-timeline__lane"));
      document.elementFromPoint = () => dropLaneEl;

      // The command (scoped to aircraft 17 alone) also renders inside
      // aircraft 17's own individual lane, not just the swarm's parent lane
      // — target it there to avoid ambiguity with the swarm-lane copy.
      const block = container.querySelector('[data-aircraft-ids="[17]"] .mission-timeline__block');
      fireEvent.pointerDown(block, { clientX: 100, clientY: 0, pointerId: 1 });
      fireEvent.pointerUp(block, { clientX: 140, clientY: 0, pointerId: 1 });

      await waitFor(() => expect(updateTimelineTask).toHaveBeenCalledWith(
        "task-drag-1234",
        expect.objectContaining({ aircraft_ids: [18], swarm_id: null }),
      ));
    } finally {
      document.elementFromPoint = originalElementFromPoint;
    }
  });

  it("resizes the panel height by dragging the vertical resize handle, session-only (no persistence call)", () => {
    if (!Element.prototype.setPointerCapture) {
      Element.prototype.setPointerCapture = () => {};
      Element.prototype.releasePointerCapture = () => {};
    }
    const { container } = renderTimeline();
    const root = container.querySelector(".mission-timeline");
    const handle = container.querySelector(".mission-timeline__vertical-resize");
    expect(handle).toBeTruthy();

    // jsdom never lays out real pixel boxes — clientHeight is always 0 —
    // so beginVerticalResize's captured starting height is 0; what matters
    // here is only that dragging UP (negative clientY delta) grows the
    // panel via the --mission-timeline-height custom property, not the
    // exact resulting pixel value.
    expect(root.style.getPropertyValue("--mission-timeline-height")).toBe("");

    fireEvent.pointerDown(handle, { button: 0, clientY: 400, pointerId: 7 });
    fireEvent.pointerMove(handle, { clientY: 250, pointerId: 7 });
    fireEvent.pointerUp(handle, { clientY: 250, pointerId: 7 });

    const resized = root.style.getPropertyValue("--mission-timeline-height");
    expect(resized).toMatch(/^\d+px$/);
    expect(parseInt(resized, 10)).toBeGreaterThanOrEqual(430); // clamped to the panel's own floor
  });
});
