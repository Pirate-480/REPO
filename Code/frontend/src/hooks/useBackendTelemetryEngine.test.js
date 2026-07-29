import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MavLinkProtocolV2 } from "node-mavlink";
import { common } from "mavlink-mappings";
import { useBackendTelemetryEngine } from "./useBackendTelemetryEngine.js";

const { GlobalPositionInt, WindCov } = common;

// Real MAVLink v2 serialize path — exercises the actual parser/decoder chain
// (MavlinkStreamParser -> DroneStateManager -> mergeFrame), not a mocked one,
// matching the precedent already set in Code/proxy/backendAdapter's own tests.
function encodeFrame(message, sysid, seq = 0) {
  return Buffer.from(new MavLinkProtocolV2(sysid, 1).serialize(message, seq));
}

function makeGlobalPositionInt(overrides = {}) {
  const msg = new GlobalPositionInt();
  Object.assign(msg, {
    timeBootMs: 0, lat: 409000000, lon: 288000000, alt: 500000, // 500m in mm
    relativeAlt: 500000, vx: 0, vy: 0, vz: 0, hdg: 9000,
    ...overrides,
  });
  return msg;
}

function makeWindCov(overrides = {}) {
  const msg = new WindCov();
  Object.assign(msg, {
    timeUsec: 0n, windX: 0, windY: 0, windZ: 0,
    varHoriz: 0, varVert: 0, windAlt: 0, horizAccuracy: 0, vertAccuracy: 0,
    ...overrides,
  });
  return msg;
}

class FakeWebSocket {
  constructor(url) {
    this.url = url;
    this.binaryType = null;
    this.closed = false;
    FakeWebSocket.instances.push(this);
  }
  close() { this.closed = true; this.onclose?.(); }
}
FakeWebSocket.instances = [];

function makeAircraftEntity(id, { systemId = null, position = [40.9, 28.8], assignedGcsId = null, enabled = true, name } = {}) {
  return { id, type: "aircraft", updatedAt: 0, position, properties: { systemId, assignedGcsId, enabled, name: name ?? id } };
}

function makeGcsEntity(id, position) {
  return { id, type: "gcs", updatedAt: 0, position, properties: {} };
}

function makeFleetStore(initialEntities = []) {
  let entities = [...initialEntities];
  const update = vi.fn((id, patch) => {
    entities = entities.map(e => e.id === id
      ? { ...e, ...patch, properties: { ...e.properties, ...patch.properties } }
      : e);
  });
  return {
    getByType: (type) => entities.filter(e => e.type === type),
    getById: (id) => entities.find(e => e.id === id) ?? null,
    update,
  };
}

function jsonResponse(body, ok = true, status = ok ? 200 : 400) {
  return Promise.resolve({ ok, status, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
}

// Minimal REST router covering exactly what the hook calls: POST /plan,
// GET /plan/status/{id} (always resolves READY on first poll unless a
// mission_id is listed in `failing`), GET /alarms/{id}, GET
// /plan/telemetry-extra/{id}, GET /plan/path-bytes/{id} (fire-and-forget,
// always 404 here — route polyline drawing isn't exercised by these tests).
function makeFetchMock({ failing = new Set(), alarmsById = {}, telemetryExtraById = {} } = {}) {
  const plannedPayloads = [];
  let missionCounter = 0;
  const fetchMock = vi.fn((url, options) => {
    const method = options?.method ?? "GET";
    if (url.endsWith("/plan") && method === "POST") {
      const payload = JSON.parse(options.body);
      plannedPayloads.push(payload);
      missionCounter += 1;
      const missionId = `mission-${missionCounter}`;
      return jsonResponse({ mission_id: missionId, status: "ACCEPTED" });
    }
    const statusMatch = url.match(/\/plan\/status\/([^/]+)$/);
    if (statusMatch) {
      const missionId = statusMatch[1];
      if (failing.has(missionId)) return jsonResponse({ mission_id: missionId, status: "FAILED: no route found" });
      return jsonResponse({ mission_id: missionId, status: "READY" });
    }
    const alarmsMatch = url.match(/\/alarms\/([^/]+)$/);
    if (alarmsMatch) return jsonResponse({ alarms: alarmsById[alarmsMatch[1]] ?? [] });
    const extraMatch = url.match(/\/plan\/telemetry-extra\/([^/]+)$/);
    if (extraMatch) return jsonResponse(telemetryExtraById[extraMatch[1]] ?? { aircraft: [], mission: {} });
    if (url.match(/\/plan\/path-bytes\//)) return jsonResponse({}, false, 404);
    return jsonResponse({}, false, 404);
  });
  return { fetchMock, plannedPayloads };
}

describe("useBackendTelemetryEngine", () => {
  let originalFetch;
  let originalWebSocket;

  beforeEach(() => {
    originalFetch = global.fetch;
    originalWebSocket = global.WebSocket;
    global.WebSocket = FakeWebSocket;
    FakeWebSocket.instances = [];
  });

  afterEach(() => {
    global.fetch = originalFetch;
    global.WebSocket = originalWebSocket;
    vi.restoreAllMocks();
  });

  it("auto-assigns and persists a systemId when dispatching an aircraft that has none yet", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: null, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    let response;
    await act(async () => {
      response = await result.current.sendToTarget([41.0, 29.0], new Set(["aircraft-1"]), "NONE");
    });

    expect(response.ok).toBe(true);
    expect(fleetStore.update).toHaveBeenCalledWith("aircraft-1", { properties: { systemId: 1 } });
    expect(plannedPayloads[0].N).toBe(1);
    expect(plannedPayloads[0].client_aircraft_ids).toEqual(["aircraft-1"]);
    expect(plannedPayloads[0].start).toEqual({ lat: 40.9, lon: 28.8, alt: 0, alt_reference: "AGL" });

    const ws = FakeWebSocket.instances.at(-1);
    act(() => {
      ws.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409500000 }), 1) });
    });

    expect(result.current.acRef.current).toHaveLength(1);
    expect(result.current.acRef.current[0].id).toBe(1); // the auto-assigned systemId, not the fleetStore string id
  });

  it("sends one planner slot when Fleet and MAVLink aliases select the same aircraft", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] }),
    ]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => {
      await result.current.sendToTarget(
        [41.0, 29.0],
        new Set(["aircraft-1", 1]),
        "NONE",
      );
    });

    expect(plannedPayloads[0].N).toBe(1);
    expect(plannedPayloads[0].client_aircraft_ids).toEqual(["aircraft-1"]);
  });

  it("adds checkpoint defaults and an optional MSL ceiling to every central dispatch payload", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] }),
    ]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };
    const constraints = {
      checkpointMode: "PASS_THROUGH",
      checkpointCaptureRadiusM: 325,
      missionCeilingMsl: 1200,
    };
    const { result } = renderHook(() => (
      useBackendTelemetryEngine(true, fleetStore, drawingsRef, constraints)
    ));

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE");
    });

    expect(plannedPayloads[0]).toMatchObject({
      checkpoint_mode: "PASS_THROUGH",
      checkpoint_capture_radius_m: 325,
      mission_ceiling_msl: 1200,
      command_type: "GOTO_POINT",
      N: 1,
      formation: "V",
    });
  });

  it("omits a cleared mission ceiling while retaining valid checkpoint defaults", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] }),
    ]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };
    const { result } = renderHook(() => useBackendTelemetryEngine(
      true,
      fleetStore,
      drawingsRef,
      { missionCeilingMsl: null },
    ));

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE");
    });

    expect(plannedPayloads[0].checkpoint_mode).toBe("PASS_THROUGH");
    expect(plannedPayloads[0].checkpoint_capture_radius_m).toBe(250);
    expect(plannedPayloads[0]).not.toHaveProperty("mission_ceiling_msl");
  });

  it("keeps centerOfMassRef as a live whole-fleet average of positioned aircraft", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9] }),
    ]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    // Before any telemetry: no positioned aircraft yet in acRef, so no average.
    expect(result.current.centerOfMassRef.current).toBeNull();

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1, 2]), "V");
    });
    const socket = FakeWebSocket.instances.at(-1);
    act(() => {
      socket.onmessage({ data: Buffer.concat([
        encodeFrame(makeGlobalPositionInt({ lat: 400000000, lon: 280000000 }), 1),
        encodeFrame(makeGlobalPositionInt({ lat: 420000000, lon: 300000000 }), 2),
      ]) });
    });

    expect(result.current.centerOfMassRef.current.lat).toBeCloseTo(41.0, 5);
    expect(result.current.centerOfMassRef.current.lon).toBeCloseTo(29.0, 5);
  });

  it("caps blackboxRef.current.alerts instead of growing it without bound (OOM regression)", async () => {
    // Root cause: pushAlert() used to blackboxRef.current.alerts.push(entry)
    // with NO cap at all (unlike alertLogRef, already capped at
    // ALERT_LOG_MAX) — an alarm condition that flaps (repeatedly triggers/
    // clears near its threshold) for a mission's entire runtime would mint
    // one new entry per flap and grow this array forever, a real OOM cause
    // during long multi-swarm missions. Pre-seeding near the real cap and
    // triggering one more push (rather than looping tens of thousands of
    // times through the full async dispatch path) keeps this test fast while
    // still exercising the exact splice(...) eviction logic.
    const fleetStore = makeFleetStore([{ id: "aircraft-2", type: "aircraft", updatedAt: 0, position: null, properties: { systemId: null } }]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    const BLACKBOX_ALERT_MAX = 20_000;
    result.current.blackboxRef.current.alerts = Array.from(
      { length: BLACKBOX_ALERT_MAX }, (_, i) => ({ msg: `seed-${i}`, type: "warning", timestamp: i }),
    );

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set(["aircraft-2"]), "NONE");
    });

    const alerts = result.current.blackboxRef.current.alerts;
    expect(alerts.length).toBe(BLACKBOX_ALERT_MAX); // capped, not 20_001
    expect(alerts[alerts.length - 1].msg).toContain("unavailable for dispatch"); // newest entry survives
    expect(alerts[0].msg).not.toBe("seed-0"); // oldest seed entry evicted, not the newest data
  });

  it("rejects dispatch for an aircraft with no configured position, without calling the backend", async () => {
    const fleetStore = makeFleetStore([{ id: "aircraft-2", type: "aircraft", updatedAt: 0, position: null, properties: { systemId: null } }]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    let response;
    await act(async () => {
      response = await result.current.sendToTarget([41.0, 29.0], new Set(["aircraft-2"]), "NONE");
    });

    expect(response.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.alertLogRef.current.some(a => a.msg.includes("no position configured"))).toBe(true);
  });

  it("live mid-flight redirect: B's mission is undisturbed when A alone is redirected", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9] }),
    ]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    // Dispatch A+B together under one mission.
    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1, 2]), "V");
    });
    const firstSocket = FakeWebSocket.instances.at(-1);
    act(() => {
      firstSocket.onmessage({ data: Buffer.concat([
        encodeFrame(makeGlobalPositionInt({ lat: 409100000 }), 1),
        encodeFrame(makeGlobalPositionInt({ lat: 409200000 }), 2),
      ]) });
    });
    expect(result.current.acRef.current).toHaveLength(2);

    // Redirect only A elsewhere — a second mission is planned.
    await act(async () => {
      await result.current.sendToTarget([42.0, 30.0], new Set([1]), "NONE");
    });
    const secondSocket = FakeWebSocket.instances.at(-1);
    expect(secondSocket).not.toBe(firstSocket);

    // Before the new mission's first frame arrives, A should still show its
    // OLD position (no jump) — the old mission's frames for A still apply
    // since ownership hasn't flipped yet.
    act(() => {
      firstSocket.onmessage({ data: Buffer.concat([
        encodeFrame(makeGlobalPositionInt({ lat: 409150000 }), 1),
        encodeFrame(makeGlobalPositionInt({ lat: 409250000 }), 2),
      ]) });
    });
    const aBeforeHandoff = result.current.acRef.current.find(ac => ac.id === 1);
    expect(aBeforeHandoff.currentCoords[0]).toBeCloseTo(40.915, 5);

    // New mission's first frame arrives — ownership flips for A.
    act(() => {
      secondSocket.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 420000000 }), 1) });
    });
    const aAfterHandoff = result.current.acRef.current.find(ac => ac.id === 1);
    expect(aAfterHandoff.currentCoords[0]).toBeCloseTo(42.0, 4);

    // B is untouched by any of this — still tracking the FIRST mission.
    act(() => {
      firstSocket.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409300000 }), 2) });
    });
    const b = result.current.acRef.current.find(ac => ac.id === 2);
    expect(b.currentCoords[0]).toBeCloseTo(40.93, 4);

    // A's old-mission frames must now be ignored (ownership has moved on).
    act(() => {
      firstSocket.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 499999999 }), 1) });
    });
    const aStillNew = result.current.acRef.current.find(ac => ac.id === 1);
    expect(aStillNew.currentCoords[0]).toBeCloseTo(42.0, 4);
  });

  it("closes the OLD mission's socket when ALL of its aircraft are redirected elsewhere (no zombie mission left running)", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9] }),
    ]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    // Dispatch A+B together under one mission and let ownership settle.
    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1, 2]), "V");
    });
    const firstSocket = FakeWebSocket.instances.at(-1);
    act(() => {
      firstSocket.onmessage({ data: Buffer.concat([
        encodeFrame(makeGlobalPositionInt({ lat: 409100000 }), 1),
        encodeFrame(makeGlobalPositionInt({ lat: 409200000 }), 2),
      ]) });
    });
    expect(firstSocket.closed).toBe(false);

    // Redirect BOTH aircraft away in one go — the first mission now has
    // nothing left to fly. Without the fix, nothing ever calls .close() on
    // firstSocket: it (and the backend SwarmEngine/simulation behind it)
    // would keep running forever, one zombie mission per full-swarm
    // redirect — the actual mechanism behind the reported OOM after
    // sustained multi-swarm operation.
    await act(async () => {
      await result.current.sendToTarget([42.0, 30.0], new Set([1, 2]), "V");
    });

    expect(firstSocket.closed).toBe(true);
  });

  it("rolls back cleanly on a /plan failure and pushes a danger alert", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    global.fetch = vi.fn(async (url, options) => {
      if (url.endsWith("/plan") && options?.method === "POST") {
        return jsonResponse({ detail: "No route found" }, false);
      }
      return jsonResponse({}, false, 404);
    });
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    let response;
    await act(async () => {
      response = await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE");
    });

    expect(response.ok).toBe(false);
    expect(response.error).toContain("No route found");
    expect(result.current.alertLogRef.current.at(-1).type).toBe("danger");
    // No lingering dispatch — the same aircraft can be dispatched again immediately.
    expect(result.current.acRef.current).toHaveLength(0);
  });

  it("dedups repeated alarm polls — a newly-active alarm appears exactly once in alertLogRef", async () => {
    vi.useFakeTimers();
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock } = makeFetchMock({
      alarmsById: {
        "mission-1": [{ id: "alarm-1", code: "LOW_BATTERY", message: "Battery low", severity: "warning", timestamp: 0, active: true, aircraftId: 1 }],
      },
    });
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE");
    });

    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });

    const alarmEntries = result.current.alertLogRef.current.filter(a => a.msg === "Battery low");
    expect(alarmEntries).toHaveLength(1);
    vi.useRealTimers();
  });

  it("RTB with a selection spanning two different GCS assignments issues two separate /plan calls", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8], assignedGcsId: "gcs-north" }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9], assignedGcsId: "gcs-south" }),
      makeGcsEntity("gcs-north", [41.5, 28.8]),
      makeGcsEntity("gcs-south", [40.0, 28.8]),
    ]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    let response;
    await act(async () => {
      response = await result.current.sendRTB(new Set([1, 2]));
    });

    expect(response.ok).toBe(true);
    expect(plannedPayloads).toHaveLength(2);
    const goals = plannedPayloads.map(p => [p.goal.lat, p.goal.lon]).sort((a, b) => a[0] - b[0]);
    expect(goals[0]).toEqual([40.0, 28.8]);
    expect(goals[1]).toEqual([41.5, 28.8]);
  });

  it("rejects RTB for an aircraft with no assigned GCS", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8], assignedGcsId: null })]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    let response;
    await act(async () => {
      response = await result.current.sendRTB(new Set([1]));
    });

    expect(response.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.alertLogRef.current.at(-1).msg).toContain("no assigned GCS");
  });

  it("only sends zones within the route's bounding box as restricted_areas", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const nearbyZone = {
      type: "zone", properties: { zoneKind: "RESTRICTED", name: "Nearby" },
      coordinates: [[40.95, 28.85], [40.96, 28.85], [40.96, 28.86], [40.95, 28.86]],
    };
    const farZone = {
      type: "zone", properties: { zoneKind: "RESTRICTED", name: "Far" },
      coordinates: [[10, 10], [10, 11], [11, 11], [11, 10]],
    };
    const drawingsRef = { current: [nearbyZone, farZone] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE");
    });

    const restrictedAreas = plannedPayloads[0].restricted_areas;
    expect(restrictedAreas).toHaveLength(1);
    expect(restrictedAreas[0].properties.name).toBe("Nearby");
  });

  it("converts altitude from meters (backend wire format) to feet for display", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE");
    });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => {
      // alt is in millimeters over the wire (MAVLink GLOBAL_POSITION_INT) —
      // DroneStateManager converts to meters (alt/1000); 600000mm = 600m.
      ws.onmessage({ data: encodeFrame(makeGlobalPositionInt({ alt: 600000, relativeAlt: 600000 }), 1) });
    });

    const ac = result.current.acRef.current[0];
    expect(ac.altitudeMslFt).toBeCloseTo(600 * 3.280839895, 3);
    expect(ac.altitude).toBeCloseTo(600 * 3.280839895, 3);
  });

  it("extracts a mission-level WIND_COV frame (srcSystem=0) into weatherRef", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE");
    });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => {
      ws.onmessage({ data: Buffer.concat([
        encodeFrame(makeGlobalPositionInt(), 1),
        encodeFrame(makeWindCov({ windX: 5, windY: 0 }), 0),
      ]) });
    });

    expect(result.current.weatherRef.current).not.toBeNull();
    expect(result.current.weatherRef.current.dir).toBe("N");
    expect(result.current.weatherRef.current.speed).toBeCloseTo(5 * 3.6, 3);
  });

  it("getMissionRouteForEdit resolves the mission's current sparse waypoints, expanding to the whole mission", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9] }),
    ]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => {
      await result.current.sendRoute(
        [[41.0, 29.0], [41.2, 29.3]],
        new Set([1, 2]),
        "V",
        {
          checkpointMode: "PASS_THROUGH",
          checkpointCaptureRadiusM: 375,
          missionCeilingMsl: 1300,
        },
      );
    });
    // missionOwnerRef (which resolveSelectionMission reads) only flips to the
    // new mission once its first real telemetry frame arrives — see
    // dispatchToBackend's own comment on why (keeps the aircraft showing its
    // OLD position until the new mission actually has something to show).
    const ws = FakeWebSocket.instances.at(-1);
    act(() => {
      ws.onmessage({ data: Buffer.concat([
        encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1),
        encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 2),
      ]) });
    });

    // Selecting only ONE of the mission's two aircraft must still resolve
    // the WHOLE mission (a route is a mission-level concept, not per-aircraft).
    let edit;
    act(() => {
      edit = result.current.getMissionRouteForEdit(new Set([1]));
    });

    expect(edit).not.toBeNull();
    expect(edit.formationMode).toBe("V");
    expect([...edit.aircraftIds].sort()).toEqual([1, 2]);
    expect(edit.points).toEqual([[41.0, 29.0], [41.2, 29.3]]);
    expect(edit.missionConstraints).toEqual({
      checkpointMode: "PASS_THROUGH",
      checkpointCaptureRadiusM: 375,
      missionCeilingMsl: 1300,
    });

    await act(async () => {
      await result.current.sendRoute(edit.points, edit.aircraftIds, edit.formationMode, edit.missionConstraints);
    });
    expect(plannedPayloads.at(-1)).toMatchObject({
      checkpoint_mode: "PASS_THROUGH",
      checkpoint_capture_radius_m: 375,
      mission_ceiling_msl: 1300,
      command_type: "FOLLOW_ROUTE",
      client_aircraft_ids: ["aircraft-a", "aircraft-b"],
    });
  });

  it("getMissionRouteForEdit returns null and alerts when the selection spans two different missions", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9] }),
    ]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => { await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE"); });
    const wsA = FakeWebSocket.instances.at(-1);
    act(() => { wsA.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1) }); });

    await act(async () => { await result.current.sendToTarget([42.0, 30.0], new Set([2]), "NONE"); });
    const wsB = FakeWebSocket.instances.at(-1);
    act(() => { wsB.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 420000000 }), 2) }); });

    let edit;
    act(() => {
      edit = result.current.getMissionRouteForEdit(new Set([1, 2]));
    });

    expect(edit).toBeNull();
    expect(result.current.alertLogRef.current.at(-1).msg).toContain("single active mission");
  });

  it("sendHold dispatches a small MSL loiter centered on the mission's current live position", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => { await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE"); });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => {
      ws.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409500000, lon: 289500000, alt: 600000, relativeAlt: 600000 }), 1) });
    });

    let response;
    await act(async () => {
      response = await result.current.sendHold(new Set([1]), "NONE");
    });

    expect(response.ok).toBe(true);
    const holdPayload = plannedPayloads.at(-1);
    expect(holdPayload.orbit_radius_m).toBe(150);
    expect(holdPayload.orbit_center.alt_reference).toBe("MSL");
    expect(holdPayload.orbit_center.lat).toBeCloseTo(40.95, 5);
    expect(holdPayload.orbit_center.lon).toBeCloseTo(28.95, 5);
  });
});
