import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import FormationBar from "./FormationBar.jsx";
import RouteDetailsPanel from "./RouteDetailsPanel.jsx";

afterEach(cleanup);

const commandCapabilities = {
  route: true,
  target: true,
  editRoute: true,
  hold: true,
  rtb: true,
  swarmManagement: true,
};

function renderFormationBar(props = {}) {
  return render(
    <FormationBar
      selectedIds={new Set([1])}
      singleAc={null}
      activeFormation="NONE"
      onFormationChange={() => {}}
      onRTB={() => {}}
      onEditRoute={() => {}}
      onHold={() => {}}
      onClear={() => {}}
      onDisbandSwarm={() => {}}
      onOpenSwarmCreate={() => {}}
      diveEnabled={false}
      onToggleDive={() => {}}
      commandCapabilities={commandCapabilities}
      {...props}
    />,
  );
}

describe("mission constraint controls", () => {
  it("configures and clears the optional mission MSL ceiling", () => {
    const onChange = vi.fn();
    const { rerender } = renderFormationBar({ onMissionCeilingChange: onChange });

    fireEvent.click(screen.getByRole("button", { name: /MSL Ceiling/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Limit mission altitude" }));
    fireEvent.change(screen.getByLabelText("Mission ceiling MSL (m)"), {
      target: { value: "1200" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenLastCalledWith(1200);

    rerender(
      <FormationBar
        selectedIds={new Set([1])}
        singleAc={null}
        activeFormation="NONE"
        onFormationChange={() => {}}
        onRTB={() => {}}
        onEditRoute={() => {}}
        onHold={() => {}}
        onClear={() => {}}
        onDisbandSwarm={() => {}}
        onOpenSwarmCreate={() => {}}
        diveEnabled={false}
        onToggleDive={() => {}}
        commandCapabilities={commandCapabilities}
        missionCeilingMsl={1200}
        onMissionCeilingChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /MSL ≤ 1200 m/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Limit mission altitude" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("persists route checkpoint settings and passes them into dispatch", () => {
    const onSave = vi.fn();
    const onSendToSelection = vi.fn();
    const route = {
      id: "route-1",
      coordinates: [[40.9, 28.8], [41.0, 29.0]],
      properties: {
        name: "Route A",
        altitudesM: [0, 0],
        checkpointMode: "PASS_THROUGH",
        checkpointCaptureRadiusM: 250,
      },
    };
    render(
      <RouteDetailsPanel
        route={route}
        onSave={onSave}
        onDelete={() => {}}
        onClose={() => {}}
        selCount={2}
        onSendToSelection={onSendToSelection}
      />,
    );

    expect(screen.getByRole("option", { name: "Smooth pass-through" }).selected).toBe(true);
    fireEvent.change(screen.getByLabelText("Checkpoint capture radius (m)"), {
      target: { value: "375" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Send Selected UAVs to This Route/ }));

    const expectedConstraints = {
      checkpointMode: "PASS_THROUGH",
      checkpointCaptureRadiusM: 375,
    };
    expect(onSave).toHaveBeenCalledWith("route-1", { properties: expectedConstraints });
    // Each waypoint's configured ALT MSL (route.properties.altitudesM) must
    // travel alongside its position as [lat, lng, altitude] — previously
    // this sent bare route.coordinates, silently discarding the configured
    // altitude before it ever reached dispatchToBackend.
    expect(onSendToSelection).toHaveBeenCalledWith(
      [[40.9, 28.8, 0], [41.0, 29.0, 0]],
      expectedConstraints,
    );
  });

  it("blocks a route dispatch when capture radius is zero", () => {
    const onSendToSelection = vi.fn();
    render(
      <RouteDetailsPanel
        route={{
          id: "route-2",
          coordinates: [[40.9, 28.8], [41.0, 29.0]],
          properties: { name: "", altitudesM: [0, 0] },
        }}
        onSave={() => {}}
        onDelete={() => {}}
        onClose={() => {}}
        selCount={1}
        onSendToSelection={onSendToSelection}
      />,
    );
    fireEvent.change(screen.getByLabelText("Checkpoint capture radius (m)"), {
      target: { value: "0" },
    });
    expect(screen.getByText(/must be at least 1 m/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Send Selected UAVs to This Route/ }).disabled).toBe(true);
    expect(onSendToSelection).not.toHaveBeenCalled();
  });
});
