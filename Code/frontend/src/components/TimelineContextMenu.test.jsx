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
  it("queues LEAVE_SWARM with no coordinate/extra params", () => {
    const onQueue = vi.fn();
    renderMenu({ onQueue });

    fireEvent.click(screen.getByRole("button", { name: "LEV Leaving Swarm" }));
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

  it("requires a swarm selection before JOIN_SWARM can be queued", () => {
    const onQueue = vi.fn();
    renderMenu({
      onQueue,
      aircraft: [...AIRCRAFT, { id: 42, name: "UAV-042", swarmId: 9 }],
    });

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

  it("lets TAXI be scheduled from an existing map route instead of drawing one", () => {
    const onRequestPathDraw = vi.fn();
    const taxiRoutes = [{ id: "route-1", coordinates: [[41.0, 29.0], [41.01, 29.01]], properties: { name: "Runway A" } }];
    renderMenu({ onRequestPathDraw, taxiRoutes });

    fireEvent.click(screen.getByRole("button", { name: "TXI Taxi" }));
    fireEvent.change(screen.getByLabelText("Existing route on the map"), { target: { value: "route-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Use selected route" }));

    expect(onRequestPathDraw).toHaveBeenCalledTimes(1);
    const request = onRequestPathDraw.mock.calls[0][0];
    expect(request.commandType).toBe("TAXI");
    expect(request.existingWaypoints).toBe(taxiRoutes[0].coordinates);
  });

  it("lets FOLLOW_ROUTE be filled from an existing map route", () => {
    const onQueue = vi.fn();
    const routes = [{ id: "route-9", coordinates: [[41.0, 29.0], [41.02, 29.03]], properties: { name: "Patrol Loop" } }];
    renderMenu({ onQueue, routes });

    fireEvent.click(screen.getByRole("button", { name: "RTE Route Following" }));
    fireEvent.change(screen.getByLabelText("Existing route on the map"), { target: { value: "route-9" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));

    expect(onQueue).toHaveBeenCalledTimes(1);
    const queued = onQueue.mock.calls[0][0];
    expect(queued.commandType).toBe("FOLLOW_ROUTE");
    expect(queued.params).toEqual({ waypoints: [[41.0, 29.0], [41.02, 29.03]] });
  });
});
