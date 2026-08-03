import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import TakeoffBehaviorModal from "./TakeoffBehaviorModal.jsx";

afterEach(cleanup);

const POINTS = [[40.9, 28.8], [40.901, 28.801]];

describe("TakeoffBehaviorModal", () => {
  it("renders nothing without at least two drawn points", () => {
    const { container } = render(
      <TakeoffBehaviorModal points={[[40.9, 28.8]]} selectedAircraft={[]} onConfirm={() => {}} onClose={() => {}} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("defaults to LOITER and confirms with a null cruise altitude", () => {
    const onConfirm = vi.fn();
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[{ id: 1 }]} onConfirm={onConfirm} onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: /send takeoff/i }));

    expect(onConfirm).toHaveBeenCalledWith("LOITER", null);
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

    expect(onConfirm).toHaveBeenCalledWith("CLIMB_THEN_LOITER", 850);
  });

  it("calls onClose when the close button is clicked", () => {
    const onClose = vi.fn();
    render(<TakeoffBehaviorModal points={POINTS} selectedAircraft={[]} onConfirm={() => {}} onClose={onClose} />);

    fireEvent.click(screen.getByLabelText(/Close post-takeoff behavior/i));

    expect(onClose).toHaveBeenCalled();
  });
});
