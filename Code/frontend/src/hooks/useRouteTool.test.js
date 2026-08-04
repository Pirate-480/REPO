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

  it("deduplicates Fleet and MAVLink aliases before preliminary planning", async () => {
    const sendRoute = vi.fn().mockResolvedValue({ ok: true });
    const selection = {
      selectedRef: { current: new Set(["aircraft-1", 1, 2]) },
      clearSelection: vi.fn(),
    };
    const drawingStore = {
      drawings: [],
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    };
    const configuredAircraft = [
      { id: "aircraft-1", properties: { systemId: 1 } },
      { id: "aircraft-2", properties: { systemId: 2 } },
    ];
    const { result } = renderHook(() => useRouteTool({
      drawingStore,
      interactionMode: "NORMAL",
      toggle: vi.fn(),
      setInteractionMode: vi.fn(),
      engine: {
        sendRoute,
        fleetStore: { getByType: () => configuredAircraft },
      },
      selection,
      formationRef: { current: "V" },
      notify: vi.fn(),
      geometryMode: "GEODESIC",
      enforceBoundaryRules: false,
      missionConstraints: {
        checkpointMode: "PASS_THROUGH",
        checkpointCaptureRadiusM: 250,
        missionCeilingMsl: null,
      },
    }));

    await act(async () => {
      await result.current.sendToSelection([[40.9, 28.8], [41.0, 29.0]]);
    });

    expect(backend.planMission).toHaveBeenCalledWith(expect.objectContaining({
      N: 2,
      client_aircraft_ids: ["aircraft-1", "aircraft-2"],
    }));
  });
});

// Taxi/Takeoff/Climb reuse this SAME hook (see the file's commandType
// comment) instead of the old, non-persisted GroundPhaseDrawLayer/
// useGroundPhaseTool mechanism — these tests cover the parts that differ
// from plain Route (persistence tag, direct dispatch vs staging, item
// isolation between command types sharing the drawingStore "route" type).
describe("useRouteTool commandType (Taxi/Takeoff/Climb sharing Route's mechanism)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeSelection(ids = [1]) {
    return { selectedRef: { current: new Set(ids) }, clearSelection: vi.fn() };
  }

  it("tags a saved drawing with its commandType on finish", async () => {
    const drawingStore = { drawings: [], add: vi.fn(), update: vi.fn(), remove: vi.fn() };
    const engine = { sendTaxi: vi.fn().mockResolvedValue({ ok: true }) };
    const { result } = renderHook(() => useRouteTool({
      drawingStore, interactionMode: "DRAW_TAXI", toggle: vi.fn(), setInteractionMode: vi.fn(),
      engine, selection: makeSelection(), formationRef: { current: "NONE" }, notify: vi.fn(),
      geometryMode: "GEODESIC", enforceBoundaryRules: false,
      commandType: "TAXI", interactionModeKey: "DRAW_TAXI",
    }));

    await act(async () => {
      await result.current.onFinish([[40.9, 28.8], [40.95, 28.85]]);
    });

    expect(drawingStore.add).toHaveBeenCalledWith(
      "route",
      [[40.9, 28.8], [40.95, 28.85]],
      expect.objectContaining({ commandType: "TAXI" }),
    );
  });

  it("Taxi dispatches directly via engine.sendTaxi, skipping the backend pre-planning Route uses", async () => {
    const drawingStore = { drawings: [], add: vi.fn(), update: vi.fn(), remove: vi.fn() };
    const sendTaxi = vi.fn().mockResolvedValue({ ok: true });
    const selection = makeSelection();
    const { result } = renderHook(() => useRouteTool({
      drawingStore, interactionMode: "DRAW_TAXI", toggle: vi.fn(), setInteractionMode: vi.fn(),
      engine: { sendTaxi }, selection, formationRef: { current: "NONE" }, notify: vi.fn(),
      geometryMode: "GEODESIC", enforceBoundaryRules: false,
      commandType: "TAXI", interactionModeKey: "DRAW_TAXI",
    }));

    await act(async () => {
      await result.current.onFinish([[40.9, 28.8], [40.95, 28.85]]);
    });

    expect(backend.planMission).not.toHaveBeenCalled();
    expect(sendTaxi).toHaveBeenCalledWith(
      [[40.9, 28.8], [40.95, 28.85]], selection.selectedRef.current, "NONE", expect.any(Object),
    );
    expect(selection.clearSelection).toHaveBeenCalled();
  });

  it("Takeoff/Climb persist the drawing but hand off to onPathReady instead of dispatching", async () => {
    const drawingStore = { drawings: [], add: vi.fn(), update: vi.fn(), remove: vi.fn() };
    const sendTakeoff = vi.fn();
    const onPathReady = vi.fn();
    const { result } = renderHook(() => useRouteTool({
      drawingStore, interactionMode: "DRAW_TAKEOFF", toggle: vi.fn(), setInteractionMode: vi.fn(),
      engine: { sendTakeoff }, selection: makeSelection(), formationRef: { current: "NONE" }, notify: vi.fn(),
      geometryMode: "GEODESIC", enforceBoundaryRules: false,
      commandType: "TAKEOFF", interactionModeKey: "DRAW_TAKEOFF", onPathReady,
    }));

    await act(async () => {
      await result.current.onFinish([[40.9, 28.8], [40.95, 28.85]]);
    });

    expect(drawingStore.add).toHaveBeenCalled();
    expect(onPathReady).toHaveBeenCalledWith([[40.9, 28.8], [40.95, 28.85]]);
    expect(sendTakeoff).not.toHaveBeenCalled();
  });

  it("dispatchOverride replaces the default engine dispatch (Taxi scheduled via the Timeline)", async () => {
    const drawingStore = { drawings: [], add: vi.fn(), update: vi.fn(), remove: vi.fn() };
    const sendTaxi = vi.fn().mockResolvedValue({ ok: true });
    const dispatchOverride = vi.fn().mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useRouteTool({
      drawingStore, interactionMode: "DRAW_TAXI", toggle: vi.fn(), setInteractionMode: vi.fn(),
      engine: { sendTaxi }, selection: makeSelection(), formationRef: { current: "NONE" }, notify: vi.fn(),
      geometryMode: "GEODESIC", enforceBoundaryRules: false,
      commandType: "TAXI", interactionModeKey: "DRAW_TAXI", dispatchOverride,
    }));

    await act(async () => {
      await result.current.onFinish([[40.9, 28.8], [40.95, 28.85]]);
    });

    expect(dispatchOverride).toHaveBeenCalled();
    expect(sendTaxi).not.toHaveBeenCalled();
  });

  it("items only include drawings tagged with this instance's own commandType", () => {
    const drawingStore = {
      drawings: [
        { id: "route-1", type: "route", coordinates: [], properties: { commandType: "TAXI" } },
        { id: "route-2", type: "route", coordinates: [], properties: { commandType: "CLIMB" } },
        { id: "route-3", type: "route", coordinates: [], properties: {} },
      ],
      add: vi.fn(), update: vi.fn(), remove: vi.fn(),
    };
    const { result: taxiResult } = renderHook(() => useRouteTool({
      drawingStore, interactionMode: "NORMAL", toggle: vi.fn(), setInteractionMode: vi.fn(),
      engine: {}, selection: makeSelection(), formationRef: { current: "NONE" }, notify: vi.fn(),
      geometryMode: "GEODESIC", enforceBoundaryRules: false,
      commandType: "TAXI", interactionModeKey: "DRAW_TAXI",
    }));
    const { result: plainResult } = renderHook(() => useRouteTool({
      drawingStore, interactionMode: "NORMAL", toggle: vi.fn(), setInteractionMode: vi.fn(),
      engine: {}, selection: makeSelection(), formationRef: { current: "NONE" }, notify: vi.fn(),
      geometryMode: "GEODESIC", enforceBoundaryRules: false,
    }));

    expect(taxiResult.current.items.map(d => d.id)).toEqual(["route-1"]);
    expect(plainResult.current.items.map(d => d.id)).toEqual(["route-3"]);
  });
});
