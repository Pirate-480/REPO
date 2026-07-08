import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { MavLinkProtocolV2 } from "node-mavlink";
import { common } from "mavlink-mappings";
import { useHybridEngine } from "./useHybridEngine.js";

const { GlobalPositionInt } = common;

class FakeWebSocket {
  constructor(url) { this.url = url; FakeWebSocket.instances.push(this); }
  close() { this.onclose?.(); }
}
FakeWebSocket.instances = [];

// Gerçek backend'in /ws/telemetry/{id} uç noktasının gönderdiğiyle AYNI
// çerçeveleme/kütüphaneyi (node-mavlink'in MavLinkProtocolV2'si) kullanarak
// test verisi üretir — artık sahte bir JSON string DEĞİL, gerçek MAVLink v2
// baytları. records[i] -> sysid (i+1) (bkz. main.py'nin sysid=i+1 ataması ve
// useHybridEngine.js#handleMavlinkMessages'ın aynı 1-tabanlı varsayımı).
function encodeTestMavlinkBatch(records) {
  const frames = records.map(({ lat, lon, alt, heading, speedKmh }, idx) => {
    const msg = new GlobalPositionInt();
    Object.assign(msg, {
      timeBootMs: 0,
      lat: Math.round(lat * 1e7),
      lon: Math.round(lon * 1e7),
      alt: Math.round(alt * 1000),
      relativeAlt: Math.round(alt * 1000),
      vx: Math.round((speedKmh / 3.6) * 100), vy: 0, vz: 0,
      hdg: Math.round(heading * 100),
    });
    const protocol = new MavLinkProtocolV2(idx + 1, 1);
    return protocol.serialize(msg, 0);
  });
  return Buffer.concat(frames.map(f => Buffer.from(f)));
}

function mockFetchSequence({ planOk = true, planDetail = "Gecersiz formasyon", statusSequence = ["READY"] } = {}) {
  let statusIdx = 0;
  return vi.fn((url, opts) => {
    if (url.endsWith("/plan") && opts?.method === "POST") {
      if (!planOk) return Promise.resolve({ ok: false, status: 400, json: async () => ({ detail: planDetail }) });
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ mission_id: "mission-1", status: "ACCEPTED" }) });
    }
    if (url.includes("/plan/status/")) {
      const status = statusSequence[Math.min(statusIdx, statusSequence.length - 1)];
      statusIdx++;
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ mission_id: "mission-1", status }) });
    }
    return Promise.reject(new Error("beklenmeyen fetch: " + url));
  });
}

const flush = () => new Promise(r => setTimeout(r, 0));
async function flushMany(n = 6) { for (let i = 0; i < n; i++) await flush(); }

describe("useHybridEngine", () => {
  let originalFetch, originalWebSocket;
  const drawingsRef = { current: [] };

  beforeEach(() => {
    FakeWebSocket.instances = [];
    originalFetch = global.fetch;
    originalWebSocket = global.WebSocket;
    global.WebSocket = FakeWebSocket;
  });
  afterEach(() => {
    global.fetch = originalFetch;
    global.WebSocket = originalWebSocket;
    vi.restoreAllMocks();
  });

  it("başlangıçta bekleyen filo yerel SIM motorundan gelir", () => {
    const { result } = renderHook(() => useHybridEngine(5, drawingsRef, true));
    expect(result.current.acRef.current).toHaveLength(5);
  });

  it("dispatch doğru payload ile planMission'ı çağırır, READY sonrası WS'e bağlanır ve satırları orijinal id/isim korunarak birleştirir", async () => {
    global.fetch = mockFetchSequence();
    const { result } = renderHook(() => useHybridEngine(3, drawingsRef, true));
    const idle = result.current.acRef.current;
    const selectedIds = new Set([idle[0].id, idle[1].id]);
    const originalName0 = idle[0].name;

    await act(async () => {
      result.current.sendToTarget([41, 30], selectedIds, "V");
      await flushMany();
    });

    const planCall = global.fetch.mock.calls.find(([url, opts]) => url.endsWith("/plan") && opts?.method === "POST");
    expect(planCall).toBeDefined();
    const body = JSON.parse(planCall[1].body);
    expect(body.formation).toBe("V");
    expect(body.N).toBe(2);
    expect(body.start.lat).toBe(idle[0].currentCoords[0]);
    // SIM'in rastgele (1500-5000m) irtifası DEĞİL, backend'in kendi
    // zemin+güvenlik payı clamp'inin devreye girmesi için düşük/sabit bir
    // irtifa gönderilmeli (bkz. dispatchToBackend'deki gerekçe — gerçek
    // backend'le canlı testte, ham irtifa gönderilince backend'in irtifa
    // tavanının üstünde kalıp "hava şebekesi kopuk" hatasına yol açtığı tespit edildi).
    expect(body.start.alt).toBe(0);
    expect(body.goal.alt).toBe(0);

    // Plan/bağlantı aşamasında (WS'ten henüz hiçbir satır gelmeden) uçaklar
    // haritadan KAYBOLMAMALI — hâlâ acRef.current'ta, "Görev Planlanıyor"
    // etiketiyle görünür olmalı.
    const pending = result.current.acRef.current.find(ac => ac.id === idle[0].id);
    expect(pending).toBeDefined();
    expect(pending.currentTask).toBe("GOREV_PLANLANIYOR");

    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toContain("mission-1");

    act(() => {
      ws.onmessage({ data: encodeTestMavlinkBatch([
        { lat: 41.001, lon: 30.001, alt: 2000, heading: 90, speedKmh: 150 },
        { lat: 41.002, lon: 30.002, alt: 2000, heading: 91, speedKmh: 151 },
      ]) });
    });

    const combined = result.current.acRef.current;
    const first = combined.find(ac => ac.id === idle[0].id);
    expect(first).toBeDefined();
    expect(first.name).toBe(originalName0); // orijinal isim korunmuş (mergeFrame'in türettiği DEĞİL)
    expect(first.currentCoords).toEqual([41.001, 30.001]);
    expect(combined.filter(ac => ac.id === idle[0].id)).toHaveLength(1); // idle kopyası YOK, sadece mission'daki
  });

  it("planlama başarısız olursa seçili uçaklar idle filoya geri döner ve wsStatus FAILED olur", async () => {
    global.fetch = mockFetchSequence({ planOk: false, planDetail: "Gecersiz formasyon: X" });
    const { result } = renderHook(() => useHybridEngine(3, drawingsRef, true));
    const idle = result.current.acRef.current;
    const targetId = idle[0].id;

    await act(async () => {
      result.current.sendToTarget([41, 30], new Set([targetId]), "V");
      await flushMany();
    });

    const restored = result.current.acRef.current.find(ac => ac.id === targetId);
    expect(restored).toBeDefined();
    expect(restored.currentTask).not.toBe("GOREV_PLANLANIYOR"); // etiket geri alınmış (BEKLEMEDE'ye dönmüş)
    expect(result.current.wsStatus).toBe("FAILED");
    expect(result.current.alertLogRef.current.some(a => a.msg.includes("Gecersiz formasyon"))).toBe(true);
    // Kara Kutu raporunun okuduğu blackboxRef.current.alerts'e de yazılmalı
    // (aksi halde hata mesajı canlı listede görünür ama uçuş özetinde hiç görünmezdi).
    expect(result.current.blackboxRef.current.alerts.some(a => a.msg.includes("Gecersiz formasyon"))).toBe(true);
  });

  it("aktif bir mission varken ikinci dispatch reddedilir (yeni POST /plan atılmaz)", async () => {
    global.fetch = mockFetchSequence();
    const { result } = renderHook(() => useHybridEngine(5, drawingsRef, true));
    const idle = result.current.acRef.current;

    await act(async () => {
      result.current.sendToTarget([41, 30], new Set([idle[0].id]), "V");
      await flushMany();
    });

    const countPlanCalls = () => global.fetch.mock.calls.filter(([url, opts]) => url.endsWith("/plan") && opts?.method === "POST").length;
    const before = countPlanCalls();

    act(() => { result.current.sendToTarget([42, 31], new Set([idle[1].id]), "V"); });

    expect(countPlanCalls()).toBe(before);
  });

  it("RTB sadece idle uçaklara uygulanır, mission'a bağlı uçak için konsola uyarı basar", async () => {
    global.fetch = mockFetchSequence();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = renderHook(() => useHybridEngine(3, drawingsRef, true));
    const idle = result.current.acRef.current;
    const dispatchedId = idle[0].id;
    const stillIdleId = idle[1].id;

    await act(async () => {
      result.current.sendToTarget([41, 30], new Set([dispatchedId]), "V");
      await flushMany();
    });

    act(() => { result.current.sendRTB(new Set([dispatchedId, stillIdleId])); });

    expect(warnSpy).toHaveBeenCalled();
  });
});
