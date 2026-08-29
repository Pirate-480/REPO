import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MavLinkProtocolV2 } from "node-mavlink";
import { common } from "mavlink-mappings";
import {
  planMission, pollMissionStatus, waitForMissionReady, createMissionSocket, diveMission, leaveSwarmMission, fetchTakeoffBehaviors,
  cancelTimelineTask, claimTimelineTask, updateTimelineTask,
} from "./backendMissionClient.js";

const { GlobalPositionInt } = common;

function encodeGlobalPositionIntFrame(overrides = {}, sysid = 1) {
  const msg = new GlobalPositionInt();
  Object.assign(msg, {
    timeBootMs: 0, lat: 409000000, lon: 288000000, alt: 2000000,
    relativeAlt: 2000000, vx: 0, vy: 0, vz: 0, hdg: 9000,
    ...overrides,
  });
  return Buffer.from(new MavLinkProtocolV2(sysid, 1).serialize(msg, 0));
}

function jsonResponse(body, ok = true, status = ok ? 200 : 400) {
  return { ok, status, json: async () => body };
}

const API = "http://test-api";
const WS_URL = "ws://test-ws";

describe("planMission", () => {
  let originalFetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  it("başarılı yanıtta {missionId,status} döner ve doğru URL/gövdeyle POST atar", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ mission_id: "abc123", status: "ACCEPTED" }));
    const payload = {
      start: { lat: 1, lon: 2, alt: 3 },
      goal: { lat: 4, lon: 5, alt: 6 },
      formation: "V",
      N: 5,
      client_aircraft_ids: ["aircraft-1", "aircraft-2", "aircraft-3", "aircraft-4", "aircraft-5"],
      restricted_areas: null,
      checkpoint_mode: "PASS_THROUGH",
      checkpoint_capture_radius_m: 375,
      mission_ceiling_msl: 1200,
    };
    const result = await planMission(payload, API);

    expect(result).toEqual({ missionId: "abc123", status: "ACCEPTED" });
    expect(global.fetch).toHaveBeenCalledWith(`${API}/plan`, expect.objectContaining({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }));
  });

  it("400 yanıtında backend'in `detail` mesajını taşıyan bir Error fırlatır", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ detail: "Gecersiz formasyon: X" }, false));
    await expect(planMission({}, API)).rejects.toThrow("Gecersiz formasyon: X");
  });

  it("gövde JSON değilse genel bir HTTP durum mesajına düşer", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => { throw new Error("not json"); } });
    await expect(planMission({}, API)).rejects.toThrow(/HTTP 500/);
  });

  it("409 flight-state rejection'ında structured detail'in message alanını taşıyan bir Error fırlatır (routes.py#_flight_state_http_error)", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({
      detail: {
        message: "aircraft ac-1 su an AIRBORNE fazinda; TAKEOFF bu fazdan baslatilamaz.",
        aircraft_id: "ac-1", command_type: "TAKEOFF", current_state: "AIRBORNE",
      },
    }, false, 409));
    await expect(planMission({}, API)).rejects.toThrow("aircraft ac-1 su an AIRBORNE fazinda; TAKEOFF bu fazdan baslatilamaz.");
  });
});

describe("timeline task optimistic concurrency wiring", () => {
  let originalFetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  it("cancelTimelineTask omits expected_state_version entirely when not given", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ id: "task-1", status: "CANCELLED" }));
    await cancelTimelineTask("task-1", API);
    expect(global.fetch).toHaveBeenCalledWith(`${API}/timeline/tasks/task-1`, expect.objectContaining({ method: "DELETE" }));
  });

  it("cancelTimelineTask carries expected_state_version as a query param when given", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ id: "task-1", status: "CANCELLED" }));
    await cancelTimelineTask("task-1", API, { expectedStateVersion: 3 });
    expect(global.fetch).toHaveBeenCalledWith(
      `${API}/timeline/tasks/task-1?expected_state_version=3`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("claimTimelineTask carries expected_state_version as a query param when given", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ id: "task-1", status: "DISPATCHING" }));
    await claimTimelineTask("task-1", API, { expectedStateVersion: 2 });
    expect(global.fetch).toHaveBeenCalledWith(
      `${API}/timeline/tasks/task-1/claim?expected_state_version=2`,
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("updateTimelineTask sends expected_state_version inside the PATCH body, not the URL", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ id: "task-1", status: "QUEUED" }));
    await updateTimelineTask("task-1", { scheduled_at: 123, expected_state_version: 5 }, API);
    expect(global.fetch).toHaveBeenCalledWith(`${API}/timeline/tasks/task-1`, expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ scheduled_at: 123, expected_state_version: 5 }),
    }));
  });
});

describe("fetchTakeoffBehaviors", () => {
  let originalFetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  it("camelCases requires_cruise_altitude and returns the option list", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({
      post_takeoff_behaviors: [
        { value: "LOITER", label: "Loiter", hint: "Circles.", requires_cruise_altitude: false },
        { value: "CLIMB_THEN_LOITER", label: "Climb then loiter", hint: "Climbs.", requires_cruise_altitude: true },
      ],
    }));

    const result = await fetchTakeoffBehaviors(API);

    expect(global.fetch).toHaveBeenCalledWith(`${API}/takeoff/behaviors`, expect.objectContaining({}));
    expect(result).toEqual([
      { value: "LOITER", label: "Loiter", hint: "Circles.", requiresCruiseAltitude: false },
      { value: "CLIMB_THEN_LOITER", label: "Climb then loiter", hint: "Climbs.", requiresCruiseAltitude: true },
    ]);
  });

  it("throws with the HTTP status when the request fails", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    await expect(fetchTakeoffBehaviors(API)).rejects.toThrow(/HTTP 500/);
  });

  it("returns an empty array when the response has no post_takeoff_behaviors field", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({}));
    await expect(fetchTakeoffBehaviors(API)).resolves.toEqual([]);
  });
});

describe("diveMission", () => {
  let originalFetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  it("başarılı yanıtta backend'in gövdesini döner ve doğru URL/gövdeyle POST atar", async () => {
    const responseBody = {
      mission_id: "m1",
      aircraft_ids: [1, 2],
      dive_angle_deg: 45,
      terminal_altitude_m: { 1: 700, 2: 705 },
      trajectories: { 1: [], 2: [] },
    };
    global.fetch = vi.fn().mockResolvedValue(jsonResponse(responseBody));
    const payload = { aircraft_ids: [1, 2], dive_angle_deg: 45, terminal_altitude_m: null };

    const result = await diveMission("m1", payload, API);

    expect(result).toEqual(responseBody);
    expect(global.fetch).toHaveBeenCalledWith(`${API}/plan/dive/m1`, expect.objectContaining({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }));
  });

  it("400 yanıtında backend'in `detail` mesajını taşıyan bir Error fırlatır", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ detail: "dive_angle_deg must be between 20.0 and 80.0 degrees." }, false));
    await expect(diveMission("m1", {}, API)).rejects.toThrow("dive_angle_deg must be between 20.0 and 80.0 degrees.");
  });

  it("409 flight-state rejection'ında structured detail'in message alanını taşıyan bir Error fırlatır", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({
      detail: {
        message: "aircraft ac-1 su an TAXIING fazinda; IMMEDIATE_DIVE bu fazdan baslatilamaz.",
        aircraft_id: "ac-1", command_type: "IMMEDIATE_DIVE", current_state: "TAXIING",
      },
    }, false, 409));
    await expect(diveMission("m1", {}, API)).rejects.toThrow("aircraft ac-1 su an TAXIING fazinda; IMMEDIATE_DIVE bu fazdan baslatilamaz.");
  });

  it("gövde JSON değilse genel bir HTTP durum mesajına düşer", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => { throw new Error("not json"); } });
    await expect(diveMission("m1", {}, API)).rejects.toThrow(/HTTP 500/);
  });
});

describe("leaveSwarmMission", () => {
  let originalFetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  it("başarılı yanıtta backend'in gövdesini döner ve doğru URL/gövdeyle POST atar", async () => {
    const responseBody = {
      mission_id: "m1",
      aircraft_ids: [2],
      remaining_aircraft_ids: [1, 3],
      hold_centers: { 2: { latitude: 41.0, longitude: 29.0, radius_m: 200 } },
    };
    global.fetch = vi.fn().mockResolvedValue(jsonResponse(responseBody));
    const payload = { aircraft_ids: [2] };

    const result = await leaveSwarmMission("m1", payload, API);

    expect(result).toEqual(responseBody);
    expect(global.fetch).toHaveBeenCalledWith(`${API}/plan/leave/m1`, expect.objectContaining({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }));
  });

  it("400 yanıtında backend'in `detail` mesajını taşıyan bir Error fırlatır", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ detail: "At least one aircraft must remain in the swarm." }, false));
    await expect(leaveSwarmMission("m1", {}, API)).rejects.toThrow("At least one aircraft must remain in the swarm.");
  });

  it("gövde JSON değilse genel bir HTTP durum mesajına düşer", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => { throw new Error("not json"); } });
    await expect(leaveSwarmMission("m1", {}, API)).rejects.toThrow(/HTTP 500/);
  });
});

describe("pollMissionStatus", () => {
  let originalFetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  it("doğru URL'e GET atar ve {missionId,status} döner", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ mission_id: "m1", status: "READY" }));
    const result = await pollMissionStatus("m1", API);
    expect(result).toEqual({ missionId: "m1", status: "READY" });
    expect(global.fetch).toHaveBeenCalledWith(`${API}/plan/status/m1`);
  });
});

describe("waitForMissionReady", () => {
  let originalFetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  it("READY olana kadar poll'lar, her durum değişikliğini onStatusChange'e bildirir", async () => {
    const statuses = ["ACCEPTED", "BUILDING_ENVIRONMENT", "READY"];
    let call = 0;
    global.fetch = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ mission_id: "m1", status: statuses[call++] })));
    const onStatusChange = vi.fn();

    await waitForMissionReady("m1", API, { intervalMs: 1, onStatusChange });

    expect(onStatusChange.mock.calls.map(c => c[0])).toEqual(statuses);
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it("\"FAILED: ...\" durumunda backend mesajını taşıyan bir Error fırlatır", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ mission_id: "m1", status: "FAILED: Baslangic zemin yuksekligi okunamadi." }));
    await expect(waitForMissionReady("m1", API, { intervalMs: 1 })).rejects.toThrow("Baslangic zemin yuksekligi okunamadi.");
  });

  it("signal.aborted true ise bekleme durur ve reddeder", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ mission_id: "m1", status: "ACCEPTED" }));
    const controller = new AbortController();
    controller.abort();
    await expect(waitForMissionReady("m1", API, { intervalMs: 1, signal: controller.signal })).rejects.toThrow();
  });
});

describe("createMissionSocket", () => {
  class FakeWebSocket {
    constructor(url) { this.url = url; FakeWebSocket.instances.push(this); }
    close() { this.onclose?.(); }
  }
  FakeWebSocket.instances = [];

  let originalWebSocket;
  beforeEach(() => {
    FakeWebSocket.instances = [];
    originalWebSocket = global.WebSocket;
    global.WebSocket = FakeWebSocket;
  });
  afterEach(() => { global.WebSocket = originalWebSocket; });

  it("doğru URL'e (gerçek MAVLink uç noktası) bağlanır, binary olarak ayarlar ve gelen çerçeveyi onMessages'a iletir", () => {
    const onMessages = vi.fn();
    createMissionSocket("m1", WS_URL, { onMessages });
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toBe(`${WS_URL}/ws/telemetry/m1`);
    expect(ws.binaryType).toBe("arraybuffer");

    ws.onmessage({ data: encodeGlobalPositionIntFrame({ lat: 409000000 }, 1) });
    expect(onMessages).toHaveBeenCalledTimes(1);
    const [messages] = onMessages.mock.calls[0];
    expect(messages).toHaveLength(1);
    expect(messages[0].sysid).toBe(1);
    expect(messages[0].message).toBeInstanceOf(GlobalPositionInt);
    expect(messages[0].message.lat).toBe(409000000);
  });

  it("çözülemeyen veri onError'a iletir, onMessages'ı çağırmaz", () => {
    const onMessages = vi.fn();
    const onError = vi.fn();
    createMissionSocket("m1", WS_URL, { onMessages, onError });
    const ws = FakeWebSocket.instances[0];
    ws.onmessage({ data: Symbol("bozuk") }); // new Uint8Array(Symbol(...)) fırlatır
    expect(onMessages).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalled();
  });

  it("close() çağrısı soketi kapatır", () => {
    const onClose = vi.fn();
    const handle = createMissionSocket("m1", WS_URL, { onClose });
    handle.close();
    expect(onClose).toHaveBeenCalled();
  });
});
