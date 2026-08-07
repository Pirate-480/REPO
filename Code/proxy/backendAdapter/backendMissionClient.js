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

// Re-exported for backward compatibility — existing consumers (this app's
// own frontend hooks, this file's own tests) import these four straight
// from backendMissionClient.js; the single source of truth is now
// proxyConfig.js (see that file's header for why centralizing here doesn't
// break proxy's own standalone vitest run or the frontend's Vite build).
export { DEFAULT_API_BASE_URL, DEFAULT_WS_BASE_URL, MAX_ROUTE_PACKET_BYTES, MAX_MISSION_TELEMETRY_MESSAGE_BYTES };

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// TAKING_OFF/DIVING are "committed" flight_state.py phases — see that
// file's own header comment: no command can ever be issued FROM them, they
// only resolve on their OWN once the physics finishes (settle()). Any other
// illegal-phase rejection (e.g. FOLLOW_ROUTE from GROUNDED) does NOT
// self-resolve just by waiting — it needs a DIFFERENT command first — so
// only these two states are safe to auto-retry against.
const FLIGHT_STATE_BUSY_STATES = new Set(["TAKING_OFF", "DIVING"]);
const FLIGHT_STATE_RETRY_INTERVAL_MS = 2000;
// Generous ceiling — a real climb/dive can legitimately take well over a
// minute (e.g. a 500m climb-out observed taking ~2 minutes) before
// flight_state.py's own sweep (kinematik/simulation.py#_settle_flight_states)
// resolves it. Past this, surface the rejection rather than retry forever.
const FLIGHT_STATE_MAX_WAIT_MS = 180_000;

// Thrown instead of a plain Error when a 409 is SPECIFICALLY because the
// aircraft is mid-TAKEOFF/DIVE (see routes.py#_illegal_transition_detail) —
// lets withFlightStateRetry recognize "just wait" rejections without
// parsing a human-readable message string.
export class FlightStateBusyError extends Error {
  constructor(detail) {
    super(detail?.message || "Aircraft is currently unavailable for commands.");
    this.name = "FlightStateBusyError";
    this.aircraftId = detail?.aircraft_id;
    this.commandType = detail?.command_type;
    this.currentState = detail?.current_state;
  }
}

// Builds the Error to throw for a rejected response — a FlightStateBusyError
// when the backend's 409 body identifies a committed-phase rejection (see
// routes.py#_illegal_transition_detail), a plain Error (backend `detail`
// message, or the HTTP status as a last resort) otherwise.
async function rejectionError(res, fallbackMessage) {
  let detail = fallbackMessage;
  try {
    const body = await res.json();
    if (body?.detail) detail = body.detail;
  } catch { /* genel HTTP mesajı kullanılır */ }
  if (detail && typeof detail === "object") {
    if (FLIGHT_STATE_BUSY_STATES.has(detail.current_state)) return new FlightStateBusyError(detail);
    detail = detail.message || fallbackMessage;
  }
  return new Error(detail);
}

// Operator request: a command issued while an aircraft is mid-TAKEOFF/DIVE
// should just apply once that maneuver finishes, instead of failing
// immediately with a 409 the operator has to notice and resend by hand —
// covers BOTH direct commands (FormationBar/map) and Timeline tasks, since
// both dispatch through these same client functions. Any other rejection
// (including a FlightStateBusyError past FLIGHT_STATE_MAX_WAIT_MS) still
// fails on the very first attempt exactly as before.
async function withFlightStateRetry(attempt) {
  const deadline = Date.now() + FLIGHT_STATE_MAX_WAIT_MS;
  for (;;) {
    try {
      return await attempt();
    } catch (err) {
      if (!(err instanceof FlightStateBusyError) || Date.now() >= deadline) throw err;
      await sleep(FLIGHT_STATE_RETRY_INTERVAL_MS);
    }
  }
}

// payload: { start:{lat,lon,alt}, goal:{lat,lon,alt}, formation, N, restricted_areas, waypoints }
// waypoints: [{lat,lon,alt}, ...] | null — start/goal ARASINDA sırayla
// ziyaret edilecek ara noktalar (main.py#_plan_chained_path bunları ayrı
// bacaklar hâlinde planlayıp tek rotada birleştirir).
// Dönüş: { missionId, status } | 400/diğer hatada backend'in `detail` mesajını taşıyan bir Error fırlatır.
export async function planMission(payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return withFlightStateRetry(async () => {
    const res = await fetch(`${apiBaseUrl}/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await rejectionError(res, `Mission planning request rejected (HTTP ${res.status}).`);
    const data = await res.json();
    return { missionId: data.mission_id, status: data.status };
  });
}

// Kaynak mission'dan bir alt grup ayrıldığında kalan UAV'ları yeni, daha
// küçük formasyona alır. aircraftIds backend'in mission-içi 1-tabanlı sysid
// değerleridir; telemetri kimlikleri değişmez (bkz. kinematik/physics.py#
// SwarmEngine.reform_remaining, routes.py#api_reform_remaining).
export async function reformMission(missionId, payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return withFlightStateRetry(async () => {
    const res = await fetch(`${apiBaseUrl}/plan/reform/${missionId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await rejectionError(res, `Mission reform request rejected (HTTP ${res.status}).`);
    return res.json();
  });
}

// Stops a mission that no longer owns any aircraft in the UI (for example a
// fully redirected loiter). The backend closes active telemetry streams and
// releases mission-scoped memory as soon as those streams are gone.
export async function cancelMission(missionId, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan/${encodeURIComponent(missionId)}/cancel`, { method: "POST" });
  if (!res.ok) {
    let detail = `Mission cancellation rejected (HTTP ${res.status}).`;
    try {
      const body = await res.json();
      if (body?.detail) detail = body.detail;
    } catch { /* Preserve the HTTP fallback message. */ }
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
  return withFlightStateRetry(async () => {
    const res = await fetch(`${apiBaseUrl}/plan/dive/${missionId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await rejectionError(res, `Immediate Dive request rejected (HTTP ${res.status}).`);
    return res.json();
  });
}

// Leave Swarm — reformMission/diveMission ile AYNI mission-ici 1-tabanli
// aircraft_ids konvansiyonu. Yanit, ayrilan HER ucagin GERCEK bekleme
// (holding pattern) merkezini (lat/lon+radius_m) tasir — bkz.
// kinematik/physics.py#SwarmEngine.leave_swarm, routes.py#api_leave_swarm.
export async function leaveSwarmMission(missionId, payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return withFlightStateRetry(async () => {
    const res = await fetch(`${apiBaseUrl}/plan/leave/${missionId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await rejectionError(res, `Leave Swarm request rejected (HTTP ${res.status}).`);
    return res.json();
  });
}

// Join Swarm — IKI canli mission'i birden adresler: missionId HEDEF
// (katilinacak) mission, payload.source_mission_id ayrilan ucagin O ANKI
// mission'i. aircraft_ids source_mission_id'nin KENDI 1-tabanli
// sysid'leridir (hedefin degil). Yanit, katilan ucaklarin HEDEF mission'da
// aldigi YENI 1-tabanli sysid'leri tasir — bkz.
// kinematik/physics.py#SwarmEngine.absorb_aircraft, routes.py#api_join_swarm.
export async function joinSwarmMission(missionId, payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return withFlightStateRetry(async () => {
    const res = await fetch(`${apiBaseUrl}/plan/join/${missionId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await rejectionError(res, `Join Swarm request rejected (HTTP ${res.status}).`);
    return res.json();
  });
}

// Bir ucagi flight_state.py'de GROUNDED'a dondurur — mission_id GEREKMEZ
// (flight_state mission sinirini asan, client_aircraft_id bazinda kalici bir
// kayittir). Operator bir ucagi haritada bir staging/ground-start zone'a
// atadiginda cagrilir (bkz. MapWindow.jsx#onAssignAircraft/saveAircraftConfig,
// hooks/useBackendTelemetryEngine.js#markAircraftGrounded) — bkz.
// kinematik/routes.py#api_reset_flight_state.
export async function resetFlightState(clientAircraftIds, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(`${apiBaseUrl}/plan/reset-flight-state`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_aircraft_ids: clientAircraftIds }),
  });
  if (!res.ok) {
    let detail = `Reset Flight State request rejected (HTTP ${res.status}).`;
    try {
      const body = await res.json();
      if (body?.detail) detail = body.detail;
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
  // SkyPath 1.1 exposes only zone prefetching. Point prefetch was an old
  // optimization and does not affect mission dispatch, so retain this adapter
  // API as a successful no-op for its map-click caller.
  void lat;
  void lon;
  void apiBaseUrl;
  void signal;
  return { status: "unsupported" };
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
  // SkyPath 1.1 plans and warms the route inside POST /plan. There is no
  // standalone corridor endpoint, so avoid a request outside its contract.
  void points;
  void apiBaseUrl;
  void signal;
  return { status: "unsupported" };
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
    if (status === "READY") return;
    if (typeof status === "string" && status.startsWith("FAILED")) {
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
export function createMissionSocket(missionId, wsBaseUrl = DEFAULT_WS_BASE_URL, { onMessages, onErrors, onError, onClose } = {}) {
  const socket = new WebSocket(`${wsBaseUrl}/ws/telemetry/${missionId}`);
  socket.binaryType = "arraybuffer";
  const parser = new MavlinkStreamParser();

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
  socket.onerror = () => onError?.(new Error("Mission telemetri soketi hata verdi."));
  socket.onclose = event => onClose?.(event);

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

export async function rescheduleCommand(commandId, payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(apiBaseUrl + "/commands/" + encodeURIComponent(commandId), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = "Command reschedule rejected (HTTP " + res.status + ").";
    try { detail = (await res.json())?.detail ?? detail; } catch { /* HTTP fallback */ }
    const error = new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    error.status = res.status;
    throw error;
  }
  return res.json();
}

export async function fetchCommandTimeline(afterEventId = 0, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(apiBaseUrl + "/commands/timeline?after_event_id=" + encodeURIComponent(afterEventId));
  if (!res.ok) throw new Error("Could not fetch command timeline (HTTP " + res.status + ").");
  return res.json();
}

export async function fetchSimTime(apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(apiBaseUrl + "/sim/time");
  if (!res.ok) throw new Error("Could not read simulation time (HTTP " + res.status + ").");
  return res.json();
}
export async function syncSimulationFleet(aircraft, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return swarmRequest("/simulation/fleet", { method: "PUT", body: { aircraft }, apiBaseUrl });
}

export function fetchSimulationState(apiBaseUrl = DEFAULT_API_BASE_URL) {
  return swarmRequest("/simulation/state", { apiBaseUrl });
}

export async function resetSimulation(apiBaseUrl = DEFAULT_API_BASE_URL) {
  return swarmRequest("/simulation/reset", { method: "POST", body: { confirm: true }, apiBaseUrl });
}
export async function fetchGroundInfrastructure(apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(apiBaseUrl + "/ground/infrastructure");
  if (!res.ok) throw new Error("Could not fetch static ground infrastructure (HTTP " + res.status + ").");
  return res.json();
}

export async function fetchGroundAircraft(apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(apiBaseUrl + "/ground/aircraft");
  if (!res.ok) throw new Error("Could not fetch static ground aircraft (HTTP " + res.status + ").");
  return res.json();
}

export async function fetchGroundTaxiOptions(aircraftIds = [], apiBaseUrl = DEFAULT_API_BASE_URL) {
  const params = new URLSearchParams();
  for (const aircraftId of aircraftIds) params.append("aircraft_id", String(aircraftId));
  const suffix = params.size ? `?${params.toString()}` : "";
  const res = await fetch(apiBaseUrl + "/ground/taxi-options" + suffix);
  if (!res.ok) throw new Error("Could not fetch backend taxi options (HTTP " + res.status + ").");
  return res.json();
}

export async function updateGroundStagingZone(stagingZoneId, payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(apiBaseUrl + "/ground/staging-zones/" + encodeURIComponent(stagingZoneId), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = "Could not update simulated staging zone (HTTP " + res.status + ").";
    try { detail = (await res.json())?.detail ?? detail; } catch { /* HTTP fallback */ }
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return res.json();
}

export async function engageGroundAircraftCommand(payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(apiBaseUrl + "/ground/aircraft/engage-command", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = "Could not transition simulated aircraft to command execution (HTTP " + res.status + ").";
    try { detail = (await res.json())?.detail ?? detail; } catch { /* HTTP fallback */ }
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return res.json();
}

export async function stageGroundAircraft(payload, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const res = await fetch(apiBaseUrl + "/ground/aircraft/stage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = "Could not stage aircraft (HTTP " + res.status + ").";
    try { detail = (await res.json())?.detail ?? detail; } catch { /* HTTP fallback */ }
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return res.json();
}

export async function fetchMissionCommands(missionId, apiBaseUrl = DEFAULT_API_BASE_URL, { signal } = {}) {
  const res = await fetch(`${apiBaseUrl}/plan/commands/${missionId}`, { signal });
  if (!res.ok) throw new Error(`Could not fetch mission command history (HTTP ${res.status}).`);
  const payload = await res.json();
  return payload.commands ?? [];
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

export function cancelTimelineTask(taskId, { expectedStateVersion } = {}, apiBaseUrl = DEFAULT_API_BASE_URL) {
  const query = expectedStateVersion != null
    ? `?expected_state_version=${encodeURIComponent(expectedStateVersion)}`
    : "";
  return timelineRequest(`/timeline/tasks/${encodeURIComponent(taskId)}${query}`, {
    method: "DELETE",
  }, apiBaseUrl);
}

export function claimTimelineTask(taskId, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return timelineRequest(`/timeline/tasks/${encodeURIComponent(taskId)}/claim`, {
    method: "POST",
  }, apiBaseUrl);
}

export function completeTimelineTask(taskId, result, apiBaseUrl = DEFAULT_API_BASE_URL) {
  return timelineRequest(`/timeline/tasks/${encodeURIComponent(taskId)}/complete`, {
    method: "POST",
    body: JSON.stringify(result),
  }, apiBaseUrl);
}
