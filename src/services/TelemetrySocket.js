// services/TelemetrySocket.js
// React'tan bağımsız WebSocket istemcisi — store/drawingStore.js'deki closure-factory
// deseniyle aynı ruhta: saf JS, hiçbir React import'u yok, sadece connect/disconnect/
// durum callback'i sunan bir yüzey. Bağlantı kopunca üstel geri çekilmeyle (exponential
// backoff) kendini yeniden dener; kasıtlı disconnect() sonrası yeniden bağlanmaz.

const BACKOFF_INITIAL_MS = 500;
const BACKOFF_MAX_MS = 10000;
const BACKOFF_JITTER = 0.2;

export const WS_STATUS = {
  IDLE: "IDLE",
  CONNECTING: "CONNECTING",
  OPEN: "OPEN",
  RECONNECTING: "RECONNECTING",
  CLOSED: "CLOSED",
};

export function createTelemetrySocket(url, { onFrame, onStatusChange } = {}) {
  let socket = null;
  let status = WS_STATUS.IDLE;
  let backoffMs = BACKOFF_INITIAL_MS;
  let reconnectTimer = null;
  let intentionallyClosed = false;

  const setStatus = (next) => {
    if (status === next) return;
    status = next;
    onStatusChange?.(next);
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
    } catch {
      scheduleReconnect();
      return;
    }

    socket.onopen = () => {
      backoffMs = BACKOFF_INITIAL_MS;
      setStatus(WS_STATUS.OPEN);
    };

    socket.onmessage = (event) => {
      let rows;
      try {
        rows = JSON.parse(event.data);
      } catch {
        return; // Bozuk frame — soketi düşürmeden yoksay, sadece bu frame kaybolur
      }
      if (Array.isArray(rows)) onFrame?.(rows);
    };

    socket.onerror = () => {
      // onclose zaten peşinden gelir, burada ekstra bir şey yapmaya gerek yok
    };

    socket.onclose = () => {
      socket = null;
      if (!intentionallyClosed) scheduleReconnect();
    };
  };

  const connect = () => {
    if (status === WS_STATUS.OPEN || status === WS_STATUS.CONNECTING) return;
    open();
  };

  const disconnect = () => {
    intentionallyClosed = true;
    clearTimeout(reconnectTimer);
    backoffMs = BACKOFF_INITIAL_MS;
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

  const getStatus = () => status;

  return { connect, disconnect, getStatus };
}
