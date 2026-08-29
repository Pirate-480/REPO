import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, cleanup } from "@testing-library/react";

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("@proxy/consoleLogger.js", () => ({
  createConsoleLogger: () => ({ info, debug: vi.fn(), warning: vi.fn(), error: vi.fn(), critical: vi.fn() }),
}));

import { useResourceUsageLogger, classifyWindow } from "./useResourceUsageLogger.js";

// jsdom defaults document.visibilityState to "visible" with no OS-level
// backing — these helpers fake a real browser's Page Visibility API surface
// (both the property AND the event every visibility-aware consumer,
// including this hook, listens for) well enough to exercise the hook's
// visibility-aware branches.
function setVisibility(state) {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

function lastSnapshot() {
  const calls = info.mock.calls.filter(call => call[0] === "usage.snapshot");
  return calls.at(-1)?.[2];
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  info.mockClear();
  setVisibility("visible");
});

describe("useResourceUsageLogger", () => {
  it("logs browser hardware context once on mount, tagged with a sessionId", () => {
    renderHook(() => useResourceUsageLogger(1000));

    const hardwareCall = info.mock.calls.find(call => call[0] === "hardware.reported");
    expect(hardwareCall).toBeTruthy();
    expect(hardwareCall[2]).toHaveProperty("hardwareConcurrency");
    expect(hardwareCall[2]).toHaveProperty("userAgent");
    expect(typeof hardwareCall[2].sessionId).toBe("string");
    expect(hardwareCall[2].sessionId.length).toBeGreaterThan(0);
  });

  it("logs a periodic usage snapshot with an fps figure on each interval", () => {
    vi.useFakeTimers();
    renderHook(() => useResourceUsageLogger(1000));
    info.mockClear();

    vi.advanceTimersByTime(1000);

    const snapshot = lastSnapshot();
    expect(snapshot).toBeTruthy();
    expect(typeof snapshot.fps).toBe("number");
  });

  it("stops logging after unmount", () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useResourceUsageLogger(1000));
    unmount();
    info.mockClear();

    vi.advanceTimersByTime(5000);

    expect(info).not.toHaveBeenCalled();
  });

  it("reports status MEASURED with real fps/visibility metadata when the tab stayed visible the whole window", () => {
    vi.useFakeTimers();
    renderHook(() => useResourceUsageLogger(1000));
    info.mockClear();

    vi.advanceTimersByTime(1000);

    const snapshot = lastSnapshot();
    expect(snapshot.status).toBe("MEASURED");
    expect(snapshot.visibilityState).toBe("visible");
    expect(snapshot.visibleMs).toBeGreaterThan(900); // ~1000ms, minus float/measurement slop
    expect(typeof snapshot.fps).toBe("number");
  });

  it("reports status HIDDEN with fps: null instead of a misleading fps: 0 when the tab is hidden for the whole window", () => {
    // Root cause this fixes: a naive rAF-tick-counting fps metric reports
    // exactly 0 for a hidden tab (browsers suspend requestAnimationFrame
    // while hidden) — indistinguishable in the logs from a genuine
    // main-thread stall. This is the regression test for that fix.
    vi.useFakeTimers();
    setVisibility("hidden");
    renderHook(() => useResourceUsageLogger(1000));
    info.mockClear();

    vi.advanceTimersByTime(1000);

    const snapshot = lastSnapshot();
    expect(snapshot.status).toBe("HIDDEN");
    expect(snapshot.fps).toBeNull();
    expect(snapshot.visibilityState).toBe("hidden");
  });

  it("reports status PARTIAL_VISIBILITY when the tab is hidden for part of the window", () => {
    vi.useFakeTimers();
    renderHook(() => useResourceUsageLogger(1000));
    info.mockClear();

    vi.advanceTimersByTime(200); // visible for the first 200ms
    setVisibility("hidden");
    vi.advanceTimersByTime(700); // hidden for the middle 700ms
    setVisibility("visible");
    vi.advanceTimersByTime(100); // visible again for the last 100ms

    const snapshot = lastSnapshot();
    expect(snapshot.status).toBe("PARTIAL_VISIBILITY");
    expect(snapshot.visibleMs).toBeGreaterThan(250);
    expect(snapshot.visibleMs).toBeLessThan(400);
    expect(typeof snapshot.fps).toBe("number"); // still computed, over the visible portion only
  });

  it("gives two separate page loads (module instances) different sessionIds", async () => {
    vi.resetModules();
    const first = await import("./useResourceUsageLogger.js");
    vi.resetModules();
    const second = await import("./useResourceUsageLogger.js");

    const firstResult = renderHook(() => first.useResourceUsageLogger(1000));
    const firstId = info.mock.calls.find(call => call[0] === "hardware.reported")[2].sessionId;
    firstResult.unmount();
    info.mockClear();

    renderHook(() => second.useResourceUsageLogger(1000));
    const secondId = info.mock.calls.find(call => call[0] === "hardware.reported")[2].sessionId;

    expect(firstId).not.toBe(secondId);
  });
});

describe("classifyWindow", () => {
  const intervalMs = 30_000;

  it("classifies a near-zero-visible window as HIDDEN", () => {
    expect(classifyWindow({ visibleMs: 0, elapsedMs: intervalMs, intervalMs })).toEqual({ status: "HIDDEN", fps: null });
    expect(classifyWindow({ visibleMs: 100, elapsedMs: intervalMs, intervalMs }).status).toBe("HIDDEN");
  });

  it("classifies a fully-visible, on-schedule window as MEASURED", () => {
    expect(classifyWindow({ visibleMs: intervalMs, elapsedMs: intervalMs, intervalMs }).status).toBe("MEASURED");
  });

  it("classifies a partially-visible, on-schedule window as PARTIAL_VISIBILITY", () => {
    expect(classifyWindow({ visibleMs: intervalMs * 0.5, elapsedMs: intervalMs, intervalMs }).status).toBe("PARTIAL_VISIBILITY");
  });

  it("classifies a window whose interval fired far later than requested as TIMER_DELAYED", () => {
    // The tab's timers (setInterval, and by the same mechanism rAF) were
    // throttled or starved for part of this window — distinct from HIDDEN,
    // since this can happen while nominally visible (background timer
    // throttling policies, heavy main-thread contention, or a suspended OS
    // process).
    const elapsedMs = intervalMs * 2;
    expect(classifyWindow({ visibleMs: elapsedMs, elapsedMs, intervalMs }).status).toBe("TIMER_DELAYED");
  });
});
