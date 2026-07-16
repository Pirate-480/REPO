import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useSelection } from "./useSelection.js";

function setup(initialAircraft = [{ id: 1 }, { id: 2 }, { id: 3 }]) {
  const acRef = { current: initialAircraft };
  const { result } = renderHook(() => useSelection(acRef));
  return { result, acRef };
}

describe("useSelection", () => {
  it("başlangıçta boş bir seçimle başlar", () => {
    const { result } = setup();
    expect(result.current.selectedIds.size).toBe(0);
  });

  it("toggleAircraft daha önce seçili olmayan bir id'yi ekler", () => {
    const { result } = setup();
    act(() => result.current.toggleAircraft(1));
    expect(result.current.selectedIds.has(1)).toBe(true);
  });

  it("toggleAircraft zaten seçili bir id'yi kaldırır", () => {
    const { result } = setup();
    act(() => result.current.toggleAircraft(1));
    act(() => result.current.toggleAircraft(1));
    expect(result.current.selectedIds.has(1)).toBe(false);
  });

  it("toggleAircraft aircraftRef üzerindeki selected alanını senkron tutar", () => {
    const { result, acRef } = setup();
    act(() => result.current.toggleAircraft(2));
    expect(acRef.current.find(a => a.id === 2).selected).toBe(true);
    expect(acRef.current.find(a => a.id === 1).selected).toBe(false);
  });

  it("selectMany verilen id kümesiyle seçimi TAMAMEN değiştirir", () => {
    const { result } = setup();
    act(() => result.current.toggleAircraft(1));
    act(() => result.current.selectMany([2, 3]));
    expect([...result.current.selectedIds].sort()).toEqual([2, 3]);
  });

  it("clearSelection seçimi boşaltır", () => {
    const { result } = setup();
    act(() => result.current.selectMany([1, 2]));
    act(() => result.current.clearSelection());
    expect(result.current.selectedIds.size).toBe(0);
  });

  it("selectedRef her zaman selectedIds ile senkron kalır (senkron okuma yüzeyi)", () => {
    const { result } = setup();
    act(() => result.current.selectMany([1, 3]));
    expect(result.current.selectedRef.current).toEqual(result.current.selectedIds);
  });
});
