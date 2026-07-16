import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useThrottledSnapshot } from "./useThrottledSnapshot.js";

function makeEngine(initialAcs) {
  let listener = null;
  return {
    acRef: { current: initialAcs },
    missionsRef: { current: [] },
    subscribe: vi.fn((fn) => { listener = fn; return () => { listener = null; }; }),
    emit: (event) => listener && listener(event),
    hasListener: () => listener !== null,
  };
}

function makeSelection(selected = []) {
  return { selectedRef: { current: new Set(selected) } };
}

describe("useThrottledSnapshot", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("mount'ta senkron bir ilk snapshot döner", () => {
    const engine = makeEngine([{ id: 1 }]);
    const selection = makeSelection();
    const { result } = renderHook(() => useThrottledSnapshot(engine, selection, 200));
    expect(result.current.acs).toHaveLength(1);
    expect(result.current.acs[0].selected).toBe(false);
  });

  it("seçili id'leri anlık olarak acs'e birleştirir", () => {
    const engine = makeEngine([{ id: 1 }, { id: 2 }]);
    const selection = makeSelection([2]);
    const { result } = renderHook(() => useThrottledSnapshot(engine, selection, 200));
    expect(result.current.acs.find(a => a.id === 2).selected).toBe(true);
  });

  it("interval içindeki birden fazla tetikleme TEK bir güncellemeye düşer (throttle)", () => {
    const engine = makeEngine([{ id: 1 }]);
    const selection = makeSelection();
    const { result } = renderHook(() => useThrottledSnapshot(engine, selection, 200));
    const firstSnapshot = result.current;

    act(() => {
      engine.emit(); engine.emit(); engine.emit(); // aynı 200ms penceresinde 3 tetikleme
      engine.acRef.current = [{ id: 1 }, { id: 2 }]; // pencere kapanmadan filo değişti
    });
    expect(result.current).toBe(firstSnapshot); // henüz throttle süresi dolmadı

    act(() => { vi.advanceTimersByTime(200); });
    expect(result.current).not.toBe(firstSnapshot);
    expect(result.current.acs).toHaveLength(2); // TEK güncelleme, en GÜNCEL acRef'i yansıtıyor
  });

  it("missionsRef'i OLDUĞU GİBİ geçirir — hiçbir hesaplama/dönüşüm YAPMAZ (backend zaten hesaplamış olmalı)", () => {
    const engine = makeEngine([{ id: 1 }]);
    engine.missionsRef.current = [{ id: 1, target: [40, 29], aircraftCount: 2, progress: 0.42, etaSeconds: 12.3, status: "ACTIVE" }];
    const selection = makeSelection();
    const { result } = renderHook(() => useThrottledSnapshot(engine, selection, 200));
    expect(result.current.missions).toBe(engine.missionsRef.current); // AYNI referans, kopyalanmadı/işlenmedi
  });

  it("unmount olunca subscribe'dan dönen unsub çağrılır", () => {
    const engine = makeEngine([{ id: 1 }]);
    const selection = makeSelection();
    const { unmount } = renderHook(() => useThrottledSnapshot(engine, selection, 200));
    expect(engine.hasListener()).toBe(true);
    unmount();
    expect(engine.hasListener()).toBe(false);
  });
});
