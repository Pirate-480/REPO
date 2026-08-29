import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTelemetrySocket, MAX_TELEMETRY_MESSAGE_BYTES } from "./TelemetrySocket.js";
import { globalPositionMessage, mavlinkFrame } from "../test/mavlinkFixtures.js";

class FakeWebSocket {
  static OPEN = 1;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = 0;
    FakeWebSocket.instances.push(this);
  }

  close() {
    this.readyState = 3;
    this.onclose?.();
  }

  send = vi.fn();
}

const waitForFrame = () => new Promise(resolve => setTimeout(resolve, 20));
const asArrayBuffer = bytes => Uint8Array.from(bytes).buffer;

describe("createTelemetrySocket ordered backpressure", () => {
  let originalWebSocket;
  let originalRaf;
  let originalCaf;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    originalWebSocket = global.WebSocket;
    originalRaf = global.requestAnimationFrame;
    originalCaf = global.cancelAnimationFrame;
    global.WebSocket = FakeWebSocket;
    global.requestAnimationFrame = callback => setTimeout(callback, 0);
    global.cancelAnimationFrame = handle => clearTimeout(handle);
  });

  afterEach(() => {
    global.WebSocket = originalWebSocket;
    global.requestAnimationFrame = originalRaf;
    global.cancelAnimationFrame = originalCaf;
  });

  it("preserves every pending MAVLink message in arrival order", async () => {
    const onMessages = vi.fn();
    const client = createTelemetrySocket("ws://test", { onMessages });
    client.connect();
    const socket = FakeWebSocket.instances[0];

    for (let sequence = 0; sequence < 3; sequence += 1) {
      socket.onmessage({ data: asArrayBuffer(mavlinkFrame(globalPositionMessage({ lat: 400000000 + sequence }), { sequence })) });
    }

    expect(client.getDroppedMessageCount()).toBe(0);
    await waitForFrame();
    expect(onMessages).toHaveBeenCalledTimes(1);
    expect(onMessages.mock.calls[0][0].map(frame => frame.message.lat)).toEqual([
      400000000,
      400000001,
      400000002,
    ]);
    client.disconnect();
  });

  it("dispatches separately when the render loop catches up", async () => {
    const onMessages = vi.fn();
    const client = createTelemetrySocket("ws://test", { onMessages });
    client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.onmessage({ data: asArrayBuffer(mavlinkFrame(globalPositionMessage())) });
    await waitForFrame();
    socket.onmessage({ data: asArrayBuffer(mavlinkFrame(globalPositionMessage({ lat: 410000000 }), { sequence: 1 })) });
    await waitForFrame();
    expect(onMessages).toHaveBeenCalledTimes(2);
    expect(client.getDroppedMessageCount()).toBe(0);
    client.disconnect();
  });

  it("cancels pending dispatch on disconnect", async () => {
    const onMessages = vi.fn();
    const client = createTelemetrySocket("ws://test", { onMessages });
    client.connect();
    FakeWebSocket.instances[0].onmessage({ data: asArrayBuffer(mavlinkFrame(globalPositionMessage())) });
    client.disconnect();
    await waitForFrame();
    expect(onMessages).not.toHaveBeenCalled();
  });

  it("drops a single oversized websocket message before queuing it", () => {
    const client = createTelemetrySocket("ws://test");
    client.connect();

    FakeWebSocket.instances[0].onmessage({
      data: new ArrayBuffer(MAX_TELEMETRY_MESSAGE_BYTES + 1),
    });

    expect(client.getDroppedMessageCount()).toBe(1);
    expect(client.getQueuedMessageCount()).toBe(0);
    expect(client.getQueuedByteCount()).toBe(0);
    client.disconnect();
  });
});
