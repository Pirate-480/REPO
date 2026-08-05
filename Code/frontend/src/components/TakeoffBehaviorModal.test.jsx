import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import TakeoffBehaviorModal from "./TakeoffBehaviorModal.jsx";

afterEach(cleanup);

const POINTS = [[40.9, 28.8], [40.901, 28.801]];
const THREE_POINTS = [[40.9, 28.8], [40.901, 28.801], [40.902, 28.802]];

describe("TakeoffBehaviorModal", () => {
  it("renders nothing without at least two drawn points", () => {
    const { container } = render(
      <TakeoffBehaviorModal points={[[40.9, 28.8]]} selectedAircraft={[]} onConfirm={() => {}} onClose={() => {}} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("defaults to LOITER, every point defaulted to GROUND, and confirms with a null cruise altitude", () => {
    const onConfirm = vi.fn();
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[{ id: 1 }]} onConfirm={onConfirm} onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: /send takeoff/i }));

    expect(onConfirm).toHaveBeenCalledWith("LOITER", null, ["GROUND"], false, null, null, null);
  });

  it("does not show a cruise-altitude input until Climb-then-loiter is selected", () => {
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[]} onConfirm={() => {}} onClose={() => {}} />);
    expect(screen.queryByText("Cruise Altitude (m MSL)")).toBeNull();

    fireEvent.click(screen.getByLabelText(/Climb further, then loiter/));

    expect(screen.queryByText("Cruise Altitude (m MSL)")).not.toBeNull();
  });

  it("disables Send Takeoff for Climb-then-loiter until a valid altitude is entered, then confirms with it", () => {
    const onConfirm = vi.fn();
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[]} onConfirm={onConfirm} onClose={() => {}} />);

    fireEvent.click(screen.getByLabelText(/Climb further, then loiter/));
    const sendButton = screen.getByRole("button", { name: /send takeoff/i });
    const altitudeInput = screen.getByDisplayValue("600");

    fireEvent.change(altitudeInput, { target: { value: "" } });
    expect(sendButton.disabled).toBe(true);

    fireEvent.change(altitudeInput, { target: { value: "850" } });
    expect(sendButton.disabled).toBe(false);
    fireEvent.click(sendButton);

    expect(onConfirm).toHaveBeenCalledWith("CLIMB_THEN_LOITER", 850, ["GROUND"], false, null, null, null);
  });

  it("calls onClose when the close button is clicked", () => {
    const onClose = vi.fn();
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[]} onConfirm={() => {}} onClose={onClose} />);

    fireEvent.click(screen.getByLabelText(/Close post-takeoff behavior/i));

    expect(onClose).toHaveBeenCalled();
  });

  it("renders one stage row per point except the last (goal), never for a two-point path", () => {
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[]} onConfirm={() => {}} onClose={() => {}} />);
    // Exactly one intermediate point (Point 1) — the last drawn point is
    // always goal and never gets its own stage row.
    expect(screen.getByText("Point 1 (liftoff)")).toBeTruthy();
    expect(screen.queryByText("Point 2")).toBeNull();
  });

  it("always pins the first point to GROUND — its Ground button is disabled and stays selected", () => {
    render(<TakeoffBehaviorModal points={THREE_POINTS} selectedAircraft={[]} onConfirm={() => {}} onClose={() => {}} />);
    const groundButtons = screen.getAllByRole("button", { name: "Ground" });
    expect(groundButtons[0].disabled).toBe(true);
    expect(groundButtons[0].className).toContain("active");
  });

  it("toggling a later point to CLIMB cascades forward, and confirms the resulting stage array", () => {
    const onConfirm = vi.fn();
    render(<TakeoffBehaviorModal points={THREE_POINTS} selectedAircraft={[]} onConfirm={onConfirm} onClose={() => {}} />);

    // THREE_POINTS -> 2 intermediate points, so 2 Climb buttons (index 0 and 1).
    const climbButtons = screen.getAllByRole("button", { name: "Climb" });
    fireEvent.click(climbButtons[1]); // mark the LAST intermediate point (index 1) as CLIMB

    fireEvent.click(screen.getByRole("button", { name: /send takeoff/i }));
    expect(onConfirm).toHaveBeenCalledWith("LOITER", null, ["GROUND", "CLIMB"], false, null, null, null);
  });

  it("toggling an earlier point back to GROUND cascades backward over any CLIMB points before it", () => {
    const onConfirm = vi.fn();
    const fourPoints = [[40.9, 28.8], [40.901, 28.801], [40.902, 28.802], [40.903, 28.803]];
    render(<TakeoffBehaviorModal points={fourPoints} selectedAircraft={[]} onConfirm={onConfirm} onClose={() => {}} />);

    // 3 intermediate points (indices 0,1,2). Mark index 1 as CLIMB — cascades
    // forward, so indices 1 and 2 both become CLIMB (index 0 stays GROUND,
    // pinned).
    const climbButtons = screen.getAllByRole("button", { name: "Climb" });
    fireEvent.click(climbButtons[1]);

    // Now toggle index 2 back toward GROUND — cascades backward over indices
    // 0..2, leaving every stage GROUND again.
    const groundButtons = screen.getAllByRole("button", { name: "Ground" });
    fireEvent.click(groundButtons[2]);

    fireEvent.click(screen.getByRole("button", { name: /send takeoff/i }));
    expect(onConfirm).toHaveBeenCalledWith("LOITER", null, ["GROUND", "GROUND", "GROUND"], false, null, null, null);
  });

  it("resets stages to all-GROUND when the drawn points change (operator redraws the path)", () => {
    const onConfirm = vi.fn();
    const { rerender } = render(
      <TakeoffBehaviorModal points={THREE_POINTS} selectedAircraft={[]} onConfirm={onConfirm} onClose={() => {}} />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Climb" })[0]);

    const redrawnPoints = [[41.0, 29.0], [41.001, 29.001], [41.002, 29.002]];
    rerender(<TakeoffBehaviorModal points={redrawnPoints} selectedAircraft={[]} onConfirm={onConfirm} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /send takeoff/i }));

    expect(onConfirm).toHaveBeenCalledWith("LOITER", null, ["GROUND", "GROUND"], false, null, null, null);
  });

  it("disables Emergency Landing until at least one point is marked Climb", () => {
    // POINTS (2 total points) has only ONE intermediate stage, index 0 —
    // permanently pinned to GROUND (see the pinned-first-point test above),
    // so it can never become CLIMB. THREE_POINTS' index 1 is the first
    // stage that actually can.
    render(<TakeoffBehaviorModal points={THREE_POINTS} selectedAircraft={[]} onConfirm={() => {}} onClose={() => {}} />);
    const emergencyCheckbox = screen.getByRole("checkbox", { name: /Emergency landing/i });
    expect(emergencyCheckbox.disabled).toBe(true);

    fireEvent.click(screen.getAllByRole("button", { name: "Climb" })[1]);
    expect(emergencyCheckbox.disabled).toBe(false);
  });

  it("checking Emergency Landing hides post-takeoff behavior and confirms with a null behavior plus emergencyLanding=true", () => {
    const onConfirm = vi.fn();
    render(<TakeoffBehaviorModal points={THREE_POINTS} selectedAircraft={[]} onConfirm={onConfirm} onClose={() => {}} />);

    fireEvent.click(screen.getAllByRole("button", { name: "Climb" })[1]);
    fireEvent.click(screen.getByRole("checkbox", { name: /Emergency landing/i }));

    expect(screen.queryByText("Once the aircraft reaches cruise altitude")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /send takeoff/i }));
    expect(onConfirm).toHaveBeenCalledWith(null, null, ["GROUND", "CLIMB"], true, null, null, null);
  });

  it("un-checking the last Climb stage while Emergency Landing is on automatically unchecks it", () => {
    render(<TakeoffBehaviorModal points={THREE_POINTS} selectedAircraft={[]} onConfirm={() => {}} onClose={() => {}} />);

    // Index 0 is pinned to GROUND (its Climb button is disabled) — index 1
    // is the only one that can actually become CLIMB here.
    fireEvent.click(screen.getAllByRole("button", { name: "Climb" })[1]);
    const emergencyCheckbox = screen.getByRole("checkbox", { name: /Emergency landing/i });
    fireEvent.click(emergencyCheckbox);
    expect(emergencyCheckbox.checked).toBe(true);

    // Cascade index 1 back to GROUND — no CLIMB stage remains.
    fireEvent.click(screen.getAllByRole("button", { name: "Ground" })[1]);

    expect(emergencyCheckbox.checked).toBe(false);
    expect(emergencyCheckbox.disabled).toBe(true);
  });

  it("only shows the formation reform altitude field for a multi-aircraft, non-emergency-landing dispatch", () => {
    const { rerender } = render(
      <TakeoffBehaviorModal points={POINTS} selectedAircraft={[{ id: 1 }]} onConfirm={() => {}} onClose={() => {}} />,
    );
    expect(screen.queryByText(/Formation reform altitude/i)).toBeNull();

    rerender(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[{ id: 1 }, { id: 2 }]} onConfirm={() => {}} onClose={() => {}} />);
    expect(screen.queryByText(/Formation reform altitude/i)).not.toBeNull();
  });

  it("hides the formation reform altitude field once Emergency Landing is checked (no cruise formation to reform into)", () => {
    render(<TakeoffBehaviorModal points={THREE_POINTS} selectedAircraft={[{ id: 1 }, { id: 2 }]} onConfirm={() => {}} onClose={() => {}} />);
    expect(screen.queryByText(/Formation reform altitude/i)).not.toBeNull();

    fireEvent.click(screen.getAllByRole("button", { name: "Climb" })[1]);
    fireEvent.click(screen.getByRole("checkbox", { name: /Emergency landing/i }));

    expect(screen.queryByText(/Formation reform altitude/i)).toBeNull();
  });

  it("confirms with the entered formation reform altitude, or null when left blank", () => {
    const onConfirm = vi.fn();
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[{ id: 1 }, { id: 2 }]} onConfirm={onConfirm} onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: /send takeoff/i }));
    expect(onConfirm).toHaveBeenLastCalledWith("LOITER", null, ["GROUND"], false, null, null, null);

    fireEvent.change(screen.getByPlaceholderText(/Reform as soon as clear/i), { target: { value: "450" } });
    fireEvent.click(screen.getByRole("button", { name: /send takeoff/i }));
    expect(onConfirm).toHaveBeenLastCalledWith("LOITER", null, ["GROUND"], false, 450, null, null);
  });

  it("disables Send Takeoff for an invalid (non-positive) formation reform altitude", () => {
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[{ id: 1 }, { id: 2 }]} onConfirm={() => {}} onClose={() => {}} />);
    const sendButton = screen.getByRole("button", { name: /send takeoff/i });

    fireEvent.change(screen.getByPlaceholderText(/Reform as soon as clear/i), { target: { value: "-5" } });
    expect(sendButton.disabled).toBe(true);

    fireEvent.change(screen.getByPlaceholderText(/Reform as soon as clear/i), { target: { value: "450" } });
    expect(sendButton.disabled).toBe(false);
  });

  it("only shows runway batch size for a multi-aircraft dispatch, and defaults to sending everyone together", () => {
    const onConfirm = vi.fn();
    const { rerender } = render(
      <TakeoffBehaviorModal points={POINTS} selectedAircraft={[{ id: 1 }]} onConfirm={onConfirm} onClose={() => {}} />,
    );
    expect(screen.queryByText(/Runway batch size/i)).toBeNull();

    rerender(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[{ id: 1 }, { id: 2 }, { id: 3 }]} onConfirm={onConfirm} onClose={() => {}} />);
    expect(screen.queryByText(/Runway batch size/i)).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /send takeoff/i }));
    expect(onConfirm).toHaveBeenLastCalledWith("LOITER", null, ["GROUND"], false, null, null, null);
  });

  it("entering a batch size smaller than the selection confirms with batchSize and batchIntervalS", () => {
    const onConfirm = vi.fn();
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[{ id: 1 }, { id: 2 }, { id: 3 }]} onConfirm={onConfirm} onClose={() => {}} />);

    fireEvent.change(screen.getByPlaceholderText(/All 3 at once/i), { target: { value: "2" } });
    expect(screen.getByText(/2 batches of up to 2/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /send takeoff/i }));
    expect(onConfirm).toHaveBeenLastCalledWith("LOITER", null, ["GROUND"], false, null, 2, 30);
  });

  it("a batch size at or above the selection count does not activate batching", () => {
    const onConfirm = vi.fn();
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[{ id: 1 }, { id: 2 }, { id: 3 }]} onConfirm={onConfirm} onClose={() => {}} />);

    fireEvent.change(screen.getByPlaceholderText(/All 3 at once/i), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: /send takeoff/i }));
    expect(onConfirm).toHaveBeenLastCalledWith("LOITER", null, ["GROUND"], false, null, null, null);
  });

  it("disables Send Takeoff for an invalid batch size or interval", () => {
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[{ id: 1 }, { id: 2 }, { id: 3 }]} onConfirm={() => {}} onClose={() => {}} />);
    const sendButton = screen.getByRole("button", { name: /send takeoff/i });

    fireEvent.change(screen.getByPlaceholderText(/All 3 at once/i), { target: { value: "0" } });
    expect(sendButton.disabled).toBe(true);

    fireEvent.change(screen.getByPlaceholderText(/All 3 at once/i), { target: { value: "1.5" } });
    expect(sendButton.disabled).toBe(true);

    fireEvent.change(screen.getByPlaceholderText(/All 3 at once/i), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText(/Seconds between batches/i), { target: { value: "0" } });
    expect(sendButton.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText(/Seconds between batches/i), { target: { value: "15" } });
    expect(sendButton.disabled).toBe(false);
  });
});
