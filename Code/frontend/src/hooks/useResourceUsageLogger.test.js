import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, cleanup } from "@testing-library/react";

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("@proxy/consoleLogger.js", () => ({
  createConsoleLogger: () => ({ info, debug: vi.fn(), warning: vi.fn(), error: vi.fn(), critical: vi.fn() }),
}));

import { useResourceUsageLogger } from "./useResourceUsageLogger.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  info.mockClear();
});

describe("useResourceUsageLogger", () => {
  it("logs browser hardware context once on mount", () => {
    renderHook(() => useResourceUsageLogger(1000));

    const hardwareCall = info.mock.calls.find(call => call[0] === "hardware.reported");
    expect(hardwareCall).toBeTruthy();
    expect(hardwareCall[2]).toHaveProperty("hardwareConcurrency");
    expect(hardwareCall[2]).toHaveProperty("userAgent");
  });

  it("logs a periodic usage snapshot with an fps figure on each interval", () => {
    vi.useFakeTimers();
    renderHook(() => useResourceUsageLogger(1000));
    info.mockClear();

    vi.advanceTimersByTime(1000);

    const snapshotCall = info.mock.calls.find(call => call[0] === "usage.snapshot");
    expect(snapshotCall).toBeTruthy();
    expect(snapshotCall[2]).toHaveProperty("fps");
    expect(typeof snapshotCall[2].fps).toBe("number");
  });

  it("stops logging after unmount", () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useResourceUsageLogger(1000));
    unmount();
    info.mockClear();

    vi.advanceTimersByTime(5000);

    expect(info).not.toHaveBeenCalled();
  });
});
