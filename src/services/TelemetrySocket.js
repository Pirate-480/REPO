// services/TelemetrySocket.js
// React'tan bağımsız WebSocket istemcisi — store/drawingStore.js'deki closure-factory
// deseniyle aynı ruhta: saf JS, hiçbir React import'u yok, sadece connect/disconnect/
// durum callback'i sunan bir yüzey. Bağlantı kopunca üstel geri çekilmeyle (exponential
// backoff) kendini yeniden dener; kasıtlı disconnect() sonrası yeniden bağlanmaz.
//
// Wire protokolü binary (bkz. binaryTelemetryProtocol.js) — sunucudan gelen
// her mesaj, MAVLink v2 çerçeve yapısını taklit eden ard arda dizilmiş
// çerçevelerden oluşur.
//
// LATEST-WINS BACKPRESSURE: 250 uçak @ 30Hz'de sunucu ~33ms'de bir mesaj
// yayınlar. Eskiden onmessage her mesajı ANINDA decode edip onFrame'e
// veriyordu — ana thread bir tick'te 33ms'i aşarsa (ağır bir render karesi,
// GC duraklaması vb.) tarayıcının kendi mesaj kuyruğu birikir ve uygulama
// gerçek zamandan (arkadan) kopar, sonraki her mesaj bir öncekinin işlenmesini
// beklemek zorunda kalır. Düzeltme: onmessage SADECE en son gelen ArrayBuffer'ı
// bir değişkende saklar; asıl decode+dispatch işi requestAnimationFrame ile
// (render döngüsüyle aynı hızda, kare başına en fazla bir kez) yapılır — ARADA
// gelmiş bayat mesajlar sessizce ATLANIR, her zaman sadece EN GÜNCEL durum
// işlenir. Atlanan mesaj sayısı `getDroppedMessageCount()` ile izlenebilir.

import { decodeTelemetryBatch } from "./binaryTelemetryProtocol.js";

const BACKOFF_INITIAL_MS = 500;
const BACKOFF_MAX_MS = 10000;
const BACKOFF_JITTER = 0.2;

export const WS_STATUS = {
  IDLE: "IDLE",
  CONNECTING: "CONNECTING",
  OPEN: "OPEN",
  RECONNECTING: "RECONNECTING",
  CLOSED: "CLOSED",
  // FAILED bu dosyanın kendi soketi tarafından hiç üretilmez (mock akış sadece
  // yukarıdaki 5 durumu kullanır) — hooks/useHybridEngine.js'in gerçek backend
  // mission'ı başarısız olduğunda kullandığı ek bir durum, aynı enum ailesinde
  // tek bir yerden yönetilsin diye burada tanımlı.
  FAILED: "FAILED",
};

export function createTelemetrySocket(url, { onFrame, onStatusChange } = {}) {
  let socket = null;
  let status = WS_STATUS.IDLE;
  let backoffMs = BACKOFF_INITIAL_MS;
  let reconnectTimer = null;
  let intentionallyClosed = false;

  // Latest-wins backpressure durumu (bkz. dosya başı yorumu).
  let pendingBuffer = null;
  let rafId = null;
  let droppedMessageCount = 0;

  const processPending = () => {
    rafId = requestAnimationFrame(processPending);
    if (!pendingBuffer) return;
    const buffer = pendingBuffer;
    pendingBuffer = null;
    // decodeTelemetryBatch kendi içinde bozuk/eksik çerçeveleri zaten atlıyor
    // (asla fırlatmaz) — yine de tamamen beklenmedik bir istisnaya karşı
    // (örn. buffer hiç ArrayBuffer değilse) döngüyü kesmeden sadece bu
    // mesajı yoksay.
    let rows;
    try {
      rows = decodeTelemetryBatch(buffer);
    } catch {
      return;
    }
    onFrame?.(rows);
  };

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
      socket.binaryType = "arraybuffer"; // event.data doğrudan ArrayBuffer olsun — Blob'a çevirmek için ekstra async adım gerekmesin
    } catch {
      scheduleReconnect();
      return;
    }

    socket.onopen = () => {
      backoffMs = BACKOFF_INITIAL_MS;
      setStatus(WS_STATUS.OPEN);
    };

    socket.onmessage = (event) => {
      // Decode/dispatch BURADA yapılmaz — sadece en son ArrayBuffer saklanır,
      // asıl işleme processPending'in requestAnimationFrame döngüsünde olur
      // (bkz. dosya başı "LATEST-WINS BACKPRESSURE" yorumu). Önceki, henüz
      // işlenmemiş bir mesaj varsa (rAF'ın işleyemediği kadar hızlı geldiyse)
      // o bayat mesaj sessizce üzerine yazılıp atlanmış sayılır.
      if (pendingBuffer) droppedMessageCount++;
      pendingBuffer = event.data;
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
    if (rafId == null) rafId = requestAnimationFrame(processPending);
    if (status === WS_STATUS.OPEN || status === WS_STATUS.CONNECTING) return;
    open();
  };

  const disconnect = () => {
    intentionallyClosed = true;
    clearTimeout(reconnectTimer);
    backoffMs = BACKOFF_INITIAL_MS;
    if (rafId != null) { cancelAnimationFrame(rafId); rafId = null; }
    pendingBuffer = null;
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

  // getDroppedMessageCount: ileride bir perf HUD'da gösterilebilecek, ana
  // thread'in mesaj yetiştiremediği (latest-wins tarafından atlanan) mesaj sayısı.
  return { connect, disconnect, getDroppedMessageCount: () => droppedMessageCount };
}
