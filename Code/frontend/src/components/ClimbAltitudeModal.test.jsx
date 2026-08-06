import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ClimbAltitudeModal from "./ClimbAltitudeModal.jsx";

afterEach(cleanup);

// ~734m apart (same pair used throughout the backend tests).
const POINTS = [[40.9769, 28.8136], [40.9775, 28.8049]];

describe("ClimbAltitudeModal", () => {
  it("renders nothing without at least two path points", () => {
    const { container } = render(
      <ClimbAltitudeModal points={[[40.9, 28.8]]} selectedAircraft={[]} currentAltitudeM={300} onConfirm={() => {}} onClose={() => {}} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("shows Unknown and disables Send Climb when the current altitude isn't known", () => {
    render(<ClimbAltitudeModal points={POINTS} selectedAircraft={[]} currentAltitudeM={null} onConfirm={() => {}} onClose={() => {}} />);

    expect(screen.getByText("Unknown")).toBeTruthy();
    expect(screen.getByRole("button", { name: /send climb/i }).disabled).toBe(true);
  });

  it("computes the target as current altitude + climb amount and confirms with both", () => {
    const onConfirm = vi.fn();
    render(<ClimbAltitudeModal points={POINTS} selectedAircraft={[{ id: 1 }]} currentAltitudeM={1000} onConfirm={onConfirm} onClose={() => {}} />);

    // ~100m over ~734m horizontal ≈ 7.7°, well within the 15° cap.
    fireEvent.change(screen.getByDisplayValue("300"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: /send climb/i }));

    expect(onConfirm).toHaveBeenCalledWith(1000, 1100, null, null);
  });

  it("recomputes the target when the climb amount changes, and disables confirm for an infeasible angle", () => {
    const onConfirm = vi.fn();
    render(<ClimbAltitudeModal points={POINTS} selectedAircraft={[]} currentAltitudeM={1000} onConfirm={onConfirm} onClose={() => {}} />);
    const input = screen.getByDisplayValue("300");
    const sendButton = screen.getByRole("button", { name: /send climb/i });

    // ~734m horizontal, +5000m climb -> gamma way over the 15° feasibility cap.
    fireEvent.change(input, { target: { value: "5000" } });
    expect(sendButton.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "100" } });
    expect(sendButton.disabled).toBe(false);
    fireEvent.click(sendButton);
    expect(onConfirm).toHaveBeenCalledWith(1000, 1100, null, null);
  });

  it("passes optional target speed and climb rate limit through to onConfirm, and rejects an out-of-range rate limit", () => {
    const onConfirm = vi.fn();
    render(<ClimbAltitudeModal points={POINTS} selectedAircraft={[{ id: 1 }]} currentAltitudeM={1000} onConfirm={onConfirm} onClose={() => {}} />);
    const sendButton = screen.getByRole("button", { name: /send climb/i });

    // ~100m over ~734m horizontal ≈ 7.7°, well within the 15° cap — keeps
    // the button's disabled state driven only by the speed/rate fields below.
    fireEvent.change(screen.getByDisplayValue("300"), { target: { value: "100" } });
    fireEvent.change(screen.getByPlaceholderText("Cruise V_max"), { target: { value: "12" } });
    fireEvent.change(screen.getByPlaceholderText(/up to/i), { target: { value: "35" } });
    expect(sendButton.disabled).toBe(true); // 35 m/s exceeds CLIMB_MAX_RATE_LIMIT_MPS (30)

    fireEvent.change(screen.getByPlaceholderText(/up to/i), { target: { value: "5" } });
    expect(sendButton.disabled).toBe(false);
    fireEvent.click(sendButton);

    expect(onConfirm).toHaveBeenCalledWith(1000, 1100, 12, 5);
  });
});
