import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ExpanderPanel from "./ExpanderPanel.jsx";

const backend = vi.hoisted(() => ({
  fetchCommandTimeline: vi.fn(),
  fetchGroundTaxiOptions: vi.fn(),
  fetchSimTime: vi.fn(),
  rescheduleCommand: vi.fn(),
  submitCommand: vi.fn(),
}));

vi.mock("@proxy/backendMissionClient.js", () => ({ ...backend }));

const AIRCRAFT = { id: "1", fleetEntityId: "1", name: "UAV-1", currentCoords: [41.0, 29.0] };

function acceptedEvent(overrides = {}) {
  return {
    event_id: 1,
    command_id: "cmd-1",
    type: "COMMAND_ACCEPTED",
    aircraft_ids: ["1"],
    sim_time: 1_000,
    payload: {
      command_type: "GO_TO_POINT",
      scheduled_for: 1_000,
      command_status: "SCHEDULED",
      parameters: {},
      state_version: 1,
      ...overrides,
    },
  };
}

describe("ExpanderPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // GET /sim/time really only ever returns {scale, paused} — no "time"
    // field (see ExpanderPanel.jsx's refresh()) — sim_time comes from
    // fetchCommandTimeline's own response instead.
    backend.fetchSimTime.mockResolvedValue({ paused: false, scale: 1 });
    backend.fetchGroundTaxiOptions.mockResolvedValue({ airports: [], aircraft: [] });
    backend.fetchCommandTimeline.mockResolvedValue({ events: [], sim_time: 1_000 });
    backend.submitCommand.mockResolvedValue({ command_id: "cmd-new" });
    backend.rescheduleCommand.mockResolvedValue({});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders a row for each aircraft and does not show a swarm row when there are none", async () => {
    render(<ExpanderPanel acs={[AIRCRAFT]} onClose={() => {}}/>);
    await act(async () => {});
    expect(screen.getByText("UAV-1")).toBeTruthy();
    expect(screen.queryByText("SWARM")).toBeNull();
  });

  it("draws the now-line from fetchCommandTimeline's sim_time, since GET /sim/time never has a time field", async () => {
    // Regression test: /sim/time's real backend contract is only
    // {scale, paused} (see kinematik/routes.py#api_sim_time_get /
    // state.py's sim_clock) — reading a nonexistent clock.time here used to
    // leave simTime permanently null and the now-line never rendered.
    backend.fetchSimTime.mockResolvedValue({ paused: false, scale: 1 });
    backend.fetchCommandTimeline.mockResolvedValue({ events: [], sim_time: 42_000 });
    const { container } = render(<ExpanderPanel acs={[AIRCRAFT]} onClose={() => {}}/>);
    await act(async () => {});
    expect(container.querySelector(".timeline-now-line")).toBeTruthy();
    expect(container.querySelector(".timeline-past-shade")).toBeTruthy();
  });

  it("only shows a swarm's member aircraft nested under its own row, not as a top-level row", async () => {
    const member = { id: "2", fleetEntityId: "2", name: "UAV-2", currentCoords: [41.0, 29.0] };
    const swarms = [{ swarm_id: "swm-1", name: "Alpha", member_ids: ["2"] }];
    render(<ExpanderPanel acs={[AIRCRAFT, member]} swarms={swarms} onClose={() => {}}/>);
    await act(async () => {});
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.getByText("UAV-1")).toBeTruthy();
    // UAV-2 is a swarm member — collapsed by default, not rendered as its own row yet.
    expect(screen.queryByText("UAV-2")).toBeNull();
    fireEvent.click(screen.getByText("Alpha").closest("button"));
    expect(screen.getByText("UAV-2")).toBeTruthy();
  });

  it("replays a SCHEDULED command from the backend timeline as a draggable block", async () => {
    backend.fetchCommandTimeline.mockResolvedValue({ events: [acceptedEvent()], sim_time: 1_000 });
    const { container } = render(<ExpanderPanel acs={[AIRCRAFT]} onClose={() => {}}/>);
    await act(async () => {});
    const block = container.querySelector(".timeline-command--scheduled");
    expect(block).toBeTruthy();
    expect(block.getAttribute("draggable")).toBe("true");
  });

  it("does not render a command as scheduled/successful until the backend event says so, and locks terminal commands from dragging", async () => {
    backend.fetchCommandTimeline.mockResolvedValue({
      events: [acceptedEvent({ command_status: "COMPLETED" })],
      sim_time: 1_000,
    });
    const { container } = render(<ExpanderPanel acs={[AIRCRAFT]} onClose={() => {}}/>);
    await act(async () => {});
    const block = container.querySelector(".timeline-command--completed");
    expect(block).toBeTruthy();
    expect(block.className).toContain("timeline-command--not-draggable");
    expect(block.getAttribute("draggable")).toBe("false");
  });

  it("renders WAITING_FOR_CONDITION commands distinctly and still lets them be dragged (rescheduled)", async () => {
    backend.fetchCommandTimeline.mockResolvedValue({
      events: [acceptedEvent({ command_status: "WAITING_FOR_CONDITION", wait_reason: "AWAITING_TAXI_COMPLETION" })],
      sim_time: 1_000,
    });
    const { container } = render(<ExpanderPanel acs={[AIRCRAFT]} onClose={() => {}}/>);
    await act(async () => {});
    const block = container.querySelector(".timeline-command--waiting_for_condition");
    expect(block).toBeTruthy();
    expect(block.getAttribute("draggable")).toBe("true");
  });

  it("right-click opens the command menu, closes on Escape without sending anything", async () => {
    const { container } = render(<ExpanderPanel acs={[AIRCRAFT]} onClose={() => {}}/>);
    await act(async () => {});
    const lane = container.querySelector(".timeline-lane");
    fireEvent.contextMenu(lane, { clientX: 50, clientY: 50 });
    expect(screen.getByText("Go to point")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("Go to point")).toBeNull();
    expect(backend.submitCommand).not.toHaveBeenCalled();
  });

  it("never shows a command as accepted before the backend actually returns ACCEPTED, and shows the backend's rejection inline without closing the editor", async () => {
    backend.submitCommand.mockRejectedValue(new Error("NOT_STAGED_IN_SIMULATION"));
    const { container } = render(<ExpanderPanel acs={[AIRCRAFT]} onClose={() => {}}/>);
    await act(async () => {});
    const lane = container.querySelector(".timeline-lane");
    fireEvent.contextMenu(lane, { clientX: 50, clientY: 50 });
    fireEvent.click(screen.getByText("Go to point"));
    expect(screen.getByText("SUBMIT TO BACKEND")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByText("SUBMIT TO BACKEND"));
    });
    expect(backend.submitCommand).toHaveBeenCalledTimes(1);
    // Editor stays open (onConfirm's rejection never called setEditor(null)) and shows the error inline.
    expect(screen.getByText("SUBMIT TO BACKEND")).toBeTruthy();
    const inlineError = container.querySelector(".timeline-editor__error");
    expect(inlineError).toBeTruthy();
    expect(inlineError.textContent).toMatch(/NOT_STAGED_IN_SIMULATION/);
  });

  it("submits a well-formed GO_TO_POINT command envelope only after backend acceptance", async () => {
    const { container } = render(<ExpanderPanel acs={[AIRCRAFT]} onClose={() => {}}/>);
    await act(async () => {});
    const lane = container.querySelector(".timeline-lane");
    fireEvent.contextMenu(lane, { clientX: 50, clientY: 50 });
    fireEvent.click(screen.getByText("Go to point"));
    await act(async () => {
      fireEvent.click(screen.getByText("SUBMIT TO BACKEND"));
    });
    expect(backend.submitCommand).toHaveBeenCalledTimes(1);
    const envelope = backend.submitCommand.mock.calls[0][0];
    expect(envelope.type).toBe("GO_TO_POINT");
    expect(envelope.aircraft_ids).toEqual(["1"]);
    expect(envelope.client_command_id).toMatch(/^timeline-/);
    // Editor closes only after the awaited submitCommand() resolves successfully.
    expect(screen.queryByText("SUBMIT TO BACKEND")).toBeNull();
  });
});
