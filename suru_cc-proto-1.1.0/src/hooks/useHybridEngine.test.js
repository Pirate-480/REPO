import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { MavLinkProtocolV2 } from "node-mavlink";
import { common } from "mavlink-mappings";
import { useHybridEngine } from "./useHybridEngine.js";

const { GlobalPositionInt, SysStatus } = common;

class FakeWebSocket {
  constructor(url) { this.url = url; FakeWebSocket.instances.push(this); }
  close() { this.onclose?.(); }
}
FakeWebSocket.instances = [];

// mavlinkDecoder.test.js'teki AYNI desen — gerçek node-mavlink serialize
// yolunu kullanır, backend'in main.py#encode_swarm_mavlink_batch'inin
// ürettiği GERÇEK MAVLink v2 çerçevelemesini/CRC'sini doğrular.
function makeGlobalPositionInt({ lat, lon, alt, hdg, vx = 0, vy = 0 }) {
  const msg = new GlobalPositionInt();
  Object.assign(msg, {
    timeBootMs: 1000, lat: Math.round(lat * 1e7), lon: Math.round(lon * 1e7),
    alt: Math.round(alt * 1000), relativeAlt: Math.round(alt * 1000), vx, vy, vz: 0, hdg: Math.round(hdg * 100),
  });
  return msg;
}

// main.py#encode_swarm_mavlink_batch'in her uçak için AYRICA gönderdiği pil
// mesajı — battery verilmezse (çoğu testte konum yeterli) hiç eklenmez.
function makeSysStatus(batteryRemaining) {
  const msg = new SysStatus();
  Object.assign(msg, {
    onboardControlSensorsPresent: 0, onboardControlSensorsEnabled: 0, onboardControlSensorsHealth: 0,
    load: 0, voltageBattery: 0xffff, currentBattery: -1,
    batteryRemaining, dropRateComm: 0, errorsComm: 0,
    errorsCount1: 0, errorsCount2: 0, errorsCount3: 0, errorsCount4: 0,
  });
  return msg;
}

function encodeMavlinkBatch(rows) {
  const frames = [];
  for (const { sysid, battery, ...fields } of rows) {
    frames.push(new MavLinkProtocolV2(sysid, 1).serialize(makeGlobalPositionInt(fields), 0));
    if (battery !== undefined) {
      frames.push(new MavLinkProtocolV2(sysid, 1).serialize(makeSysStatus(battery), 0));
    }
  }
  return Buffer.concat(frames.map(f => Buffer.from(f)));
}

function mockFetchSequence({
  planOk = true, planDetail = "Gecersiz formasyon", statusSequence = ["READY"],
  telemetryExtra = null, // { aircraft: [...], mission: {...} } | null (verilmezse nötr/boş cevap)
} = {}) {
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
    if (url.includes("/alarms/")) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ mission_id: "mission-1", alarms: [] }) });
    }
    if (url.includes("/plan/telemetry-extra/")) {
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => telemetryExtra ?? { aircraft: [], mission: { progress: 0, etaSeconds: null, status: "ACTIVE" } },
      });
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

  it("başlangıçta bekleyen filo statik roster'dan gelir", () => {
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
    // Statik roster'ın sabit (0) irtifası DEĞİL, backend'in kendi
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
      ws.onmessage({ data: encodeMavlinkBatch([
        { sysid: 1, lat: 41.001, lon: 30.001, alt: 2000, hdg: 90 },
        { sysid: 2, lat: 41.002, lon: 30.002, alt: 2000, hdg: 91 },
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

  it("aynı anda birden fazla mission dispatch edilebilir (her biri kendi POST /plan + WS bağlantısını açar)", async () => {
    global.fetch = mockFetchSequence();
    const { result } = renderHook(() => useHybridEngine(5, drawingsRef, true));
    const idle = result.current.acRef.current;
    const countPlanCalls = () => global.fetch.mock.calls.filter(([url, opts]) => url.endsWith("/plan") && opts?.method === "POST").length;

    await act(async () => {
      result.current.sendToTarget([41, 30], new Set([idle[0].id]), "V");
      await flushMany();
    });
    expect(countPlanCalls()).toBe(1);
    expect(FakeWebSocket.instances).toHaveLength(1);

    await act(async () => {
      result.current.sendToTarget([42, 31], new Set([idle[1].id]), "V");
      await flushMany();
    });
    expect(countPlanCalls()).toBe(2); // ikinci mission için de bağımsız bir POST /plan atıldı
    expect(FakeWebSocket.instances).toHaveLength(2); // iki bağımsız WS bağlantısı
  });

  it("zaten bir mission'a bağlı (henüz handoff olmamış) bir uçak ikinci kez dispatch edilmez", async () => {
    global.fetch = mockFetchSequence();
    const { result } = renderHook(() => useHybridEngine(5, drawingsRef, true));
    const idle = result.current.acRef.current;
    const targetId = idle[0].id;

    await act(async () => {
      result.current.sendToTarget([41, 30], new Set([targetId]), "V");
      await flushMany();
    });

    const countPlanCalls = () => global.fetch.mock.calls.filter(([url, opts]) => url.endsWith("/plan") && opts?.method === "POST").length;
    const before = countPlanCalls();

    act(() => { result.current.sendToTarget([42, 31], new Set([targetId]), "V"); }); // AYNI uçağı tekrar seç

    expect(countPlanCalls()).toBe(before); // yeni POST /plan atılmadı
    expect(result.current.alertLogRef.current.some(a => a.msg.includes("already belong"))).toBe(true);
  });

  it("handoff olmuş (canlı) bir mission uçağı seçilip farklı bir hedefe yönlendirilebilir — eski mission'ın diğer uçağı etkilenmez", async () => {
    global.fetch = mockFetchSequence();
    const { result } = renderHook(() => useHybridEngine(3, drawingsRef, true));
    const idle = result.current.acRef.current;
    const [idA, idB] = [idle[0].id, idle[1].id];

    // Mission A: idA + idB birlikte dispatch edilir ve handoff olur.
    await act(async () => {
      result.current.sendToTarget([41, 30], new Set([idA, idB]), "V");
      await flushMany();
    });
    const wsA = FakeWebSocket.instances[0];
    act(() => {
      wsA.onmessage({ data: encodeMavlinkBatch([
        { sysid: 1, lat: 41.001, lon: 30.001, alt: 2000, hdg: 90 },
        { sysid: 2, lat: 41.002, lon: 30.002, alt: 2000, hdg: 90 },
      ]) });
    });
    expect(result.current.acRef.current.find(ac => ac.id === idA).currentCoords).toEqual([41.001, 30.001]);

    // idA (hâlâ Mission A'nın canlı verisiyle güncellenen bir uçak) şimdi
    // TEK BAŞINA seçilip YENİ bir hedefe yönlendiriliyor — Mission B.
    const countPlanCalls = () => global.fetch.mock.calls.filter(([url, opts]) => url.endsWith("/plan") && opts?.method === "POST").length;
    const before = countPlanCalls();
    await act(async () => {
      result.current.sendToTarget([50, 40], new Set([idA]), "V");
      await flushMany();
    });
    expect(countPlanCalls()).toBe(before + 1); // Mission B için bağımsız bir POST /plan atıldı
    expect(FakeWebSocket.instances).toHaveLength(2);

    const wsB = FakeWebSocket.instances[1];
    act(() => {
      wsB.onmessage({ data: encodeMavlinkBatch([
        { sysid: 1, lat: 50.001, lon: 40.001, alt: 2000, hdg: 0 },
      ]) });
    });
    // idA artık Mission B'nin konumunu yansıtıyor.
    expect(result.current.acRef.current.find(ac => ac.id === idA).currentCoords).toEqual([50.001, 40.001]);

    // Mission A'dan (ESKİ mission) yeni bir kare gelirse: idB (hâlâ Mission
    // A'ya ait) güncellenmeli, ama idA (artık Mission B'ye devretmiş) bu
    // ESKİ mission'ın satırıyla ARTIK GÜNCELLENMEMELİ (sahiplik devri).
    act(() => {
      wsA.onmessage({ data: encodeMavlinkBatch([
        { sysid: 1, lat: 41.999, lon: 30.999, alt: 2000, hdg: 90 },
        { sysid: 2, lat: 41.500, lon: 30.500, alt: 2000, hdg: 90 },
      ]) });
    });
    const combined = result.current.acRef.current;
    expect(combined.find(ac => ac.id === idA).currentCoords).toEqual([50.001, 40.001]); // DEĞİŞMEDİ
    expect(combined.find(ac => ac.id === idB).currentCoords).toEqual([41.5, 30.5]); // Mission A hâlâ akıyor
  });

  it("RTB, halihazırda handoff olmamış (bekleyen) bir mission uçağını sessizce atlar", async () => {
    global.fetch = mockFetchSequence();
    const { result } = renderHook(() => useHybridEngine(3, drawingsRef, true));
    const idle = result.current.acRef.current;
    const dispatchedId = idle[0].id;
    const stillIdleId = idle[1].id;

    await act(async () => {
      result.current.sendToTarget([41, 30], new Set([dispatchedId]), "V");
      await flushMany();
    });

    const countPlanCalls = () => global.fetch.mock.calls.filter(([url, opts]) => url.endsWith("/plan") && opts?.method === "POST").length;
    const before = countPlanCalls();
    act(() => { result.current.sendRTB(new Set([dispatchedId, stillIdleId])); });
    // Henüz handoff olmamış uçak için ne yeni bir POST /plan (RTB redirect)
    // ne de roster'ın kendi sendRTB'si tetiklenir — sadece stillIdleId üsse döner.
    expect(countPlanCalls()).toBe(before);
    expect(result.current.acRef.current.find(ac => ac.id === stillIdleId).currentTask).toBe("PISTE_DON");
  });

  it("RTB, handoff olmuş (canlı) bir mission uçağını da üsse yönlendirir (redirect)", async () => {
    global.fetch = mockFetchSequence();
    const { result } = renderHook(() => useHybridEngine(3, drawingsRef, true));
    const idle = result.current.acRef.current;
    const liveId = idle[0].id;
    const stillIdleId = idle[1].id;

    await act(async () => {
      result.current.sendToTarget([41, 30], new Set([liveId]), "V");
      await flushMany();
    });
    const ws = FakeWebSocket.instances[0];
    act(() => {
      ws.onmessage({ data: encodeMavlinkBatch([{ sysid: 1, lat: 41.001, lon: 30.001, alt: 2000, hdg: 90 }]) });
    });
    expect(result.current.acRef.current.find(ac => ac.id === liveId)).toBeDefined(); // artık canlı

    const countPlanCalls = () => global.fetch.mock.calls.filter(([url, opts]) => url.endsWith("/plan") && opts?.method === "POST").length;
    const before = countPlanCalls();
    await act(async () => {
      result.current.sendRTB(new Set([liveId, stillIdleId]));
      await flushMany();
    });
    expect(countPlanCalls()).toBe(before + 1); // liveId için üsse dönüş mission'ı POST edildi
    expect(result.current.acRef.current.find(ac => ac.id === stillIdleId).currentTask).toBe("PISTE_DON"); // idle uçak da AYRICA döndü
  });

  describe("pil bilgisi — backend'in SYS_STATUS mesajından (main.py#encode_swarm_mavlink_batch) gelir", () => {
    it("gerçek battery_remaining değeri ac.battery'ye yansır (placeholder %100 DEĞİL)", async () => {
      global.fetch = mockFetchSequence();
      const { result } = renderHook(() => useHybridEngine(2, drawingsRef, true));
      const idle = result.current.acRef.current;
      const targetId = idle[0].id;

      await act(async () => {
        result.current.sendToTarget([41, 30], new Set([targetId]), "V");
        await flushMany();
      });
      const ws = FakeWebSocket.instances[0];

      act(() => {
        ws.onmessage({ data: encodeMavlinkBatch([{ sysid: 1, lat: 41.001, lon: 30.001, alt: 2000, hdg: 90, battery: 42 }]) });
      });

      const ac = result.current.acRef.current.find(a => a.id === targetId);
      expect(ac.battery).toBe(42);
    });

    it("SYS_STATUS mesajı bu karede gelmezse (ör. eski backend) battery placeholder'da (%100) kalır", async () => {
      global.fetch = mockFetchSequence();
      const { result } = renderHook(() => useHybridEngine(2, drawingsRef, true));
      const idle = result.current.acRef.current;
      const targetId = idle[0].id;

      await act(async () => {
        result.current.sendToTarget([41, 30], new Set([targetId]), "V");
        await flushMany();
      });
      const ws = FakeWebSocket.instances[0];

      act(() => {
        ws.onmessage({ data: encodeMavlinkBatch([{ sysid: 1, lat: 41.001, lon: 30.001, alt: 2000, hdg: 90 }]) }); // battery yok
      });

      const ac = result.current.acRef.current.find(a => a.id === targetId);
      expect(ac.battery).toBe(100);
    });

    it("pil GERÇEKTEN azaldıkça (ard arda kareler) ac.battery güncel değeri yansıtır", async () => {
      global.fetch = mockFetchSequence();
      const { result } = renderHook(() => useHybridEngine(2, drawingsRef, true));
      const idle = result.current.acRef.current;
      const targetId = idle[0].id;

      await act(async () => {
        result.current.sendToTarget([41, 30], new Set([targetId]), "V");
        await flushMany();
      });
      const ws = FakeWebSocket.instances[0];

      act(() => {
        ws.onmessage({ data: encodeMavlinkBatch([{ sysid: 1, lat: 41.001, lon: 30.001, alt: 2000, hdg: 90, battery: 80 }]) });
      });
      expect(result.current.acRef.current.find(a => a.id === targetId).battery).toBe(80);

      act(() => {
        ws.onmessage({ data: encodeMavlinkBatch([{ sysid: 1, lat: 41.002, lon: 30.002, alt: 2000, hdg: 90, battery: 79 }]) });
      });
      expect(result.current.acRef.current.find(a => a.id === targetId).battery).toBe(79);
    });
  });

  describe("risk skoru / battery-fuel ETA'sı / mission ilerlemesi — TAMAMEN backend'den (/plan/telemetry-extra), frontend hiçbir hesap yapmaz", () => {
    // ALARM_POLL_INTERVAL_MS (2sn) gerçek zamanda dolmalı — bu birkaç test
    // GERÇEKTEN ~2sn sürer (fake timer KULLANILMIYOR, dosyanın geri kalanının
    // flush/flushMany deseniyle — gerçek setTimeout'a dayanan — çakışmaması için).
    it("backend'in /plan/telemetry-extra'dan döndürdüğü riskScore/batteryMinutesRemaining/fuelRangeKm ilgili uçağa YAZILIR", async () => {
      global.fetch = mockFetchSequence({
        telemetryExtra: {
          aircraft: [{ aircraftId: 1, riskScore: 63.5, batteryMinutesRemaining: 42.1, fuelRangeKm: 88.4 }],
          mission: { progress: 0.3, etaSeconds: 55.2, status: "ACTIVE" },
        },
      });
      const { result } = renderHook(() => useHybridEngine(1, drawingsRef, true));
      const targetId = result.current.acRef.current[0].id;

      await act(async () => {
        result.current.sendToTarget([41, 30], new Set([targetId]), "V");
        await flushMany();
      });
      const ws = FakeWebSocket.instances[0];
      act(() => {
        ws.onmessage({ data: encodeMavlinkBatch([{ sysid: 1, lat: 41.001, lon: 30.001, alt: 2000, hdg: 90 }]) });
      });

      // Poll ilk kez mount anında (henüz mission yokken) boşa çalışmıştı —
      // gerçek missionId'li ilk poll'u görmek için bir SONRAKİ interval
      // tetiklenmesini (2sn) GERÇEK zamanda beklememiz gerekiyor.
      await new Promise(r => setTimeout(r, 2200));

      const ac = result.current.acRef.current.find(a => a.id === targetId);
      expect(ac.riskScore).toBe(63.5);
      expect(ac.riskLevel).toBe("WARNING"); // riskLevelFromScore(63.5) — RISK_WARNING_SCORE=50 eşiğini aşıyor
      expect(ac.batteryMinutesRemaining).toBe(42.1);
      expect(ac.fuelRangeKm).toBe(88.4);
    }, 10000);

    it("mission ilerlemesi/ETA'sı engine.missionsRef'e (Missions paneli) GERÇEK backend verisiyle yazılır", async () => {
      global.fetch = mockFetchSequence({
        telemetryExtra: {
          aircraft: [{ aircraftId: 1, riskScore: 0, batteryMinutesRemaining: 100, fuelRangeKm: 50 }],
          mission: { progress: 0.75, etaSeconds: 30.0, status: "ACTIVE" },
        },
      });
      const { result } = renderHook(() => useHybridEngine(1, drawingsRef, true));
      const targetId = result.current.acRef.current[0].id;

      await act(async () => {
        result.current.sendToTarget([41, 30], new Set([targetId]), "V");
        await flushMany();
      });
      const ws = FakeWebSocket.instances[0];
      act(() => {
        ws.onmessage({ data: encodeMavlinkBatch([{ sysid: 1, lat: 41.001, lon: 30.001, alt: 2000, hdg: 90 }]) });
      });

      await new Promise(r => setTimeout(r, 2200));

      const missions = result.current.missionsRef.current;
      expect(missions).toHaveLength(1);
      expect(missions[0].progress).toBe(0.75);
      expect(missions[0].etaSeconds).toBe(30.0);
      expect(missions[0].status).toBe("ACTIVE");
      expect(missions[0].aircraftCount).toBe(1);
      expect(missions[0].aircraftIds).toEqual([targetId]);
    }, 10000);
  });

  describe("kara kutu — gerçek backend telemetrisiyle beslenir (mock/sahte veri YOK)", () => {
    it("her gerçek telemetri karesinde aircraftStats.speedSum/ticks GÜNCELLENİR (örnekleme oranından bağımsız)", async () => {
      global.fetch = mockFetchSequence();
      const { result } = renderHook(() => useHybridEngine(2, drawingsRef, true));
      const idle = result.current.acRef.current;
      const targetId = idle[0].id;

      await act(async () => {
        result.current.sendToTarget([41, 30], new Set([targetId]), "V");
        await flushMany();
      });
      const ws = FakeWebSocket.instances[0];

      // vx=100,vy=0 → speed = hypot(100,0)/100*3.6 = 3.6 km/h (mavlinkDecoder.js#mavlinkMessagesToWireRows)
      act(() => {
        ws.onmessage({ data: encodeMavlinkBatch([{ sysid: 1, lat: 41.001, lon: 30.001, alt: 2000, hdg: 90, vx: 100, vy: 0 }]) });
      });
      act(() => {
        ws.onmessage({ data: encodeMavlinkBatch([{ sysid: 1, lat: 41.002, lon: 30.002, alt: 2000, hdg: 90, vx: 100, vy: 0 }]) });
      });

      const stats = result.current.blackboxRef.current.aircraftStats[targetId];
      expect(stats).toBeDefined();
      expect(stats.ticks).toBe(2);
      expect(stats.speedSum).toBeCloseTo(7.2, 5); // 2 kare x 3.6 km/h
    });

    it("örnekleme %100 zorlanınca (Math.random=0) gerçek konum/hız 'records'a yazılır", async () => {
      const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0);
      global.fetch = mockFetchSequence();
      const { result } = renderHook(() => useHybridEngine(2, drawingsRef, true));
      const idle = result.current.acRef.current;
      const targetId = idle[0].id;

      await act(async () => {
        result.current.sendToTarget([41, 30], new Set([targetId]), "V");
        await flushMany();
      });
      const ws = FakeWebSocket.instances[0];

      act(() => {
        ws.onmessage({ data: encodeMavlinkBatch([{ sysid: 1, lat: 41.001, lon: 30.001, alt: 2000, hdg: 90, vx: 100, vy: 0 }]) });
      });

      const records = result.current.blackboxRef.current.records;
      expect(records.length).toBeGreaterThan(0);
      const rec = records[records.length - 1];
      expect(rec.id).toBe(targetId);
      expect(rec.lat).toBeCloseTo(41.001, 5);
      expect(rec.lng).toBeCloseTo(30.001, 5);
      randomSpy.mockRestore();
    });

    it("gerçek bir RTB komutu, o uçağın rtbCount'unu artırır", async () => {
      global.fetch = mockFetchSequence();
      const { result } = renderHook(() => useHybridEngine(2, drawingsRef, true));
      const idle = result.current.acRef.current;
      const liveId = idle[0].id;

      await act(async () => {
        result.current.sendToTarget([41, 30], new Set([liveId]), "V");
        await flushMany();
      });
      const ws = FakeWebSocket.instances[0];
      act(() => {
        ws.onmessage({ data: encodeMavlinkBatch([{ sysid: 1, lat: 41.001, lon: 30.001, alt: 2000, hdg: 90 }]) });
      });
      expect(result.current.blackboxRef.current.aircraftStats[liveId].rtbCount).toBe(0);

      await act(async () => {
        result.current.sendRTB(new Set([liveId]));
        await flushMany();
      });
      expect(result.current.blackboxRef.current.aircraftStats[liveId].rtbCount).toBe(1);
    });
  });
});
