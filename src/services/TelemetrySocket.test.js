import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createTelemetrySocket } from "./TelemetrySocket.js";
import { encodeTelemetryBatch } from "./binaryTelemetryProtocol.js";

// Gerçek WebSocket yerine testin tam kontrol edebildiği sahte bir sınıf —
// onmessage/onopen/onclose atamalarını yakalar, testin elle tetiklemesine izin verir.
class FakeWebSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    FakeWebSocket.instances.push(this);
  }
  close() { this.readyState = 3; this.onclose?.(); }
}
FakeWebSocket.instances = [];

function frame(id, lat) {
  return { id, swarmId: null, lat, lon: lat, alt: 100, heading: 0, speed: 10 };
}

describe("createTelemetrySocket — latest-wins backpressure", () => {
  let originalWebSocket, originalRaf, originalCaf;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    originalWebSocket = global.WebSocket;
    originalRaf = global.requestAnimationFrame;
    originalCaf = global.cancelAnimationFrame;
    global.WebSocket = FakeWebSocket;
    // Gerçek tarayıcı rAF zamanlamasına bağımlı olmayan, deterministik bir
    // sahte uygulama — testin ne zaman "bir kare geçti" sayacağını kontrol eder.
    global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    global.cancelAnimationFrame = (id) => clearTimeout(id);
  });

  afterEach(() => {
    global.WebSocket = originalWebSocket;
    global.requestAnimationFrame = originalRaf;
    global.cancelAnimationFrame = originalCaf;
  });

  it("art arda 3 mesaj geldiğinde onFrame'e sadece SONUNCUSU ulaşır, aradakiler atlanır (sayaçla izlenir)", async () => {
    const onFrame = vi.fn();
    const socket = createTelemetrySocket("ws://test", { onFrame });
    socket.connect();
    const ws = FakeWebSocket.instances[0];

    const batch1 = encodeTelemetryBatch([frame(1, 1)], 0);
    const batch2 = encodeTelemetryBatch([frame(1, 2)], 1);
    const batch3 = encodeTelemetryBatch([frame(1, 3)], 2);

    // rAF'ın araya girip işlemesine hiç fırsat vermeden art arda 3 mesaj gelir.
    ws.onmessage({ data: batch1.buffer });
    ws.onmessage({ data: batch2.buffer });
    ws.onmessage({ data: batch3.buffer });

    expect(onFrame).not.toHaveBeenCalled(); // henüz işleme karesi çalışmadı
    expect(socket.getDroppedMessageCount()).toBe(2); // batch1 ve batch2 üzerine yazılıp atlandı

    await new Promise(r => setTimeout(r, 20)); // sahte rAF'ın çalışmasını bekle

    expect(onFrame).toHaveBeenCalledTimes(1);
    const [rows] = onFrame.mock.calls[0];
    expect(rows[0][2]).toBe(3); // SADECE batch3'ün (lat=3) verisi işlenmiş olmalı

    socket.disconnect();
  });

  it("mesajlar arasında işleme karesi geçerse hepsi ayrı ayrı işlenir (backpressure sadece BİRİKİNCE devreye girer)", async () => {
    const onFrame = vi.fn();
    const socket = createTelemetrySocket("ws://test", { onFrame });
    socket.connect();
    const ws = FakeWebSocket.instances[0];

    ws.onmessage({ data: encodeTelemetryBatch([frame(1, 1)], 0).buffer });
    await new Promise(r => setTimeout(r, 20));
    ws.onmessage({ data: encodeTelemetryBatch([frame(1, 2)], 1).buffer });
    await new Promise(r => setTimeout(r, 20));

    expect(onFrame).toHaveBeenCalledTimes(2);
    expect(socket.getDroppedMessageCount()).toBe(0);

    socket.disconnect();
  });

  it("disconnect() sonrası bekleyen bir mesaj işlenmez ve rAF döngüsü durur", async () => {
    const onFrame = vi.fn();
    const socket = createTelemetrySocket("ws://test", { onFrame });
    socket.connect();
    const ws = FakeWebSocket.instances[0];

    ws.onmessage({ data: encodeTelemetryBatch([frame(1, 1)], 0).buffer });
    socket.disconnect();
    await new Promise(r => setTimeout(r, 20));

    expect(onFrame).not.toHaveBeenCalled();
  });
});
