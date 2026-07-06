import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("../services/TelemetrySocket.js", () => ({
  WS_STATUS: { IDLE: "IDLE", CONNECTING: "CONNECTING", OPEN: "OPEN", RECONNECTING: "RECONNECTING", CLOSED: "CLOSED" },
  createTelemetrySocket: vi.fn(() => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  })),
}));

import { useTelemetrySocket } from "./useTelemetrySocket.js";
import { createTelemetrySocket } from "../services/TelemetrySocket.js";

function getOnFrame() {
  const lastCall = createTelemetrySocket.mock.calls.at(-1);
  return lastCall[1].onFrame;
}

describe("useTelemetrySocket", () => {
  afterEach(() => vi.restoreAllMocks());

  it("active=false iken soket hiç oluşturulmaz", () => {
    createTelemetrySocket.mockClear();
    renderHook(() => useTelemetrySocket(0, false));
    expect(createTelemetrySocket).not.toHaveBeenCalled();
  });

  it("gelen bir frame'i işleyip acRef'i günceller ve fleetVersion'ı artırır", () => {
    const { result } = renderHook(() => useTelemetrySocket(0, true));
    const versionBefore = result.current.fleetVersion;
    act(() => { getOnFrame()([[1, null, 40.9, 28.8, 2000, 90, 150]]); });
    expect(result.current.acRef.current).toHaveLength(1);
    expect(result.current.fleetVersion).toBe(versionBefore + 1);
  });

  it("bozuk bir frame (dizi olmayan `rows`) try-catch sayesinde hook'u çökertmez", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useTelemetrySocket(0, true));
    // Üretimde TelemetrySocket.js zaten Array.isArray kontrolü yapıp onFrame'i
    // sadece dizilerle çağırıyor — burada doğrudan onFrame'i çağırarak o
    // katmanı atlıyoruz; amaç onFrame GÖVDESİNİN kendisinin savunmasını test etmek.
    expect(() => act(() => { getOnFrame()(null); })).not.toThrow();
    expect(errorSpy).toHaveBeenCalled();
    expect(result.current.acRef.current).toEqual([]); // önceki geçerli durumda kaldı
  });

  it("resetFleet lokal durumu temizler ve fleetVersion'ı artırır", () => {
    const { result } = renderHook(() => useTelemetrySocket(0, true));
    act(() => { getOnFrame()([[1, null, 40.9, 28.8, 2000, 90, 150]]); });
    const versionBefore = result.current.fleetVersion;
    act(() => { result.current.resetFleet(); });
    expect(result.current.acRef.current).toEqual([]);
    expect(result.current.fleetVersion).toBe(versionBefore + 1);
  });

  it("sendToTarget/sendRoute/sendRTB/disbandSwarm WS modunda no-op olarak uyarı verir", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = renderHook(() => useTelemetrySocket(0, true));
    act(() => { result.current.sendRTB(new Set([1])); });
    expect(warnSpy).toHaveBeenCalled();
  });
});
