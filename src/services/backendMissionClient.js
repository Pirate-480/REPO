// services/backendMissionClient.js
// Gerçek Python backend'iyle (simülasyon-backend/main.py) konuşan saf istemci —
// TelemetrySocket.js ile aynı ruhta: React'tan bağımsız, sadece fetch/WebSocket
// kullanan küçük bir yüzey. Backend GÖREV BAZLI çalışıyor (sürekli tek bir
// telemetri akışı değil): önce POST /plan ile bir mission_id alınır, GET
// /plan/status/{id} ile "READY" olana kadar (roadmap/yol planlama zaman alır)
// beklenir, ancak SONRA o mission'a özel ws://.../ws/telemetry/{id} soketine
// bağlanılabilir. Bkz. backend'in kendi referans istemcisi
// (simülasyon-backend/index.html) — durum bekleme akışı onunla birebir aynı;
// telemetri soketi ise (index.html'in kullandığı /ws/telemetry-json/{id}'nin
// AKSİNE) gerçek MAVLink v2 baytları taşıyan /ws/telemetry/{id}'ye bağlanır
// (bkz. mavlinkDecoder.js).

import { decodeMavlinkBatch } from "./mavlinkDecoder.js";

export const DEFAULT_API_BASE_URL = import.meta.env.VITE_BACKEND_API_URL || "http://127.0.0.1:8000";
export const DEFAULT_WS_BASE_URL = import.meta.env.VITE_BACKEND_WS_URL || "ws://127.0.0.1:8000";

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// payload: { start:{lat,lon,alt}, goal:{lat,lon,alt}, formation, N, restricted_areas }
// Dönüş: { missionId, status } | 400/diğer hatada backend'in `detail` mesajını taşıyan bir Error fırlatır.
export async function planMission(payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = `Mission planning request rejected (HTTP ${res.status}).`;
    try {
      const body = await res.json();
      if (body?.detail) detail = body.detail;
    } catch {
      // Gövde JSON değilse (örn. sunucu tamamen kapalıysa boş yanıt) yukarıdaki varsayılan mesaj kullanılır.
    }
    throw new Error(detail);
  }
  const data = await res.json();
  return { missionId: data.mission_id, status: data.status };
}

export async function pollMissionStatus(missionId, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan/status/${missionId}`);
  if (!res.ok) throw new Error(`Could not query mission status (HTTP ${res.status}).`);
  const data = await res.json();
  return { missionId: data.mission_id, status: data.status };
}

// "READY" olana kadar sabit aralıklarla (referans backend istemcisiyle aynı,
// 1200ms) durum sorgular. "FAILED: ..." ile başlayan bir durum bir Error'a
// çevrilir (backend'in kendi hata mesajı korunarak). signal.aborted true
// olursa (örn. kullanıcı resetFleet çağırdıysa) bekleme sessizce durur.
export async function waitForMissionReady(missionId, apiBaseUrl = DEFAULT_API_BASE_URL, { intervalMs = 1200, onStatusChange, signal } = {}) {
  for (;;) {
    if (signal?.aborted) throw new Error("Mission wait was canceled.");
    const { status } = await pollMissionStatus(missionId, apiBaseUrl);
    onStatusChange?.(status);
    if (status === "READY") return;
    if (typeof status === "string" && status.startsWith("FAILED")) {
      throw new Error(status.slice("FAILED:".length).trim() || status);
    }
    await sleep(intervalMs);
  }
}

// Mission'a özel MAVLink telemetri soketi. TelemetrySocket.js'in AKSİNE
// otomatik yeniden bağlanma YOK — bir mission soketinin kopması "görev
// bitti/koptu" anlamına gelir (TelemetrySocket.js'in modellediği sürekli-akış
// senaryosundan farklı, orada kopma geçici bir ağ sorunu sayılıp yeniden denenir).
// onMessages(messages): messages = [{ sysid, message }, ...] (bkz. mavlinkDecoder.js#decodeMavlinkBatch)
export function createMissionSocket(missionId, wsBaseUrl = DEFAULT_WS_BASE_URL, { onMessages, onError, onClose } = {}) {
  const socket = new WebSocket(`${wsBaseUrl}/ws/telemetry/${missionId}`);
  socket.binaryType = "arraybuffer";

  socket.onmessage = (event) => {
    let messages;
    try {
      messages = decodeMavlinkBatch(event.data);
    } catch (err) {
      onError?.(err);
      return;
    }
    onMessages?.(messages);
  };
  socket.onerror = () => onError?.(new Error("Mission telemetri soketi hata verdi."));
  socket.onclose = () => onClose?.();

  return { close: () => socket.close() };
}

// GEÇİCİ YEDEK — main branch'ten çekilen backend artık /ws/telemetry'de gerçek
// MAVLink DEĞİL, kendi "SWM" binary paketini (UTM x/y/z, lat/lon'a çevrilmemiş)
// gönderiyor; mavlinkDecoder.js bunu çözemiyor. Backend MAVLink kodlayıcısını
// geri alana kadar /ws/telemetry-json/{id} (main.py#telemetry_rows ile zaten
// lat/lon'a çevrilmiş satırlar + main.py#environment_payload ile rüzgar/ağırlık
// merkezi taşıyor) kullanılıyor. Backend düzelince BU FONKSİYON SİLİNİP
// useHybridEngine.js createMissionSocket'e geri alınmalı.
// onFrame({rows, wind, center_of_mass}): rows = [[i+1, formationName, lat, lon,
//   alt, headingDeg, speed, fuel, riskScore], ...]
export function createMissionSocketJson(missionId, wsBaseUrl = DEFAULT_WS_BASE_URL, { onFrame, onError, onClose } = {}) {
  const socket = new WebSocket(`${wsBaseUrl}/ws/telemetry-json/${missionId}`);

  socket.onmessage = (event) => {
    let frame;
    try {
      frame = JSON.parse(event.data);
    } catch (err) {
      onError?.(err);
      return;
    }
    if (frame && Array.isArray(frame.rows)) onFrame?.(frame);
  };
  socket.onerror = () => onError?.(new Error("Mission telemetri soketi hata verdi."));
  socket.onclose = () => onClose?.();

  return { close: () => socket.close() };
}
