import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useRouteTool } from "./useRouteTool.js";

const backend = vi.hoisted(() => ({
  planMission: vi.fn(),
  waitForMissionReady: vi.fn(),
  fetchMissionRoute: vi.fn(),
  prefetchRouteCorridor: vi.fn(),
}));

vi.mock("@proxy/backendMissionClient.js", () => ({
  ...backend,
}));

describe("useRouteTool mission constraints", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    backend.planMission.mockResolvedValue({ missionId: "preplan-1" });
    backend.waitForMissionReady.mockResolvedValue();
    backend.fetchMissionRoute.mockResolvedValue([[40.9, 28.8], [41.0, 29.0]]);
    backend.prefetchRouteCorridor.mockResolvedValue();
  });

  it("propagates constraints through both preliminary planning and final route dispatch", async () => {
    const sendRoute = vi.fn().mockResolvedValue({ ok: true });
    const selection = {
      selectedRef: { current: new Set([1, 2]) },
      clearSelection: vi.fn(),
    };
    const drawingStore = {
      drawings: [],
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    };
    const missionConstraints = {
      checkpointMode: "PASS_THROUGH",
      checkpointCaptureRadiusM: 250,
      missionCeilingMsl: 1400,
    };
    const { result } = renderHook(() => useRouteTool({
      drawingStore,
      interactionMode: "NORMAL",
      toggle: vi.fn(),
      setInteractionMode: vi.fn(),
      engine: { sendRoute },
      selection,
      formationRef: { current: "V" },
      notify: vi.fn(),
      geometryMode: "GEODESIC",
      enforceBoundaryRules: false,
      missionConstraints,
    }));

    await act(async () => {
      await result.current.sendToSelection(
        [[40.9, 28.8], [41.0, 29.0]],
        { checkpointMode: "PASS_THROUGH", checkpointCaptureRadiusM: 375 },
      );
    });

    expect(backend.planMission).toHaveBeenCalledWith(expect.objectContaining({
      client_aircraft_ids: [1, 2],
      checkpoint_mode: "PASS_THROUGH",
      checkpoint_capture_radius_m: 375,
      mission_ceiling_msl: 1400,
    }));
    expect(sendRoute).toHaveBeenCalledWith(
      [[40.9, 28.8], [41.0, 29.0]],
      selection.selectedRef.current,
      "V",
      {
        checkpointMode: "PASS_THROUGH",
        checkpointCaptureRadiusM: 375,
        missionCeilingMsl: 1400,
      },
    );
  });
});
