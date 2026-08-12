// backendAdapter/backendMissionClient.js
// Gerçek Python backend'iyle (kinematik/main.py) konuşan saf istemci —
// React'tan bağımsız, sadece fetch/WebSocket kullanan küçük bir yüzey.
// Backend GÖREV BAZLI çalışıyor (sürekli tek bir
// telemetri akışı değil): önce POST /plan ile bir mission_id alınır, GET
// /plan/status/{id} ile "READY" olana kadar (roadmap/yol planlama zaman alır)
// beklenir, ancak SONRA o mission'a özel ws://.../ws/telemetry/{id} soketine
// bağlanılabilir — gerçek MAVLink v2 baytları taşır (bkz. MavlinkStreamParser.js,
// kinematik/mavlink_codec.py#encode_swarm_mavlink_batch).

import { MavlinkStreamParser } from "./MavlinkStreamParser.js";
import {
  DEFAULT_API_BASE_URL,
  DEFAULT_WS_BASE_URL,
  MAX_ROUTE_PACKET_BYTES,
  MAX_MISSION_TELEMETRY_MESSAGE_BYTES,
  MISSION_PLAN_POLL_INTERVAL_MS,
} from "./proxyConfig.js";
import { createConsoleLogger } from "./consoleLogger.js";

// Re-exported for backward compatibility — existing consumers (this app's
// own frontend hooks, this file's own tests) import these four straight
// from backendMissionClient.js; the single source of truth is now
// proxyConfig.js (see that file's header for why centralizing here doesn't
// break proxy's own standalone vitest run or the frontend's Vite build).
export { DEFAULT_API_BASE_URL, DEFAULT_WS_BASE_URL, MAX_ROUTE_PACKET_BYTES, MAX_MISSION_TELEMETRY_MESSAGE_BYTES };

// The single choke point EVERY /plan call passes through (every command
// type, every caller) — logging exactly here, rather than in each of
// useBackendTelemetryEngine.js's dispatch call sites, gives one place that
// always shows the REAL wire payload/response with no risk of a caller
// drifting out of sync with what was actually sent. Pairs with
// kinematik/routes.py#api_plan's plan.received/plan.rejected_*/
// plan.response backend-side log_event calls (see
// docs/MISSION_COMMAND_CONTRACT.md) — grep either side's logs (browser
// console, or logs/frontend/session-*/api.log and logs/backend/session-*/
// mission.log once dev-mode file logging picks these up — see
// frontendTerminalLogger.js/console_logging.py) for "mission_dispatch" /
// "mission" to line up what the frontend asked for against what the
// backend actually did with it (e.g. "N aircraft selected, backend only
// moved a subset").
const logger = createConsoleLogger("proxy", "mission_dispatch");

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// payload: { start:{lat,lon,alt}, goal:{lat,lon,alt}, formation, N, restricted_areas, waypoints }
// waypoints: [{lat,lon,alt}, ...] | null — start/goal ARASINDA sırayla
// ziyaret edilecek ara noktalar (main.py#_plan_chained_path bunları ayrı
// bacaklar hâlinde planlayıp tek rotada birleştirir).
// Dönüş: { missionId, status } | 400/diğer hatada backend'in `detail` mesajını taşıyan bir Error fırlatır.
export async function planMission(payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  logger.info("plan.request", "frontend -> backend /plan request", {
    command_type: payload.command_type, n: payload.N,
    client_aircraft_ids: payload.client_aircraft_ids, formation: payload.formation,
    start: payload.start, goal: payload.goal,
  });
  const requestStartedAt = Date.now();
  const res = await fetch(`${apiBaseUrl}/plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const durationMs = Date.now() - requestStartedAt;
  if (!res.ok) {
    let detail = `Mission planning request rejected (HTTP ${res.status}).`;
    try {
      const body = await res.json();
      // A flight-state rejection (409) carries a structured detail
      // ({message, aircraft_id, command_type, current_state} — see
      // routes.py#_flight_state_http_error) instead of a plain string;
      // every other rejection still sends a plain string.
      if (typeof body?.detail === "string") detail = body.detail;
      else if (body?.detail?.message) detail = body.detail.message;
    } catch {
      // Gövde JSON değilse (örn. sunucu tamamen kapalıysa boş yanıt) yukarıdaki varsayılan mesaj kullanılır.
    }
    logger.error("plan.response_rejected", "backend -> frontend /plan response REJECTED", {
      status: res.status, detail, command_type: payload.command_type,
      n: payload.N, client_aircraft_ids: payload.client_aircraft_ids, duration_ms: durationMs,
    });
    throw new Error(detail);
  }
  const data = await res.json();
  logger.info("plan.response", "backend -> frontend /plan response", {
    mission_id: data.mission_id, status: data.status, command_type: payload.command_type,
    n: payload.N, client_aircraft_ids: payload.client_aircraft_ids, duration_ms: durationMs,
  });
  return { missionId: data.mission_id, status: data.status };
}

// Kaynak mission'dan bir alt grup ayrıldığında kalan UAV'ları yeni, daha
// küçük formasyona alır. aircraftIds backend'in mission-içi 1-tabanlı sysid
// değerleridir; telemetri kimlikleri değişmez (bkz. kinematik/physics.py#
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
      // See planMission's identical comment — a flight-state 409 carries a
      // structured detail object instead of a plain string.
      if (typeof body?.detail === "string") detail = body.detail;
      else if (body?.detail?.message) detail = body.detail.message;
    } catch { /* genel HTTP mesajı kullanılır */ }
    throw new Error(detail);
  }
  return res.json();
}

// Immediate Dive — reformMission ile AYNI mission-ici 1-tabanli aircraft_ids
// konvansiyonu. Yanit, backend'in GERCEK dalis fizigiyle onceden
// hesapladigi "trajectories" (aircraft_id -> lat/lon/alt dizisi) tasir —
// bkz. kinematik/physics.py#SwarmEngine.begin_immediate_dive,
// routes.py#api_immediate_dive, docs/MISSION_COMMAND_CONTRACT.md #7.
export async function diveMission(missionId, payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan/dive/${missionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = `Immediate Dive request rejected (HTTP ${res.status}).`;
    try {
      const body = await res.json();
      // See planMission's identical comment — a flight-state 409 carries a
      // structured detail object instead of a plain string.
      if (typeof body?.detail === "string") detail = body.detail;
      else if (body?.detail?.message) detail = body.detail.message;
    } catch { /* genel HTTP mesajı kullanılır */ }
    throw new Error(detail);
  }
  return res.json();
}

// Leave Swarm — reformMission/diveMission ile AYNI mission-ici 1-tabanli
// aircraft_ids konvansiyonu. Yanit, ayrilan HER ucagin GERCEK bekleme
// (holding pattern) merkezini (lat/lon+radius_m) tasir — bkz.
// kinematik/physics.py#SwarmEngine.leave_swarm, routes.py#api_leave_swarm.
export async function leaveSwarmMission(missionId, payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan/leave/${missionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = `Leave Swarm request rejected (HTTP ${res.status}).`;
    try {
      const body = await res.json();
      // See planMission's identical comment — a flight-state 409 carries a
      // structured detail object instead of a plain string.
      if (typeof body?.detail === "string") detail = body.detail;
      else if (body?.detail?.message) detail = body.detail.message;
    } catch { /* genel HTTP mesajı kullanılır */ }
    throw new Error(detail);
  }
  return res.json();
}

// Join Swarm — IKI canli mission'i birden adresler: missionId HEDEF
// (katilinacak) mission, payload.source_mission_id ayrilan ucagin O ANKI
// mission'i. aircraft_ids source_mission_id'nin KENDI 1-tabanli
// sysid'leridir (hedefin degil). Yanit, katilan ucaklarin HEDEF mission'da
// aldigi YENI 1-tabanli sysid'leri tasir — bkz.
// kinematik/physics.py#SwarmEngine.absorb_aircraft, routes.py#api_join_swarm.
export async function joinSwarmMission(missionId, payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan/join/${missionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = `Join Swarm request rejected (HTTP ${res.status}).`;
    try {
      const body = await res.json();
      // See planMission's identical comment — a flight-state 409 carries a
      // structured detail object instead of a plain string.
      if (typeof body?.detail === "string") detail = body.detail;
      else if (body?.detail?.message) detail = body.detail.message;
    } catch { /* genel HTTP mesajı kullanılır */ }
    throw new Error(detail);
  }
  return res.json();
}

// UI niyet ön-yüklemesi: kullanıcı bir uçak seçtiğinde start çevresini backend'e
// önceden ısıttırır — ateş-et-unut, gerçek /plan isteğini hiçbir şekilde
// değiştirmez, sadece o bölgenin tile/terrain'ini önceden yükler (bkz.
// kinematik/uav_adapter.py#prefetch_point, routes.py#api_plan_prefetch).
export async function prefetchPoint(lat, lon, apiBaseUrl = DEFAULT_API_BASE_URL, signal) {
  const res = await fetch(`${apiBaseUrl}/plan/prefetch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lat, lon }),
    signal,
  });
  if (!res.ok) throw new Error(`Could not prefetch point (HTTP ${res.status}).`);
  return res.json();
}

// NFZ çizimi biter bitmez backend'e best-effort ısıtma isteği gönderilir.
// Bu bir planlama komutu değildir; hata/iptal uçuş akışını etkilemez —
// backend zaten kendi kilidi meşgulse ya da bölge çok büyükse sessizce atlar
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

// Bir rota çizilip bitirilince (henüz "Send Route" basılmadan) o rotanın
// kapsadığı bölgeyi backend'e önceden ısıttırır — ateş-et-unut, gerçek
// /plan isteğini hiçbir şekilde değiştirmez, sadece I/O'yu öne çeker.
// points: [{lat, lon}, ...] (start/waypoint/goal sırasıyla, en az 2 nokta).
export async function prefetchRouteCorridor(points, apiBaseUrl = DEFAULT_API_BASE_URL, signal) {
  const res = await fetch(`${apiBaseUrl}/plan/prefetch-route`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ points }),
    signal,
  });
  if (!res.ok) throw new Error(`Could not prefetch route corridor (HTTP ${res.status}).`);
  return res.json();
}

export async function pollMissionStatus(missionId, apiBaseUrl = DEFAULT_API_BASE_URL, { signal } = {}) {
  const url = `${apiBaseUrl}/plan/status/${missionId}`;
  const res = signal ? await fetch(url, { signal }) : await fetch(url);
  if (!res.ok) throw new Error(`Could not query mission status (HTTP ${res.status}).`);
  const data = await res.json();
  return { missionId: data.mission_id, status: data.status };
}

// "READY" olana kadar sabit aralıklarla (referans backend istemcisiyle aynı,
// 1200ms) durum sorgular. "FAILED: ..." ile başlayan bir durum bir Error'a
// çevrilir (backend'in kendi hata mesajı korunarak). signal.aborted true
// olursa (örn. kullanıcı resetFleet çağırdıysa) bekleme sessizce durur.
export async function waitForMissionReady(missionId, apiBaseUrl = DEFAULT_API_BASE_URL, { intervalMs = MISSION_PLAN_POLL_INTERVAL_MS, onStatusChange, signal } = {}) {
  for (;;) {
    if (signal?.aborted) throw new Error("Mission wait was canceled.");
    const { status } = await pollMissionStatus(missionId, apiBaseUrl, { signal });
    onStatusChange?.(status);
    if (status === "READY") {
      logger.info("plan.ready", "mission became READY", { mission_id: missionId });
      return;
    }
    if (typeof status === "string" && status.startsWith("FAILED")) {
      logger.error("plan.failed", "mission FAILED during planning", { mission_id: missionId, status });
      throw new Error(status.slice("FAILED:".length).trim() || status);
    }
    await sleep(intervalMs);
  }
}

// Mission'a özel MAVLink telemetri soketi. Otomatik yeniden bağlanma YOK —
// bir mission soketinin kopması "görev bitti/koptu" anlamına gelir (sürekli-
// akış bir WS soketinin modelleyeceği geçici bir ağ sorunu değil).
// Her çağrı KENDİ MavlinkStreamParser örneğini kurar — leftoverBuffer
// bağlantıya özel kalmalı (bkz. MavlinkStreamParser.js'in dosya başı notu),
// global/paylaşılan bir parser YANLIŞ olurdu (iki farklı mission'ın baytları
// birbirine karışırdı).
// onMessages(messages): messages = [{ sysid, msgid, message }, ...] (bkz. MavlinkStreamParser.js#parse)
// onErrors(errors): parser'ın senkronizasyon/CRC hataları (bkz. telemetryTypes.js#ParserError)
//   — SADECE errors.length > 0 ise çağrılır, console.warn YERİNE (bkz. MavlinkStreamParser.js).
const wsLogger = createConsoleLogger("proxy", "mission_telemetry");

export function createMissionSocket(missionId, wsBaseUrl = DEFAULT_WS_BASE_URL, { onMessages, onErrors, onError, onClose } = {}) {
  const socket = new WebSocket(`${wsBaseUrl}/ws/telemetry/${missionId}`);
  socket.binaryType = "arraybuffer";
  const parser = new MavlinkStreamParser();

  // Connection LIFECYCLE only (open/close/error) — not per-message, which
  // is 20-50Hz and would flood this the same way it would the backend's own
  // logs (see console_logging.py#log_trace_event's TRACE-tier gate for that
  // side of the same tradeoff).
  socket.onopen = () => wsLogger.info("socket.opened", "mission telemetry socket opened", { mission_id: missionId });

  socket.onmessage = (event) => {
    const messageBytes = Number(event.data?.byteLength ?? event.data?.size ?? 0);
    if (messageBytes > MAX_MISSION_TELEMETRY_MESSAGE_BYTES) {
      onError?.(new Error("Mission telemetry message exceeded the safety limit."));
      return;
    }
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
  socket.onerror = () => {
    onError?.(new Error("Mission telemetri soketi hata verdi."));
    wsLogger.error("socket.error", "mission telemetry socket error", { mission_id: missionId });
  };
  socket.onclose = event => {
    onClose?.(event);
    const closedCleanly = event?.code === 1000;
    const logMethod = closedCleanly ? wsLogger.info : wsLogger.warning;
    logMethod("socket.closed", "mission telemetry socket closed", {
      mission_id: missionId, code: event?.code ?? null, reason: event?.reason || null,
    });
  };

  return { close: () => socket.close() };
}

// "GPLN" v1 kompakt rota paketi (bkz. main.py#encode_route_packet) — mission
// planlanırken (start→goal) backend'in hesapladığı TAM, smoothed rota; canlı
// telemetriden (o anki uçuş izinden) FARKLI, bir kez alınıp haritada sabit
// çizilecek bir hat. Bayt düzeni: "GPLN"(4) + version:uint8(1) + count:uint16(2)
// header, ardından her waypoint için lat_e7:int32(4) + lon_e7:int32(4) +
// alt_msl:float32(4) — hepsi little-endian.
export function decodeRoutePacket(arrayBuffer) {
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  if (bytes.byteLength < 7 || bytes.byteLength > MAX_ROUTE_PACKET_BYTES) {
    throw new Error("Mission route packet has an invalid size.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== "GPLN") throw new Error(`Beklenmeyen rota paketi imzası: ${magic}`);
  const count = view.getUint16(5, true);
  if (bytes.byteLength !== 7 + count * 12) {
    throw new Error("Mission route packet length does not match its waypoint count.");
  }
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

// Dönüş: [[lat, lon, altMsl], ...] | mission henüz READY değilse/rota paketi
// yoksa (HTTP 404) bir Error fırlatır — çağıran taraf bunu "rota çizilemedi,
// olmasa da mission çalışmaya devam eder" şeklinde sessizce yutabilir.
async function fetchRoutePacket(url, errorLabel, signal) {
  const res = await fetch(url, { signal });
  const declaredBytes = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declaredBytes) && declaredBytes > MAX_ROUTE_PACKET_BYTES) {
    throw new Error(`${errorLabel} exceeded the safety limit.`);
  }
  if (!res.ok) throw new Error(`${errorLabel} (HTTP ${res.status}).`);
  const packet = await res.arrayBuffer();
  if (packet.byteLength > MAX_ROUTE_PACKET_BYTES) {
    throw new Error(`${errorLabel} exceeded the safety limit.`);
  }
  return decodeRoutePacket(packet);
}

export async function fetchMissionRoute(missionId, apiBaseUrl = DEFAULT_API_BASE_URL, { signal } = {}) {
  return fetchRoutePacket(
    `${apiBaseUrl}/plan/path-bytes/${missionId}`,
    "Could not fetch mission route",
    signal,
  );
}

// Follower-model prediction; NOT an observed telemetry trail — gerçek takipçi
// fiziğiyle (ivme/dönüş-yarıçapı kısıtları) uçağın GERÇEKTE nasıl uçacağını
// gösteren, arka planda best-effort üretilmiş bir önizleme (bkz.
// kinematik/mission_tasks.py#_build_followed_route_packet_async). Mission
// READY olduktan hemen sonra henüz hazır olmayabilir (404) — çağıran taraf
// bunu "önizleme yok, mission yine de çalışmaya devam eder" şeklinde
// sessizce yutabilir, tıpkı fetchMissionRoute gibi.
export async function fetchMissionFollowedRoute(missionId, apiBaseUrl = DEFAULT_API_BASE_URL, { signal } = {}) {
  return fetchRoutePacket(
    `${apiBaseUrl}/plan/followed-path-bytes/${missionId}`,
    "Could not fetch followed mission route",
    signal,
  );
}

// Alarm üretimi TAMAMEN backend'de yapılır (bkz. kinematik/alarms/ paketi) —
// bu fonksiyon SADECE o anki aktif alarm listesini çeker, hiçbir eşik/kural
// hesabı istemci tarafında YAPILMAZ. Dönüş: [{ id, code, message, severity,
// timestamp, active, aircraftId }, ...] — aircraftId backend'in bu mission
// içindeki 1-tabanlı sırası (bkz. main.py#SwarmEngine.telemetry_rows), gerçek
// frontend uçak id'sine çevirmek çağıranın sorumluluğu (bkz.
// useHybridEngine.js#pollMissionAlarms, meta.originalAircraft üzerinden).
export async function fetchMissionAlarms(missionId, apiBaseUrl = DEFAULT_API_BASE_URL, { signal } = {}) {
  const res = await fetch(`${apiBaseUrl}/alarms/${missionId}`, { signal });
  if (!res.ok) throw new Error(`Could not fetch mission alarms (HTTP ${res.status}).`);
  const data = await res.json();
  return data.alarms ?? [];
}

// Risk skoru, battery/fuel ETA'sı (dakika/km) ve mission ilerleme yüzdesi/ETA'sı
// TAMAMEN backend'de hesaplanır (bkz. kinematik/main.py#SwarmEngine.
// get_derived_metrics) — frontend bu değerleri OLDUĞU GİBİ gösterir, kendi
// tarafında hiçbir oran/eşik/hız VARSAYIMI yapmaz. Dönüş:
// { aircraft: [{ aircraftId, riskScore, batteryMinutesRemaining, fuelRangeKm }, ...],
//   mission: { progress, etaSeconds, status } }
// aircraftId, fetchMissionAlarms'daki İLE AYNI kuralla (mission-içi 1-tabanlı
// sıra) gerçek frontend uçak id'sine çevrilir (bkz. useHybridEngine.js).
export async function fetchMissionTelemetryExtra(missionId, apiBaseUrl = DEFAULT_API_BASE_URL, { signal } = {}) {
  const res = await fetch(`${apiBaseUrl}/plan/telemetry-extra/${missionId}`, { signal });
  if (!res.ok) throw new Error(`Could not fetch mission telemetry-extra (HTTP ${res.status}).`);
  return res.json();
}

export async function fetchMissionCommands(missionId, apiBaseUrl = DEFAULT_API_BASE_URL, { signal } = {}) {
  const res = await fetch(`${apiBaseUrl}/plan/commands/${missionId}`, { signal });
  if (!res.ok) throw new Error(`Could not fetch mission command history (HTTP ${res.status}).`);
  const payload = await res.json();
  return payload.commands ?? [];
}

// Post-takeoff behavior catalog — kinematik/models.py#POST_TAKEOFF_BEHAVIOR_
// OPTIONS is the single source of truth for MissionPayload.post_takeoff_
// behavior's values/labels/hints; TakeoffBehaviorModal.jsx used to hardcode
// its own copy of this list. camelCases requires_cruise_altitude to match
// this codebase's usual frontend field-naming convention (see
// missionConstraints.js's snake_case->camelCase normalization at the same
// kind of API boundary).
export async function fetchTakeoffBehaviors(apiBaseUrl = DEFAULT_API_BASE_URL, { signal } = {}) {
  const res = await fetch(`${apiBaseUrl}/takeoff/behaviors`, { signal });
  if (!res.ok) throw new Error(`Could not fetch takeoff behaviors (HTTP ${res.status}).`);
  const payload = await res.json();
  return (payload.post_takeoff_behaviors ?? []).map(option => ({
    value: option.value,
    label: option.label,
    hint: option.hint,
    requiresCruiseAltitude: Boolean(option.requires_cruise_altitude),
  }));
}

async function timelineRequest(path, options = {}, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...options,
    headers: options.body
      ? { "Content-Type": "application/json", ...(options.headers ?? {}) }
      : options.headers,
  });
  if (!response.ok) {
    let detail = `Timeline request failed (HTTP ${response.status}).`;
    try {
      const payload = await response.json();
      if (payload?.detail) detail = payload.detail;
    } catch {
      // Keep the HTTP fallback when the server did not return JSON.
    }
    const error = new Error(detail);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

export async function fetchTimelineTasks(apiBaseUrl = DEFAULT_API_BASE_URL, { signal } = {}) {
  const payload = await timelineRequest("/timeline/tasks", { signal }, apiBaseUrl);
  return payload.tasks ?? [];
}

export function createTimelineTask(task, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return timelineRequest("/timeline/tasks", {
    method: "POST",
    body: JSON.stringify(task),
  }, apiBaseUrl);
}

export function updateTimelineTask(taskId, patch, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return timelineRequest(`/timeline/tasks/${encodeURIComponent(taskId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  }, apiBaseUrl);
}

// expected_state_version (optimistic concurrency — see timeline_store.py's
// TimelineTaskVersionConflict): DELETE/claim carry no body, so this rides as
// a query param instead, matching routes.py's endpoint signatures. Omitted
// entirely (not even `?expected_state_version=`) when not given, so an
// existing caller that never passes it keeps today's exact behavior — the
// backend treats a missing param as "skip the version check."
function withExpectedVersion(path, expectedStateVersion) {
  return expectedStateVersion == null
    ? path
    : `${path}?expected_state_version=${encodeURIComponent(expectedStateVersion)}`;
}

export function cancelTimelineTask(taskId, apiBaseUrl = DEFAULT_API_BASE_URL, { expectedStateVersion } = {}) {
  return timelineRequest(withExpectedVersion(`/timeline/tasks/${encodeURIComponent(taskId)}`, expectedStateVersion), {
    method: "DELETE",
  }, apiBaseUrl);
}

export function claimTimelineTask(taskId, apiBaseUrl = DEFAULT_API_BASE_URL, { expectedStateVersion } = {}) {
  return timelineRequest(withExpectedVersion(`/timeline/tasks/${encodeURIComponent(taskId)}/claim`, expectedStateVersion), {
    method: "POST",
  }, apiBaseUrl);
}

export function completeTimelineTask(taskId, result, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return timelineRequest(`/timeline/tasks/${encodeURIComponent(taskId)}/complete`, {
    method: "POST",
    body: JSON.stringify(result),
  }, apiBaseUrl);
}
