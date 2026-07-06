import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mergeFrame, applyDetection, STALE_TIMEOUT_MS } from "./telemetryReconciler.js";
import { ATATURK_COORDS } from "./TelemetryData.js";

describe("mergeFrame — yeni ve mevcut uçak birleştirme", () => {
  it("daha önce görülmemiş bir id için yeni bir uçak kaydı oluşturur", () => {
    const row = [1, null, 40.9, 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [row], new Map());
    const ac = next.get(1);
    expect(ac).toBeDefined();
    expect(ac.currentCoords).toEqual([40.9, 28.8]);
    expect(ac.altitude).toBe(2000);
    expect(ac.heading).toBe(90);
    expect(ac.speed).toBe(150);
    expect(ac.moving).toBe(true);
  });

  it("mevcut bir uçağın origin/name/selected gibi alanlarını korur, dinamik alanları günceller", () => {
    const previous = new Map([[1, {
      id: 1, name: "SÜRÜ-001", origin: "ADANA", selected: true,
      currentCoords: [37, 35], trail: [[37, 35]],
    }]]);
    const row = [1, 5, 37.1, 35.1, 2500, 45, 200];
    const next = mergeFrame(previous, [row], new Map());
    const ac = next.get(1);
    expect(ac.name).toBe("SÜRÜ-001");
    expect(ac.origin).toBe("ADANA");
    expect(ac.selected).toBe(true);
    expect(ac.swarmId).toBe(5);
    expect(ac.currentCoords).toEqual([37.1, 35.1]);
    expect(ac.trail).toEqual([[37, 35], [37.1, 35.1]]);
  });

  it("bu frame'de görünmeyen ama STALE_TIMEOUT_MS içinde olan bir uçağı korur", () => {
    const previous = new Map([[1, { id: 1, currentCoords: [40, 29] }]]);
    const lastSeenAt = new Map([[1, 1000]]);
    const next = mergeFrame(previous, [], lastSeenAt, 1000 + STALE_TIMEOUT_MS - 1);
    expect(next.has(1)).toBe(true);
  });

  it("STALE_TIMEOUT_MS aşılan bir uçağı filodan düşürür", () => {
    const previous = new Map([[1, { id: 1, currentCoords: [40, 29] }]]);
    const lastSeenAt = new Map([[1, 1000]]);
    const next = mergeFrame(previous, [], lastSeenAt, 1000 + STALE_TIMEOUT_MS + 1);
    expect(next.has(1)).toBe(false);
    expect(lastSeenAt.has(1)).toBe(false);
  });
});

describe("mergeFrame — geçersiz satır doğrulaması (veri kontrolleri)", () => {
  let warnSpy;
  beforeEach(() => { warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {}); });
  afterEach(() => { warnSpy.mockRestore(); });

  it("NaN koordinatlı bir satırı atlar ve uyarır, diğer satırları etkilemez", () => {
    const badRow = [1, null, NaN, 28.8, 2000, 90, 150];
    const goodRow = [2, null, 40.9, 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [badRow, goodRow], new Map());
    expect(next.has(1)).toBe(false);
    expect(next.has(2)).toBe(true);
    expect(warnSpy).toHaveBeenCalled();
  });

  it("eksik alanlı (7'den kısa) bir satırı atlar", () => {
    const shortRow = [1, null, 40.9, 28.8];
    const next = mergeFrame(new Map(), [shortRow], new Map());
    expect(next.size).toBe(0);
  });

  it("id'si null/undefined olan bir satırı atlar", () => {
    const row = [null, null, 40.9, 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [row], new Map());
    expect(next.size).toBe(0);
  });

  it("string tipinde sayısal alan içeren bir satırı atlar (tip doğrulaması)", () => {
    const row = [1, null, "40.9", 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [row], new Map());
    expect(next.size).toBe(0);
  });

  it("swarmId=null olması geçerli bir satırı reddetmez (nötr sürü)", () => {
    const row = [1, null, 40.9, 28.8, 2000, 90, 150];
    const next = mergeFrame(new Map(), [row], new Map());
    expect(next.has(1)).toBe(true);
  });
});

describe("applyDetection", () => {
  it("geofence dışındaki uçak için geofenceAlert=true işaretler", () => {
    const list = [{ id: 1, origin: "ATATÜRK", currentCoords: [0, 0] }];
    const [ac] = applyDetection(list);
    expect(ac.geofenceAlert).toBe(true);
  });

  it("geofence içindeki uçak için geofenceAlert=false işaretler", () => {
    const list = [{ id: 1, origin: "ATATÜRK", currentCoords: [...ATATURK_COORDS] }];
    const [ac] = applyDetection(list);
    expect(ac.geofenceAlert).toBe(false);
  });

  it("çarpışma eşiği altındaki bir çifti collisionAlert=true yapar", () => {
    const list = [
      { id: 1, origin: "ATATÜRK", currentCoords: [...ATATURK_COORDS] },
      { id: 2, origin: "ATATÜRK", currentCoords: [ATATURK_COORDS[0] + 0.0001, ATATURK_COORDS[1]] },
    ];
    const onAlert = vi.fn();
    const result = applyDetection(list, onAlert);
    expect(result.find(a => a.id === 1).collisionAlert).toBe(true);
    expect(result.find(a => a.id === 2).collisionAlert).toBe(true);
  });
});
