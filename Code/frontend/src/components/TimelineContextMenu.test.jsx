import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import TimelineContextMenu from "./TimelineContextMenu.jsx";

afterEach(cleanup);

const AIRCRAFT = [{ id: 17, name: "UAV-017", currentCoords: [41.01, 29.02] }];
const LANE = { id: "lane-1", label: "UAV-017", aircraftIds: [17] };
const CAPABILITIES = { target: true, route: true, rtb: true, loiter: true, dive: true, leaveSwarm: true, joinSwarm: true };

function renderMenu(props = {}) {
  return render(
    <TimelineContextMenu
      x={10}
      y={10}
      lane={LANE}
      aircraft={AIRCRAFT}
      dispatchAt={Date.now() + 60_000}
      capabilities={CAPABILITIES}
      onQueue={vi.fn()}
      onClose={vi.fn()}
      {...props}
    />,
  );
}

describe("TimelineContextMenu", () => {
  it("blocks queuing LEAVE_SWARM until the removal is explicitly confirmed", () => {
    const onQueue = vi.fn();
    renderMenu({ onQueue });

    fireEvent.click(screen.getByRole("button", { name: "LEV Leaving Swarm" }));
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    expect(onQueue).not.toHaveBeenCalled();
    expect(screen.getByText(/Confirm that the selected UAV will leave its swarm/)).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    expect(onQueue).toHaveBeenCalledTimes(1);
    const queued = onQueue.mock.calls[0][0];
    expect(queued.commandType).toBe("LEAVE_SWARM");
    expect(queued.params).toEqual({});
  });

  it("requires a finite dive angle before IMMEDIATE_DIVE can be queued, and forwards it", () => {
    const onQueue = vi.fn();
    renderMenu({ onQueue });

    fireEvent.click(screen.getByRole("button", { name: "DVE Diving Now" }));
    const angleInput = screen.getByDisplayValue("45");
    fireEvent.change(angleInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    expect(onQueue).not.toHaveBeenCalled();
    expect(screen.getByText(/Complete the required command parameters/)).toBeTruthy();

    fireEvent.change(angleInput, { target: { value: "60" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    expect(onQueue).toHaveBeenCalledTimes(1);
    const queued = onQueue.mock.calls[0][0];
    expect(queued.commandType).toBe("IMMEDIATE_DIVE");
    expect(queued.params).toEqual({ diveAngleDeg: 60, terminalAltitudeM: null });
  });

  it("requires picking a swarm before JOIN_SWARM can be queued, and forwards its representative aircraft id", () => {
    const onQueue = vi.fn();
    const otherSwarmMember = { id: 42, name: "UAV-042", swarmId: 9, currentCoords: [41.05, 29.05] };
    renderMenu({ onQueue, aircraft: [...AIRCRAFT, otherSwarmMember] });

    fireEvent.click(screen.getByRole("button", { name: "JON Joining Swarm" }));
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    expect(onQueue).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Swarm to join"), { target: { value: "42" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    expect(onQueue).toHaveBeenCalledTimes(1);
    const queued = onQueue.mock.calls[0][0];
    expect(queued.commandType).toBe("JOIN_SWARM");
    expect(queued.params).toEqual({ targetAircraftId: 42 });
  });

  it("offers one swarm option per distinct swarm, excluding aircraft already in the current lane", () => {
    renderMenu({
      aircraft: [
        ...AIRCRAFT,
        { id: 42, name: "UAV-042", swarmId: 9, currentCoords: [41.05, 29.05] },
        // Two members of the same swarm collapse to a single option (last
        // one wins — a plain new Map(...) dedup, not a "pick the lowest id"
        // rule) — only the swarm identity is meaningful to the operator here.
        { id: 43, name: "UAV-043", swarmId: 9, currentCoords: [41.06, 29.06] },
        { id: 44, name: "UAV-044", swarmId: 12, currentCoords: [41.07, 29.07] },
      ],
    });

    fireEvent.click(screen.getByRole("button", { name: "JON Joining Swarm" }));

    const select = screen.getByLabelText("Swarm to join");
    const optionLabels = [...select.querySelectorAll("option")].map(option => option.textContent);
    expect(optionLabels).toEqual(["— Select swarm —", "SWARM-9 (UAV-043)", "SWARM-12 (UAV-044)"]);
  });

  it("shows a Draw path button instead of coordinate fields for TAXI, and hands off via onRequestPathDraw", () => {
    const onRequestPathDraw = vi.fn();
    const onQueue = vi.fn();
    const onClose = vi.fn();
    renderMenu({ onRequestPathDraw, onQueue, onClose });

    expect(screen.getByRole("button", { name: "TXI Taxi" }).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "TXI Taxi" }));

    expect(screen.queryByText("Latitude")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Draw path on map/ }));

    expect(onQueue).not.toHaveBeenCalled();
    expect(onRequestPathDraw).toHaveBeenCalledTimes(1);
    const request = onRequestPathDraw.mock.calls[0][0];
    expect(request.commandType).toBe("TAXI");
    expect(request.taskTypeId).toBe("TAKSI");
    expect(request.lane).toBe(LANE);
    expect(Number.isFinite(request.dispatchAt)).toBe(true);
    expect(request.durationMs).toBe(5 * 60_000);
    expect(onClose).toHaveBeenCalled();
  });

  it("shows Draw path for TAKEOFF and CLIMB too", () => {
    renderMenu();
    fireEvent.click(screen.getByRole("button", { name: "TKO Takeoff" }));
    expect(screen.getByRole("button", { name: /Draw path on map/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "CLB Climb" }));
    expect(screen.getByRole("button", { name: /Draw path on map/ })).toBeTruthy();
  });

  it("scopes a command queued from the swarm's own parent lane to that swarm", () => {
    const onQueue = vi.fn();
    renderMenu({ onQueue, lane: { id: "swarm-4", label: "SWARM-4", type: "swarm", swarmId: 4, aircraftIds: [17, 18] } });

    fireEvent.click(screen.getByRole("button", { name: "LEV Leaving Swarm" }));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    expect(onQueue.mock.calls[0][0].swarmId).toBe(4);
  });

  it("does not leak the parent swarm's id into a command queued from a nested individual aircraft lane", () => {
    const onQueue = vi.fn();
    // A nested aircraft lane carries the parent's swarmId too (for its
    // color swatch — see MissionTimelineView.jsx's flattenGroupLanes), but
    // its type is "aircraft", not "swarm" — the command must not inherit it.
    renderMenu({ onQueue, lane: { id: "aircraft-17", label: "UAV-017", type: "aircraft", swarmId: 4, aircraftIds: [17] } });

    fireEvent.click(screen.getByRole("button", { name: "LEV Leaving Swarm" }));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    expect(onQueue.mock.calls[0][0].swarmId).toBeNull();
  });

  it("fills in coordinates from a picked map target, and arms map-target drawing from '+ Add target on map'", () => {
    const onQueue = vi.fn();
    const onRequestMapTarget = vi.fn();
    const onClose = vi.fn();
    const targets = [{ id: "t1", coordinates: [41.2, 29.3], properties: { name: "Radar Site" } }];
    renderMenu({ onQueue, onRequestMapTarget, onClose, targets });

    fireEvent.click(screen.getByRole("button", { name: "GTT Going to Target" }));
    fireEvent.change(screen.getByLabelText("Map target"), { target: { value: "t1" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    expect(onQueue.mock.calls[0][0].params).toEqual({ coordinate: [41.2, 29.3] });

    fireEvent.change(screen.getByLabelText("Map target"), { target: { value: "__add__" } });
    expect(onRequestMapTarget).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it("fills in coordinates from a picked map marker, and arms map-marker placement from '+ Add marker on map'", () => {
    const onQueue = vi.fn();
    const onRequestMapMarker = vi.fn();
    const onClose = vi.fn();
    const markers = [{ id: "mk1", coordinates: [40.5, 28.9], properties: { label: "Rally Point" } }];
    renderMenu({ onQueue, onRequestMapMarker, onClose, markers });

    fireEvent.click(screen.getByRole("button", { name: "GTM Going to Marker" }));
    fireEvent.change(screen.getByLabelText("Map marker"), { target: { value: "mk1" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    expect(onQueue.mock.calls[0][0].commandType).toBe("GOTO_MARKER");
    expect(onQueue.mock.calls[0][0].params).toEqual({ coordinate: [40.5, 28.9] });

    fireEvent.change(screen.getByLabelText("Map marker"), { target: { value: "__add__" } });
    expect(onRequestMapMarker).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it("omits the '+ Add marker on map' shortcut when no way to arm map-marker placement was wired up", () => {
    renderMenu({ markers: [{ id: "mk1", coordinates: [40.5, 28.9], properties: {} }] });

    fireEvent.click(screen.getByRole("button", { name: "GTM Going to Marker" }));
    const select = screen.getByLabelText("Map marker");
    const optionValues = [...select.querySelectorAll("option")].map(option => option.value);

    expect(optionValues).not.toContain("__add__");
  });

  it("fills the route textarea from a picked map route for FOLLOW_ROUTE", () => {
    const onQueue = vi.fn();
    const routes = [{ id: "r1", coordinates: [[41.0, 29.0], [41.1, 29.1]], properties: { name: "Corridor A" } }];
    renderMenu({ onQueue, routes });

    fireEvent.click(screen.getByRole("button", { name: "RTE Route Following" }));
    fireEvent.change(screen.getByLabelText("Existing route on the map"), { target: { value: "r1" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    expect(onQueue.mock.calls[0][0].params).toEqual({ waypoints: [[41.0, 29.0], [41.1, 29.1]] });
  });

  it("hands a picked path-draw route's coordinates straight to onRequestPathDraw as existingWaypoints, skipping the map draw step", () => {
    const onRequestPathDraw = vi.fn();
    const taxiRoutes = [{ id: "tx1", coordinates: [[41.0, 29.0], [41.05, 29.05]], properties: { name: "Runway taxi" } }];
    renderMenu({ onRequestPathDraw, taxiRoutes });

    fireEvent.click(screen.getByRole("button", { name: "TXI Taxi" }));
    expect(screen.queryByRole("button", { name: "Use selected route" })).toBeNull();

    fireEvent.change(screen.getByLabelText("Existing route on the map"), { target: { value: "tx1" } });
    fireEvent.click(screen.getByRole("button", { name: "Use selected route" }));

    expect(onRequestPathDraw).toHaveBeenCalledTimes(1);
    const request = onRequestPathDraw.mock.calls[0][0];
    expect(request.commandType).toBe("TAXI");
    expect(request.existingWaypoints).toEqual([[41.0, 29.0], [41.05, 29.05]]);
  });

  it("only offers a TAXI command's own routes, not TAKEOFF's or CLIMB's", () => {
    renderMenu({
      taxiRoutes: [{ id: "tx1", coordinates: [[1, 1]], properties: { name: "Taxi route" } }],
      takeoffRoutes: [{ id: "tk1", coordinates: [[2, 2]], properties: { name: "Takeoff route" } }],
    });

    fireEvent.click(screen.getByRole("button", { name: "TXI Taxi" }));
    const select = screen.getByLabelText("Existing route on the map");
    const optionLabels = [...select.querySelectorAll("option")].map(option => option.textContent);
    expect(optionLabels).toEqual(["— None, draw a new path —", "Taxi route"]);
  });
});
