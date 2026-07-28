// backendAdapter/backendMissionClient.js
// GerÃ§ek Python backend'iyle (kinematik/main.py) konuÅŸan saf istemci â€”
// React'tan baÄŸÄ±msÄ±z, sadece fetch/WebSocket kullanan kÃ¼Ã§Ã¼k bir yÃ¼zey.
// Backend GÃ–REV BAZLI Ã§alÄ±ÅŸÄ±yor (sÃ¼rekli tek bir
// telemetri akÄ±ÅŸÄ± deÄŸil): Ã¶nce POST /plan ile bir mission_id alÄ±nÄ±r, GET
// /plan/status/{id} ile "READY" olana kadar (roadmap/yol planlama zaman alÄ±r)
// beklenir, ancak SONRA o mission'a Ã¶zel ws://.../ws/telemetry/{id} soketine
// baÄŸlanÄ±labilir â€” gerÃ§ek MAVLink v2 baytlarÄ± taÅŸÄ±r (bkz. MavlinkStreamParser.js,
// kinematik/mavlink_codec.py#encode_swarm_mavlink_batch).

import { MavlinkStreamParser } from "./MavlinkStreamParser.js";

export const DEFAULT_API_BASE_URL = import.meta.env.VITE_BACKEND_API_URL || "http://127.0.0.1:8000";
export const DEFAULT_WS_BASE_URL = import.meta.env.VITE_BACKEND_WS_URL || "ws://127.0.0.1:8000";

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// payload: { start:{lat,lon,alt}, goal:{lat,lon,alt}, formation, N, restricted_areas, waypoints }
// waypoints: [{lat,lon,alt}, ...] | null â€” start/goal ARASINDA sÄ±rayla
// ziyaret edilecek ara noktalar (main.py#_plan_chained_path bunlarÄ± ayrÄ±
// bacaklar hÃ¢linde planlayÄ±p tek rotada birleÅŸtirir).
// DÃ¶nÃ¼ÅŸ: { missionId, status } | 400/diÄŸer hatada backend'in `detail` mesajÄ±nÄ± taÅŸÄ±yan bir Error fÄ±rlatÄ±r.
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
      // GÃ¶vde JSON deÄŸilse (Ã¶rn. sunucu tamamen kapalÄ±ysa boÅŸ yanÄ±t) yukarÄ±daki varsayÄ±lan mesaj kullanÄ±lÄ±r.
    }
    throw new Error(detail);
  }
  const data = await res.json();
  return { missionId: data.mission_id, status: data.status };
}

// Kaynak mission'dan bir alt grup ayrÄ±ldÄ±ÄŸÄ±nda kalan UAV'larÄ± yeni, daha
// kÃ¼Ã§Ã¼k formasyona alÄ±r. aircraftIds backend'in mission-iÃ§i 1-tabanlÄ± sysid
// deÄŸerleridir; telemetri kimlikleri deÄŸiÅŸmez (bkz. kinematik/physics.py#
// SwarmEngine.reform_remaining, routes.py#api_reform_remaining).
export async function reformMission(missionId, payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan/reform/${missionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = `Mission reform request rejected (HTTP ${res.status}).`;
    try {
      const body = await res.json();
      if (body?.detail) detail = body.detail;
    } catch { /* genel HTTP mesajÄ± kullanÄ±lÄ±r */ }
    throw new Error(detail);
  }
  return res.json();
}

// UI niyet Ã¶n-yÃ¼klemesi: kullanÄ±cÄ± bir uÃ§ak seÃ§tiÄŸinde start Ã§evresini backend'e
// Ã¶nceden Ä±sÄ±ttÄ±rÄ±r â€” ateÅŸ-et-unut, gerÃ§ek /plan isteÄŸini hiÃ§bir ÅŸekilde
// deÄŸiÅŸtirmez, sadece o bÃ¶lgenin tile/terrain'ini Ã¶nceden yÃ¼kler (bkz.
// kinematik/uav_adapter.py#prefetch_point, routes.py#api_plan_prefetch).
export async function prefetchPoint(lat, lon, apiBaseUrl = DEFAULT_API_BASE_URL, signal) {
  // SkyPath 1.1 exposes only zone prefetching. Point prefetch was an old
  // optimization and does not affect mission dispatch, so retain this adapter
  // API as a successful no-op for its map-click caller.
  void lat;
  void lon;
  void apiBaseUrl;
  void signal;
  return { status: "unsupported" };
}

// NFZ Ã§izimi biter bitmez backend'e best-effort Ä±sÄ±tma isteÄŸi gÃ¶nderilir.
// Bu bir planlama komutu deÄŸildir; hata/iptal uÃ§uÅŸ akÄ±ÅŸÄ±nÄ± etkilemez â€”
// backend zaten kendi kilidi meÅŸgulse ya da bÃ¶lge Ã§ok bÃ¼yÃ¼kse sessizce atlar
// (bkz. kinematik/uav_adapter.py#prefetch_restricted_areas).
export async function prefetchRestrictedAreas(restrictedAreas, apiBaseUrl = DEFAULT_API_BASE_URL, signal) {
  const res = await fetch(`${apiBaseUrl}/plan/prefetch-zones`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ restricted_areas: restrictedAreas }),
    signal,
  });
  if (!res.ok) throw new Error(`Could not prefetch restricted areas (HTTP ${res.status}).`);
  return res.json();
}

// Bir rota Ã§izilip bitirilince (henÃ¼z "Send Route" basÄ±lmadan) o rotanÄ±n
// kapsadÄ±ÄŸÄ± bÃ¶lgeyi backend'e Ã¶nceden Ä±sÄ±ttÄ±rÄ±r â€” ateÅŸ-et-unut, gerÃ§ek
// /plan isteÄŸini hiÃ§bir ÅŸekilde deÄŸiÅŸtirmez, sadece I/O'yu Ã¶ne Ã§eker.
// points: [{lat, lon}, ...] (start/waypoint/goal sÄ±rasÄ±yla, en az 2 nokta).
export async function prefetchRouteCorridor(points, apiBaseUrl = DEFAULT_API_BASE_URL, signal) {
  // SkyPath 1.1 plans and warms the route inside POST /plan. There is no
  // standalone corridor endpoint, so avoid a request outside its contract.
  void points;
  void apiBaseUrl;
  void signal;
  return { status: "unsupported" };
}

export async function pollMissionStatus(missionId, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan/status/${missionId}`);
  if (!res.ok) throw new Error(`Could not query mission status (HTTP ${res.status}).`);
  const data = await res.json();
  return { missionId: data.mission_id, status: data.status };
}

// "READY" olana kadar sabit aralÄ±klarla (referans backend istemcisiyle aynÄ±,
// 1200ms) durum sorgular. "FAILED: ..." ile baÅŸlayan bir durum bir Error'a
// Ã§evrilir (backend'in kendi hata mesajÄ± korunarak). signal.aborted true
// olursa (Ã¶rn. kullanÄ±cÄ± resetFleet Ã§aÄŸÄ±rdÄ±ysa) bekleme sessizce durur.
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

// Mission'a Ã¶zel MAVLink telemetri soketi. Otomatik yeniden baÄŸlanma YOK â€”
// bir mission soketinin kopmasÄ± "gÃ¶rev bitti/koptu" anlamÄ±na gelir (sÃ¼rekli-
// akÄ±ÅŸ bir WS soketinin modelleyeceÄŸi geÃ§ici bir aÄŸ sorunu deÄŸil).
// Her Ã§aÄŸrÄ± KENDÄ° MavlinkStreamParser Ã¶rneÄŸini kurar â€” leftoverBuffer
// baÄŸlantÄ±ya Ã¶zel kalmalÄ± (bkz. MavlinkStreamParser.js'in dosya baÅŸÄ± notu),
// global/paylaÅŸÄ±lan bir parser YANLIÅ olurdu (iki farklÄ± mission'Ä±n baytlarÄ±
// birbirine karÄ±ÅŸÄ±rdÄ±).
// onMessages(messages): messages = [{ sysid, msgid, message }, ...] (bkz. MavlinkStreamParser.js#parse)
// onErrors(errors): parser'Ä±n senkronizasyon/CRC hatalarÄ± (bkz. telemetryTypes.js#ParserError)
//   â€” SADECE errors.length > 0 ise Ã§aÄŸrÄ±lÄ±r, console.warn YERÄ°NE (bkz. MavlinkStreamParser.js).
export function createMissionSocket(missionId, wsBaseUrl = DEFAULT_WS_BASE_URL, { onMessages, onErrors, onError, onClose } = {}) {
  const socket = new WebSocket(`${wsBaseUrl}/ws/telemetry/${missionId}`);
  socket.binaryType = "arraybuffer";
  const parser = new MavlinkStreamParser();

  socket.onmessage = (event) => {
    let result;
    try {
      result = parser.parse(event.data);
    } catch (err) {
      onError?.(err);
      return;
    }
    if (result.errors.length > 0) onErrors?.(result.errors);
    onMessages?.(result.messages);
  };
  socket.onerror = () => onError?.(new Error("Mission telemetri soketi hata verdi."));
  socket.onclose = () => onClose?.();

  return { close: () => socket.close() };
}

// "GPLN" v1 kompakt rota paketi (bkz. main.py#encode_route_packet) â€” mission
// planlanÄ±rken (startâ†’goal) backend'in hesapladÄ±ÄŸÄ± TAM, smoothed rota; canlÄ±
// telemetriden (o anki uÃ§uÅŸ izinden) FARKLI, bir kez alÄ±nÄ±p haritada sabit
// Ã§izilecek bir hat. Bayt dÃ¼zeni: "GPLN"(4) + version:uint8(1) + count:uint16(2)
// header, ardÄ±ndan her waypoint iÃ§in lat_e7:int32(4) + lon_e7:int32(4) +
// alt_msl:float32(4) â€” hepsi little-endian.
export function decodeRoutePacket(arrayBuffer) {
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== "GPLN") throw new Error(`Beklenmeyen rota paketi imzasÄ±: ${magic}`);
  const count = view.getUint16(5, true);
  const waypoints = [];
  let offset = 7;
  for (let i = 0; i < count; i++) {
    const latE7 = view.getInt32(offset, true);
    const lonE7 = view.getInt32(offset + 4, true);
    const alt = view.getFloat32(offset + 8, true);
    waypoints.push([latE7 / 1e7, lonE7 / 1e7, alt]);
    offset += 12;
  }
  return waypoints;
}

// DÃ¶nÃ¼ÅŸ: [[lat, lon, altMsl], ...] | mission henÃ¼z READY deÄŸilse/rota paketi
// yoksa (HTTP 404) bir Error fÄ±rlatÄ±r â€” Ã§aÄŸÄ±ran taraf bunu "rota Ã§izilemedi,
// olmasa da mission Ã§alÄ±ÅŸmaya devam eder" ÅŸeklinde sessizce yutabilir.
export async function fetchMissionRoute(missionId, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan/path-bytes/${missionId}`);
  if (!res.ok) throw new Error(`Could not fetch mission route (HTTP ${res.status}).`);
  return decodeRoutePacket(await res.arrayBuffer());
}

// Follower-model prediction; NOT an observed telemetry trail â€” gerÃ§ek takipÃ§i
// fiziÄŸiyle (ivme/dÃ¶nÃ¼ÅŸ-yarÄ±Ã§apÄ± kÄ±sÄ±tlarÄ±) uÃ§aÄŸÄ±n GERÃ‡EKTE nasÄ±l uÃ§acaÄŸÄ±nÄ±
// gÃ¶steren, arka planda best-effort Ã¼retilmiÅŸ bir Ã¶nizleme (bkz.
// kinematik/mission_tasks.py#_build_followed_route_packet_async). Mission
// READY olduktan hemen sonra henÃ¼z hazÄ±r olmayabilir (404) â€” Ã§aÄŸÄ±ran taraf
// bunu "Ã¶nizleme yok, mission yine de Ã§alÄ±ÅŸmaya devam eder" ÅŸeklinde
// sessizce yutabilir, tÄ±pkÄ± fetchMissionRoute gibi.
export async function fetchMissionFollowedRoute(missionId, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan/followed-path-bytes/${missionId}`);
  if (!res.ok) throw new Error(`Could not fetch followed mission route (HTTP ${res.status}).`);
  return decodeRoutePacket(await res.arrayBuffer());
}

// Alarm Ã¼retimi TAMAMEN backend'de yapÄ±lÄ±r (bkz. kinematik/alarms/ paketi) â€”
// bu fonksiyon SADECE o anki aktif alarm listesini Ã§eker, hiÃ§bir eÅŸik/kural
// hesabÄ± istemci tarafÄ±nda YAPILMAZ. DÃ¶nÃ¼ÅŸ: [{ id, code, message, severity,
// timestamp, active, aircraftId }, ...] â€” aircraftId backend'in bu mission
// iÃ§indeki 1-tabanlÄ± sÄ±rasÄ± (bkz. main.py#SwarmEngine.telemetry_rows), gerÃ§ek
// frontend uÃ§ak id'sine Ã§evirmek Ã§aÄŸÄ±ranÄ±n sorumluluÄŸu (bkz.
// useHybridEngine.js#pollMissionAlarms, meta.originalAircraft Ã¼zerinden).
export async function fetchMissionAlarms(missionId, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/alarms/${missionId}`);
  if (!res.ok) throw new Error(`Could not fetch mission alarms (HTTP ${res.status}).`);
  const data = await res.json();
  return data.alarms ?? [];
}

// Risk skoru, battery/fuel ETA'sÄ± (dakika/km) ve mission ilerleme yÃ¼zdesi/ETA'sÄ±
// TAMAMEN backend'de hesaplanÄ±r (bkz. kinematik/main.py#SwarmEngine.
// get_derived_metrics) â€” frontend bu deÄŸerleri OLDUÄU GÄ°BÄ° gÃ¶sterir, kendi
// tarafÄ±nda hiÃ§bir oran/eÅŸik/hÄ±z VARSAYIMI yapmaz. DÃ¶nÃ¼ÅŸ:
// { aircraft: [{ aircraftId, riskScore, batteryMinutesRemaining, fuelRangeKm }, ...],
//   mission: { progress, etaSeconds, status } }
// aircraftId, fetchMissionAlarms'daki Ä°LE AYNI kuralla (mission-iÃ§i 1-tabanlÄ±
// sÄ±ra) gerÃ§ek frontend uÃ§ak id'sine Ã§evrilir (bkz. useHybridEngine.js).
export async function fetchMissionTelemetryExtra(missionId, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan/telemetry-extra/${missionId}`);
  if (!res.ok) throw new Error(`Could not fetch mission telemetry-extra (HTTP ${res.status}).`);
  return res.json();
}

// Backend-authoritative swarm registry client. These operations deliberately
// return server records; callers must mirror them instead of mutating a local
// swarm model first.
async function swarmRequest(path, { method = "GET", body, apiBaseUrl = DEFAULT_API_BASE_URL } = {}) {
  const res = await fetch(`${apiBaseUrl}${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = `Swarm request rejected (HTTP ${res.status}).`;
    try {
      const responseBody = await res.json();
      if (responseBody?.detail) detail = responseBody.detail;
    } catch { /* Preserve the HTTP fallback message. */ }
    const error = new Error(detail);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

export function createSwarm(payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return swarmRequest("/swarms", { method: "POST", body: payload, apiBaseUrl });
}

export function listSwarms(apiBaseUrl = DEFAULT_API_BASE_URL) {
  return swarmRequest("/swarms", { apiBaseUrl });
}

export function fetchSwarm(swarmId, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return swarmRequest(`/swarms/${encodeURIComponent(swarmId)}`, { apiBaseUrl });
}

export function updateSwarm(swarmId, patch, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return swarmRequest(`/swarms/${encodeURIComponent(swarmId)}`, {
    method: "PATCH", body: patch, apiBaseUrl,
  });
}

export function transferSwarmMember(payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return swarmRequest("/swarms/membership-transfer", { method: "POST", body: payload, apiBaseUrl });
}
export function replaceSwarmMembers(swarmId, payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return swarmRequest(`/swarms/${encodeURIComponent(swarmId)}/members`, {
    method: "PUT", body: payload, apiBaseUrl,
  });
}
export function disbandSwarm(swarmId, expectedStateVersion, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const query = expectedStateVersion === undefined ? "" : `?expected_state_version=${encodeURIComponent(expectedStateVersion)}`;
  return swarmRequest(`/swarms/${encodeURIComponent(swarmId)}${query}`, { method: "DELETE", apiBaseUrl });
}

export function fetchSwarmTelemetry(swarmId, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return swarmRequest(`/swarms/${encodeURIComponent(swarmId)}/telemetry`, { apiBaseUrl });
}



export async function submitCommand(payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/commands`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  if (!res.ok) {
    let detail = `Command rejected (HTTP ${res.status}).`;
    try { detail = (await res.json())?.detail ?? detail; } catch { /* HTTP fallback */ }
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return res.json();
}

export async function fetchMissionTimeline(missionId, afterEventId = 0, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/missions/${encodeURIComponent(missionId)}/timeline?after_event_id=${encodeURIComponent(afterEventId)}`);
  if (!res.ok) throw new Error(`Could not fetch timeline events (HTTP ${res.status}).`);
  return res.json();
}

export async function fetchCommand(commandId, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/commands/${encodeURIComponent(commandId)}`);
  if (!res.ok) throw new Error(`Could not read command status (HTTP ${res.status}).`);
  return res.json();
}
