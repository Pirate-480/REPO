import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodedFrame, globalPositionMessage } from "../test/mavlinkFixtures.js";

vi.mock("../services/TelemetrySocket.js", () => ({
  WS_STATUS: {
    IDLE: "IDLE",
    CONNECTING: "CONNECTING",
    OPEN: "OPEN",
    RECONNECTING: "RECONNECTING",
    CLOSED: "CLOSED",
    FAILED: "FAILED",
  },
  createTelemetrySocket: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn(), send: vi.fn() })),
}));

import { useTelemetrySocket } from "./useTelemetrySocket.js";
import { createTelemetrySocket } from "../services/TelemetrySocket.js";

function latestCallbacks() {
  return createTelemetrySocket.mock.calls.at(-1)?.[1];
}

describe("useTelemetrySocket", () => {
  afterEach(() => {
    createTelemetrySocket.mockClear();
    vi.restoreAllMocks();
  });

  it("does not create a transport while inactive", () => {
    renderHook(() => useTelemetrySocket(false));
    expect(createTelemetrySocket).not.toHaveBeenCalled();
  });

  it("merges decoded MAVLink messages and publishes a fleet version", () => {
    const { result } = renderHook(() => useTelemetrySocket(true));
    const version = result.current.fleetVersion;
    act(() => latestCallbacks().onMessages([decodedFrame(globalPositionMessage())]));
    expect(result.current.acRef.current).toHaveLength(1);
    expect(result.current.acRef.current[0].currentCoords).toEqual([40.9769, 28.8146]);
    expect(result.current.fleetVersion).toBe(version + 1);
  });

  it("keeps the previous fleet when an invalid batch is rejected", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useTelemetrySocket(true));
    act(() => latestCallbacks().onMessages([decodedFrame(globalPositionMessage())]));
    act(() => latestCallbacks().onMessages(null));
    expect(errorSpy).toHaveBeenCalled();
    expect(result.current.acRef.current).toHaveLength(1);
  });

  it("clears local telemetry without generating replacement aircraft", () => {
    const { result } = renderHook(() => useTelemetrySocket(true));
    act(() => latestCallbacks().onMessages([decodedFrame(globalPositionMessage())]));
    const version = result.current.fleetVersion;
    act(() => result.current.clearTelemetryCache());
    expect(result.current.acRef.current).toEqual([]);
    expect(result.current.fleetVersion).toBe(version + 1);
  });

  it("keeps every command visible but reports unavailable without authorization", async () => {
    const { result } = renderHook(() => useTelemetrySocket(true));
    let response;
    await act(async () => { response = await result.current.sendRTB(new Set([1])); });
    expect(response).toMatchObject({ ok: false, acknowledged: false });
    expect(result.current.commandCapabilities.rtb).toBe(false);
    expect(result.current.alertLogRef.current.at(-1).msg).toContain("Return to base unavailable");
  });

  it("caps blackboxRef.current.alerts instead of growing it unboundedly", async () => {
    const { result } = renderHook(() => useTelemetrySocket(true));
    // Seed the buffer right at its cap (BLACKBOX_ALERT_MAX = 5_000) with
    // synthetic entries, then push one real alert through the public API.
    result.current.blackboxRef.current.alerts = Array.from(
      { length: 5000 },
      (_, i) => ({ id: `seed:${i}` }),
    );
    await act(async () => { await result.current.sendRTB(new Set([1])); });
    const alerts = result.current.blackboxRef.current.alerts;
    expect(alerts).toHaveLength(5000);
    expect(alerts[0].id).toBe("seed:1"); // oldest entry (seed:0) evicted
    expect(alerts.at(-1).msg).toContain("Return to base unavailable"); // newest kept
  });
});
