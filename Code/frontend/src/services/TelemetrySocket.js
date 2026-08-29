import { decodeMavlinkBatch } from "./mavlinkDecoder.js";
import { WS_RECONNECT_BACKOFF, TELEMETRY_CONFIG } from "../config/index.js";

const BACKOFF_INITIAL_MS = WS_RECONNECT_BACKOFF.initialMs;
const BACKOFF_MAX_MS = WS_RECONNECT_BACKOFF.maxMs;
const BACKOFF_JITTER = WS_RECONNECT_BACKOFF.jitter;
const MAX_QUEUED_BUFFERS = TELEMETRY_CONFIG.ws.maxQueuedBuffers;
const MAX_BUFFERS_PER_FRAME = TELEMETRY_CONFIG.ws.maxBuffersPerFrame;
export const MAX_TELEMETRY_MESSAGE_BYTES = TELEMETRY_CONFIG.ws.maxMessageBytes;
export const MAX_TELEMETRY_QUEUE_BYTES = TELEMETRY_CONFIG.ws.maxQueueBytes;

export const WS_STATUS = Object.freeze({
  IDLE: "IDLE",
  CONNECTING: "CONNECTING",
  OPEN: "OPEN",
  RECONNECTING: "RECONNECTING",
  CLOSED: "CLOSED",
  FAILED: "FAILED",
});

/**
 * Ordered MAVLink WebSocket transport.
 *
 * Complete WebSocket messages are decoded in arrival order. Batches are
 * drained on animation frames to avoid monopolizing the UI thread, but they
 * are never replaced by newer position data because the same batch may carry
 * one-shot mission and command events.
 */
export function createTelemetrySocket(url, { onMessages, onStatusChange } = {}) {
  let socket = null;
  let status = WS_STATUS.IDLE;
  let backoffMs = BACKOFF_INITIAL_MS;
  let reconnectTimer = null;
  let intentionallyClosed = false;
  let rafId = null;
  let forcedFlushCount = 0;
  let droppedMessageCount = 0;
  let pendingBytes = 0;
  const pendingBuffers = [];

  const byteLengthOf = buffer => (
    Number(buffer?.byteLength ?? buffer?.size ?? 0)
  );

  const setStatus = next => {
    if (status === next) return;
    status = next;
    onStatusChange?.(next);
  };

  const flushPending = (limit = MAX_BUFFERS_PER_FRAME) => {
    const frames = [];
    const count = Math.min(limit, pendingBuffers.length);
    for (let index = 0; index < count; index += 1) {
      const buffer = pendingBuffers.shift();
      pendingBytes -= byteLengthOf(buffer);
      try {
        frames.push(...decodeMavlinkBatch(buffer));
      } catch {
        // Reject only the malformed transport message; preserve later frames.
      }
    }
    if (frames.length > 0) onMessages?.(frames);
  };

  const processPending = () => {
    rafId = requestAnimationFrame(processPending);
    flushPending();
  };

  const scheduleReconnect = () => {
    if (intentionallyClosed) return;
    setStatus(WS_STATUS.RECONNECTING);
    const jitter = backoffMs * BACKOFF_JITTER * (Math.random() * 2 - 1);
    const delay = Math.min(BACKOFF_MAX_MS, backoffMs) + jitter;
    reconnectTimer = setTimeout(() => {
      backoffMs = Math.min(BACKOFF_MAX_MS, backoffMs * 2);
      open();
    }, Math.max(0, delay));
  };

  const open = () => {
    clearTimeout(reconnectTimer);
    intentionallyClosed = false;
    setStatus(WS_STATUS.CONNECTING);
    try {
      socket = new WebSocket(url);
      socket.binaryType = "arraybuffer";
    } catch {
      scheduleReconnect();
      return;
    }

    socket.onopen = () => {
      backoffMs = BACKOFF_INITIAL_MS;
      setStatus(WS_STATUS.OPEN);
    };
    socket.onmessage = event => {
      const messageBytes = byteLengthOf(event.data);
      if (messageBytes > MAX_TELEMETRY_MESSAGE_BYTES) {
        droppedMessageCount += 1;
        return;
      }
      pendingBuffers.push(event.data);
      pendingBytes += messageBytes;
      if (pendingBuffers.length >= MAX_QUEUED_BUFFERS || pendingBytes > MAX_TELEMETRY_QUEUE_BYTES) {
        forcedFlushCount += 1;
        flushPending(MAX_BUFFERS_PER_FRAME * 4);
      }
      while (pendingBuffers.length >= MAX_QUEUED_BUFFERS || pendingBytes > MAX_TELEMETRY_QUEUE_BYTES) {
        const dropped = pendingBuffers.shift();
        pendingBytes -= byteLengthOf(dropped);
        droppedMessageCount += 1;
      }
    };
    socket.onerror = () => {};
    socket.onclose = () => {
      socket = null;
      if (!intentionallyClosed) scheduleReconnect();
    };
  };

  const connect = () => {
    if (rafId == null) rafId = requestAnimationFrame(processPending);
    if (status === WS_STATUS.OPEN || status === WS_STATUS.CONNECTING) return;
    open();
  };

  const disconnect = () => {
    intentionallyClosed = true;
    clearTimeout(reconnectTimer);
    backoffMs = BACKOFF_INITIAL_MS;
    if (rafId != null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    pendingBuffers.length = 0;
    pendingBytes = 0;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      socket.close();
      socket = null;
    }
    setStatus(WS_STATUS.CLOSED);
  };

  const send = bytes => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(bytes);
    return true;
  };

  return {
    connect,
    disconnect,
    send,
    getDroppedMessageCount: () => droppedMessageCount,
    getForcedFlushCount: () => forcedFlushCount,
    getQueuedMessageCount: () => pendingBuffers.length,
    getQueuedByteCount: () => pendingBytes,
    getStatus: () => status,
  };
}
