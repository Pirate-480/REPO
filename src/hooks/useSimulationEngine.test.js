import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("../engine/simulationEngine.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, stepSimulation: vi.fn(actual.stepSimulation) };
});

import { useSimulationEngine } from "./useSimulationEngine.js";
import { stepSimulation, TICK_MS } from "../engine/simulationEngine.js";
import { getFormationOffsets } from "../services/TelemetryData.js";

describe("useSimulationEngine — sendRTB (regresyon: eski rotaya devam etme hatası)", () => {
  it("waypoints'i temizler, rtb=true ve currentTask=PISTE_DON yapar", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [{
        id: 1, origin: "ATATÜRK", swarmId: 3, waypoints: [[41, 29], [42, 30]],
        moving: true, rtb: false, currentTask: "ROTA_TAKIP",
      }];
    });

    act(() => { result.current.sendRTB(new Set([1])); });

    const ac = result.current.acRef.current[0];
    expect(ac.rtb).toBe(true);
    expect(ac.moving).toBe(true);
    expect(ac.currentTask).toBe("PISTE_DON");
    // Eski hatada bu alan temizlenmiyordu — uçak üsse varınca kalan
    // waypoint'lere devam edip rtb=true görünürken fiilen üsten uzaklaşıyordu.
    expect(ac.waypoints).toEqual([]);
  });

  it("seçili olmayan uçakları etkilemez", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [
        { id: 1, origin: "ATATÜRK", waypoints: [[41, 29]], moving: false, rtb: false },
        { id: 2, origin: "ATATÜRK", waypoints: [[41, 29]], moving: false, rtb: false },
      ];
    });
    act(() => { result.current.sendRTB(new Set([1])); });
    const ac2 = result.current.acRef.current.find(a => a.id === 2);
    expect(ac2.rtb).toBe(false);
    expect(ac2.waypoints).toEqual([[41, 29]]);
  });

  it("formationLeaderId/formationOffset'i temizler — RTB her uçağı bağımsız üsse gönderdiği için formasyonu kırar", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [{
        id: 2, origin: "ATATÜRK", formationLeaderId: 1, formationOffset: [0.001, 0.001],
        moving: true, rtb: false, waypoints: [],
      }];
    });
    act(() => { result.current.sendRTB(new Set([2])); });
    const ac = result.current.acRef.current[0];
    expect(ac.formationLeaderId).toBeNull();
    expect(ac.formationOffset).toBeNull();
  });
});

describe("useSimulationEngine — resetFleet / disbandSwarm / formSwarm", () => {
  it("resetFleet filoyu istenen boyutta yeniden üretir ve fleetVersion'ı artırır", () => {
    const { result } = renderHook(() => useSimulationEngine(5, { current: [] }, false));
    const versionBefore = result.current.fleetVersion;
    act(() => { result.current.resetFleet(12); });
    expect(result.current.acRef.current).toHaveLength(12);
    expect(result.current.fleetVersion).toBe(versionBefore + 1);
  });

  it("disbandSwarm seçili uçakların swarmId'sini VE formasyon bağını temizler, diğerlerini etkilemez", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [
        { id: 1, swarmId: 7, formationLeaderId: null, formationOffset: null },
        { id: 2, swarmId: 7, formationLeaderId: 1, formationOffset: [0.001, 0] },
      ];
    });
    act(() => { result.current.disbandSwarm(new Set([1, 2])); });
    const [a1, a2] = [1, 2].map(id => result.current.acRef.current.find(a => a.id === id));
    expect(a1.swarmId).toBeNull();
    expect(a2.swarmId).toBeNull();
    expect(a2.formationLeaderId).toBeNull();
    expect(a2.formationOffset).toBeNull();
  });

  it("formSwarm seçili 2+ uçağa yeni, paylaşılan bir swarmId atar; seçili olmayanı etkilemez", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [
        { id: 1, swarmId: null }, { id: 2, swarmId: null }, { id: 3, swarmId: null },
      ];
    });
    act(() => { result.current.formSwarm(new Set([1, 2])); });
    const [a1, a2, a3] = [1, 2, 3].map(id => result.current.acRef.current.find(a => a.id === id));
    expect(a1.swarmId).not.toBeNull();
    expect(a1.swarmId).toBe(a2.swarmId);
    expect(a3.swarmId).toBeNull();
  });

  it("disbandSwarm bir ALT GRUBU koparınca KALAN üyeleri son kullanılan formasyona göre (küçülmüş sayıya uyacak şekilde) yeniden diziyor", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [
        { id: 1, name: "A", origin: "ATATÜRK", currentCoords: [40, 29], waypoints: [], swarmId: null },
        { id: 2, name: "B", origin: "ATATÜRK", currentCoords: [40, 29], waypoints: [], swarmId: null },
        { id: 3, name: "C", origin: "ATATÜRK", currentCoords: [40, 29], waypoints: [], swarmId: null },
        { id: 4, name: "D", origin: "ATATÜRK", currentCoords: [40, 29], waypoints: [], swarmId: null },
      ];
    });
    // 4 uçaklık bir V formasyonu dispatch edilir — id=1 lider olur.
    act(() => { result.current.sendToTarget([41, 30], new Set([1, 2, 3, 4]), "V"); });

    // Takipçilerden biri (id=3) sürüden al ile koparılır.
    act(() => { result.current.disbandSwarm(new Set([3])); });

    const ac3 = result.current.acRef.current.find(a => a.id === 3);
    expect(ac3.swarmId).toBeNull();
    expect(ac3.formationLeaderId).toBeNull();

    // KALAN 3 üye (1,2,4) artık 3 uçaklık bir V'ye göre diziliyor olmalı —
    // ESKİ 4'lük formasyonun boşluk bırakan slotlarında KALMAMALI.
    const [a1, a2, a4] = [1, 2, 4].map(id => result.current.acRef.current.find(a => a.id === id));
    expect(a1.formationLeaderId).toBeNull(); // eski lider hâlâ lider
    const expectedOffsets = getFormationOffsets(3, "V");
    const [leadDLat, leadDLng] = expectedOffsets[0];
    [a2, a4].forEach(ac => {
      expect(ac.formationLeaderId).toBe(1);
    });
    const followerOffsets = [a2, a4].map(ac => ac.formationOffset);
    const expectedFollowerOffsets = expectedOffsets.slice(1).map(([dLat, dLng]) => [dLat - leadDLat, dLng - leadDLng]);
    // Sırayla değil, KÜME olarak eşleşmeli (hangi takipçinin hangi slotu aldığı önemli değil).
    expectedFollowerOffsets.forEach(expected => {
      expect(followerOffsets.some(actual =>
        Math.abs(actual[0] - expected[0]) < 1e-9 && Math.abs(actual[1] - expected[1]) < 1e-9
      )).toBe(true);
    });
  });

  it("disbandSwarm hiç dispatch edilmemiş (sadece formSwarm ile kurulmuş) bir sürüde kalanları yeniden dizmeye çalışmaz", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [
        { id: 1, swarmId: null, formationLeaderId: null }, { id: 2, swarmId: null, formationLeaderId: null }, { id: 3, swarmId: null, formationLeaderId: null },
      ];
    });
    act(() => { result.current.formSwarm(new Set([1, 2, 3])); });
    act(() => { result.current.disbandSwarm(new Set([2])); });
    const [a1, a3] = [1, 3].map(id => result.current.acRef.current.find(a => a.id === id));
    // Hiç dispatch edilmediği için formationLeaderId zaten hep null'dı —
    // reform mantığı burada devreye girmemeli (swarmId sadece korunur).
    expect(a1.formationLeaderId).toBeNull();
    expect(a3.formationLeaderId).toBeNull();
    expect(a1.swarmId).toBe(a3.swarmId);
  });

  it("formSwarm 2'den az seçimde no-op'tur", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => { result.current.acRef.current = [{ id: 1, swarmId: null }]; });
    act(() => { result.current.formSwarm(new Set([1])); });
    expect(result.current.acRef.current[0].swarmId).toBeNull();
  });

  it("adjustFleetSize büyütürken MEVCUT uçaklara dokunmaz, sadece devam eden id'lerle yeni idle uçak ekler", () => {
    const { result } = renderHook(() => useSimulationEngine(3, { current: [] }, false));
    const originalIds = result.current.acRef.current.map(ac => ac.id);
    act(() => { result.current.acRef.current[0] = { ...result.current.acRef.current[0], selected: true }; });
    const markedAc = result.current.acRef.current[0];

    act(() => { result.current.adjustFleetSize(5); });

    expect(result.current.acRef.current).toHaveLength(5);
    expect(result.current.acRef.current[0]).toEqual(markedAc); // orijinal uçak DEĞİŞMEDİ
    const newIds = result.current.acRef.current.map(ac => ac.id);
    expect(new Set(newIds).size).toBe(5); // hiç id çakışması yok
    expect(originalIds.every(id => newIds.includes(id))).toBe(true);
  });

  it("adjustFleetSize küçültürken SADECE idle (moving=false, swarmId=null) uçakları çıkarır", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [
        { id: 1, moving: true, currentTask: "HEDEFE_GIT", swarmId: null },
        { id: 2, moving: false, currentTask: "IDLE", swarmId: 7 }, // sürüye bağlı — dokunulmamalı
        { id: 3, moving: false, currentTask: "IDLE", swarmId: null },
        { id: 4, moving: false, currentTask: "IDLE", swarmId: null },
      ];
    });
    act(() => { result.current.adjustFleetSize(2); });
    const remainingIds = result.current.acRef.current.map(ac => ac.id).sort();
    expect(remainingIds).toEqual([1, 2]); // hareket eden ve sürüye bağlı uçak KALDI, sadece idle'lardan (3,4) çıkarıldı
  });

  it("adjustFleetSize yeterli idle uçak yoksa mümkün olduğu kadarını çıkarıp uyarı basar", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [
        { id: 1, moving: true, currentTask: "HEDEFE_GIT", swarmId: null },
        { id: 2, moving: false, currentTask: "IDLE", swarmId: null },
      ];
    });
    act(() => { result.current.adjustFleetSize(0); });
    expect(result.current.acRef.current.map(ac => ac.id)).toEqual([1]); // sadece idle olan (2) çıkarılabildi
    expect(result.current.alertLogRef.current.some(a => a.msg.includes("Only 1/2"))).toBe(true);
  });
});

describe("useSimulationEngine — swapSwarmMembership", () => {
  it("iki uçağın swarmId'sini takas eder ve her ikisinin de formasyon bağını temizler", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [
        { id: 1, swarmId: 1, formationLeaderId: 1, formationOffset: null },
        { id: 2, swarmId: 3, formationLeaderId: null, formationOffset: null },
      ];
    });
    act(() => { result.current.swapSwarmMembership(1, 2); });
    const [a1, a2] = [1, 2].map(id => result.current.acRef.current.find(a => a.id === id));
    expect(a1.swarmId).toBe(3);
    expect(a2.swarmId).toBe(1);
    expect(a1.formationLeaderId).toBeNull();
    expect(a1.formationOffset).toBeNull();
  });

  it("id'lerden biri bulunamıyorsa no-op'tur", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => { result.current.acRef.current = [{ id: 1, swarmId: 1 }]; });
    act(() => { result.current.swapSwarmMembership(1, 999); });
    expect(result.current.acRef.current[0].swarmId).toBe(1);
  });
});

describe("useSimulationEngine — dispatchRoute (sendToTarget) lider-takipçi ataması", () => {
  it("selected[0] lider olur, diğerleri liderin id'sine ve göreli ofsete kilitlenir, hepsi aynı YENİ swarmId'yi paylaşır", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [
        { id: 1, name: "A", origin: "ATATÜRK", currentCoords: [40, 29], waypoints: [], swarmId: null },
        { id: 2, name: "B", origin: "ATATÜRK", currentCoords: [40, 29], waypoints: [], swarmId: null },
        { id: 3, name: "C", origin: "ATATÜRK", currentCoords: [40, 29], waypoints: [], swarmId: null },
      ];
    });
    act(() => { result.current.sendToTarget([41, 30], new Set([1, 2, 3]), "V"); });

    const [a1, a2, a3] = [1, 2, 3].map(id => result.current.acRef.current.find(a => a.id === id));
    expect(a1.formationLeaderId).toBeNull(); // lider
    expect(a1.moving).toBe(true);
    expect(a2.formationLeaderId).toBe(1);
    expect(a2.moving).toBe(true);
    expect(a2.formationOffset).toBeDefined();
    expect(a3.formationLeaderId).toBe(1);
    expect(a3.formationOffset).toBeDefined();
    expect(a1.swarmId).not.toBeNull();
    expect(a1.swarmId).toBe(a2.swarmId);
    expect(a1.swarmId).toBe(a3.swarmId);
  });

  it("seçili grup zaten paylaşılan bir swarmId'ye sahipse dispatch onu KORUR, üzerine yeni basmaz", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => {
      result.current.acRef.current = [
        { id: 1, name: "A", origin: "ATATÜRK", currentCoords: [40, 29], waypoints: [], swarmId: 42 },
        { id: 2, name: "B", origin: "ATATÜRK", currentCoords: [40, 29], waypoints: [], swarmId: 42 },
      ];
    });
    act(() => { result.current.sendToTarget([41, 30], new Set([1, 2]), "V"); });
    const [a1, a2] = [1, 2].map(id => result.current.acRef.current.find(a => a.id === id));
    expect(a1.swarmId).toBe(42);
    expect(a2.swarmId).toBe(42);
  });
});

describe("useSimulationEngine — tick döngüsü hata dayanıklılığı (yeni try-catch)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("bir tick'te fırlatılan hata interval'i durdurmaz, sonraki tick normal çalışmaya devam eder", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useSimulationEngine(2, { current: [] }, true));
    const listener = vi.fn();
    act(() => { result.current.subscribe(listener); });

    stepSimulation.mockImplementationOnce(() => { throw new Error("boom"); });

    act(() => { vi.advanceTimersByTime(TICK_MS); }); // 1. tick — fırlatılan hata yakalanmalı
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled(); // hata notify()'a ulaşılmasını engelledi

    act(() => { vi.advanceTimersByTime(TICK_MS); }); // 2. tick — interval hâlâ canlı, normal çalışmalı
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
