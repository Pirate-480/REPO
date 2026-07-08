import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("../engine/simulationEngine.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, stepSimulation: vi.fn(actual.stepSimulation) };
});

import { useSimulationEngine } from "./useSimulationEngine.js";
import { stepSimulation, TICK_MS } from "../engine/simulationEngine.js";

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

  it("formSwarm 2'den az seçimde no-op'tur", () => {
    const { result } = renderHook(() => useSimulationEngine(1, { current: [] }, false));
    act(() => { result.current.acRef.current = [{ id: 1, swarmId: null }]; });
    act(() => { result.current.formSwarm(new Set([1])); });
    expect(result.current.acRef.current[0].swarmId).toBeNull();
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
