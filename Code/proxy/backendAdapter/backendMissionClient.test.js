import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MavLinkProtocolV2 } from "node-mavlink";
import { common } from "mavlink-mappings";
import { cancelMission, planMission, pollMissionStatus, waitForMissionReady, createMissionSocket } from "./backendMissionClient.js";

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
    const payload = { start: { lat: 1, lon: 2, alt: 3 }, goal: { lat: 4, lon: 5, alt: 6 }, formation: "V", N: 5, restricted_areas: null };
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
});

describe("cancelMission", () => {
  let originalFetch;
  beforeEach(() => { originalFetch = global.fetch; });
  afterEach(() => { global.fetch = originalFetch; });

  it("mission iptali için doğru uca POST atar", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ mission_id: "m1", status: "CANCELLED", evicted: true }));
    await expect(cancelMission("m1", API)).resolves.toMatchObject({ status: "CANCELLED", evicted: true });
    expect(global.fetch).toHaveBeenCalledWith(`${API}/plan/m1/cancel`, { method: "POST" });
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
