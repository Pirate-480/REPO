// hooks/useBackendTelemetryEngine.js
// Backend-driven alternative to useTelemetrySocket.js: instead of a single
// ambient MAVLink transport (ws://127.0.0.1:8765, currently unconnected to
// any real server in this repo), this hook drives aircraft state from the
// REAL kinematik backend's own simulated flight. A command (sendToTarget/
// sendRoute/sendLoiter/sendRTB) always becomes a fresh POST /plan — kinematik
// has no reroute-in-place or abort endpoint (confirmed: every mutating
// endpoint is /plan, which always creates a brand-new mission_id/SwarmEngine;
// see kinematik/physics.py's own comment on this) — then a live telemetry
// WebSocket (@proxy/backendMissionClient.js#createMissionSocket) streams that
// mission's simulated flight back as real MAVLink v2 frames.
//
// Adapted from suru_cc-proto-1.1.2's src/hooks/useHybridEngine.js (961 lines,
// a proven, working integration against this exact backend), with these
// deliberate differences from that reference:
//
//   - NO internal idle roster. Proto owns a static "parked" fleet
//     (generateInitialAircraftData/resetFleet/adjustFleetSize); this project
//     already has fleetStore as the roster/configuration source of truth,
//     merged on top of whatever this hook's own acRef contains by
//     hooks/useFleetAwareEngine.js's mergeFleetAircraft (unchanged, works
//     identically for this hook as it already does for the mock engine).
//     This hook's OWN acRef therefore holds ONLY currently-dispatched/live
//     aircraft — idle aircraft are entirely useFleetAwareEngine's concern.
//
//   - systemId auto-assignment. engine/fleetReconciliation.js's
//     mergeFleetAircraft matches a live aircraft to its fleetStore record
//     ONLY by numeric properties.systemId — so dispatching a fleet aircraft
//     with no systemId yet assigns and PERSISTS the next free one before
//     planning, or the aircraft's telemetry would show up as a duplicate
//     "UNCONFIGURED" ghost instead of merging into its record. This id is
//     this engine's own internal fleet-tracking identity ONLY, not a real
//     MAVLink wire sysid — see findFreeSystemId's own comment for why it
//     isn't capped at the protocol's 1-255 byte range.
//
//   - Altitude unit fix. @proxy/backendAdapter/DroneStateManager.js writes
//     ac.altitude in METERS (message.alt / 1000); this app's own reconciler
//     (services/telemetryReconciler.js) always leaves ac.altitude in FEET
//     (UnitDetailsPanel.jsx/CameraFeed.jsx both assume this, no conversion of
//     their own). Converted once, right after mergeFrame, for every touched
//     aircraft.
//
//   - Zone filtering uses this project's own bounding-box convention
//     (engine/geometry.js#zonesNearRoute, already used by useRouteTool.js),
//     not proto's "send every drawn zone unfiltered."
//
//   - RTB groups the selection by each aircraft's assignedGcsId (a real
//     fleetStore concept here) and dispatches one mission per distinct GCS to
//     that GCS's position — proto's hardcoded ATATURK_COORDS/ADANA_COORDS
//     binary (keyed off a static "origin" field) has no equivalent in this
//     project. An aircraft with no assignedGcsId is rejected with an alert
//     rather than falling back to an invented base.
//
//   - sendLoiter/stopLoiter names are kept (existing call sites depend on
//     them) but reinterpreted for the backend's one-shared-goal-per-mission
//     model — real, unavoidable behavioral deltas from the mock engine:
//       * Circular loiter orbits the WHOLE selected group around one shared
//         center (the group's own resolved start position), not N
//         independent per-aircraft orbits like the mock's DO_ORBIT.
//       * Freeform loiter is dispatched as a closed loop (waypoints + the
//         first point appended) flown ONCE — the backend has no "loop
//         forever" concept beyond a circular orbit.
//       * stopLoiter redirects each currently-live selected aircraft to its
//         own current position (one dispatch per aircraft, since each has a
//         different goal) — there's no live "stop" command, only "redirect."
//
//   - formSwarm/disbandSwarm/swapSwarmMembership are NOT defined here at all.
//     Every call site (components/MapWindow.jsx) is always satisfied by
//     useFleetAwareEngine.js's own fleetStore-only overrides regardless of
//     what the raw engine provides — true today even for the mock engine
//     (useTelemetrySocket.js's own versions are dead stubs). The mid-flight
//     "redirect part of an already-flying mission elsewhere" case is fully
//     handled by dispatchToBackend's idle-vs-live selection split below.
//
//   - No MAVLink command uplink is used or needed: kinematik's WS never
//     calls receive_*(), so there is no live command channel to it.
//     services/mavlinkCommandClient.js stays unused here, reserved for a
//     future real-hardware-gateway integration.
//
// Fields intentionally OMITTED relative to useTelemetrySocket.js's shape:
// operationalEventsRef/operationalStateRef/linkStatsRef/clearTelemetryCache
// — a client-side MAVLink heuristic layer not meaningful for the backend's
// intentionally minimal simulated stream (confirmed dead outside
// useTelemetrySocket.js itself; hooks/useMissionTimeline.js reads
// operationalEventsRef/alertLogRef with a safe `?.current ?? []` fallback).
// New additions: missionRoutesRef (the backend's planned start->goal
// polyline per mission) and alarmsRef (server-authoritative alarms, also
// surfaced into the existing alertLogRef so they need no new UI).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WS_STATUS } from "@proxy/wsStatus.js";
import {
  planMission, waitForMissionReady, createMissionSocket, fetchMissionRoute,
  fetchMissionFollowedRoute, fetchMissionAlarms, fetchMissionTelemetryExtra,
  fetchMissionCommands, reformMission, diveMission, leaveSwarmMission, joinSwarmMission,
  fetchTakeoffBehaviors,
  DEFAULT_API_BASE_URL, DEFAULT_WS_BASE_URL,
} from "@proxy/backendMissionClient.js";
import { toBackendFormationName } from "@proxy/backendFormationMap.js";
import { mergeFrame } from "@proxy/telemetryReconciler.js";
import { DroneStateManager } from "@proxy/DroneStateManager.js";
import { MAVLINK_MSG_ID } from "@proxy/telemetryTypes.js";
import { degToCompass, riskLevelFromScore } from "../services/TelemetryData.js";
import { canonicalizeAircraftSelection } from "../engine/aircraftIdentity.js";
import { zonesNearRoute } from "../engine/geometry.js";
import {
  missionConstraintsPayload,
  normalizeMissionConstraints,
} from "../config/missionConstraints.js";
import { ZONE_KIND, zoneKindOf } from "../config/zoneKinds.js";
import { BACKEND_CONFIG, TELEMETRY_CONFIG } from "../config/index.js";

const FEET_PER_METER = 3.280839895;
const KMH_PER_MPS = 3.6; // DroneStateManager.js writes ac.speed in km/h (cm/s -> km/h)
// Deliberately low (not the route's own drawn/dispatch altitude) so the
// backend's own terrain-based safe-altitude clamp always applies — it raises
// an unsafe altitude but never lowers a safe one.
const MISSION_REQUEST_ALTITUDE = BACKEND_CONFIG.missionRequestAltitudeM;
const MISSION_SWARM_ID_BASE = BACKEND_CONFIG.missionSwarmIdBase;
const MAX_BACKEND_N = BACKEND_CONFIG.maxAircraftPerMission;
// Taxi-specific override for missionConstraints.js's DEFAULT_CHECKPOINT_
// CAPTURE_RADIUS_M (250m) — see sendTaxi's own comment. Ground taxi legs
// are tens-to-hundreds of meters; a flight-route-scale capture radius
// smooths the whole path away.
const TAXI_DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M = 8;
// "Hold Position" loiter radius — fixed-wing aircraft can't hover, so
// canceling the remaining route means a small circle at the current spot
// instead (see sendHold).
const HOLD_RADIUS_M = BACKEND_CONFIG.holdRadiusMeters;
const ALARM_POLL_INTERVAL_MS = BACKEND_CONFIG.alarmPollIntervalMs;
const DEFAULT_MISSION_CONSTRAINT_OVERRIDES = Object.freeze({});

function mapCommandAircraftIds(meta, commands) {
  return commands.map(command => ({
    ...command,
    aircraft_ids: (command.aircraft_ids ?? []).map(
      systemId => meta.originalAircraft[systemId - 1]?.id ?? systemId,
    ),
  }));
}
const ALERT_LOG_MAX = TELEMETRY_CONFIG.blackbox.alertLogMax;
const MAX_SEEN_ALARM_KEYS = BACKEND_CONFIG.maxSeenAlarmKeys;
const BLACKBOX_RECORD_MAX = TELEMETRY_CONFIG.blackbox.recordMax;
// blackboxRef.current.alerts is a DIFFERENT thing from alertLogRef above —
// alertLogRef is a "recent glance" UI list (rightly capped small, 100), but
// the black box is meant to be a complete flight-recorder export (see
// useBlackboxReport.js#download) — silently dropping early-mission alerts
// the same way alertLogRef does would make an exported report quietly
// incomplete for exactly the auditing purpose a black box exists for. This
// was a genuinely UNBOUNDED push() (confirmed: no cap anywhere), the
// confirmed cause of an OOM during long multi-swarm missions whenever an
// alarm condition FLAPS (repeatedly triggers/clears near its threshold —
// e.g. SeparationBreachRule in tight formation, LowBattery/LowFuel hovering
// at the cutoff) for the mission's entire runtime, each flap minting a new
// alert entry. A high but bounded cap preserves "complete record" for any
// realistic number of genuine, distinct alerts while still bounding the
// pathological flapping case. Shared verbatim with
// useTelemetrySocket.js's identical constant — see
// config/index.js's TELEMETRY_BLACKBOX_LIMITS.
const BLACKBOX_ALERT_MAX = TELEMETRY_CONFIG.blackbox.alertMax;
const BLACKBOX_SAMPLE_INTERVAL_MS = TELEMETRY_CONFIG.blackbox.sampleIntervalMs;
const MAX_RETAINED_TERMINAL_AIRCRAFT = BACKEND_CONFIG.maxRetainedTerminalAircraft;
// Bkz. handleMissionSocketClosed'in "completedNaturally" dalinin dosya basi
// yorumu — terminalAircraftIdsRef/MAX_RETAINED_TERMINAL_AIRCRAFT'in AYNI
// FIFO-kirpma deseni, ama MISSION meta'lari (missionsRef, dolayisiyla
// missionRoutesRef'in cizdigi rota) icin. Bagimsiz, kucuk bir sabit — bu
// yeni, kendi kendine yeten (self-contained) bir sinirlama, BACKEND_CONFIG
// uzerinden ayarlanabilir bir "Tier" degeri degil.
const MAX_RETAINED_TERMINAL_MISSIONS = 200;
// GCS ground-ops log (bkz. SidePanel.jsx'in Ground Ops popup'i) — sadece
// TAKEOFF dispatch'i ve "yere indi" (Taxi'nin dogal tamamlanmasi VEYA
// takeoff_emergency_landing'li bir Takeoff'un dogal tamamlanmasi — ikisi de
// HER ZAMAN yerde biter) olaylarini kaydeder. Ayni self-contained, kucuk
// FIFO-kirpma sinirlamasi (MAX_RETAINED_TERMINAL_MISSIONS'in AYNI deseni),
// oturum-yerel (session-local) — sayfa yenilenince sifirlanir, kalici bir
// backend olay-gunlugu DEGILDIR (bkz. bu ozelligin PR yorumu).
const MAX_GROUND_OPS_LOG_ENTRIES = 200;
// dispatchToBackend's "already-pending" branch below — an aircraft dispatched
// moments ago (e.g. Taxi issued, then Takeoff issued on the SAME selection
// right after — the exact chained workflow this app is built around) is
// `pendingIds`-true the INSTANT its mission is created (missionsRef/
// dispatchedIdSet are set synchronously, before any network round trip), but
// has no resolvable owner/live position until that mission's own FIRST real
// telemetry frame arrives over its WebSocket (planMission HTTP + waitForMissionReady
// polling + WS connect) — normally under a second, but a genuinely real gap,
// not instantaneous. See waitForPendingHandoff's own comment for what this
// window used to silently break.
const PENDING_HANDOFF_TIMEOUT_MS = 4000;
const PENDING_HANDOFF_POLL_MS = 150;
const POLL_REQUEST_CONCURRENCY = BACKEND_CONFIG.pollConcurrency;
const STATUS_PRIORITY = [WS_STATUS.OPEN, WS_STATUS.CONNECTING, WS_STATUS.FAILED];
const MAVLINK_SUPPORT = Object.freeze({ protocolVersions: [2], dialects: ["common"] });
// Seed value for postTakeoffBehaviors below, used only until GET
// /takeoff/behaviors resolves (or if it fails) — identical to
// kinematik/models.py#POST_TAKEOFF_BEHAVIOR_OPTIONS's current values, so a
// TakeoffBehaviorModal opened before the fetch completes still renders the
// correct options instead of an empty list; the backend fetch is what makes
// this genuinely backend-driven going forward (see fetchTakeoffBehaviors's
// own header comment).
const FALLBACK_POST_TAKEOFF_BEHAVIORS = Object.freeze([
  Object.freeze({ value: "LOITER", label: "Loiter at cruise altitude", hint: "Circles safely at the altitude reached after climb-out until redirected.", requiresCruiseAltitude: false }),
  Object.freeze({ value: "CONTINUE", label: "Continue straight & level", hint: "Keeps flying forward on the current heading/altitude until redirected.", requiresCruiseAltitude: false }),
  Object.freeze({ value: "CLIMB_THEN_LOITER", label: "Climb further, then loiter", hint: "Climbs out again at a shallow angle, then holds once it reaches the altitude below.", requiresCruiseAltitude: true }),
]);

function makeBlackbox() {
  return { startTime: Date.now(), records: [], alerts: [], aircraftStats: {} };
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = Array.from({ length: items.length });
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await mapper(items[index]);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

// Converts a drawn zone ([[lat,lng],...], see store/drawingStore.js's header
// comment) into the GeoJSON Feature the backend expects — GeoJSON uses
// [lng,lat] order (the reverse of this app's [lat,lng] convention) and wants
// a closed ring. Duplicated from useRouteTool.js's identical private copy
// (format-only, not policy) rather than shared, matching that file's own
// precedent of not exporting it.
function zoneToRestrictedFeature(zone) {
  const ring = zone.coordinates.map(([lat, lng]) => [lng, lat]);
  const [firstLat, firstLng] = zone.coordinates[0];
  const [lastLat, lastLng] = zone.coordinates[zone.coordinates.length - 1];
  if (firstLat !== lastLat || firstLng !== lastLng) ring.push([firstLng, firstLat]);
  return {
    type: "Feature",
    properties: { name: zone.properties?.name || "" },
    geometry: { type: "Polygon", coordinates: [ring] },
  };
}

// Root cause of a real bug: this used to cap at 255 (real MAVLink's wire
// sysid byte range), but `configured.properties.systemId` assigned here is
// PURELY this engine's own internal fleet-tracking identity — it is NEVER
// transmitted as a wire-protocol sysid. The backend engine's REAL sysid is
// always a small (<=N<=50), mission-LOCAL, 1-based positional index (see
// `meta.sysidToAircraftId = new Map(meta.originalAircraft.map((ac, idx) =>
// [idx + 1, ac.id]))` below), decoupled from this id by that exact mapping.
// `client_aircraft_ids` (sent to /plan) are opaque round-tripped tokens the
// backend never interprets as sysids either (see models.py's own comment).
// The old 255 cap meant any fleet past 255 configured aircraft hit "No free
// MAVLink system id" for whichever ones happened not to have one yet —
// reported as "dispatch randomly fails for some planes" on a 500-aircraft
// fleet, when it was really a deterministic pool exhaustion. The mock/
// gateway engine (useTelemetrySocket.js) talks to REAL MAVLink hardware and
// correctly keeps its own, separate 1-255 constraint — this file's
// systemId has no such requirement.
const MAX_TRACKED_AIRCRAFT = 1_000_000;

function findFreeSystemId(fleetStore) {
  const used = new Set(
    fleetStore.getByType("aircraft")
      .map(e => e.properties?.systemId)
      .filter(Number.isFinite),
  );
  for (let id = 1; id <= MAX_TRACKED_AIRCRAFT; id++) if (!used.has(id)) return id;
  return null;
}

// Same resolution rule already used at components/MapWindow.jsx's
// openEditAircraftConfig: a merged aircraft's id is either the fleetStore
// string id (configured-only, no systemId yet) or the numeric systemId.
function resolveConfiguredAircraft(rawId, fleetStore) {
  if (typeof rawId === "string" && rawId.startsWith("aircraft-")) return fleetStore.getById(rawId);
  const numericId = Number(rawId);
  return fleetStore.getByType("aircraft").find(e => e.properties?.systemId === numericId) ?? null;
}

// sendTaxi/sendTakeoff dispatch N selected aircraft as N INDEPENDENT
// per-aircraft missions (see their own comments on why: one aircraft's
// mission ending must never be gated on a formation-mate's progress).
// Promise.all over that many concurrent dispatches has exactly one bad
// property: the INSTANT any single one rejects, Promise.all itself rejects
// immediately, discarding every other aircraft's already-settled result and
// skipping the ok/failed aggregation below entirely — a single aircraft's
// failure (even one dispatchToBackend itself fails to catch — defense in
// depth alongside that function's own try/catch, see its "selection
// resolution" comment) could silently take an entire large batch down with
// it, with no error ever reported. Promise.allSettled guarantees every
// aircraft gets its own independent outcome no matter what happens to its
// neighbors — "reliable regardless of how many are selected" requires this,
// not just fixing today's one known trigger.
async function dispatchAllSettled(ids, dispatch) {
  const settled = await Promise.allSettled(ids.map(id => dispatch(id)));
  return settled.map(entry => entry.status === "fulfilled"
    ? entry.value
    : { ok: false, acknowledged: false, error: `Mission planning failed: ${entry.reason?.message ?? String(entry.reason)}` });
}

function recordBlackboxSamples(blackboxRef, lastSampleAtRef, missionByIdRef, droneStates) {
  const records = blackboxRef.current.records;
  const now = Date.now();
  for (const drone of droneStates) {
    const id = drone.aircraftId;
    const lastSampleAt = lastSampleAtRef.current.get(id) ?? 0;
    if (now - lastSampleAt < BLACKBOX_SAMPLE_INTERVAL_MS) continue;
    lastSampleAtRef.current.set(id, now);
    const ac = missionByIdRef.current.get(id);
    records.push({
      t: now, id,
      lat: ac?.currentCoords?.[0] ?? null,
      lng: ac?.currentCoords?.[1] ?? null,
      spd: ac?.speed ?? null,
      altMslFt: ac?.altitudeMslFt ?? null,
      battery: ac?.battery ?? null,
      heading: ac?.heading ?? null,
    });
  }
  if (records.length > BLACKBOX_RECORD_MAX) {
    records.splice(0, records.length - BLACKBOX_RECORD_MAX);
  }
}

export function useBackendTelemetryEngine(
  active,
  fleetStore,
  drawingsRef,
  defaultMissionConstraints = DEFAULT_MISSION_CONSTRAINT_OVERRIDES,
) {
  const acRef = useRef([]); // LIVE/dispatched aircraft only — idle aircraft come from fleetStore via useFleetAwareEngine
  const blackboxRef = useRef(makeBlackbox());
  const alertLogRef = useRef([]);
  const derivedMissionsRef = useRef([]); // exposed publicly AS `missionsRef`
  const missionByIdRef = useRef(new Map()); // aircraftId -> wide UI aircraft object (mergeFrame's output)
  const droneStateManagerRef = useRef(new DroneStateManager());
  const missionsRef = useRef(new Map()); // INTERNAL: localKey -> meta, never exposed under this name
  const missionOwnerRef = useRef(new Map()); // aircraftId -> localKey (live-redirect ownership arbitration)
  const missionKeyCounterRef = useRef(0);
  const missionSwarmCounterRef = useRef(0);
  const seenAlarmKeysRef = useRef(new Set());
  const lastBlackboxSampleAtRef = useRef(new Map());
  const terminalAircraftIdsRef = useRef([]);
  // Bkz. handleMissionSocketClosed'in "completedNaturally" yorumu — dogal
  // olarak tamamlanmis (arrival) mission'larin localKey'lerinin FIFO'su,
  // MAX_RETAINED_TERMINAL_MISSIONS'a kirpilir.
  const terminalMissionKeysRef = useRef([]);
  // Bkz. MAX_GROUND_OPS_LOG_ENTRIES'in dosya basi yorumu — recordGroundOpsEvent
  // tarafindan doldurulur, SidePanel.jsx'in Ground Ops popup'i tarafindan okunur.
  const groundOpsLogRef = useRef([]);
  const listenersRef = useRef(new Set());
  const notifyRafRef = useRef(null);
  const weatherRef = useRef(null);
  // { lat, lon } | null — SidePanel.jsx#CenterOfMassStat's shape. Kept live
  // by recombine() below (whole-fleet average, matching that component's own
  // "local average" fallback math exactly) so it's a real backend-sourced
  // value instead of always falling through to that fallback. Per-swarm
  // centers of mass (for the fleet-trail LOD layer) are a SEPARATE
  // computation in FleetTrailLayer.jsx — ac.swarmId here still reflects the
  // pre-useFleetAwareEngine-overlay placeholder (see telemetryReconciler.js's
  // "swarmId: KASITLI OLARAK... null'dan kuruluyor" comment), so grouping by
  // swarm at THIS layer would silently use the wrong id.
  const centerOfMassRef = useRef(null);
  const missionRoutesRef = useRef([]);
  // localKey -> { routeWaypoints, followedRouteWaypoints, orbitCenter,
  // entrancePoint } last used to build missionRoutesRef.current — see
  // recombine()'s own comment on why this exists.
  const lastRouteSignatureRef = useRef(new Map());
  const alarmsRef = useRef([]);
  const fleetStoreRef = useRef(fleetStore);
  fleetStoreRef.current = fleetStore;
  // drawingsRef is already a stable ref (from hooks/useDrawingStore.js) whose
  // .current always reflects the latest drawings — no extra wrapper needed,
  // unlike fleetStore above (a fresh object identity on most renders).
  const [wsStatus, setWsStatus] = useState(WS_STATUS.IDLE);
  const [fleetVersion, setFleetVersion] = useState(0);
  const fleetIdsRef = useRef("");
  // Fetched once at mount, not per-render/per-mission — this is static
  // backend configuration (see fetchTakeoffBehaviors), not live telemetry.
  // Stays at FALLBACK_POST_TAKEOFF_BEHAVIORS if the fetch fails, so a
  // backend that's briefly unreachable degrades to the old hardcoded
  // behavior instead of leaving TakeoffBehaviorModal.jsx with no options.
  const [postTakeoffBehaviors, setPostTakeoffBehaviors] = useState(FALLBACK_POST_TAKEOFF_BEHAVIORS);
  useEffect(() => {
    const controller = new AbortController();
    fetchTakeoffBehaviors(DEFAULT_API_BASE_URL, { signal: controller.signal })
      .then(options => { if (options.length > 0) setPostTakeoffBehaviors(options); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  // rAF-coalesced notify — multiple missions can each publish telemetry at a
  // real tick rate; consumers only need "latest state", not every intermediate
  // tick (same rationale as the proto reference this hook is adapted from).
  const notify = useCallback((event) => {
    if (event !== undefined) {
      listenersRef.current.forEach(fn => fn(event));
      return;
    }
    if (notifyRafRef.current !== null) return;
    notifyRafRef.current = requestAnimationFrame(() => {
      notifyRafRef.current = null;
      listenersRef.current.forEach(fn => fn());
    });
  }, []);

  useEffect(() => () => {
    if (notifyRafRef.current !== null) cancelAnimationFrame(notifyRafRef.current);
  }, []);

  const subscribe = useCallback((fn) => {
    listenersRef.current.add(fn);
    return () => listenersRef.current.delete(fn);
  }, []);

  const pushAlert = useCallback((msg, type = "warning") => {
    const entry = { msg, type, timestamp: Date.now(), time: new Date().toLocaleTimeString("en-GB", { hour12: false }) };
    const alerts = blackboxRef.current.alerts;
    alerts.push(entry);
    if (alerts.length > BLACKBOX_ALERT_MAX) alerts.splice(0, alerts.length - BLACKBOX_ALERT_MAX);
    alertLogRef.current = [...alertLogRef.current, entry].slice(-ALERT_LOG_MAX);
    notify({ type: "alert", alert: entry });
  }, [notify]);

  const recomputeWsStatus = useCallback(() => {
    const statuses = new Set(Array.from(missionsRef.current.values(), m => m.status));
    const best = STATUS_PRIORITY.find(s => statuses.has(s));
    setWsStatus(best ?? WS_STATUS.IDLE);
  }, []);

  const allPendingIds = useCallback(() => {
    const set = new Set();
    for (const meta of missionsRef.current.values()) {
      for (const id of meta.dispatchedIdSet) set.add(id);
    }
    return set;
  }, []);

  // dispatchToBackend calls this for an aircraft that's already `pendingIds`
  // (its mission meta exists, dispatchedIdSet was set synchronously at
  // dispatch time) but whose owner/live position isn't resolvable YET — missionOwnerRef/missionByIdRef only populate on that
  // mission's first real telemetry frame (handleMavlinkMessages). Previously
  // this aircraft was just dropped from the NEW dispatch immediately, no
  // wait, no alert — the exact bug behind "select a group, Taxi, immediately
  // Takeoff the same group: not all planes follow the order" (1-2 aircraft
  // could still be connecting from the Taxi dispatch and would silently
  // vanish from the Takeoff mission). Polls the SAME live refs
  // handleMavlinkMessages writes to, so it observes the handoff the instant
  // it happens — returns null only if it genuinely never resolves in time
  // (mission failed outright, orphaned, etc.), which the caller surfaces as
  // a real, specific alert instead of a silent drop.
  const waitForPendingHandoff = useCallback(async (numericId) => {
    const deadline = Date.now() + PENDING_HANDOFF_TIMEOUT_MS;
    do {
      const ownerKey = missionOwnerRef.current.get(numericId);
      const ownerMeta = ownerKey != null ? missionsRef.current.get(ownerKey) : null;
      const liveAc = missionByIdRef.current.get(numericId);
      if (ownerMeta && liveAc) return { ownerMeta, liveAc };
      await new Promise(resolve => setTimeout(resolve, PENDING_HANDOFF_POLL_MS));
    } while (Date.now() < deadline);
    return null;
  }, []);

  // type: "TAKEOFF_ISSUED" | "LANDING_ISSUED" | "LANDED" — see this file's
  // ground-ops log callers (dispatchToBackend's TAKEOFF/LANDING-accepted
  // branches, handleMissionSocketClosed's completedNaturally branch) for
  // exactly when each fires.
  const recordGroundOpsEvent = useCallback((type, aircraftIds) => {
    groundOpsLogRef.current.push({ type, aircraftIds: [...aircraftIds], at: Date.now() });
    while (groundOpsLogRef.current.length > MAX_GROUND_OPS_LOG_ENTRIES) {
      groundOpsLogRef.current.shift();
    }
  }, []);

  const recombine = useCallback(() => {
    const nextAircraft = Array.from(missionByIdRef.current.values());
    acRef.current = nextAircraft;
    // Whole-fleet average of every currently-positioned aircraft — same math
    // as SidePanel.jsx#CenterOfMassStat's own "local average" fallback, computed
    // here instead so that fallback path (recomputed on every React render)
    // isn't the only source; this ref is cheap to keep current since
    // recombine() already iterates the fleet once per tick for other reasons.
    let sumLat = 0, sumLon = 0, positionedCount = 0;
    for (const ac of nextAircraft) {
      if (!Array.isArray(ac.currentCoords)) continue;
      const [lat, lon] = ac.currentCoords;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      sumLat += lat; sumLon += lon; positionedCount++;
    }
    centerOfMassRef.current = positionedCount > 0
      ? { lat: sumLat / positionedCount, lon: sumLon / positionedCount }
      : null;
    // recombine() runs once per incoming WS message batch, i.e. up to
    // (concurrent mission count) * (per-mission telemetry rate) times/sec —
    // Taxi/Takeoff/Landing dispatch EACH aircraft as its OWN independent
    // mission (see dispatchToBackend's own comment), so a routine 5-9
    // aircraft batch means 5-9 independent WebSockets each streaming at their
    // own rate. A mission's routeWaypoints/followedRouteWaypoints/orbitCenter/
    // entrancePoint are each set ONCE (at plan time / when the background
    // follower-model prediction finishes) and never touched again — only
    // POSITION changes on every telemetry tick — so rebuilding a brand new
    // missionRoutesRef array + one new object per mission on every single
    // tick was pure allocation waste the overwhelming majority of the time.
    // Skip the rebuild unless something that actually feeds it changed.
    let routesChanged = missionsRef.current.size !== lastRouteSignatureRef.current.size;
    if (!routesChanged) {
      for (const [key, meta] of missionsRef.current) {
        const last = lastRouteSignatureRef.current.get(key);
        if (!last
          || last.routeWaypoints !== meta.routeWaypoints
          || last.followedRouteWaypoints !== meta.followedRouteWaypoints
          || last.orbitCenter !== meta.orbitCenter
          || last.entrancePoint !== meta.entrancePoint) {
          routesChanged = true;
          break;
        }
      }
    }
    if (routesChanged) {
      // The signature map must record EVERY mission (not just ones that pass
      // the routeWaypoints filter below) — otherwise a mission with no route
      // yet (the common case for the first several ticks after dispatch,
      // before fetchMissionRoute's fire-and-forget resolves) never gets an
      // entry, so its size never matches missionsRef.current.size and
      // routesChanged is wrongly true on every single call, defeating this
      // whole optimization for exactly the window it matters most in.
      const nextSignature = new Map();
      const nextRoutes = [];
      for (const m of missionsRef.current.values()) {
        nextSignature.set(m.localKey, {
          routeWaypoints: m.routeWaypoints,
          followedRouteWaypoints: m.followedRouteWaypoints,
          orbitCenter: m.orbitCenter,
          entrancePoint: m.entrancePoint,
        });
        if (!m.routeWaypoints) continue;
        nextRoutes.push({
          key: m.localKey, swarmId: m.swarmId, waypoints: m.routeWaypoints, commandType: m.commandType,
          // Follower-model prediction (see the fetchMissionFollowedRoute fire-
          // and-forget above) — absent until the backend's background thread
          // finishes building it, sometimes never (best-effort).
          followedWaypoints: m.followedRouteWaypoints ?? null,
          // Only set for a circular loiter — the shared orbit center and the
          // point ON the circle nearest the leader's start (the actual
          // computed entrance, not a fixed edge convention; see
          // dispatchToBackend). Rendered with a distinct marker/color.
          orbitCenter: m.orbitCenter ?? null,
          entrancePoint: m.entrancePoint ?? null,
        });
      }
      missionRoutesRef.current = nextRoutes;
      lastRouteSignatureRef.current = nextSignature;
    }
    const ids = nextAircraft.map(ac => ac.id).sort((a, b) => String(a).localeCompare(String(b))).join(",");
    if (ids !== fleetIdsRef.current) {
      fleetIdsRef.current = ids;
      setFleetVersion(v => v + 1);
    }
    notify();
  }, [notify]);

  // Cleans up bookkeeping for a mission whose socket closed WITHOUT
  // touching missionByIdRef — the aircraft stays visible at its last known
  // real position rather than vanishing. Ids already redirected away to a
  // different mission are left alone (that mission now owns their cleanup).
  //
  // completedNaturally (code 1000, reason "mission_completed" — the backend
  // closes a mission's WS itself once swarm.is_finished, see routes.py's
  // websocket_telemetry) is handled DIFFERENTLY from an error/orphan close:
  // a Taxi/Takeoff/Climb leg finishes in SECONDS, so immediately tearing
  // down missionOwnerRef/missionsRef here (the old behavior) meant (1) the
  // just-drawn route vanished from missionRoutesRef the moment the aircraft
  // arrived — "the drawing disappears as soon as it's completed" — and (2)
  // the VERY NEXT command on that same aircraft (e.g. Takeoff right after
  // Taxi) no longer found it in pendingIds/liveRedirectSources, so
  // dispatchToBackend fell back to the fleet's STATIC configured position
  // (the aircraft's original spawn/staging point) instead of its real,
  // just-arrived-at position. Both are the SAME root cause: tearing down
  // mission tracking on natural arrival, not just on failure.
  //
  // Fix: on natural completion, KEEP meta in missionsRef (route stays
  // visible) and KEEP missionOwnerRef pointing aircraft at this mission
  // (still resolves as "live" with a real last-known position for the next
  // dispatch) — only mark it CLOSED (excluded from recomputeWsStatus's
  // STATUS_PRIORITY) and retire it LATER, once evicted from a bounded FIFO
  // (terminalMissionKeysRef/MAX_RETAINED_TERMINAL_MISSIONS — same capped
  // pattern as terminalAircraftIdsRef/MAX_RETAINED_TERMINAL_AIRCRAFT right
  // below, so history is kept for a while but never grows unbounded). An
  // aircraft already redirected to a NEWER mission by the time its old one
  // is evicted is left alone (retireAircraftOwnership's "still mine?"
  // guard) — the same guard the original code already used.
  const retireAircraftOwnership = useCallback((ownerKey, ownerMeta) => {
    ownerMeta.dispatchedIdSet.forEach(id => {
      if (missionOwnerRef.current.get(id) !== ownerKey) return;
      missionOwnerRef.current.delete(id);
      terminalAircraftIdsRef.current.push(id);
    });
    while (terminalAircraftIdsRef.current.length > MAX_RETAINED_TERMINAL_AIRCRAFT) {
      const aircraftId = terminalAircraftIdsRef.current.shift();
      if (missionOwnerRef.current.has(aircraftId)) continue;
      missionByIdRef.current.delete(aircraftId);
      lastBlackboxSampleAtRef.current.delete(aircraftId);
    }
  }, []);

  const handleMissionSocketClosed = useCallback((localKey, closeEvent) => {
    const meta = missionsRef.current.get(localKey);
    if (!meta) return;
    const completedNaturally = closeEvent?.code === 1000 && closeEvent.reason === "mission_completed";

    if (completedNaturally) {
      // A completed-naturally mission is deliberately KEPT in missionsRef
      // (see this function's own header comment on why — route stays
      // visible, aircraft stays resolvable as "live" for the next dispatch)
      // instead of being deleted like the non-natural branch below. That
      // means a SECOND close event for the SAME mission (a real WebSocket
      // never fires onclose twice, but this function is also reachable from
      // other cleanup paths) would otherwise still find `meta` here and
      // re-run every one-time side effect below: a duplicate "LANDED"
      // ground-ops entry, and a duplicate push onto terminalMissionKeysRef's
      // eviction FIFO (which would later evict some OTHER, unrelated
      // mission early). Guard against re-entering once already retired.
      if (meta.status === WS_STATUS.CLOSED) return;
      meta.status = WS_STATUS.CLOSED;
      meta.socket = null;
      // Ground-ops log — Taxi and Landing ALWAYS end grounded; a Takeoff
      // only does if it was an emergency landing (otherwise it ends at
      // cruise altitude/loitering/continuing, never "landed" — bkz.
      // meta.takeoffEmergencyLanding).
      if (meta.commandType === "TAXI" || meta.commandType === "LANDING"
          || (meta.commandType === "TAKEOFF" && meta.takeoffEmergencyLanding)) {
        recordGroundOpsEvent("LANDED", meta.dispatchedIdSet);
      }
      terminalMissionKeysRef.current.push(localKey);
      while (terminalMissionKeysRef.current.length > MAX_RETAINED_TERMINAL_MISSIONS) {
        const evictedKey = terminalMissionKeysRef.current.shift();
        const evictedMeta = missionsRef.current.get(evictedKey);
        if (!evictedMeta) continue;
        retireAircraftOwnership(evictedKey, evictedMeta);
        missionsRef.current.delete(evictedKey);
      }
    } else {
      retireAircraftOwnership(localKey, meta);
      missionsRef.current.delete(localKey);
    }
    recomputeWsStatus();
    recombine();

    if (!completedNaturally || !meta.missionId) return;
    fetchMissionCommands(meta.missionId, DEFAULT_API_BASE_URL)
      .then(commands => {
        derivedMissionsRef.current = [
          ...derivedMissionsRef.current.filter(mission => mission.id !== localKey),
          {
            id: localKey,
            target: meta.goal,
            aircraftIds: [...meta.dispatchedIdSet],
            aircraftCount: meta.dispatchedIdSet.size,
            progress: 1,
            etaSeconds: 0,
            status: "DONE",
            commandStatus: null,
            commands: mapCommandAircraftIds(meta, commands),
          },
        ];
        notify();
      })
      .catch(error => pushAlert(`Mission command history finalization failed: ${error.message}`, "warning"));
  }, [notify, pushAlert, recomputeWsStatus, recombine, retireAircraftOwnership, recordGroundOpsEvent]);

  // localKey: which mission this batch of decoded frames belongs to — no
  // need to search for it, each mission's onMessages closure already knows.
  const handleMavlinkMessages = useCallback((localKey, messages) => {
    const meta = missionsRef.current.get(localKey);
    if (!meta) return; // mission was torn down in the meantime

    if (!meta.handedOff) {
      meta.handedOff = true;
      meta.dispatchedIdSet.forEach(id => missionOwnerRef.current.set(id, localKey));
    }

    // Backend assigns sysid = i+1 (fixed index into swarm.uavs) — stable for
    // this mission's whole lifetime, matching originalAircraft's own fixed
    // dispatch-time order. Built once, lazily.
    if (!meta.sysidToAircraftId) {
      meta.sysidToAircraftId = new Map(meta.originalAircraft.map((ac, idx) => [idx + 1, ac.id]));
    }
    const sysidToAircraftId = meta.sysidToAircraftId;

    // WIND_COV is mission-level (srcSystem=0), not tied to any one aircraft —
    // extracted separately; DroneStateManager#ingest already ignores unknown
    // sysids so it's silently skipped there.
    const windMsg = messages.find(m => m.msgid === MAVLINK_MSG_ID.WIND_COV);
    if (windMsg) {
      const north = Number(windMsg.message.windX);
      const east = Number(windMsg.message.windY);
      if (Number.isFinite(north) && Number.isFinite(east)) {
        const direction = (Math.atan2(east, north) * 180 / Math.PI + 360) % 360;
        weatherRef.current = {
          dir: degToCompass(direction),
          degree: direction,
          speed: Math.hypot(north, east) * 3.6, // m/s -> km/h
          verticalSpeedMps: Number.isFinite(Number(windMsg.message.windZ)) ? Number(windMsg.message.windZ) : null,
          source: "Backend simulation WIND_COV",
        };
      }
    }

    // Ids already redirected to a DIFFERENT mission are filtered out — the
    // old mission's backend keeps broadcasting for them (no per-aircraft
    // removal API exists), but ownership already flipped, so their frames
    // here must not overwrite the new mission's data.
    const touchedDroneStates = droneStateManagerRef.current
      .ingest(messages, { sysidToAircraftId, missionSwarmId: meta.swarmId, now: Date.now() })
      .filter(drone => missionOwnerRef.current.get(drone.aircraftId) === localKey);

    mergeFrame(missionByIdRef.current, touchedDroneStates);

    meta.originalAircraft.forEach(orig => {
      if (missionOwnerRef.current.get(orig.id) !== localKey) return;
      const ac = missionByIdRef.current.get(orig.id);
      if (!ac) return;
      ac.name = orig.name;
      ac.tailNumber = orig.tailNumber;
      // mergeFrame (see @proxy/backendAdapter/DroneStateManager.js) writes
      // ac.altitude in METERS; this app's own reconciler always leaves it in
      // FEET (UnitDetailsPanel.jsx/CameraFeed.jsx assume this, no conversion
      // of their own) — convert once here.
      if (Number.isFinite(ac.altitude)) {
        const altitudeFt = ac.altitude * FEET_PER_METER;
        ac.altitude = altitudeFt;
        ac.altitudeMslFt = altitudeFt;
      }
      // mergeFrame seeds a proto-specific placeholder ("ATATÜRK") for a
      // field this project has no equivalent concept for — clear it rather
      // than show a wrong/confusing value in UnitDetailsPanel's Origin metric.
      ac.origin = null;
      ac.assignedGcsId = orig.assignedGcsId ?? null;
      ac.homeCoords = orig.assignedGcsId
        ? fleetStoreRef.current.getById(orig.assignedGcsId)?.position ?? null
        : null;
      ac.moving = true;
      ac.rtb = false;
      ac.currentTask = "EN_ROUTE";
    });

    recordBlackboxSamples(blackboxRef, lastBlackboxSampleAtRef, missionByIdRef, touchedDroneStates);

    recombine();
  }, [recombine]);

  useEffect(() => () => {
    for (const meta of missionsRef.current.values()) {
      meta.abortController.abort();
      meta.socket?.close();
    }
  }, []);

  // Alarm generation and risk/battery/fuel ETA + mission progress/ETA are
  // entirely backend-computed (kinematik/alarms package, physics.py's
  // get_derived_metrics) — polled periodically per active mission, never
  // recomputed client-side. Newly-active alarms are also pushed into the
  // existing alertLogRef so they surface in the current Alert Log/Timeline
  // UI without any new UI work.
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    let timer = null;
    const abortController = new AbortController();
    const poll = async (signal) => {
      // status === OPEN (not just missionId != null) — a mission id exists as
      // soon as POST /plan resolves, but /alarms and /plan/telemetry-extra
      // 404 until the backend actually reaches READY and the mission WS is
      // open (confirmed live: polling on missionId alone produced several
      // harmless-but-wasted 404s during the READY-polling window).
      const metasWithMission = Array.from(missionsRef.current.values()).filter(m => m.missionId != null && m.status === WS_STATUS.OPEN);
      if (metasWithMission.length === 0) {
        let changed = false;
        if (alarmsRef.current.length > 0) { alarmsRef.current = []; changed = true; }
        if (derivedMissionsRef.current.length > 0) { derivedMissionsRef.current = []; changed = true; }
        if (changed) notify();
        return;
      }

      const alarmResults = await mapWithConcurrency(
        metasWithMission,
        POLL_REQUEST_CONCURRENCY,
        async (meta) => {
          try {
            const alarms = await fetchMissionAlarms(meta.missionId, DEFAULT_API_BASE_URL, { signal });
            return alarms.map(a => ({
              ...a,
              aircraftId: meta.originalAircraft[a.aircraftId - 1]?.id ?? a.aircraftId,
            }));
          } catch {
            return []; // mission may have been torn down in the meantime — skip silently
          }
        },
      );

      const missionSummaries = await mapWithConcurrency(
        metasWithMission,
        POLL_REQUEST_CONCURRENCY,
        async (meta) => {
          try {
            const extra = await fetchMissionTelemetryExtra(
              meta.missionId,
              DEFAULT_API_BASE_URL,
              { signal },
            );
            for (const a of extra.aircraft ?? []) {
              const realId = meta.originalAircraft[a.aircraftId - 1]?.id;
              const ac = realId != null ? missionByIdRef.current.get(realId) : null;
              if (!ac) continue;
              ac.riskScore = a.riskScore;
              ac.riskLevel = riskLevelFromScore(a.riskScore);
              ac.batteryMinutesRemaining = a.batteryMinutesRemaining;
              ac.fuelRangeKm = a.fuelRangeKm;
            }
            const commands = mapCommandAircraftIds(meta, extra.commands ?? []);
            return {
              id: meta.localKey,
              target: meta.goal,
              aircraftIds: [...meta.dispatchedIdSet],
              aircraftCount: meta.dispatchedIdSet.size,
              progress: extra.mission?.progress ?? 0,
              etaSeconds: extra.mission?.etaSeconds ?? null,
              status: extra.mission?.status ?? "ACTIVE",
              commandStatus: null,
              // Timeline swim-lane view (MissionTimelineView.jsx) reads this —
              // real backend command history (bkz. state.py#record_command),
              // already piggybacked on this SAME 2s poll, no new round trip.
              commands,
            };
          } catch {
            return null;
          }
        },
      );

      if (cancelled) return;
      const flatAlarms = alarmResults.flat();
      alarmsRef.current = flatAlarms;
      for (const alarm of flatAlarms) {
        if (alarm.active !== true) continue;
        const key = alarm.id ?? `${alarm.code}:${alarm.aircraftId}`;
        if (seenAlarmKeysRef.current.has(key)) continue;
        seenAlarmKeysRef.current.add(key);
        if (seenAlarmKeysRef.current.size > MAX_SEEN_ALARM_KEYS) {
          const [first] = seenAlarmKeysRef.current;
          seenAlarmKeysRef.current.delete(first);
        }
        pushAlert(alarm.message ?? `Alarm: ${alarm.code}`, alarm.severity === "critical" ? "danger" : "warning");
      }
      derivedMissionsRef.current = missionSummaries.filter(Boolean);
      notify();
    };

    const runPoll = async () => {
      await poll(abortController.signal);
      if (!cancelled) timer = setTimeout(runPoll, ALARM_POLL_INTERVAL_MS);
    };
    runPoll();
    return () => {
      cancelled = true;
      abortController.abort();
      clearTimeout(timer);
    };
  }, [active, notify, pushAlert]);

  // Single choke point every command dispatches through. The request object
  // keeps route, recipients, formation, command semantics, and optional orbit
  // geometry together so each caller labels the backend record correctly.
  // points: array of
  // [lat,lon] (or [lat,lon,alt] — alt, if finite, is sent as that point's
  // real MSL target altitude instead of the MISSION_REQUEST_ALTITUDE/AGL
  // default; see altSpecFromPoint below)
  // waypoints, goal = last point, via-points = the rest; null when
  // orbitRadiusMeters is set (circular loiter has no drawn path). Returns
  // {ok, acknowledged, error?} so callers (useRouteTool.js's existing
  // `if (result?.ok === false) notify(result.error)` pattern) keep working.
  const dispatchToBackend = useCallback(async ({
    points,
    selectedIds,
    formationMode,
    orbitOptions = null,
    commandType = "GOTO_POINT",
    missionConstraints = null,
    // Climb (and optionally Takeoff) need the GOAL at a DIFFERENT absolute
    // MSL altitude than the default AGL-0 every other point uses — see
    // sendClimb's own comment. null for every other command (unchanged
    // default-AGL behavior).
    goalAltitudeOverrideM = null,
    // Taxi draws the WHOLE ground path, including its own start point —
    // unlike Route/GoToPoint/Loiter, where `points` is understood to be
    // "the path AFTER the aircraft's current position" (mission `start`
    // always comes from `leader.startPosition` below, never from
    // `points[0]`). Takeoff/Climb do NOT use this anymore — see
    // sendTakeoff/sendClimb's own comments: point 0 is always the
    // aircraft's REAL current position (leader.startPosition), and the
    // drawn points become via/goal, so a rapid ground-roll acceleration
    // (Takeoff) or a climb measured from the aircraft's ACTUAL current
    // altitude (Climb) has a real leg to happen over instead of the
    // mission starting exactly AT the first drawn point with no lead-in.
    // When set, `points[0]` becomes the mission `start` and is EXCLUDED
    // from the goal/viaPoints computation below (see sendTaxi).
    startPositionOverride = null,
    // Takeoff-only (bkz. sendTakeoff/TakeoffBehaviorModal.jsx): rota
    // tamamlaninca (liftoff noktasina varinca) ucagin varsayilan "dur"
    // davranisi YERINE ne yapacagi. null (varsayilan) her komut gibi
    // eski davranisi korur — bkz. kinematik/physics.py#CoordinatedUAVEngine.
    postTakeoffBehavior = null,
    postTakeoffCruiseAltitudeM = null,
    // Takeoff-only (bkz. sendTakeoff/TakeoffBehaviorModal.jsx'in per-point
    // secici UI'i): points'in SON HARIC her biri icin (points.length - 1
    // uzunlugunda) "GROUND"/"CLIMB" — backend/models.py'nin
    // takeoff_waypoint_stages'iyle AYNI sozlesme, dogrudan gecirilir. null
    // ise backend HER waypoint'i "GROUND" sayar (eski tek-liftoff-noktasi
    // davranisiyla AYNI).
    takeoffWaypointStages = null,
    // Landing-only (bkz. sendLanding/LandingBehaviorModal.jsx'in per-point
    // secici UI'i): takeoffWaypointStages'in AYNI sozlesmesi, ters yonde —
    // backend/models.py'nin landing_waypoint_stages'iyle AYNI sozlesme,
    // dogrudan gecirilir. null ise backend HER ara waypoint'i "APPROACH"
    // sayar (tek-bacaklik dogrudan inis davranisi).
    landingWaypointStages = null,
    // Takeoff-only: True ise goal ARTIK "seyir irtifasina ulasilan nokta"
    // DEGIL, "acil inisle yere donulen nokta"dir (bkz. TakeoffBehaviorModal.
    // jsx'in Emergency Landing kutucugu, backend/models.py'nin
    // takeoff_emergency_landing yorumu). Varsayilan false — davranis degismez.
    takeoffEmergencyLanding = false,
    // Takeoff-only, opsiyonel — N>1 icin mevcut mesafe-bazli "LINE'dan cik,
    // istenen formasyona gec" gecisine (physics.py#SwarmEngine.
    // takeoff_line_active) EK bir irtifa kapisi ekler (bkz. backend/models.py'
    // nin formation_transition_altitude_m yorumu). sendTakeoff artik HER
    // ucagi kendi bagimsiz N=1 mission'i olarak gonderdigi icin (asagida)
    // bu HER ZAMAN null gecer — TakeoffBehaviorModal.jsx'in eski "Formation
    // reform altitude" alani KALDIRILDI (N=1'de reform edilecek bir grup
    // hic kalmiyor). Parametre yine de burada durur: baska bir caller
    // (ornegin dogrudan bir N>1 /plan cagrisi) hala kullanabilir.
    formationTransitionAltitudeM = null,
    // Climb-only (bkz. sendClimb): true iken liveKinematics'in hold_
    // altitude_msl alani GONDERILMEZ. hold_altitude_msl backend'de "bu
    // irtifada duz ucus GUVENLIYSE tum rotayi (goal DAHIL) o sabit irtifaya
    // yassilat" anlamina gelir (uav_adapter.py#plan_uav_mission) — bu,
    // GOTO_POINT/FOLLOW_ROUTE gibi "mevcut irtifada devam et" komutlari
    // icin dogru, ama Climb'in TAM TERSini ister (irtifayi GERCEKTEN
    // degistirmek) — gonderilirse operatorun istedigi tirmanis SESSIZCE
    // iptal edilirdi (hedef irtifa yerde kalan mevcut irtifaya sifirlanir).
    suppressHoldAltitude = false,
    // Climb-only: use the aircraft's REAL current MSL altitude (from live
    // telemetry) as the mission `start`'s altitude, instead of the AGL=0
    // default every other point uses — see startAltSpec below.
    useLiveAltitudeAsStart = false,
    // Climb-only (bkz. sendClimb/ClimbAltitudeModal.jsx#computeClimbSpeedMps):
    // rotanin kendi mesafesi/ara nokta sayisi/gerekli acisindan turetilen bu
    // mission'a ozel V_max — backend/models.py#MissionPayload.climb_speed_mps.
    // null (varsayilan) her komut gibi normal seyir V_max'ini korur.
    climbSpeedMps = null,
  }) => {
    let effectiveMissionConstraints;
    try {
      effectiveMissionConstraints = normalizeMissionConstraints({
        ...defaultMissionConstraints,
        ...missionConstraints,
      });
    } catch (constraintError) {
      const error = `Mission constraints are invalid: ${constraintError.message}`;
      pushAlert(error, "warning");
      return { ok: false, acknowledged: false, error };
    }

    const pendingIds = allPendingIds();
    const liveRedirectSources = new Map(); // aircraftId -> ownerMeta
    const idleSelected = [];
    const liveSelected = [];
    const awaitingHandoff = []; // { numericId, configured } — see waitForPendingHandoff
    let canonicalSelectedIds = [];
    const addLiveSelected = (numericId, configured, liveAc, ownerMeta) => {
      liveSelected.push({
        id: numericId,
        clientId: configured?.id ?? numericId,
        name: liveAc.name, tailNumber: liveAc.tailNumber,
        assignedGcsId: liveAc.assignedGcsId ?? null, startPosition: liveAc.currentCoords,
        heading: liveAc.heading, speed: liveAc.speed, altitudeMslFt: liveAc.altitudeMslFt,
      });
      liveRedirectSources.set(numericId, ownerMeta);
    };

    // This whole selection-resolution pass — most notably
    // fleetStoreRef.current.update() below, which re-validates the ENTIRE
    // fleet (see fleetStore.js#update -> validateEntities), not just the one
    // aircraft being touched — used to run with NO error handling of its
    // own. sendTaxi/sendTakeoff dispatch N aircraft as N INDEPENDENT
    // dispatchToBackend() calls under a single Promise.all; a synchronous
    // throw from ANY ONE of them (e.g. tripping over a completely unrelated
    // bad entity elsewhere in a large, long-lived, many-session fleet)
    // becomes an unhandled promise rejection that makes Promise.all reject
    // IMMEDIATELY — discarding every other aircraft's already-in-flight
    // result and skipping sendTaxi's own success/failure aggregation
    // entirely. This is how a 50-aircraft Taxi dispatch could silently
    // deliver missions to only some of them with no error ever shown: the
    // failure never reached anything that reports it, it just vanished.
    // Catching it here and returning a normal {ok:false} instead means this
    // ONE aircraft's failure can never take the rest of a batch down with
    // it — see sendTaxi/sendTakeoff's own Promise.all, which now always
    // gets a settled result for every aircraft.
    try {
      canonicalSelectedIds = canonicalizeAircraftSelection(
        selectedIds,
        fleetStoreRef.current.getByType("aircraft"),
      );

      for (const rawId of canonicalSelectedIds) {
        const configured = resolveConfiguredAircraft(rawId, fleetStoreRef.current);
        const parsedId = Number(rawId);
        const numericId = Number.isFinite(parsedId)
          ? parsedId
          : configured?.properties?.systemId;
        if (Number.isFinite(numericId) && pendingIds.has(numericId)) {
          const ownerKey = missionOwnerRef.current.get(numericId);
          const ownerMeta = ownerKey != null ? missionsRef.current.get(ownerKey) : null;
          const liveAc = missionByIdRef.current.get(numericId);
          if (!ownerMeta || !liveAc) {
            // Owning mission hasn't handed off its first live telemetry frame
            // yet — a brief, normal race (see waitForPendingHandoff), not
            // necessarily unavailable. Resolved in a second pass below so one
            // slow aircraft doesn't serialize behind the others.
            awaitingHandoff.push({ numericId, configured });
            continue;
          }
          addLiveSelected(numericId, configured, liveAc, ownerMeta);
          continue;
        }

        if (!configured) { pushAlert(`Aircraft ${rawId} is not configured in the Fleet.`, "warning"); continue; }
        if (configured.properties?.enabled === false) {
          pushAlert(`${configured.properties?.name || rawId} is disabled.`, "warning");
          continue;
        }
        if (!Array.isArray(configured.position) || !Number.isFinite(configured.position[0]) || !Number.isFinite(configured.position[1])) {
          pushAlert(`${configured.properties?.name || rawId} has no position configured — set one before dispatch.`, "warning");
          continue;
        }
        let systemId = Number.isFinite(configured.properties?.systemId) ? configured.properties.systemId : null;
        if (systemId == null) {
          systemId = findFreeSystemId(fleetStoreRef.current);
          if (systemId == null) { pushAlert("No free tracking id available to assign to this aircraft.", "danger"); continue; }
          fleetStoreRef.current.update(configured.id, { properties: { systemId } });
        }
        idleSelected.push({
          id: systemId,
          clientId: configured.id,
          systemId,
          name: configured.properties?.name || configured.id,
          tailNumber: configured.properties?.callsign || configured.id,
          assignedGcsId: configured.properties?.assignedGcsId ?? null,
          startPosition: configured.position,
        });
      }

      // Resolve every deferred "still connecting" aircraft in PARALLEL (not
      // sequentially — one slow handoff must not delay the others) before
      // this dispatch is finalized. Genuinely unresolved after the timeout
      // gets its OWN specific alert now, instead of silently vanishing from
      // the mission with no explanation.
      if (awaitingHandoff.length > 0) {
        const resolutions = await Promise.all(
          awaitingHandoff.map(({ numericId }) => waitForPendingHandoff(numericId)),
        );
        awaitingHandoff.forEach(({ numericId, configured }, i) => {
          const resolved = resolutions[i];
          if (!resolved) {
            pushAlert(
              `${configured?.properties?.name || numericId} is still connecting from its previous command — try again in a moment.`,
              "warning",
            );
            return;
          }
          addLiveSelected(numericId, configured, resolved.liveAc, resolved.ownerMeta);
        });
      }
    } catch (resolutionError) {
      const error = `Aircraft selection failed: ${resolutionError.message}`;
      pushAlert(error, "danger");
      return { ok: false, acknowledged: false, error };
    }

    const selected = [...idleSelected, ...liveSelected];
    if (selected.length === 0) {
      if (canonicalSelectedIds.length > 0) {
        pushAlert("Selected aircraft are unavailable for dispatch (unconfigured, missing a position, or already mid-planning).", "warning");
      }
      return { ok: false, acknowledged: false, error: "No dispatchable aircraft in selection." };
    }
    if (selected.length > MAX_BACKEND_N) {
      const error = `Backend supports at most ${MAX_BACKEND_N} UAVs per mission — select a smaller group.`;
      pushAlert(error, "warning");
      return { ok: false, acknowledged: false, error };
    }

    const leader = selected[0];
    // Only meaningful when the mission's LEADER is itself an already-flying
    // aircraft being redirected (not a fresh idle dispatch, which has no
    // "current" heading/speed to report) — lets uav_adapter.py's first leg
    // start with an r_min-compatible turn instead of one with no knowledge
    // of which way the aircraft is actually already moving (see
    // models.py#initial_heading_deg's own comment).
    const leaderLiveState = liveRedirectSources.has(leader.id) ? leader : null;
    const liveKinematics = leaderLiveState && Number.isFinite(leaderLiveState.heading) && Number.isFinite(leaderLiveState.speed)
      ? {
          initial_heading_deg: leaderLiveState.heading,
          initial_speed_mps: leaderLiveState.speed / KMH_PER_MPS,
          hold_altitude_msl: Number.isFinite(leaderLiveState.altitudeMslFt)
            ? leaderLiveState.altitudeMslFt / FEET_PER_METER
            : null,
          center_formation_on_route: true,
        }
      : {};
    // Bkz. suppressHoldAltitude'in dosya basi yorumu (Climb-only) — heading/
    // speed/center_formation_on_route AYNEN korunur, sadece hold_altitude_msl
    // cikarilir.
    const effectiveLiveKinematics = suppressHoldAltitude
      ? Object.fromEntries(Object.entries(liveKinematics).filter(([key]) => key !== "hold_altitude_msl"))
      : liveKinematics;
    // Every point defaults to "AGL 0" (right at the ground here, let the
    // backend's own terrain-based safe-altitude clamp pick something safe) —
    // formalizes what sending alt=0 already implicitly meant (see
    // models.py#GeoPoint.alt_reference). Overridden below only for an
    // explicit-altitude loiter.
    const defaultAltSpec = { alt: MISSION_REQUEST_ALTITUDE, alt_reference: "AGL" };
    // A drawn waypoint's own configured ALT MSL — index 2 of a [lat, lon, alt]
    // point (RouteDetailsPanel.jsx merges route.properties.altitudesM into
    // `points` before calling sendRoute/sendTaxi/sendTakeoff/sendClimb/
    // sendLanding, matching the [lat,lon,alt] convention
    // services/mavlinkCommandClient.js#uploadRoute already uses) — sent as a
    // real MSL target altitude instead of the AGL-0 default. Points with no
    // 3rd element (sendToTarget/sendRTB/sendHold/stopLoiter's plain [lat,lon]
    // coordinates, or a Loiter freeform path) keep today's exact behavior.
    const altSpecFromPoint = (point) => (
      Number.isFinite(point?.[2]) ? { alt: point[2], alt_reference: "MSL" } : defaultAltSpec
    );
    // Climb'in start'i (ucagin GERCEK o anki konumu) icin, bilinen GERCEK
    // MSL irtifasi varsa AGL=0 varsayilanini kullanmak YERINE onu dogrudan
    // gonderir — "climb amount current irtifaya eklenir" beklentisinin
    // planlamanin BASLADIGI noktadan itibaren dogru olmasini saglar (bkz.
    // sendClimb'in useLiveAltitudeAsStart'i geciren cagrisi). hold_altitude_
    // msl'in "tum rotayi yassilat" davranisindan BILEREK farkli/bagimsiz —
    // bu sadece rotanin BASLANGIC noktasini ayarlar, goal'a DOKUNMAZ.
    const startAltSpec = (useLiveAltitudeAsStart && leaderLiveState && Number.isFinite(leaderLiveState.altitudeMslFt))
      ? { alt: leaderLiveState.altitudeMslFt / FEET_PER_METER, alt_reference: "MSL" }
      : defaultAltSpec;
    // For ground-phase commands, points[0] IS the mission start (drawn by
    // the operator, not the aircraft's real telemetry position) — see this
    // function's startPositionOverride param comment. Every use of "the
    // mission's start position" below reads effectiveStartPosition, never
    // leader.startPosition directly, so orbit-entrance math, the restricted-
    // zone bounding box, and the actual /plan request all agree on the same
    // point.
    const effectiveStartPosition = startPositionOverride ?? leader.startPosition;
    const pathPoints = startPositionOverride ? points.slice(1) : points;

    let goal, viaPoints, orbitCenter = null, entrancePoint = null, orbitAltSpec = defaultAltSpec;
    const radiusMeters = orbitOptions?.radiusMeters ?? null;
    if (radiusMeters != null) {
      orbitCenter = orbitOptions.center ?? effectiveStartPosition;
      if (orbitOptions?.altitude != null) {
        orbitAltSpec = { alt: orbitOptions.altitude, alt_reference: orbitOptions.altitudeReference ?? "AGL" };
      }
      // Entrance point: the point ON THE CIRCLE nearest the leader's actual
      // start position — shortest path IN, not an arbitrary fixed edge (a
      // fixed north-edge convention could force flying most of the way
      // around the circle after arrival if approaching from the south).
      // Falls back to due north only when the leader is already essentially
      // AT the center (no meaningful approach direction to compute from —
      // e.g. loitering in place right where it already sits).
      const cosLat = Math.cos((orbitCenter[0] * Math.PI) / 180);
      const metersPerDegLat = 111_320;
      const dLat = effectiveStartPosition[0] - orbitCenter[0];
      const dLon = (effectiveStartPosition[1] - orbitCenter[1]) * cosLat;
      const approachLen = Math.hypot(dLat, dLon);
      const [unitLat, unitLon] = approachLen > 1e-6 ? [dLat / approachLen, dLon / approachLen] : [1, 0];
      entrancePoint = [
        orbitCenter[0] + (radiusMeters / metersPerDegLat) * unitLat,
        orbitCenter[1] + (radiusMeters / (metersPerDegLat * cosLat)) * unitLon,
      ];
      goal = entrancePoint;
      viaPoints = [];
    } else {
      goal = pathPoints[pathPoints.length - 1];
      viaPoints = pathPoints.slice(0, -1);
      // Climb's own authoritative goal altitude (current live altitude +
      // operator's climb amount, computed by ClimbAltitudeModal) always wins
      // over whatever the drawn route's own goal waypoint happens to carry —
      // it's a different, more accurate source for exactly this one case.
      // Every other command type falls through to the goal point's own
      // configured altitude, same as any via-point.
      orbitAltSpec = goalAltitudeOverrideM != null
        ? { alt: goalAltitudeOverrideM, alt_reference: "MSL" }
        : altSpecFromPoint(goal);
    }

    const backendFormation = toBackendFormationName(formationMode);
    const restrictedZones = (drawingsRef?.current ?? []).filter(d => d.type === "zone" && zoneKindOf(d) === ZONE_KIND.RESTRICTED);
    const routePointsForZoneCheck = [effectiveStartPosition, ...viaPoints, goal];
    const nearbyZones = zonesNearRoute(routePointsForZoneCheck, restrictedZones);
    const restrictedAreas = nearbyZones.length > 0 ? nearbyZones.map(zoneToRestrictedFeature) : null;

    const missionSwarmId = MISSION_SWARM_ID_BASE + (++missionSwarmCounterRef.current);
    const dispatchedIdSet = new Set(selected.map(ac => ac.id));

    // Redirected aircraft are pulled out of their OLD mission's
    // dispatchedIdSet now — that mission's remaining aircraft are unaffected.
    // Ownership itself (missionOwnerRef) only flips on the NEW mission's
    // first real telemetry frame (handleMavlinkMessages), so the aircraft
    // visually keeps flying its old path until then — no position jump.
    liveRedirectSources.forEach((ownerMeta, id) => ownerMeta.dispatchedIdSet.delete(id));

    const localKey = ++missionKeyCounterRef.current;
    const abortController = new AbortController();
    const meta = {
      localKey, missionId: null, originalAircraft: selected, dispatchedIdSet, swarmId: missionSwarmId,
      socket: null, abortController, handedOff: false, status: WS_STATUS.CONNECTING,
      // viaPoints: the SPARSE points this mission was actually dispatched
      // with (as opposed to routeWaypoints below — the backend's dense,
      // terrain-resampled polyline, render-only). Kept so "Edit Route" has
      // something meaningful to show/mutate instead of hundreds of
      // resampled points (see resolveSelectionMission/getMissionRouteForEdit).
      goal, viaPoints, formationMode, orbitCenter, entrancePoint, commandType,
      missionConstraints: effectiveMissionConstraints,
      // Ground-ops log (bkz. recordGroundOpsEvent) — handleMissionSocketClosed'in
      // completedNaturally dalinin bu missioni "LANDED" sayip saymayacagina
      // karar vermesi icin gerekli TEK ekstra bilgi (Taxi zaten HER ZAMAN
      // yerde biter, commandType yeterli).
      takeoffEmergencyLanding,
    };
    missionsRef.current.set(localKey, meta);
    recomputeWsStatus();
    recombine();

    try {
      const { missionId } = await planMission({
        start: { lat: effectiveStartPosition[0], lon: effectiveStartPosition[1], ...startAltSpec },
        goal: { lat: goal[0], lon: goal[1], ...orbitAltSpec },
        waypoints: viaPoints.length > 0 ? viaPoints.map(p => ({ lat: p[0], lon: p[1], ...altSpecFromPoint(p) })) : null,
        formation: backendFormation,
        N: selected.length,
        restricted_areas: restrictedAreas,
        orbit_center: orbitCenter ? { lat: orbitCenter[0], lon: orbitCenter[1], ...orbitAltSpec } : null,
        orbit_radius_m: orbitCenter ? radiusMeters : null,
        command_type: commandType,
        client_aircraft_ids: selected.map(aircraft => aircraft.clientId ?? aircraft.id),
        post_takeoff_behavior: postTakeoffBehavior,
        post_takeoff_cruise_altitude_m: postTakeoffCruiseAltitudeM,
        takeoff_waypoint_stages: takeoffWaypointStages,
        takeoff_emergency_landing: takeoffEmergencyLanding,
        landing_waypoint_stages: landingWaypointStages,
        formation_transition_altitude_m: formationTransitionAltitudeM,
        climb_speed_mps: climbSpeedMps,
        ...missionConstraintsPayload(effectiveMissionConstraints),
        ...effectiveLiveKinematics,
      }, DEFAULT_API_BASE_URL);

      if (!missionsRef.current.has(localKey)) return { ok: false, acknowledged: false, error: "Dispatch canceled." };
      meta.missionId = missionId;
      if (commandType === "TAKEOFF") recordGroundOpsEvent("TAKEOFF_ISSUED", dispatchedIdSet);
      else if (commandType === "LANDING") recordGroundOpsEvent("LANDING_ISSUED", dispatchedIdSet);

      await waitForMissionReady(missionId, DEFAULT_API_BASE_URL, { signal: abortController.signal });
      if (!missionsRef.current.has(localKey)) return { ok: false, acknowledged: false, error: "Dispatch canceled." };

      const socket = createMissionSocket(missionId, DEFAULT_WS_BASE_URL, {
        onMessages: (messages) => handleMavlinkMessages(localKey, messages),
        onClose: event => handleMissionSocketClosed(localKey, event),
      });
      if (!missionsRef.current.has(localKey)) { socket.close(); return { ok: false, acknowledged: false, error: "Dispatch canceled." }; }
      meta.socket = socket;
      meta.status = WS_STATUS.OPEN;
      recomputeWsStatus();

      // Fire-and-forget: a slow/failed route fetch must never block live
      // telemetry, since it's only used to draw the planned polyline.
      fetchMissionRoute(missionId, DEFAULT_API_BASE_URL)
        .then(waypoints => {
          if (!missionsRef.current.has(localKey)) return;
          meta.routeWaypoints = waypoints;
          recombine();
        })
        .catch(() => {});

      // Follower-model prediction, NOT observed telemetry — how the aircraft
      // will ACTUALLY fly given real accel/turn-radius limits, distinct from
      // the smoothed planned polyline above (see backendMissionClient.js's
      // own header comment on fetchMissionFollowedRoute). Best-effort and
      // typically not ready the instant the mission reaches READY (built in
      // a background thread server-side) — silently absent until it is.
      fetchMissionFollowedRoute(missionId, DEFAULT_API_BASE_URL)
        .then(waypoints => {
          if (!missionsRef.current.has(localKey)) return;
          meta.followedRouteWaypoints = waypoints;
          recombine();
        })
        .catch(() => {});

      // Tell each OLD mission's backend SwarmEngine to reform around just the
      // aircraft that stayed — otherwise its active_uav_indices still
      // includes the ones we just redirected away, and it keeps trying to
      // fly the ORIGINAL (now too-big) formation shape with gaps where the
      // redirected aircraft used to be. Fire-and-forget: this is a
      // formation-consistency touch-up for the OLD mission, not part of the
      // (already-succeeded) new dispatch — a failure here must never surface
      // as a redirect failure.
      for (const ownerMeta of new Set(liveRedirectSources.values())) {
        if (!ownerMeta.missionId || missionsRef.current.get(ownerMeta.localKey) !== ownerMeta) continue;
        const remainingSysids = ownerMeta.originalAircraft
          .map((ac, idx) => ({ id: ac.id, sysid: idx + 1 }))
          .filter(({ id }) => ownerMeta.dispatchedIdSet.has(id))
          .map(({ sysid }) => sysid);
        if (remainingSysids.length === 0) {
          // EVERY aircraft this mission was flying just got redirected
          // elsewhere — there's nothing left for it to fly. Nothing else
          // ever closes this mission's socket in that case: the backend only
          // starts its orphan clock once mission_ws_clients drops to 0 (see
          // kinematik/routes.py#_ws_client_detached), which never happens
          // while this socket stays open, so kinematik/simulation.py#
          // cleanup_orphaned_missions never reclaims its SwarmEngine either.
          // Left alone, a full-swarm redirect (a routine re-command of
          // already-flying aircraft, not an edge case) leaks one zombie
          // mission per redirect — its backend physics sim keeps running at
          // 50Hz, its WebSocket stays open, and the alarm/telemetry-extra
          // poll above (metasWithMission) keeps polling it forever, which
          // compounds into the OOM seen after sustained multi-swarm
          // operation. Close it the same way a natural mission end does.
          ownerMeta.abortController.abort();
          ownerMeta.socket?.close();
          handleMissionSocketClosed(ownerMeta.localKey);
          continue;
        }
        reformMission(ownerMeta.missionId, {
          aircraft_ids: remainingSysids,
          formation: toBackendFormationName(ownerMeta.formationMode),
        }, DEFAULT_API_BASE_URL).catch(() => {});
      }

      return { ok: true, acknowledged: true, missionId };
    } catch (err) {
      if (missionsRef.current.get(localKey) === meta) {
        // Give redirected-away aircraft back to their original mission —
        // this dispatch never handed off, so ownership never transferred.
        liveRedirectSources.forEach((ownerMeta, id) => {
          if (missionsRef.current.get(ownerMeta.localKey) === ownerMeta) ownerMeta.dispatchedIdSet.add(id);
        });
        missionsRef.current.delete(localKey);
        recomputeWsStatus();
        recombine();
      }
      const error = `Mission planning failed: ${err.message}`;
      pushAlert(error, "danger");
      return { ok: false, acknowledged: false, error };
    }
  }, [
    allPendingIds, waitForPendingHandoff, pushAlert, recomputeWsStatus, recombine,
    handleMavlinkMessages, handleMissionSocketClosed, defaultMissionConstraints, recordGroundOpsEvent,
  ]);

  const sendToTarget = useCallback((
    coordinate,
    selectedIds,
    formationMode,
    commandType = "GOTO_POINT",
    missionConstraints = null,
  ) => {
    const lat = Number(coordinate?.[0]);
    const lon = Number(coordinate?.[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Go to target requires a valid coordinate." });
    }
    return dispatchToBackend({
      points: [[lat, lon]],
      selectedIds,
      formationMode,
      commandType,
      missionConstraints,
    });
  }, [dispatchToBackend]);

  const sendRoute = useCallback((waypoints, selectedIds, formationMode, missionConstraints = null) => {
    if (!Array.isArray(waypoints) || waypoints.length === 0) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Route assignment requires at least one waypoint." });
    }
    return dispatchToBackend({
      points: waypoints,
      selectedIds,
      formationMode,
      commandType: "FOLLOW_ROUTE",
      missionConstraints,
    });
  }, [dispatchToBackend]);

  // Taxi/Takeoff/Climb — all three reuse dispatchToBackend's FULL /plan
  // pipeline (mission tracking, WS connection, live-redirect handling,
  // restricted-zone bounding-box lookup), exactly like sendRoute above,
  // differentiated by commandType (which drives kinematik/validation.py's
  // per-command checks and, for Taxi, kinematik/physics.py's
  // ground_speed_cap_mps physics override — see
  // docs/MISSION_COMMAND_CONTRACT.md). None of the three attempt the
  // backend-planner-with-client-fallback zone avoidance useRouteTool.js does
  // for Follow Route — a deliberate, smaller scope for a first cut
  // (ground/near-ground legs are short and operator-drawn, not long
  // cross-country routes where automatic avoidance matters most).
  //
  // Taxi alone still uses startPositionOverride: waypoints[0] IS the drawn
  // path's own start (the operator draws the WHOLE ground path) — see
  // dispatchToBackend's own comment on why this must be excluded from the
  // goal/viaPoints computation rather than folded in as a phantom waypoint.
  // Takeoff/Climb do NOT: their mission start is always the aircraft's REAL
  // current position (leader.startPosition) — see their own comments below
  // for why (the ground-roll/climb needs a real leg to happen over, and
  // Climb's altitude gain needs a real current-altitude baseline).

  const sendTaxi = useCallback(async (waypoints, selectedIds, formationMode, missionConstraints = null) => {
    if (!Array.isArray(waypoints) || waypoints.length < 2) {
      return { ok: false, acknowledged: false, error: "Taxi requires at least two path points." };
    }
    // One INDEPENDENT N=1 mission per aircraft — same reasoning, and the
    // same physics.py mechanism, as sendTakeoff above. A second, TAXI-
    // specific consequence of that shared-N>1-mission architecture: a
    // mission's WS closes the instant SwarmEngine.is_finished sees the
    // LEADER (selected[0]) reach the end of the route (physics.py:1204-1207
    // checks ONLY center_uav.current_idx/total_points) — it never checks
    // whether any FOLLOWER has actually caught up to its own formation-
    // offset target yet. For a multi-aircraft Taxi, followers are typically
    // further back in the ground-safe LINE formation than the leader, so
    // the mission can end — and the WS can close — while a follower is
    // still short of where it was actually headed. That follower's last-
    // reported "arrived" position is then WRONG, so even a correctly
    // per-aircraft-dispatched Takeoff right after would still (correctly!)
    // start from that wrong position. One independent N=1 Taxi mission per
    // aircraft means each aircraft IS its own center_uav — no follower, no
    // formation catch-up lag, is_finished reflects THAT aircraft's own real
    // arrival.
    //
    // startPositionOverride is dropped here (was: waypoints[0], forcing
    // EVERY selected aircraft to start the leg at the SAME single drawn
    // point, regardless of that aircraft's own real position — correct only
    // when every selected aircraft is already co-located). Every aircraft
    // now starts from its OWN real current position (effectiveStartPosition
    // auto-resolves to leader.startPosition, same as Takeoff/Climb already
    // do), with the drawn path's first point folded in as an ordinary via-
    // point — a real (ground-hugging, per uav_adapter.py's command_type==
    // "TAXI" branch) leg from wherever the aircraft actually is to where the
    // operator started drawing, then the rest of the drawn path unchanged.
    const ids = Array.from(selectedIds ?? []);
    const results = await dispatchAllSettled(ids, id => dispatchToBackend({
      points: waypoints, selectedIds: [id], formationMode, commandType: "TAXI",
      // Taxi legs are tens-to-hundreds of meters, not the km-scale flight
      // routes DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M (250m) was sized for —
      // left at that default, the backend's checkpoint smoothing "captures"
      // every intermediate taxi waypoint and the aircraft cuts nearly
      // straight from start to goal instead of following the drawn ground
      // path. Applied AFTER spreading the caller's missionConstraints (not
      // before) — MapWindow.jsx always passes a fully-populated object with
      // checkpointCaptureRadiusM already set to the global 250m default, so
      // merging the other way around would make this override permanently
      // dead code (the caller's explicit-but-generic 250 would always win).
      missionConstraints: { ...missionConstraints, checkpointCaptureRadiusM: TAXI_DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M },
    }));
    if (results.length === 0) {
      return { ok: false, acknowledged: false, error: "No dispatchable aircraft in selection." };
    }
    const failed = results.filter(result => result?.ok === false);
    return {
      ok: failed.length === 0,
      acknowledged: results.some(result => result?.acknowledged),
      error: failed.length > 0 ? failed.map(result => result.error).join("; ") : undefined,
      missionIds: results.map(result => result?.missionId).filter(Boolean),
    };
  }, [dispatchToBackend]);

  // points: a DYNAMIC number of drawn points (>= 2) — every point except
  // the last is an intermediate waypoint, tagged "GROUND" or "CLIMB" per
  // waypointStages (bkz. TakeoffBehaviorModal.jsx'in per-point secici UI'i);
  // the last point is always where cruise altitude is reached (goal).
  // Mission start = the aircraft's REAL current position (auto, no
  // override) — so start->[first waypoint] is a real leg the physics can
  // accelerate over (reaching takeoff speed, same normal route-following
  // acceleration every command already has), and every leg landing on a
  // "CLIMB" waypoint or goal is a real climb (uav_adapter.py's
  // ground_hugging_points treats it as a real flight altitude, not
  // ground-hugging). waypointStages omitted/null => backend defaults every
  // waypoint to "GROUND" (the original single-liftoff-point behavior: one
  // ground-roll leg, then one climb to goal).
  // suppressHoldAltitude: true — this mixed ground+climb route must NOT be
  // flattened to the aircraft's current (ground-level) altitude.
  const sendTakeoff = useCallback(async (
    points, selectedIds, formationMode,
    postTakeoffBehavior = null, postTakeoffCruiseAltitudeM = null,
    missionConstraints = null, waypointStages = null, emergencyLanding = false,
    formationTransitionAltitudeM = null,
  ) => {
    if (!Array.isArray(points) || points.length < 2) {
      return { ok: false, acknowledged: false, error: "Takeoff requires at least a ground-roll point and a point where cruise altitude is reached." };
    }
    if (waypointStages != null && waypointStages.length !== points.length - 1) {
      return { ok: false, acknowledged: false, error: "Takeoff stage count must match the drawn path's point count." };
    }
    if (postTakeoffBehavior === "CLIMB_THEN_LOITER" && !Number.isFinite(postTakeoffCruiseAltitudeM)) {
      return { ok: false, acknowledged: false, error: "Climb-then-loiter requires a cruise altitude." };
    }
    if (emergencyLanding && !waypointStages?.includes("CLIMB")) {
      return { ok: false, acknowledged: false, error: "Emergency landing requires at least one Climb-staged point." };
    }
    // One INDEPENDENT N=1 mission per aircraft, never one shared N>1
    // mission for the whole selection. dispatchToBackend's `start` is
    // always the WHOLE selection's single leader (selected[0]) — every
    // OTHER aircraft's real position is DISCARDED and replaced by a
    // formation-offset slot relative to that one leader, because
    // SwarmEngine.__init__ calls set_formation(..., reposition=True) (see
    // kinematik/physics.py), which INSTANTLY snaps every follower onto
    // center_uav.position + offset. That's correct for an airborne swarm
    // genuinely converging into formation, but wrong here: aircraft
    // reaching Takeoff have each just finished their OWN independent Taxi
    // leg and sit at their OWN scattered real positions, not a shared
    // launch point. Dispatching the whole selection as one N>1 mission was
    // teleporting followers onto/near the leader's position — and dragging
    // the WHOLE group back to the staging zone whenever the leader itself
    // resolved as a stale/idle aircraft. FORMATIONS[name](1, d) always
    // degenerates to a single (0,0,0) offset, so an N=1 mission never
    // repositions its one aircraft — formationMode becomes a no-op for
    // Takeoff, which is intentional: there is no group left to keep in
    // formation once each aircraft dispatches independently.
    const ids = Array.from(selectedIds ?? []);
    const results = await dispatchAllSettled(ids, id => dispatchToBackend({
      points, selectedIds: [id], formationMode, commandType: "TAKEOFF", missionConstraints,
      postTakeoffBehavior, postTakeoffCruiseAltitudeM, takeoffWaypointStages: waypointStages,
      takeoffEmergencyLanding: emergencyLanding,
      formationTransitionAltitudeM,
      suppressHoldAltitude: true,
    }));
    if (results.length === 0) {
      return { ok: false, acknowledged: false, error: "No dispatchable aircraft in selection." };
    }
    const failed = results.filter(result => result?.ok === false);
    return {
      ok: failed.length === 0,
      acknowledged: results.some(result => result?.acknowledged),
      error: failed.length > 0 ? failed.map(result => result.error).join("; ") : undefined,
      missionIds: results.map(result => result?.missionId).filter(Boolean),
    };
  }, [dispatchToBackend]);

  // Landing — TakeoffBehaviorModal's exact dispatch shape (one INDEPENDENT
  // N=1 mission per aircraft, see sendTakeoff's own comment on why: real
  // landings are sequential/individual approaches, not a formation
  // maintained all the way to touchdown, same reasoning as Takeoff's
  // scattered-real-positions argument), combined with sendClimb's altitude
  // handling (useLiveAltitudeAsStart/suppressHoldAltitude — Landing can
  // ONLY be issued to an already-flying aircraft, so its mission `start`
  // must reflect the REAL current cruise altitude, not an AGL=0 default,
  // and hold_altitude_msl's "flatten the whole route to the current safe
  // altitude" mechanism must not silently cancel the intended descent).
  const sendLanding = useCallback(async (points, selectedIds, formationMode, missionConstraints = null, waypointStages = null) => {
    if (!Array.isArray(points) || points.length < 2) {
      return { ok: false, acknowledged: false, error: "Landing requires at least an approach point and a touchdown point." };
    }
    if (waypointStages != null && waypointStages.length !== points.length - 1) {
      return { ok: false, acknowledged: false, error: "Landing stage count must match the drawn path's point count." };
    }
    const ids = Array.from(selectedIds ?? []);
    const results = await dispatchAllSettled(ids, id => dispatchToBackend({
      points, selectedIds: [id], formationMode, commandType: "LANDING", missionConstraints,
      landingWaypointStages: waypointStages,
      suppressHoldAltitude: true,
      useLiveAltitudeAsStart: true,
    }));
    if (results.length === 0) {
      return { ok: false, acknowledged: false, error: "No dispatchable aircraft in selection." };
    }
    const failed = results.filter(result => result?.ok === false);
    return {
      ok: failed.length === 0,
      acknowledged: results.some(result => result?.acknowledged),
      error: failed.length > 0 ? failed.map(result => result.error).join("; ") : undefined,
      missionIds: results.map(result => result?.missionId).filter(Boolean),
    };
  }, [dispatchToBackend]);

  // Mission start = the aircraft's REAL current position/altitude (auto, no
  // override) — Climb can only be legally issued to an already-flying
  // aircraft (see kinematik/flight_state.py's AIRBORNE/LOITERING/CLIMBING
  // requirement), so useLiveAltitudeAsStart always has a real altitude to
  // use. suppressHoldAltitude: true — without it, uav_adapter.py's hold_
  // altitude_msl mechanism ("if flying level at the current altitude is
  // terrain-safe, flatten the WHOLE route to it") would silently cancel the
  // requested climb entirely whenever level flight happens to be safe,
  // which is nearly always. targetAltitudeM here is already the ABSOLUTE
  // MSL goal (current altitude + the operator's climb amount — computed by
  // the caller, see ClimbAltitudeModal.jsx/handleConfirmClimb).
  const sendClimb = useCallback((waypoints, selectedIds, formationMode, targetAltitudeM, missionConstraints = null, climbSpeedMps = null) => {
    if (!Array.isArray(waypoints) || waypoints.length < 2) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Climb requires at least two path points." });
    }
    if (!Number.isFinite(targetAltitudeM)) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Climb requires a target altitude." });
    }
    return dispatchToBackend({
      points: waypoints, selectedIds, formationMode, commandType: "CLIMB", missionConstraints,
      goalAltitudeOverrideM: targetAltitudeM,
      suppressHoldAltitude: true,
      useLiveAltitudeAsStart: true,
      climbSpeedMps: Number.isFinite(climbSpeedMps) ? climbSpeedMps : null,
    });
  }, [dispatchToBackend]);

  const sendLoiter = useCallback((options, selectedIds, formationMode, missionConstraints = null) => {
    if (options?.mode === "FREEFORM") {
      const waypoints = options.waypoints;
      if (!Array.isArray(waypoints) || waypoints.length < 2) {
        return Promise.resolve({ ok: false, acknowledged: false, error: "Freeform loiter requires at least two waypoints." });
      }
      // No "loop forever" concept on the backend beyond a circular orbit —
      // flies the closed loop once (see header comment).
      return dispatchToBackend({
        points: [...waypoints, waypoints[0]],
        selectedIds,
        formationMode,
        commandType: "LOITER",
        missionConstraints,
      });
    }
    const radiusMeters = Number(options?.radiusMeters);
    if (!Number.isFinite(radiusMeters) || radiusMeters <= 0) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Circular loiter requires a positive radius." });
    }
    // center/altitude/altitudeReference are optional — set anywhere on the
    // map (e.g. the double-click "Loiter Here" menu), not just around the
    // selected aircraft's own current position. See dispatchToBackend's own
    // comment on how the entrance point is derived from these.
    return dispatchToBackend({
      points: null,
      selectedIds,
      formationMode,
      commandType: "LOITER",
      missionConstraints,
      orbitOptions: {
        radiusMeters,
        center: Array.isArray(options?.center) ? options.center : null,
        altitude: Number.isFinite(options?.altitude) ? options.altitude : null,
        altitudeReference: options?.altitudeReference ?? "AGL",
      },
    });
  }, [dispatchToBackend]);

  const stopLoiter = useCallback((selectedIds) => {
    const liveIds = [...(selectedIds ?? [])].map(Number).filter(id => missionByIdRef.current.has(id));
    if (liveIds.length === 0) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "No currently-flying aircraft in selection to redirect." });
    }
    // Each aircraft has a different "current position" goal — cannot be
    // batched into a single shared-goal mission. dispatchAllSettled (not a
    // plain Promise.all) so one aircraft's failure can't discard the rest of
    // the batch's already-settled results — see that helper's own comment.
    return dispatchAllSettled(liveIds, id => {
      const ac = missionByIdRef.current.get(id);
      const ownerKey = missionOwnerRef.current.get(id);
      const ownerConstraints = missionsRef.current.get(ownerKey)?.missionConstraints ?? null;
      return dispatchToBackend({
        points: [ac.currentCoords],
        selectedIds: new Set([id]),
        formationMode: "NONE",
        missionConstraints: ownerConstraints,
      });
    }).then(results => {
      const failed = results.filter(r => r?.ok === false);
      if (failed.length > 0) return { ok: false, acknowledged: true, error: failed.map(f => f.error).join("; ") };
      return { ok: true, acknowledged: true };
    });
  }, [dispatchToBackend]);

  const sendRTB = useCallback((selectedIds, missionConstraints = null) => {
    const groups = new Map(); // assignedGcsId -> Set(rawId)
    let rejectedCount = 0;
    for (const rawId of selectedIds ?? []) {
      const numericId = Number(rawId);
      const isLive = Number.isFinite(numericId) && missionByIdRef.current.has(numericId);
      const assignedGcsId = isLive
        ? missionByIdRef.current.get(numericId)?.assignedGcsId
        : resolveConfiguredAircraft(rawId, fleetStoreRef.current)?.properties?.assignedGcsId;
      if (!assignedGcsId) { rejectedCount += 1; continue; }
      if (!groups.has(assignedGcsId)) groups.set(assignedGcsId, new Set());
      groups.get(assignedGcsId).add(rawId);
    }
    if (rejectedCount > 0) {
      pushAlert(`RTB: ${rejectedCount} aircraft have no assigned GCS — assign one before RTB.`, "warning");
    }
    if (groups.size === 0) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "No selected aircraft have an assigned GCS." });
    }
    return dispatchAllSettled([...groups], ([gcsId, ids]) => {
      const gcs = fleetStoreRef.current.getById(gcsId);
      if (!Array.isArray(gcs?.position)) {
        pushAlert(`RTB: GCS ${gcsId} has no position configured.`, "warning");
        return Promise.resolve({ ok: false, acknowledged: false, error: `GCS ${gcsId} has no position.` });
      }
      return dispatchToBackend({
        points: [gcs.position],
        selectedIds: ids,
        formationMode: "NONE",
        commandType: "RTB",
        missionConstraints,
      });
    }).then(results => {
      const failed = results.filter(r => r?.ok === false);
      if (failed.length > 0) return { ok: false, acknowledged: true, error: failed.map(f => f.error).join("; ") };
      return { ok: true, acknowledged: true };
    });
  }, [dispatchToBackend, pushAlert]);

  // Resolves the single live mission that fully owns every aircraft in
  // selectedIds — "Edit Route"/"Hold Position" apply to a mission's whole
  // current membership (a route is a mission-level concept), not just
  // whichever subset the operator happens to have selected. Returns null
  // (rather than throwing) when the selection is empty, contains any idle
  // aircraft, or spans more than one mission — callers decide how to surface
  // that, same as sendRTB's own reject-with-alert pattern below.
  const resolveSelectionMission = useCallback((selectedIds) => {
    const ids = [...(selectedIds ?? [])].map(Number).filter(Number.isFinite);
    if (ids.length === 0) return null;
    let localKey = null;
    for (const id of ids) {
      const owner = missionOwnerRef.current.get(id);
      if (owner == null) return null;
      if (localKey == null) localKey = owner;
      else if (localKey !== owner) return null;
    }
    const meta = missionsRef.current.get(localKey);
    if (!meta) return null;
    return { localKey, meta, aircraftIds: new Set(meta.dispatchedIdSet) };
  }, []);

  // Used by the "Edit Route" panel to seed itself: the mission's current
  // sparse waypoints (not the dense rendered polyline) plus who it belongs
  // to. Orbit/loiter missions are out of scope here (see meta.orbitCenter —
  // their shape is a circle entrance point, not a linear waypoint list);
  // operators can already redirect or stopLoiter those via existing commands.
  const getMissionRouteForEdit = useCallback((selectedIds) => {
    const resolved = resolveSelectionMission(selectedIds);
    if (!resolved) {
      pushAlert("Select one or more aircraft from a single active mission to edit its route.", "warning");
      return null;
    }
    if (resolved.meta.orbitCenter) {
      pushAlert("Loiter missions can't be edited as a waypoint route — redirect or stop the loiter instead.", "warning");
      return null;
    }
    if (!resolved.meta.goal) return null;
    return {
      localKey: resolved.localKey,
      aircraftIds: resolved.aircraftIds,
      formationMode: resolved.meta.formationMode,
      points: [...(resolved.meta.viaPoints ?? []), resolved.meta.goal],
      missionConstraints: { ...resolved.meta.missionConstraints },
    };
  }, [resolveSelectionMission, pushAlert]);

  // "Cancel/abort the remaining route" — fixed-wing aircraft in this
  // simulation can't hover, so the only real way to "stop and wait" is a
  // small loiter centered on wherever the mission's aircraft already are,
  // reusing the exact same orbit dispatch sendLoiter already uses (see its
  // own comment) rather than a clicked map point.
  const sendHold = useCallback((selectedIds, formationMode) => {
    const resolved = resolveSelectionMission(selectedIds);
    if (!resolved) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Select one or more currently-flying aircraft to hold." });
    }
    const leaderId = [...resolved.aircraftIds][0];
    const leaderAc = leaderId != null ? missionByIdRef.current.get(leaderId) : null;
    if (!leaderAc || !Array.isArray(leaderAc.currentCoords)) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Could not resolve the mission's current position." });
    }
    const altitude = Number.isFinite(leaderAc.altitudeMslFt) ? leaderAc.altitudeMslFt / FEET_PER_METER : null;
    return dispatchToBackend({
      points: null,
      selectedIds: resolved.aircraftIds,
      formationMode: formationMode ?? resolved.meta.formationMode,
      commandType: "LOITER",
      orbitOptions: {
        radiusMeters: HOLD_RADIUS_M,
        center: leaderAc.currentCoords,
        altitude,
        altitudeReference: "MSL",
      },
      missionConstraints: resolved.meta.missionConstraints,
    });
  }, [dispatchToBackend, resolveSelectionMission]);

  // Immediate Dive — reformMission ile AYNI mission-ici 1-tabanli sysid
  // cikarim deseni (bkz. dispatchToBackend'in "remainingSysids" hesabi):
  // resolveSelectionMission ZATEN secimin TEK bir canli mission'a ait
  // olmasini garanti ediyor, o mission'in originalAircraft dizisindeki
  // index+1 mission-ici sysid'dir. terminalAltitudeMByAircraft/
  // trajectoriesByAircraft backend'in DivePayload yanitindan (aircraft_id
  // -> deger) GELDIGI GIBI dondurulur — cagiran (confirm modal/dive layer)
  // frontend aircraft id'lerine geri esler.
  //
  // ÖNEMLİ: resolved.aircraftIds (resolveSelectionMission'in dönüşü)
  // mission'in TÜM roster'ıdır (dispatchedIdSet) — sendHold/
  // getMissionRouteForEdit için doğru (bunlar mission-geneli işlemler),
  // ama dive/leave-swarm sadece OPERATÖRÜN GERÇEKTEN seçtiği alt-kümeyi
  // hedeflemeli. Bu yüzden filtre burada resolved.aircraftIds DEĞİL,
  // çağıranın kendi selectedIds'i (sayısallaştırılmış) üzerinden yapılır.
  const sendImmediateDive = useCallback((selectedIds, diveAngleDeg, terminalAltitudeM = null) => {
    const resolved = resolveSelectionMission(selectedIds);
    if (!resolved) {
      return Promise.resolve({
        ok: false, acknowledged: false,
        error: "Select one or more currently-flying aircraft from a single mission for Immediate Dive.",
      });
    }
    const requestedIds = new Set([...(selectedIds ?? [])].map(Number).filter(Number.isFinite));
    const sysidByAircraftId = new Map(
      resolved.meta.originalAircraft
        .map((ac, idx) => [ac.id, idx + 1])
        .filter(([id]) => requestedIds.has(id)),
    );
    if (sysidByAircraftId.size === 0) {
      return Promise.resolve({
        ok: false, acknowledged: false,
        error: "Could not resolve mission-local aircraft ids for Immediate Dive.",
      });
    }
    return diveMission(resolved.meta.missionId, {
      aircraft_ids: [...sysidByAircraftId.values()],
      dive_angle_deg: diveAngleDeg,
      terminal_altitude_m: terminalAltitudeM,
    }, DEFAULT_API_BASE_URL).then(result => {
      const sysidToAircraftId = new Map([...sysidByAircraftId].map(([id, sysid]) => [String(sysid), id]));
      const toAircraftKeyedMap = bySysid => {
        const out = new Map();
        for (const [sysid, value] of Object.entries(bySysid ?? {})) {
          const aircraftId = sysidToAircraftId.get(String(sysid));
          if (aircraftId != null) out.set(aircraftId, value);
        }
        return out;
      };
      return {
        ok: true, acknowledged: true,
        missionId: resolved.meta.missionId,
        terminalAltitudeMByAircraft: toAircraftKeyedMap(result.terminal_altitude_m),
        trajectoriesByAircraft: toAircraftKeyedMap(result.trajectories),
      };
    }).catch(err => {
      const error = `Immediate Dive failed: ${err.message}`;
      pushAlert(error, "danger");
      return { ok: false, acknowledged: false, error };
    });
  }, [resolveSelectionMission, pushAlert]);

  // Leave Swarm — sendImmediateDive ile AYNI mission-ici sysid cikarim
  // deseni (ve AYNI "resolved.aircraftIds mission-geneli, gercek filtre
  // selectedIds'in kendisi" duzeltmesi — bkz. sendImmediateDive'in bu
  // konudaki yorumu). Secim TEK bir canli mission'a ait olmali
  // (resolveSelectionMission zaten bunu garanti eder) — "ayrilma"
  // kavraminin anlamli olmasi icin secilen ucaklarin AYNI formasyonun
  // uyesi olmasi gerekir.
  const sendLeaveSwarm = useCallback((selectedIds) => {
    const resolved = resolveSelectionMission(selectedIds);
    if (!resolved) {
      return Promise.resolve({
        ok: false, acknowledged: false,
        error: "Select one or more currently-flying aircraft from a single mission to leave the swarm.",
      });
    }
    const requestedIds = new Set([...(selectedIds ?? [])].map(Number).filter(Number.isFinite));
    const sysidByAircraftId = new Map(
      resolved.meta.originalAircraft
        .map((ac, idx) => [ac.id, idx + 1])
        .filter(([id]) => requestedIds.has(id)),
    );
    if (sysidByAircraftId.size === 0) {
      return Promise.resolve({
        ok: false, acknowledged: false,
        error: "Could not resolve mission-local aircraft ids for Leave Swarm.",
      });
    }
    return leaveSwarmMission(resolved.meta.missionId, {
      aircraft_ids: [...sysidByAircraftId.values()],
    }, DEFAULT_API_BASE_URL).then(result => {
      const sysidToAircraftId = new Map([...sysidByAircraftId].map(([id, sysid]) => [String(sysid), id]));
      const holdCentersByAircraft = new Map();
      for (const [sysid, center] of Object.entries(result.hold_centers ?? {})) {
        const aircraftId = sysidToAircraftId.get(String(sysid));
        if (aircraftId != null) holdCentersByAircraft.set(aircraftId, center);
      }
      return {
        ok: true, acknowledged: true,
        missionId: resolved.meta.missionId,
        holdCentersByAircraft,
      };
    }).catch(err => {
      const error = `Leave Swarm failed: ${err.message}`;
      pushAlert(error, "danger");
      return { ok: false, acknowledged: false, error };
    });
  }, [resolveSelectionMission, pushAlert]);

  // Reform — change the formation SHAPE of a currently-flying selection
  // in place, on its OWN existing mission, WITHOUT interrupting the active
  // route: no new mission_id, no redirect, no stop-and-restart. Same
  // mission-local sysid extraction pattern as sendImmediateDive/
  // sendLeaveSwarm above (resolveSelectionMission guarantees a single live
  // mission; the real filter is the operator's own selectedIds, not the
  // mission's whole roster, so reforming a SUBSET of a swarm while the rest
  // keep their current shape is possible). physics.py#SwarmEngine.
  // reform_remaining calls set_formation(..., reposition=False) — aircraft
  // are NOT teleported into their new slots, they smoothly re-converge via
  // the normal per-tick follow controller, exactly the "smooth transition,
  // never interrupts the active route" behavior this command was already
  // built for (previously only ever called internally, after a redirect,
  // to reform whichever aircraft were left behind — this exposes the exact
  // same backend mechanism as a general operator-initiated action).
  const sendReform = useCallback((selectedIds, formationModeId) => {
    const resolved = resolveSelectionMission(selectedIds);
    if (!resolved) {
      return Promise.resolve({
        ok: false, acknowledged: false,
        error: "Select one or more currently-flying aircraft from a single mission to reform.",
      });
    }
    const requestedIds = new Set([...(selectedIds ?? [])].map(Number).filter(Number.isFinite));
    const sysidByAircraftId = new Map(
      resolved.meta.originalAircraft
        .map((ac, idx) => [ac.id, idx + 1])
        .filter(([id]) => requestedIds.has(id)),
    );
    if (sysidByAircraftId.size === 0) {
      return Promise.resolve({
        ok: false, acknowledged: false,
        error: "Could not resolve mission-local aircraft ids for Reform.",
      });
    }
    return reformMission(resolved.meta.missionId, {
      aircraft_ids: [...sysidByAircraftId.values()],
      formation: toBackendFormationName(formationModeId),
    }, DEFAULT_API_BASE_URL).then(() => ({
      ok: true, acknowledged: true, missionId: resolved.meta.missionId,
    })).catch(err => {
      const error = `Reform failed: ${err.message}`;
      pushAlert(error, "danger");
      return { ok: false, acknowledged: false, error };
    });
  }, [resolveSelectionMission, pushAlert]);

  // Join Swarm — TEK degil IKI mission'i adresler: kaynak (secilen ucaklarin
  // O ANKI mission'i, resolveSelectionMission ile) ve hedef (targetAircraftId'nin
  // ZATEN uye oldugu mission, missionOwnerRef uzerinden). Basari sonrasi
  // ownership defterini (missionOwnerRef/dispatchedIdSet/originalAircraft)
  // GERCEKTEN GUNCELLER — backend'in absorb_aircraft'i target_swarm.N'i
  // GERCEKTEN buyuttugu icin (bkz. o metodun docstring'i, bu backend'deki
  // sabit-N mimarisinin TEK istisnasi), frontend'in kendi "hangi ucak hangi
  // mission'a ait" defteri de ayni sekilde guncellenmezse WS telemetrisi
  // katilan ucagi hicbir zaman gostermez. targetMeta.sysidToAircraftId
  // ÖZELLİKLE silinir (handleMavlinkMessages'in "bir kere kur, hic
  // yenileme" onbellegi, bkz. o fonksiyonun yorumu) — aksi halde hedef
  // mission'in BIR SONRAKI telemetri karesi yeni ucagin sysid'ini
  // TANIMAYAN eski haritayla gelir.
  const sendJoinSwarm = useCallback((selectedIds, targetAircraftId) => {
    const resolved = resolveSelectionMission(selectedIds);
    if (!resolved) {
      return Promise.resolve({
        ok: false, acknowledged: false,
        error: "Select one or more currently-flying aircraft from a single mission to join a swarm.",
      });
    }
    const targetOwnerKey = missionOwnerRef.current.get(Number(targetAircraftId));
    const targetMeta = targetOwnerKey != null ? missionsRef.current.get(targetOwnerKey) : null;
    if (!targetMeta || !targetMeta.missionId) {
      return Promise.resolve({
        ok: false, acknowledged: false,
        error: "Could not resolve the target swarm's mission — pick a currently-flying aircraft already in that swarm.",
      });
    }
    if (targetMeta.localKey === resolved.localKey) {
      return Promise.resolve({
        ok: false, acknowledged: false,
        error: "Selected aircraft are already part of that swarm.",
      });
    }
    const requestedIds = new Set([...(selectedIds ?? [])].map(Number).filter(Number.isFinite));
    const sysidByAircraftId = new Map(
      resolved.meta.originalAircraft
        .map((ac, idx) => [ac.id, idx + 1])
        .filter(([id]) => requestedIds.has(id)),
    );
    if (sysidByAircraftId.size === 0) {
      return Promise.resolve({
        ok: false, acknowledged: false,
        error: "Could not resolve mission-local aircraft ids for Join Swarm.",
      });
    }
    const joiningAircraft = [...sysidByAircraftId.keys()]
      .map(id => resolved.meta.originalAircraft.find(ac => ac.id === id))
      .filter(Boolean);

    return joinSwarmMission(targetMeta.missionId, {
      source_mission_id: resolved.meta.missionId,
      aircraft_ids: [...sysidByAircraftId.values()],
    }, DEFAULT_API_BASE_URL).then(result => {
      for (const id of sysidByAircraftId.keys()) resolved.meta.dispatchedIdSet.delete(id);
      joiningAircraft.forEach(ac => {
        targetMeta.originalAircraft.push(ac);
        targetMeta.dispatchedIdSet.add(ac.id);
        missionOwnerRef.current.set(ac.id, targetMeta.localKey);
      });
      targetMeta.sysidToAircraftId = null;
      recombine();
      return {
        ok: true, acknowledged: true,
        missionId: targetMeta.missionId,
        aircraftIds: result.aircraft_ids,
      };
    }).catch(err => {
      const error = `Join Swarm failed: ${err.message}`;
      pushAlert(error, "danger");
      return { ok: false, acknowledged: false, error };
    });
  }, [resolveSelectionMission, pushAlert, recombine]);

  // Backend command/route-planning access never needs authorization or an
  // open transport to be "available" the way the mock engine's real MAVLink
  // command channel does — POST /plan and the mission WS are always directly
  // reachable, so this object exists purely to satisfy the common interface
  // components like FormationBar.jsx/TargetGoToButton.jsx expect. Per-
  // selection validity (e.g. does this selection actually belong to one
  // editable mission) is checked at click-time inside the handler itself
  // (resolveSelectionMission/getMissionRouteForEdit), same as rtb/loiter
  // already do — these flags just mean "the command exists on this engine".
  const commandCapabilities = useMemo(() => Object.freeze({
    target: true, route: true, rtb: true, loiter: true, editRoute: true, hold: true, dive: true,
    leaveSwarm: true, taxi: true, takeoff: true, climb: true, joinSwarm: true, reform: true, landing: true,
    swarmManagement: false, reason: "",
  }), []);

  return useMemo(() => ({
    acRef, subscribe, blackboxRef, alertLogRef,
    groundOpsLogRef,
    missionsRef: derivedMissionsRef,
    weatherRef, centerOfMassRef, missionRoutesRef, alarmsRef,
    sendToTarget, sendRoute, sendLoiter, stopLoiter, sendRTB, sendHold, sendImmediateDive, sendLeaveSwarm,
    sendTaxi, sendTakeoff, sendClimb, sendJoinSwarm, sendReform, sendLanding,
    getMissionRouteForEdit,
    fleetVersion, wsStatus,
    telemetryUrl: DEFAULT_WS_BASE_URL,
    commandCapabilities,
    mavlinkSupport: MAVLINK_SUPPORT,
    postTakeoffBehaviors,
  }), [
    subscribe, sendToTarget, sendRoute, sendLoiter, stopLoiter, sendRTB, sendHold, sendImmediateDive, sendLeaveSwarm,
    sendTaxi, sendTakeoff, sendClimb, sendJoinSwarm, sendReform, sendLanding, getMissionRouteForEdit, fleetVersion, wsStatus, commandCapabilities,
    postTakeoffBehaviors,
  ]);
}
