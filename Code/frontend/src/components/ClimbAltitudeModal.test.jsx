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

  it("computes the target as current altitude + climb amount and confirms with both, plus a derived climb speed", () => {
    const onConfirm = vi.fn();
    render(<ClimbAltitudeModal points={POINTS} selectedAircraft={[{ id: 1 }]} currentAltitudeM={1000} onConfirm={onConfirm} onClose={() => {}} />);

    // ~100m over ~734m horizontal ≈ 7.7°, well within the 15° cap.
    fireEvent.change(screen.getByDisplayValue("300"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: /send climb/i }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const [start, target, climbSpeedMps] = onConfirm.mock.calls[0];
    expect(start).toBe(1000);
    expect(target).toBe(1100);
    expect(climbSpeedMps).toBeCloseTo(14.33, 1);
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
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0]).toBe(1000);
    expect(onConfirm.mock.calls[0][1]).toBe(1100);
  });

  // Regression coverage for item 4: climb speed must actually respond to
  // the drawn route's own geometry, not just be a fixed cruise value on
  // every Climb dispatch — see ClimbAltitudeModal.jsx#computeClimbSpeedMps.
  describe("climb speed reflects route geometry", () => {
    it("shows the derived climb speed in the modal body", () => {
      render(<ClimbAltitudeModal points={POINTS} selectedAircraft={[]} currentAltitudeM={1000} onConfirm={() => {}} onClose={() => {}} />);
      fireEvent.change(screen.getByDisplayValue("300"), { target: { value: "100" } });
      expect(screen.getByText("Climb Speed")).toBeTruthy();
      expect(screen.getByText(/14\.3 m\/s/)).toBeTruthy();
    });

    it("never exceeds cruise speed and never drops below the configured floor", () => {
      const onConfirm = vi.fn();
      render(<ClimbAltitudeModal points={POINTS} selectedAircraft={[]} currentAltitudeM={1000} onConfirm={onConfirm} onClose={() => {}} />);
      fireEvent.change(screen.getByDisplayValue("300"), { target: { value: "100" } });
      fireEvent.click(screen.getByRole("button", { name: /send climb/i }));
      const climbSpeedMps = onConfirm.mock.calls[0][2];
      expect(climbSpeedMps).toBeGreaterThan(0);
      expect(climbSpeedMps).toBeLessThanOrEqual(25);
    });

    it("a steeper required climb angle yields a lower climb speed than a gentler one over the same path", () => {
      const gentle = vi.fn();
      const { unmount } = render(<ClimbAltitudeModal points={POINTS} selectedAircraft={[]} currentAltitudeM={1000} onConfirm={gentle} onClose={() => {}} />);
      fireEvent.change(screen.getByDisplayValue("300"), { target: { value: "20" } }); // shallow angle
      fireEvent.click(screen.getByRole("button", { name: /send climb/i }));
      unmount();

      const steep = vi.fn();
      render(<ClimbAltitudeModal points={POINTS} selectedAircraft={[]} currentAltitudeM={1000} onConfirm={steep} onClose={() => {}} />);
      fireEvent.change(screen.getByDisplayValue("300"), { target: { value: "180" } }); // steeper, still feasible (<15°)
      fireEvent.click(screen.getByRole("button", { name: /send climb/i }));

      expect(steep.mock.calls[0][2]).toBeLessThan(gentle.mock.calls[0][2]);
    });

    it("more intermediate waypoints over the same path yield a lower (or equal) climb speed", () => {
      const twoPoint = vi.fn();
      const { unmount } = render(<ClimbAltitudeModal points={POINTS} selectedAircraft={[]} currentAltitudeM={1000} onConfirm={twoPoint} onClose={() => {}} />);
      fireEvent.change(screen.getByDisplayValue("300"), { target: { value: "100" } });
      fireEvent.click(screen.getByRole("button", { name: /send climb/i }));
      unmount();

      const midpoint = [40.9772, 28.80925];
      const threePoint = vi.fn();
      render(<ClimbAltitudeModal points={[POINTS[0], midpoint, POINTS[1]]} selectedAircraft={[]} currentAltitudeM={1000} onConfirm={threePoint} onClose={() => {}} />);
      fireEvent.change(screen.getByDisplayValue("300"), { target: { value: "100" } });
      fireEvent.click(screen.getByRole("button", { name: /send climb/i }));

      expect(threePoint.mock.calls[0][2]).toBeLessThanOrEqual(twoPoint.mock.calls[0][2]);
    });
  });
});
