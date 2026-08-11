import { act, renderHook, waitFor } from "@testing-library/react";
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
function makeFetchMock({
  failing = new Set(), alarmsById = {}, telemetryExtraById = {},
  diveResponder = null, leaveResponder = null, joinResponder = null, reformResponder = null,
} = {}) {
  const plannedPayloads = [];
  const divePayloads = [];
  const leavePayloads = [];
  const joinPayloads = [];
  const reformPayloads = [];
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
    const diveMatch = url.match(/\/plan\/dive\/([^/]+)$/);
    if (diveMatch && method === "POST") {
      const missionId = diveMatch[1];
      const payload = JSON.parse(options.body);
      divePayloads.push({ missionId, payload });
      if (diveResponder) return diveResponder(missionId, payload);
      const terminalAltitudeM = Object.fromEntries(payload.aircraft_ids.map(id => [id, 700]));
      const trajectories = Object.fromEntries(payload.aircraft_ids.map(id => [
        id, [{ latitude: 41.0, longitude: 29.0, altitude_msl: 1000 }, { latitude: 41.0, longitude: 29.0, altitude_msl: 700 }],
      ]));
      return jsonResponse({
        mission_id: missionId, aircraft_ids: payload.aircraft_ids,
        dive_angle_deg: payload.dive_angle_deg, terminal_altitude_m: terminalAltitudeM, trajectories,
      });
    }
    const leaveMatch = url.match(/\/plan\/leave\/([^/]+)$/);
    if (leaveMatch && method === "POST") {
      const missionId = leaveMatch[1];
      const payload = JSON.parse(options.body);
      leavePayloads.push({ missionId, payload });
      if (leaveResponder) return leaveResponder(missionId, payload);
      const holdCenters = Object.fromEntries(payload.aircraft_ids.map(id => [
        id, { latitude: 41.0, longitude: 29.0, radius_m: 200 },
      ]));
      return jsonResponse({
        mission_id: missionId, aircraft_ids: payload.aircraft_ids,
        remaining_aircraft_ids: [], hold_centers: holdCenters,
      });
    }
    const joinMatch = url.match(/\/plan\/join\/([^/]+)$/);
    if (joinMatch && method === "POST") {
      const missionId = joinMatch[1];
      const payload = JSON.parse(options.body);
      joinPayloads.push({ missionId, payload });
      if (joinResponder) return joinResponder(missionId, payload);
      // Stand-in "next sysid" — real target N isn't tracked by this fixture,
      // tests that care about the exact value pass their own joinResponder.
      const newSysids = payload.aircraft_ids.map((_, i) => 100 + i);
      return jsonResponse({
        mission_id: missionId, source_mission_id: payload.source_mission_id,
        aircraft_ids: newSysids, formation: "V",
      });
    }
    const reformMatch = url.match(/\/plan\/reform\/([^/]+)$/);
    if (reformMatch && method === "POST") {
      const missionId = reformMatch[1];
      const payload = JSON.parse(options.body);
      reformPayloads.push({ missionId, payload });
      if (reformResponder) return reformResponder(missionId, payload);
      return jsonResponse({ mission_id: missionId, aircraft_ids: payload.aircraft_ids, formation: payload.formation });
    }
    const alarmsMatch = url.match(/\/alarms\/([^/]+)$/);
    if (alarmsMatch) return jsonResponse({ alarms: alarmsById[alarmsMatch[1]] ?? [] });
    const extraMatch = url.match(/\/plan\/telemetry-extra\/([^/]+)$/);
    if (extraMatch) return jsonResponse(telemetryExtraById[extraMatch[1]] ?? { aircraft: [], mission: {} });
    if (url.match(/\/plan\/path-bytes\//)) return jsonResponse({}, false, 404);
    return jsonResponse({}, false, 404);
  });
  return { fetchMock, plannedPayloads, divePayloads, leavePayloads, joinPayloads, reformPayloads };
}

// The hook fetches GET /takeoff/behaviors once at mount (see
// useBackendTelemetryEngine.js's postTakeoffBehaviors effect) — unrelated
// to any mission dispatch, but it does invoke the SAME `fetchMock`. Tests
// asserting "no dispatch reached the backend" for a client-side-rejected
// call must ignore that one mount-time call, not the mock's calls overall.
function dispatchCallCount(fetchMock) {
  return fetchMock.mock.calls.filter(([url]) => !String(url).includes("/takeoff/behaviors")).length;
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

  it("sendRoute sends each waypoint's own configured altitude (3rd array element) as a real MSL target instead of the AGL-0 default", async () => {
    // RouteDetailsPanel.jsx merges route.properties.altitudesM into the
    // waypoints array as [lat, lng, altitude] before calling sendRoute — see
    // its handleSendToSelection. Points with no 3rd element (e.g. an
    // un-configured drawn point) must keep the existing AGL-0 default.
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    let response;
    await act(async () => {
      response = await result.current.sendRoute(
        [[41.0, 29.0, 150], [41.2, 29.3], [41.4, 29.5, 250]],
        new Set([1]),
        "NONE",
      );
    });

    expect(response.ok).toBe(true);
    expect(plannedPayloads[0].waypoints).toEqual([
      { lat: 41.0, lon: 29.0, alt: 150, alt_reference: "MSL" },
      { lat: 41.2, lon: 29.3, alt: 0, alt_reference: "AGL" },
    ]);
    expect(plannedPayloads[0].goal).toEqual({ lat: 41.4, lon: 29.5, alt: 250, alt_reference: "MSL" });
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
    expect(plannedPayloads[0].checkpoint_capture_radius_m).toBe(25);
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

  it("keeps missionRoutesRef reference-stable across position-only telemetry ticks", async () => {
    // recombine() runs once per incoming WS message batch — Taxi/Takeoff/
    // Landing dispatch each aircraft as its OWN independent mission, so a
    // routine multi-aircraft dispatch means one WebSocket per aircraft, each
    // streaming telemetry independently. A mission's routeWaypoints/
    // followedRouteWaypoints/orbitCenter/entrancePoint are each set ONCE and
    // never touched again — only position changes on every tick — so
    // rebuilding missionRoutesRef's array+objects from scratch on every
    // single tick was pure allocation waste. This locks in the fix: no new
    // array reference for a tick that only moves the aircraft.
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE");
    });
    const afterPlan = result.current.missionRoutesRef.current;

    const socket = FakeWebSocket.instances.at(-1);
    act(() => {
      socket.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409500000 }), 1) });
    });
    expect(result.current.missionRoutesRef.current).toBe(afterPlan); // same array — nothing route-relevant changed

    act(() => {
      socket.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409600000 }), 1) });
    });
    expect(result.current.missionRoutesRef.current).toBe(afterPlan); // still stable on a second position-only tick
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

  // Regression: findFreeSystemId used to cap at 255 (real MAVLink's wire
  // sysid byte range), even though this engine's own systemId is purely
  // internal fleet-tracking (never transmitted as a wire sysid — see
  // findFreeSystemId's own comment). A fleet with more than 255 configured
  // aircraft hit "No free tracking id" for whichever ones didn't already
  // have one, which showed up as dispatch randomly failing for some planes
  // on a large fleet (reported against a 500-aircraft fleet).
  it("assigns a tracking id beyond 255 when the fleet has more than 255 configured aircraft", async () => {
    const manyAircraft = Array.from({ length: 255 }, (_, i) =>
      makeAircraftEntity(`aircraft-${i + 1}`, { systemId: i + 1, position: [40.9, 28.8] }));
    const newAircraft = makeAircraftEntity("aircraft-256", { systemId: null, position: [40.9, 28.8] });
    const fleetStore = makeFleetStore([...manyAircraft, newAircraft]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    let response;
    await act(async () => {
      response = await result.current.sendToTarget([41.0, 29.0], new Set(["aircraft-256"]), "NONE");
    });

    expect(response.ok).toBe(true);
    expect(plannedPayloads[0].client_aircraft_ids).toEqual(["aircraft-256"]);
    const updated = fleetStore.getById("aircraft-256");
    expect(updated.properties.systemId).toBe(256);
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
    expect(dispatchCallCount(fetchMock)).toBe(0);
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
    expect(dispatchCallCount(fetchMock)).toBe(0);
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

  it("sendImmediateDive posts mission-local sysids and maps the response back to frontend aircraft ids", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9] }),
    ]);
    const { fetchMock, divePayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1, 2]), "V");
    });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => {
      ws.onmessage({ data: Buffer.concat([
        encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1),
        encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 2),
      ]) });
    });

    let response;
    await act(async () => {
      response = await result.current.sendImmediateDive(new Set([1, 2]), 45, null);
    });

    expect(response.ok).toBe(true);
    // originalAircraft order (selection order) assigns mission-local sysids
    // 1..N — see dispatchToBackend's "remainingSysids" comment this mirrors.
    expect(divePayloads).toHaveLength(1);
    expect(divePayloads[0].payload).toEqual({ aircraft_ids: [1, 2], dive_angle_deg: 45, terminal_altitude_m: null });
    expect([...response.terminalAltitudeMByAircraft.entries()]).toEqual([[1, 700], [2, 700]]);
    expect(response.trajectoriesByAircraft.get(1)).toEqual([
      { latitude: 41.0, longitude: 29.0, altitude_msl: 1000 },
      { latitude: 41.0, longitude: 29.0, altitude_msl: 700 },
    ]);
  });

  it("sendImmediateDive only targets the selected subset of a multi-aircraft mission, not the whole roster", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9] }),
    ]);
    const { fetchMock, divePayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1, 2]), "V");
    });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => {
      ws.onmessage({ data: Buffer.concat([
        encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1),
        encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 2),
      ]) });
    });

    // Only aircraft #2 is selected, even though the mission has both —
    // resolveSelectionMission's aircraftIds is the WHOLE mission roster
    // (correct for sendHold/getMissionRouteForEdit's mission-wide scope),
    // so sendImmediateDive must filter by the caller's actual selectedIds,
    // not that mission-wide set.
    let response;
    await act(async () => {
      response = await result.current.sendImmediateDive(new Set([2]), 45, null);
    });

    expect(response.ok).toBe(true);
    expect(divePayloads[0].payload.aircraft_ids).toEqual([2]);
  });

  it("sendImmediateDive rejects a selection spanning two different missions", async () => {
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

    let response;
    await act(async () => {
      response = await result.current.sendImmediateDive(new Set([1, 2]), 45, null);
    });

    expect(response.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/plan/dive/"), expect.anything());
  });

  it("sendImmediateDive surfaces a backend rejection (e.g. invalid angle) as an alert", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock } = makeFetchMock({
      diveResponder: () => jsonResponse({ detail: "dive_angle_deg must be between 20.0 and 80.0 degrees." }, false),
    });
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => { await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE"); });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => { ws.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1) }); });

    let response;
    await act(async () => {
      response = await result.current.sendImmediateDive(new Set([1]), 5, null);
    });

    expect(response.ok).toBe(false);
    expect(response.error).toContain("dive_angle_deg must be between 20.0 and 80.0 degrees.");
    expect(result.current.alertLogRef.current.at(-1).msg).toContain("Immediate Dive failed");
  });

  it("sendLeaveSwarm posts mission-local sysids and maps hold centers back to frontend aircraft ids", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9] }),
    ]);
    const { fetchMock, leavePayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1, 2]), "V");
    });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => {
      ws.onmessage({ data: Buffer.concat([
        encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1),
        encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 2),
      ]) });
    });

    let response;
    await act(async () => {
      response = await result.current.sendLeaveSwarm(new Set([2]));
    });

    expect(response.ok).toBe(true);
    expect(leavePayloads).toHaveLength(1);
    expect(leavePayloads[0].payload).toEqual({ aircraft_ids: [2] });
    expect(response.holdCentersByAircraft.get(2)).toEqual({ latitude: 41.0, longitude: 29.0, radius_m: 200 });
  });

  it("sendLeaveSwarm surfaces a backend rejection as an alert", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock } = makeFetchMock({
      leaveResponder: () => jsonResponse({ detail: "At least one aircraft must remain in the swarm." }, false),
    });
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => { await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE"); });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => { ws.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1) }); });

    let response;
    await act(async () => {
      response = await result.current.sendLeaveSwarm(new Set([1]));
    });

    expect(response.ok).toBe(false);
    expect(response.error).toContain("At least one aircraft must remain in the swarm.");
    expect(result.current.alertLogRef.current.at(-1).msg).toContain("Leave Swarm failed");
  });

  it("sendReform posts mission-local sysids and the backend formation name, without creating a new mission", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9] }),
    ]);
    const { fetchMock, reformPayloads, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => {
      await result.current.sendToTarget([41.0, 29.0], new Set([1, 2]), "NONE");
    });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => {
      ws.onmessage({ data: Buffer.concat([
        encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1),
        encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 2),
      ]) });
    });
    const dispatchCountBeforeReform = plannedPayloads.length;

    let response;
    await act(async () => {
      response = await result.current.sendReform(new Set([1, 2]), "CRESCENT");
    });

    expect(response.ok).toBe(true);
    expect(reformPayloads).toHaveLength(1);
    expect(reformPayloads[0].payload).toEqual({ aircraft_ids: [1, 2], formation: "TURAN" });
    // Reform mutates the EXISTING mission in place — it must never issue a
    // fresh /plan call (that would be a redirect, not a reform).
    expect(plannedPayloads.length).toBe(dispatchCountBeforeReform);
  });

  it("sendReform surfaces a backend rejection as an alert", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock } = makeFetchMock({
      reformResponder: () => jsonResponse({ detail: "aircraft 1 su an TAXIING fazinda; REFORM bu fazdan baslatilamaz." }, false),
    });
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    await act(async () => { await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE"); });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => { ws.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1) }); });

    let response;
    await act(async () => {
      response = await result.current.sendReform(new Set([1]), "V");
    });

    expect(response.ok).toBe(false);
    expect(response.error).toContain("REFORM bu fazdan baslatilamaz");
    expect(result.current.alertLogRef.current.at(-1).msg).toContain("Reform failed");
  });

  it("sendReform rejects a selection spanning more than one mission", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [41.5, 29.5] }),
    ]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };

    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    // Two SEPARATE dispatches -> two separate missions.
    await act(async () => { await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE"); });
    await act(async () => { await result.current.sendToTarget([42.0, 30.0], new Set([2]), "NONE"); });
    const [ws1, ws2] = FakeWebSocket.instances;
    act(() => { ws1.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1) }); });
    act(() => { ws2.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 415000000 }), 2) }); });

    let response;
    await act(async () => {
      response = await result.current.sendReform(new Set([1, 2]), "V");
    });

    expect(response.ok).toBe(false);
    expect(response.error).toContain("single mission");
  });

  it("sendTaxi sends start=the aircraft's REAL current position (not the drawn point), with the WHOLE drawn path as waypoints+goal", async () => {
    // Regression test: start used to be forced to the DRAWN first point
    // (startPositionOverride), which meant every aircraft in a multi-
    // aircraft Taxi dispatch was forced to start the leg at the SAME single
    // drawn point regardless of where it actually was — correct only when
    // every selected aircraft happened to already be co-located. Taxi now
    // matches every other command (Takeoff/Climb/Route): start is always
    // the aircraft's own real position, and the ENTIRE drawn path (point 0
    // included) becomes a real leg to fly over.
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.5, 28.5] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const drawingsRef = { current: [] };
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, drawingsRef));

    let response;
    await act(async () => {
      response = await result.current.sendTaxi([[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE");
    });

    expect(response.ok).toBe(true);
    expect(plannedPayloads[0].command_type).toBe("TAXI");
    expect(plannedPayloads[0].start).toEqual({ lat: 40.5, lon: 28.5, alt: 0, alt_reference: "AGL" });
    expect(plannedPayloads[0].waypoints).toEqual([{ lat: 40.9, lon: 28.8, alt: 0, alt_reference: "AGL" }]);
    expect(plannedPayloads[0].goal).toEqual({ lat: 40.901, lon: 28.801, alt: 0, alt_reference: "AGL" });
  });

  it("sendTaxi keeps every drawn point (including the first) as a waypoint ahead of the real-position start", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.0, 28.0] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    await act(async () => {
      await result.current.sendTaxi(
        [[40.9, 28.8], [40.9005, 28.8005], [40.901, 28.801]], new Set([1]), "NONE",
      );
    });

    expect(plannedPayloads[0].start).toEqual({ lat: 40.0, lon: 28.0, alt: 0, alt_reference: "AGL" });
    expect(plannedPayloads[0].waypoints).toEqual([
      { lat: 40.9, lon: 28.8, alt: 0, alt_reference: "AGL" },
      { lat: 40.9005, lon: 28.8005, alt: 0, alt_reference: "AGL" },
    ]);
    expect(plannedPayloads[0].goal).toEqual({ lat: 40.901, lon: 28.801, alt: 0, alt_reference: "AGL" });
  });

  it("sendTaxi dispatches EACH selected aircraft as its OWN independent N=1 mission, using its OWN real position as start", async () => {
    // Same architectural fix as sendTakeoff, for the same reason: SwarmEngine
    // snaps every follower onto the leader's position+formation-offset, and
    // additionally (Taxi-specific) is_finished only checks the LEADER's
    // progress — a follower can be cut off mid-catch-up with a WRONG
    // reported "arrived" position. Splitting into independent N=1 missions
    // eliminates both.
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-1", { systemId: 1, position: [10.0, 10.0] }),
      makeAircraftEntity("aircraft-2", { systemId: 2, position: [20.0, 20.0] }),
    ]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    let response;
    await act(async () => {
      response = await result.current.sendTaxi([[40.9, 28.8], [40.901, 28.801]], new Set([1, 2]), "NONE");
    });

    expect(response.ok).toBe(true);
    expect(response.missionIds).toHaveLength(2);
    expect(plannedPayloads).toHaveLength(2);
    plannedPayloads.forEach(payload => expect(payload.N).toBe(1));
    const startsByClientIds = plannedPayloads.map(payload => [payload.client_aircraft_ids, payload.start]);
    expect(startsByClientIds).toContainEqual([["aircraft-1"], { lat: 10.0, lon: 10.0, alt: 0, alt_reference: "AGL" }]);
    expect(startsByClientIds).toContainEqual([["aircraft-2"], { lat: 20.0, lon: 20.0, alt: 0, alt_reference: "AGL" }]);
  });

  it("sendTaxi uses a tight checkpoint capture radius, overriding the flight-route-scale default", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    await act(async () => {
      // Simulates MapWindow.jsx always passing a fully-populated
      // missionConstraints object with the GLOBAL 25m default already set
      // — sendTaxi must still end up sending an even tighter radius, not 25.
      await result.current.sendTaxi(
        [[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE",
        { checkpointMode: "PASS_THROUGH", checkpointCaptureRadiusM: 25, missionCeilingMsl: null },
      );
    });

    expect(plannedPayloads[0].checkpoint_capture_radius_m).toBe(8);
  });

  it("sendTaxi rejects a path with fewer than two points", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    const response = await result.current.sendTaxi([[40.9, 28.8]], new Set([1]), "NONE");
    expect(response.ok).toBe(false);
    expect(dispatchCallCount(fetchMock)).toBe(0);
  });

  it("sendTakeoff dispatches with command_type TAKEOFF and rejects fewer than two points", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    const tooFew = await result.current.sendTakeoff([[40.9, 28.8]], new Set([1]), "NONE");
    expect(tooFew.ok).toBe(false);
    expect(dispatchCallCount(fetchMock)).toBe(0);

    let response;
    await act(async () => {
      response = await result.current.sendTakeoff([[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE");
    });
    expect(response.ok).toBe(true);
    expect(plannedPayloads[0].command_type).toBe("TAKEOFF");
    expect(plannedPayloads[0].post_takeoff_behavior).toBeNull();
    expect(plannedPayloads[0].post_takeoff_cruise_altitude_m).toBeNull();
    expect(plannedPayloads[0].takeoff_waypoint_stages).toBeNull();
  });

  it("sendTakeoff accepts more than two drawn points and forwards takeoff_waypoint_stages, one entry per point except the last (goal)", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    // Three drawn points: two waypoints (a ground-roll point, then a climb
    // checkpoint) + goal — stages has one entry per waypoint, not per point.
    const mismatched = await result.current.sendTakeoff(
      [[40.9, 28.8], [40.901, 28.801], [40.902, 28.802]], new Set([1]), "NONE",
      null, null, null, ["GROUND"],
    );
    expect(mismatched.ok).toBe(false);
    expect(dispatchCallCount(fetchMock)).toBe(0);

    let response;
    await act(async () => {
      response = await result.current.sendTakeoff(
        [[40.9, 28.8], [40.901, 28.801], [40.902, 28.802]], new Set([1]), "NONE",
        null, null, null, ["GROUND", "CLIMB"],
      );
    });
    expect(response.ok).toBe(true);
    expect(plannedPayloads[0].waypoints).toEqual([
      { lat: 40.9, lon: 28.8, alt: 0, alt_reference: "AGL" },
      { lat: 40.901, lon: 28.801, alt: 0, alt_reference: "AGL" },
    ]);
    expect(plannedPayloads[0].goal).toMatchObject({ lat: 40.902, lon: 28.802 });
    expect(plannedPayloads[0].takeoff_waypoint_stages).toEqual(["GROUND", "CLIMB"]);
  });

  it("sendTakeoff rejects emergencyLanding without a CLIMB-staged point, and forwards takeoff_emergency_landing when valid", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    const allGround = await result.current.sendTakeoff(
      [[40.9, 28.8], [40.901, 28.801], [40.902, 28.802]], new Set([1]), "NONE",
      null, null, null, ["GROUND", "GROUND"], true,
    );
    expect(allGround.ok).toBe(false);
    expect(dispatchCallCount(fetchMock)).toBe(0);

    let response;
    await act(async () => {
      response = await result.current.sendTakeoff(
        [[40.9, 28.8], [40.901, 28.801], [40.902, 28.802]], new Set([1]), "NONE",
        null, null, null, ["GROUND", "CLIMB"], true,
      );
    });
    expect(response.ok).toBe(true);
    expect(plannedPayloads[0].takeoff_emergency_landing).toBe(true);
  });

  it("sendTakeoff forwards formationTransitionAltitudeM as formation_transition_altitude_m (null when not given)", async () => {
    // Two separate aircraft (not the same one twice) — avoids the still-
    // connecting handoff wait a same-aircraft re-dispatch would hit with no
    // telemetry fed in between (see the dedicated handoff-wait tests above).
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-2", { systemId: 2, position: [40.9, 28.8] }),
    ]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    await act(async () => {
      await result.current.sendTakeoff([[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE");
    });
    expect(plannedPayloads[0].formation_transition_altitude_m).toBeNull();

    await act(async () => {
      await result.current.sendTakeoff(
        [[40.9, 28.8], [40.901, 28.801]], new Set([2]), "NONE",
        null, null, null, null, false, 500,
      );
    });
    expect(plannedPayloads[1].formation_transition_altitude_m).toBe(500);
  });

  it("sendTakeoff forwards postTakeoffBehavior/postTakeoffCruiseAltitudeM as post_takeoff_behavior/post_takeoff_cruise_altitude_m, and rejects CLIMB_THEN_LOITER without an altitude", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    const missingAltitude = await result.current.sendTakeoff(
      [[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE", "CLIMB_THEN_LOITER",
    );
    expect(missingAltitude.ok).toBe(false);
    expect(dispatchCallCount(fetchMock)).toBe(0);

    let response;
    await act(async () => {
      response = await result.current.sendTakeoff(
        [[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE", "CLIMB_THEN_LOITER", 600,
      );
    });
    expect(response.ok).toBe(true);
    expect(plannedPayloads[0].post_takeoff_behavior).toBe("CLIMB_THEN_LOITER");
    expect(plannedPayloads[0].post_takeoff_cruise_altitude_m).toBe(600);
  });

  it("sendTakeoff sends start=the aircraft's REAL current position (not the drawn point), one waypoint (liftoff), and goal (cruise point)", async () => {
    // Aircraft's configured position is deliberately far from the drawn
    // takeoff line — under the new model, `start` must be the aircraft's
    // real position (leader.startPosition), giving physics a real leg to
    // accelerate over from point 0 (current position) to point 1 (liftoff),
    // matching how every other command already works; the drawn points
    // become exactly one waypoint (liftoff) + goal (cruise point reached).
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [10.0, 10.0] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    let response;
    await act(async () => {
      response = await result.current.sendTakeoff([[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE");
    });

    expect(response.ok).toBe(true);
    expect(plannedPayloads[0].start).toEqual({ lat: 10.0, lon: 10.0, alt: 0, alt_reference: "AGL" });
    expect(plannedPayloads[0].waypoints).toEqual([{ lat: 40.9, lon: 28.8, alt: 0, alt_reference: "AGL" }]);
    expect(plannedPayloads[0].goal).toEqual({ lat: 40.901, lon: 28.801, alt: 0, alt_reference: "AGL" });
  });

  it("sendTakeoff dispatches EACH selected aircraft as its OWN independent N=1 mission, using its OWN real position as start (not one shared N>1 mission collapsed onto the first aircraft's position)", async () => {
    // Regression test: SwarmEngine.set_formation (physics.py) snaps every
    // follower onto center_uav.position + a formation offset at mission
    // init (reposition=True) — fine for an airborne swarm, but wrong for
    // Takeoff, where each aircraft has just finished its OWN independent
    // Taxi leg and sits at its OWN scattered real position. Three aircraft
    // at three DIFFERENT positions must produce three SEPARATE /plan calls,
    // each N=1, each carrying that one aircraft's own start — never one
    // N=3 call whose `start` is only aircraft-1's position.
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-1", { systemId: 1, position: [10.0, 10.0] }),
      makeAircraftEntity("aircraft-2", { systemId: 2, position: [20.0, 20.0] }),
      makeAircraftEntity("aircraft-3", { systemId: 3, position: [30.0, 30.0] }),
    ]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    let response;
    await act(async () => {
      response = await result.current.sendTakeoff(
        [[40.9, 28.8], [40.901, 28.801]], new Set([1, 2, 3]), "V",
      );
    });

    expect(response.ok).toBe(true);
    expect(response.missionIds).toHaveLength(3);
    expect(plannedPayloads).toHaveLength(3);
    plannedPayloads.forEach(payload => expect(payload.N).toBe(1));
    const startsByClientIds = plannedPayloads.map(payload => [payload.client_aircraft_ids, payload.start]);
    expect(startsByClientIds).toContainEqual([["aircraft-1"], { lat: 10.0, lon: 10.0, alt: 0, alt_reference: "AGL" }]);
    expect(startsByClientIds).toContainEqual([["aircraft-2"], { lat: 20.0, lon: 20.0, alt: 0, alt_reference: "AGL" }]);
    expect(startsByClientIds).toContainEqual([["aircraft-3"], { lat: 30.0, lon: 30.0, alt: 0, alt_reference: "AGL" }]);
  });

  it("sendLanding dispatches with command_type LANDING and rejects fewer than two points", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    const tooFew = await result.current.sendLanding([[40.9, 28.8]], new Set([1]), "NONE");
    expect(tooFew.ok).toBe(false);
    expect(dispatchCallCount(fetchMock)).toBe(0);

    let response;
    await act(async () => {
      response = await result.current.sendLanding([[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE");
    });
    expect(response.ok).toBe(true);
    expect(plannedPayloads[0].command_type).toBe("LANDING");
    expect(plannedPayloads[0].landing_waypoint_stages).toBeNull();
    // useLiveAltitudeAsStart/suppressHoldAltitude — no hold_altitude_msl
    // leaks through for a fresh (non-live-redirect) dispatch either way,
    // but this asserts the field is genuinely absent, not just falsy.
    expect(plannedPayloads[0]).not.toHaveProperty("hold_altitude_msl");
  });

  it("sendLanding accepts more than two drawn points and forwards landing_waypoint_stages, rejecting a length mismatch", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    // Three drawn points: two waypoints (an approach fix, then a ground
    // checkpoint) + goal — stages has one entry per waypoint, not per point.
    const mismatched = await result.current.sendLanding(
      [[40.9, 28.8], [40.901, 28.801], [40.902, 28.802]], new Set([1]), "NONE",
      null, ["APPROACH"],
    );
    expect(mismatched.ok).toBe(false);
    expect(dispatchCallCount(fetchMock)).toBe(0);

    let response;
    await act(async () => {
      response = await result.current.sendLanding(
        [[40.9, 28.8], [40.901, 28.801], [40.902, 28.802]], new Set([1]), "NONE",
        null, ["APPROACH", "GROUND"],
      );
    });
    expect(response.ok).toBe(true);
    expect(plannedPayloads[0].waypoints).toEqual([
      { lat: 40.9, lon: 28.8, alt: 0, alt_reference: "AGL" },
      { lat: 40.901, lon: 28.801, alt: 0, alt_reference: "AGL" },
    ]);
    expect(plannedPayloads[0].goal).toMatchObject({ lat: 40.902, lon: 28.802 });
    expect(plannedPayloads[0].landing_waypoint_stages).toEqual(["APPROACH", "GROUND"]);
  });

  it("sendLanding dispatches EACH selected aircraft as its OWN independent N=1 mission, using its OWN real position as start", async () => {
    // Same reasoning as the identical Takeoff regression test above —
    // landings are sequential/individual approaches too, never a formation
    // maintained all the way to touchdown.
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-1", { systemId: 1, position: [10.0, 10.0] }),
      makeAircraftEntity("aircraft-2", { systemId: 2, position: [20.0, 20.0] }),
    ]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    let response;
    await act(async () => {
      response = await result.current.sendLanding(
        [[40.9, 28.8], [40.901, 28.801]], new Set([1, 2]), "V",
      );
    });

    expect(response.ok).toBe(true);
    expect(response.missionIds).toHaveLength(2);
    expect(plannedPayloads).toHaveLength(2);
    plannedPayloads.forEach(payload => expect(payload.N).toBe(1));
    const startsByClientIds = plannedPayloads.map(payload => [payload.client_aircraft_ids, payload.start]);
    expect(startsByClientIds).toContainEqual([["aircraft-1"], { lat: 10.0, lon: 10.0, alt: 0, alt_reference: "AGL" }]);
    expect(startsByClientIds).toContainEqual([["aircraft-2"], { lat: 20.0, lon: 20.0, alt: 0, alt_reference: "AGL" }]);
  });

  it("a naturally-completed mission (WS closed with mission_completed) keeps its aircraft resolvable as live, so the NEXT dispatch uses its real last position, not the fleet's static spawn position", async () => {
    // Regression test: the backend closes a mission's WS itself once the
    // route completes (routes.py's websocket_telemetry, swarm.is_finished)
    // — Taxi/Takeoff legs finish in seconds. The old handleMissionSocketClosed
    // immediately tore down missionOwnerRef/missionsRef on ANY close,
    // including this normal one, so the very next command on the same
    // aircraft could no longer find it in pendingIds and fell back to the
    // fleet's ORIGINAL configured (staging/spawn) position instead of
    // where the aircraft actually ended up.
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [10.0, 10.0] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    // Dispatch Taxi from the aircraft's spawn position [10, 10].
    await act(async () => {
      await result.current.sendTaxi([[10.0, 10.0], [40.95, 28.85]], new Set([1]), "NONE");
    });
    const ws = FakeWebSocket.instances.at(-1);
    // Real telemetry showing the aircraft arrived at the taxi's endpoint.
    act(() => {
      ws.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409500000, lon: 288500000 }), 1) });
    });

    // The backend closes the mission's WS cleanly once the taxi route completes.
    act(() => {
      ws.onclose({ code: 1000, reason: "mission_completed" });
    });

    // Dispatch Takeoff on the SAME aircraft — must use its REAL last-known
    // position (40.95, 28.85), not the original configured [10, 10].
    await act(async () => {
      await result.current.sendTakeoff([[40.96, 28.86], [40.97, 28.87]], new Set([1]), "NONE");
    });
    const takeoffPayload = plannedPayloads.at(-1);
    expect(takeoffPayload.start.lat).toBeCloseTo(40.95, 3);
    expect(takeoffPayload.start.lon).toBeCloseTo(28.85, 3);
  });

  describe("groundOpsLogRef (GCS ground-ops dashboard)", () => {
    it("records TAKEOFF_ISSUED on a successful Takeoff dispatch", async () => {
      const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
      const { fetchMock } = makeFetchMock();
      global.fetch = fetchMock;
      const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

      await act(async () => {
        await result.current.sendTakeoff([[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE");
      });

      expect(result.current.groundOpsLogRef.current).toHaveLength(1);
      // dispatchedIdSet (the source for aircraftIds here) holds the numeric
      // MAVLink systemId, not the fleet's string id — same as everywhere
      // else missionsRef/dispatchedIdSet is keyed.
      expect(result.current.groundOpsLogRef.current[0]).toMatchObject({ type: "TAKEOFF_ISSUED", aircraftIds: [1] });
    });

    it("does not record TAKEOFF_ISSUED for other command types", async () => {
      const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
      const { fetchMock } = makeFetchMock();
      global.fetch = fetchMock;
      const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

      await act(async () => {
        await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE");
      });

      expect(result.current.groundOpsLogRef.current).toHaveLength(0);
    });

    it("records LANDED when a Taxi mission completes naturally, but not a plain GOTO_POINT mission", async () => {
      const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [10.0, 10.0] })]);
      const { fetchMock } = makeFetchMock();
      global.fetch = fetchMock;
      const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

      await act(async () => {
        await result.current.sendTaxi([[10.0, 10.0], [40.95, 28.85]], new Set([1]), "NONE");
      });
      const ws = FakeWebSocket.instances.at(-1);
      act(() => { ws.onclose({ code: 1000, reason: "mission_completed" }); });

      const landedEntries = result.current.groundOpsLogRef.current.filter(e => e.type === "LANDED");
      expect(landedEntries).toHaveLength(1);
      expect(landedEntries[0].aircraftIds).toEqual([1]);
    });

    it("records LANDED for an emergency-landing Takeoff's natural completion, but not a normal Takeoff's", async () => {
      const fleetStore = makeFleetStore([
        makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] }),
        makeAircraftEntity("aircraft-2", { systemId: 2, position: [40.9, 28.8] }),
      ]);
      const { fetchMock } = makeFetchMock();
      global.fetch = fetchMock;
      const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

      // Normal Takeoff (no emergency landing) — its natural completion must NOT log LANDED.
      await act(async () => {
        await result.current.sendTakeoff([[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE");
      });
      const normalWs = FakeWebSocket.instances.at(-1);
      act(() => { normalWs.onclose({ code: 1000, reason: "mission_completed" }); });
      expect(result.current.groundOpsLogRef.current.some(e => e.type === "LANDED")).toBe(false);

      // Emergency-landing Takeoff — its natural completion MUST log LANDED.
      await act(async () => {
        await result.current.sendTakeoff(
          [[40.9, 28.8], [40.901, 28.801], [40.902, 28.802]], new Set([2]), "NONE",
          null, null, null, ["GROUND", "CLIMB"], true,
        );
      });
      const emergencyWs = FakeWebSocket.instances.at(-1);
      act(() => { emergencyWs.onclose({ code: 1000, reason: "mission_completed" }); });

      const landedEntries = result.current.groundOpsLogRef.current.filter(e => e.type === "LANDED");
      expect(landedEntries).toHaveLength(1);
      expect(landedEntries[0].aircraftIds).toEqual([2]);
    });

    it("caps groundOpsLogRef instead of growing it without bound (same FIFO pattern as blackboxRef.current.alerts)", async () => {
      const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [10.0, 10.0] })]);
      const { fetchMock } = makeFetchMock();
      global.fetch = fetchMock;
      const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

      const MAX_GROUND_OPS_LOG_ENTRIES = 200;
      result.current.groundOpsLogRef.current = Array.from(
        { length: MAX_GROUND_OPS_LOG_ENTRIES }, (_, i) => ({ type: "TAKEOFF_ISSUED", aircraftIds: [i], at: i }),
      );

      await act(async () => {
        await result.current.sendTaxi([[10.0, 10.0], [40.95, 28.85]], new Set([1]), "NONE");
      });
      const ws = FakeWebSocket.instances.at(-1);
      act(() => { ws.onclose({ code: 1000, reason: "mission_completed" }); });

      expect(result.current.groundOpsLogRef.current).toHaveLength(MAX_GROUND_OPS_LOG_ENTRIES);
      // Oldest entry (at: 0) was evicted to make room for the new one.
      expect(result.current.groundOpsLogRef.current.some(e => e.at === 0)).toBe(false);
      expect(result.current.groundOpsLogRef.current.at(-1)).toMatchObject({ type: "LANDED", aircraftIds: [1] });
    });
  });

  describe("mission socket close is idempotent (retirement happens exactly once)", () => {
    it("a duplicate onclose event for an already-retired mission is a no-op, not a double eviction or a throw", async () => {
      const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [10.0, 10.0] })]);
      const { fetchMock } = makeFetchMock();
      global.fetch = fetchMock;
      const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

      await act(async () => {
        await result.current.sendTaxi([[10.0, 10.0], [40.95, 28.85]], new Set([1]), "NONE");
      });
      const ws = FakeWebSocket.instances.at(-1);

      act(() => { ws.onclose({ code: 1000, reason: "mission_completed" }); });
      const afterFirstClose = result.current.groundOpsLogRef.current.filter(e => e.type === "LANDED");
      expect(afterFirstClose).toHaveLength(1);

      // A real WebSocket never fires onclose twice, but handleMissionSocketClosed
      // is also reachable from other cleanup paths (unmount, redirect) — it
      // must tolerate being invoked again for a mission it already retired
      // (meta already removed from missionsRef.current) without throwing or
      // recording a second LANDED entry.
      expect(() => act(() => { ws.onclose({ code: 1000, reason: "mission_completed" }); })).not.toThrow();
      const afterSecondClose = result.current.groundOpsLogRef.current.filter(e => e.type === "LANDED");
      expect(afterSecondClose).toHaveLength(1);
    });
  });

  describe("in-place aircraft mutation contract (acRef)", () => {
    it("keeps the same aircraft object reference across telemetry-only ticks (mergeFrame mutates in place, recombine never clones it)", async () => {
      // Regression guard for the documented telemetryReconciler.js
      // architecture ("YERİNDE MUTASYON" — mergeFrame updates records in
      // place instead of rebuilding the whole fleet every frame). acRef's
      // OWN containing array is expected to be a fresh array each recombine
      // (see recombine()'s `Array.from(missionByIdRef.current.values())`) —
      // what must NOT be fresh is each individual aircraft object inside it,
      // since consumers (AircraftLayer) rely on being able to read fields
      // off a stable object identity between ticks.
      const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
      const { fetchMock } = makeFetchMock();
      global.fetch = fetchMock;
      const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

      await act(async () => {
        await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE");
      });
      const ws = FakeWebSocket.instances.at(-1);
      act(() => { ws.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409500000 }), 1) }); });
      const acAfterFirstTick = result.current.acRef.current.find(ac => ac.id === 1);
      expect(acAfterFirstTick).toBeTruthy();

      act(() => { ws.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409600000 }), 1) }); });
      const acAfterSecondTick = result.current.acRef.current.find(ac => ac.id === 1);

      expect(acAfterSecondTick).toBe(acAfterFirstTick); // same object, mutated in place
      expect(acAfterSecondTick.currentCoords[0]).toBeCloseTo(40.96, 2); // but its data is fresh
    });
  });

  describe("dispatchToBackend waits for a still-connecting aircraft instead of silently dropping it", () => {
    it("includes the aircraft once its earlier mission's first telemetry frame arrives mid-wait", async () => {
      // Regression test: select a group, Taxi, then IMMEDIATELY (same
      // selection) Takeoff — the classic chained-command workflow. The Taxi
      // mission is `pending` the instant it's created, but missionOwnerRef/
      // missionByIdRef only populate on its first real telemetry frame. The
      // old code dropped the aircraft from the Takeoff dispatch silently the
      // moment that hadn't happened yet ("not all planes follow the order").
      const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
      const { fetchMock, plannedPayloads } = makeFetchMock();
      global.fetch = fetchMock;
      const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

      await act(async () => {
        await result.current.sendTaxi([[40.9, 28.8], [40.95, 28.85]], new Set([1]), "NONE");
      });
      const taxiWs = FakeWebSocket.instances.at(-1);
      // Deliberately NOT feeding the Taxi mission any telemetry yet — it's
      // still "connecting" from the aircraft's point of view.

      let response;
      // Intentionally not awaited yet — sendTakeoff is now in flight
      // (mid-wait for the handoff) while the test injects the telemetry
      // frame below, so it must stay a bare promise here.
      const takeoffPromise = result.current.sendTakeoff(
        [[40.96, 28.86], [40.97, 28.87]], new Set([1]), "NONE",
      ).then(r => { response = r; });
      // Real short wait so at least one poll tick has already run (and found
      // nothing) before the telemetry frame lands mid-wait — matches how the
      // real race actually unfolds.
      await new Promise(resolve => setTimeout(resolve, 50));
      act(() => {
        taxiWs.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409500000, lon: 288500000 }), 1) });
      });
      await act(async () => { await takeoffPromise; });

      expect(response.ok).toBe(true);
      // client_aircraft_ids uses the fleet's stable string id (clientId),
      // not the numeric MAVLink systemId — same for idle or live dispatch.
      expect(plannedPayloads.at(-1).client_aircraft_ids).toEqual(["aircraft-1"]);
    }, 10000);

    it("gives up after the handoff timeout and alerts instead of silently dropping the aircraft", async () => {
      const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
      const { fetchMock, plannedPayloads } = makeFetchMock();
      global.fetch = fetchMock;
      const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

      await act(async () => {
        await result.current.sendTaxi([[40.9, 28.8], [40.95, 28.85]], new Set([1]), "NONE");
      });
      const payloadCountBeforeTakeoff = plannedPayloads.length;
      // Telemetry never arrives for the Taxi mission at all.

      let response;
      await act(async () => {
        response = await result.current.sendTakeoff(
          [[40.96, 28.86], [40.97, 28.87]], new Set([1]), "NONE",
        );
      });

      expect(response.ok).toBe(false);
      expect(plannedPayloads.length).toBe(payloadCountBeforeTakeoff); // no Takeoff /plan was ever sent
    }, 10000);
  });

  it("sendClimb dispatches with command_type CLIMB, the aircraft's real current position as mission start (not the drawn point), and an absolute MSL goal altitude override", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [10.0, 10.0] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    let response;
    await act(async () => {
      response = await result.current.sendClimb([[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE", 400);
    });

    expect(response.ok).toBe(true);
    expect(plannedPayloads[0].command_type).toBe("CLIMB");
    expect(plannedPayloads[0].start).toEqual({ lat: 10.0, lon: 10.0, alt: 0, alt_reference: "AGL" });
    expect(plannedPayloads[0].waypoints).toEqual([{ lat: 40.9, lon: 28.8, alt: 0, alt_reference: "AGL" }]);
    expect(plannedPayloads[0].goal).toEqual({ lat: 40.901, lon: 28.801, alt: 400, alt_reference: "MSL" });
  });

  it("sendClimb uses the aircraft's REAL current altitude as mission start and suppresses hold_altitude_msl", async () => {
    // hold_altitude_msl would otherwise flatten the WHOLE route (including
    // goal) to the current altitude whenever level flight is terrain-safe
    // (uav_adapter.py#plan_uav_mission) — silently cancelling the climb.
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock, plannedPayloads } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    // Dispatch once to make aircraft 1 "live", then feed it telemetry at
    // 600m MSL — CLIMB can only ever legally target an already-flying
    // aircraft (flight_state.py), so this mirrors the real precondition.
    await act(async () => { await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE"); });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => {
      ws.onmessage({ data: encodeFrame(makeGlobalPositionInt({ alt: 600000, relativeAlt: 600000 }), 1) });
    });

    let response;
    await act(async () => {
      response = await result.current.sendClimb([[40.95, 28.85], [40.96, 28.86]], new Set([1]), "NONE", 900);
    });

    expect(response.ok).toBe(true);
    const payload = plannedPayloads.at(-1);
    expect(payload.start.alt_reference).toBe("MSL");
    expect(payload.start.alt).toBeCloseTo(600, 3);
    expect(payload.goal).toEqual({ lat: 40.96, lon: 28.86, alt: 900, alt_reference: "MSL" });
    expect(payload.hold_altitude_msl).toBeUndefined();
    // heading/speed continuity is still preserved — only hold_altitude_msl is stripped.
    expect(Number.isFinite(payload.initial_heading_deg)).toBe(true);
  });

  it("sendClimb rejects a missing target altitude", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-1", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    const response = await result.current.sendClimb([[40.9, 28.8], [40.901, 28.801]], new Set([1]), "NONE", null);
    expect(response.ok).toBe(false);
    expect(dispatchCallCount(fetchMock)).toBe(0);
  });

  it("sendJoinSwarm posts source_mission_id + source-local sysids to the target mission the picked aircraft belongs to", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9] }),
      makeAircraftEntity("aircraft-c", { systemId: 3, position: [41.0, 29.0] }),
    ]);
    const { fetchMock, joinPayloads } = makeFetchMock({
      joinResponder: (missionId, payload) => jsonResponse({
        mission_id: missionId, source_mission_id: payload.source_mission_id, aircraft_ids: [2], formation: "V",
      }),
    });
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    // Source mission (mission-1): aircraft 1 and 2.
    await act(async () => { await result.current.sendToTarget([41.0, 29.0], new Set([1, 2]), "V"); });
    const sourceWs = FakeWebSocket.instances.at(-1);
    act(() => { sourceWs.onmessage({ data: Buffer.concat([
      encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1),
      encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 2),
    ]) }); });

    // Target mission (mission-2): aircraft 3, already flying.
    await act(async () => { await result.current.sendToTarget([42.0, 30.0], new Set([3]), "NONE"); });
    const targetWs = FakeWebSocket.instances.at(-1);
    act(() => { targetWs.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 420000000 }), 1) }); });

    let response;
    await act(async () => {
      // Aircraft 2 (source-local sysid 2) joins whichever swarm aircraft 3 is in.
      response = await result.current.sendJoinSwarm(new Set([2]), 3);
    });

    expect(response.ok).toBe(true);
    expect(response.missionId).toBe("mission-2");
    expect(joinPayloads).toHaveLength(1);
    expect(joinPayloads[0].missionId).toBe("mission-2");
    expect(joinPayloads[0].payload).toEqual({ source_mission_id: "mission-1", aircraft_ids: [2] });

    // The target mission's NEXT telemetry frame (now including the backend's
    // new sysid 2 for the joined aircraft) must resolve back to frontend
    // aircraft id 2 — proving the sysidToAircraftId cache was actually
    // invalidated/rebuilt, not stuck with the pre-join, single-aircraft map.
    act(() => {
      targetWs.onmessage({ data: Buffer.concat([
        encodeFrame(makeGlobalPositionInt({ lat: 420000000 }), 1),
        encodeFrame(makeGlobalPositionInt({ lat: 421000000 }), 2),
      ]) });
    });
    const joined = result.current.acRef.current.find(ac => ac.id === 2);
    expect(joined).toBeTruthy();
    expect(joined.currentCoords[0]).toBeCloseTo(42.1, 1);
  });

  it("sendJoinSwarm rejects picking a target aircraft already in the selection's own mission", async () => {
    const fleetStore = makeFleetStore([
      makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] }),
      makeAircraftEntity("aircraft-b", { systemId: 2, position: [40.9, 28.9] }),
    ]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    await act(async () => { await result.current.sendToTarget([41.0, 29.0], new Set([1, 2]), "V"); });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => { ws.onmessage({ data: Buffer.concat([
      encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1),
      encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 2),
    ]) }); });

    const response = await result.current.sendJoinSwarm(new Set([1]), 2);
    expect(response.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/plan/join/"), expect.anything());
  });

  it("sendJoinSwarm rejects an unresolvable target aircraft", async () => {
    const fleetStore = makeFleetStore([makeAircraftEntity("aircraft-a", { systemId: 1, position: [40.9, 28.8] })]);
    const { fetchMock } = makeFetchMock();
    global.fetch = fetchMock;
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    await act(async () => { await result.current.sendToTarget([41.0, 29.0], new Set([1]), "NONE"); });
    const ws = FakeWebSocket.instances.at(-1);
    act(() => { ws.onmessage({ data: encodeFrame(makeGlobalPositionInt({ lat: 409000000 }), 1) }); });

    const response = await result.current.sendJoinSwarm(new Set([1]), 999);
    expect(response.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/plan/join/"), expect.anything());
  });
});

// item 7: post-takeoff autopilot options must come from the backend
// (GET /takeoff/behaviors), not a permanently hardcoded frontend list — see
// TakeoffBehaviorModal.jsx's `options` prop and models.py#POST_TAKEOFF_
// BEHAVIOR_OPTIONS.
describe("useBackendTelemetryEngine postTakeoffBehaviors", () => {
  it("starts with the fallback list, then swaps in whatever GET /takeoff/behaviors returns", async () => {
    const fleetStore = makeFleetStore([]);
    global.fetch = vi.fn((url) => {
      if (String(url).includes("/takeoff/behaviors")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            post_takeoff_behaviors: [
              { value: "LOITER", label: "Backend Loiter", hint: "From the backend.", requires_cruise_altitude: false },
            ],
          }),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    // Fallback list is present immediately (synchronous initial state).
    expect(result.current.postTakeoffBehaviors.some(o => o.value === "CONTINUE")).toBe(true);

    await waitFor(() => {
      expect(result.current.postTakeoffBehaviors).toEqual([
        { value: "LOITER", label: "Backend Loiter", hint: "From the backend.", requiresCruiseAltitude: false },
      ]);
    });
  });

  it("keeps the fallback list when the backend fetch fails", async () => {
    const fleetStore = makeFleetStore([]);
    global.fetch = vi.fn(() => Promise.resolve({ ok: false, status: 500, json: async () => ({}) }));
    const { result } = renderHook(() => useBackendTelemetryEngine(true, fleetStore, { current: [] }));

    // Give the failed fetch a tick to settle, then confirm nothing changed.
    await act(async () => { await Promise.resolve(); });
    expect(result.current.postTakeoffBehaviors.map(o => o.value)).toEqual(["LOITER", "CONTINUE", "CLIMB_THEN_LOITER"]);
  });
});
