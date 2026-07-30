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
//     ONLY by numeric properties.systemId (1-255) — so dispatching a fleet
//     aircraft with no systemId yet assigns and PERSISTS the next free one
//     before planning, or the aircraft's telemetry would show up as a
//     duplicate "UNCONFIGURED" ghost instead of merging into its record.
//
//   - Altitude unit fix. @proxy/backendAdapter/DroneStateManager.js writes
//     ac.altitude in METERS (message.alt / 1000); this app's own reconciler
//     (services/telemetryReconciler.js) always leaves ac.altitude in FEET
//     (UnitDetailsPanel.jsx and related detail views assume this, no conversion of
//     their own). Converted once, right after mergeFrame, for every touched
//     aircraft.
//
//   - Every valid RESTRICTED zone is forwarded as GeoJSON. This is a safety
//     constraint, so no client-side bounding-box optimisation may omit it.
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
// useTelemetrySocket.js itself.
// New additions: missionRoutesRef (the backend's planned start->goal
// polyline per mission) and alarmsRef (server-authoritative alarms, also
// surfaced into the existing alertLogRef so they need no new UI).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WS_STATUS } from "@proxy/wsStatus.js";
import {
  planMission, waitForMissionReady, createMissionSocket, fetchMissionRoute,
  fetchMissionFollowedRoute, fetchMissionAlarms, fetchMissionTelemetryExtra, reformMission,
  cancelMission, engageGroundAircraftCommand, DEFAULT_API_BASE_URL, DEFAULT_WS_BASE_URL,
} from "@proxy/backendMissionClient.js";
import { toBackendFormationName } from "@proxy/backendFormationMap.js";
import { mergeFrame } from "@proxy/telemetryReconciler.js";
import { DroneStateManager } from "@proxy/DroneStateManager.js";
import { MAVLINK_MSG_ID } from "@proxy/telemetryTypes.js";
import { degToCompass, riskLevelFromScore } from "../services/TelemetryData.js";
import { ZONE_KIND, zoneKindOf } from "../config/zoneKinds.js";

const FEET_PER_METER = 3.280839895;
const KMH_PER_MPS = 3.6; // DroneStateManager.js writes ac.speed in km/h (cm/s -> km/h)
// Deliberately low (not the route's own drawn/dispatch altitude) so the
// backend's own terrain-based safe-altitude clamp always applies — it raises
// an unsafe altitude but never lowers a safe one (same rationale already
// documented in useRouteTool.js's planRouteWithBackend).
const MISSION_REQUEST_ALTITUDE = 0;
const MISSION_SWARM_ID_BASE = 100_000;
const MAX_BACKEND_N = 50;
// "Hold Position" loiter radius — fixed-wing aircraft can't hover, so
// canceling the remaining route means a small circle at the current spot
// instead (see sendHold).
const HOLD_RADIUS_M = 150;
const ALARM_POLL_INTERVAL_MS = 2000;
const ALERT_LOG_MAX = 100;
const BLACKBOX_ALERT_MAX = 2_000;
const MAX_SEEN_ALARM_KEYS = 5000;
const BLACKBOX_RECORD_MAX = 20_000;
const BLACKBOX_SAMPLE_INTERVAL_MS = 1000;
const STALE_AIRCRAFT_RETENTION_MS = 5 * 60 * 1000;
const STATUS_PRIORITY = [WS_STATUS.OPEN, WS_STATUS.CONNECTING, WS_STATUS.FAILED];
const MAVLINK_SUPPORT = Object.freeze({ protocolVersions: [2], dialects: ["common"] });

function makeBlackbox() {
  return { startTime: Date.now(), records: [], alerts: [], aircraftStats: {} };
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

function restrictedAreasFromDrawings(drawings) {
  const zones = (drawings ?? []).filter(zone =>
    zone?.type === "zone"
    && zoneKindOf(zone) === ZONE_KIND.RESTRICTED
    && Array.isArray(zone.coordinates)
    && zone.coordinates.length >= 3
    && zone.coordinates.every(point =>
      Array.isArray(point)
      && Number.isFinite(point[0])
      && Number.isFinite(point[1])
    )
  );
  return zones.length > 0 ? zones.map(zoneToRestrictedFeature) : null;
}

function findFreeSystemId(fleetStore) {
  const used = new Set(
    fleetStore.getByType("aircraft")
      .map(e => e.properties?.systemId)
      .filter(Number.isFinite),
  );
  for (let id = 1; id <= 255; id++) if (!used.has(id)) return id;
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

export function useBackendTelemetryEngine(active, fleetStore, drawingsRef) {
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
  const staleAircraftSinceRef = useRef(new Map());
  const listenersRef = useRef(new Set());
  const notifyRafRef = useRef(null);
  const weatherRef = useRef(null);
  const centerOfMassRef = useRef(null); // always null, same as the mock engine's own placeholder
  const missionRoutesRef = useRef([]);
  const alarmsRef = useRef([]);
  const fleetStoreRef = useRef(fleetStore);
  const groundStatesRef = useRef(new Map());
  const groundLoiterRoutesRef = useRef([]);
  const groundProfileRoutesRef = useRef([]);
  const twinRoutesRef = useRef([]);
  fleetStoreRef.current = fleetStore;
  // drawingsRef is already a stable ref (from hooks/useDrawingStore.js) whose
  // .current always reflects the latest drawings — no extra wrapper needed,
  // unlike fleetStore above (a fresh object identity on most renders).
  const [wsStatus, setWsStatus] = useState(WS_STATUS.IDLE);
  const [fleetVersion, setFleetVersion] = useState(0);
  const fleetIdsRef = useRef("");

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

  // GroundOperations is authoritative until a mission WebSocket owns the
  // aircraft. Its position must seed the first airborne plan.
  const syncGroundAircraftStates = useCallback((states = []) => {
    const next = new Map();
    for (const state of states) {
      if (state?.aircraft_id != null && state?.position) next.set(String(state.aircraft_id), state);
    }
    groundStatesRef.current = next;
    // A single ground command has one operational corridor. Sequential launch
    // members use that corridor with temporal/slot separation; drawing every
    // member's identical profile only creates visual noise.
    const profileByCommand = new Map();
    for (const state of states) {
      if (!Array.isArray(state?.active_route) || state.active_route.length < 2) continue;
      const key = state.active_command_id || `completed-${state.aircraft_id}`;
      if (!profileByCommand.has(key)) profileByCommand.set(key, state);
    }
    groundProfileRoutesRef.current = [...profileByCommand.entries()].map(([commandKey, state]) => ({
      key: `ground-profile-${commandKey}`,
      waypoints: state.active_route.map(point => [point.lat, point.lon, point.alt]),
      groundProfile: true,
      swarmId: state.swarm_id ?? null,
      phase: state.phase,
      progress: Number(state.route_progress) || 0,
      activeWaypointIndex: state.active_waypoint_index ?? null,
      remainingWaypoints: (state.remaining_route ?? []).map(point => [point.lat, point.lon, point.alt]),
    }));
    groundLoiterRoutesRef.current = states
      .filter(state => state?.phase === "LOITERING" && Array.isArray(state?.loiter_route) && state.loiter_route.length > 1)
      .map(state => ({
        key: `ground-loiter-${state.aircraft_id}`,
        waypoints: state.loiter_route.map(point => [point.lat, point.lon, point.alt]),
        groundLoiter: true,
        swarmId: state.swarm_id ?? null,
      }));
    // This callback receives the backend's 250 ms ground-state frame, while
    // no mission WebSocket exists during static loiter. Publish the circle
    // immediately so MissionRouteLayer can render it without waiting for a
    // flight-mission recombination.
    missionRoutesRef.current = [
      ...missionRoutesRef.current.filter(route => !route.groundLoiter && !route.groundProfile),
      ...groundProfileRoutesRef.current,
      ...groundLoiterRoutesRef.current,
    ];
    notify();
  }, [notify]);

  const syncSimulationState = useCallback((state = {}) => {
    const aircraft = Array.isArray(state.aircraft) ? state.aircraft : [];
    twinRoutesRef.current = aircraft
      .filter(item => item?.is_route_leader !== false && Array.isArray(item.route) && item.route.length > 1)
      .map(item => ({
        key: `twin-${item.aircraft_id}`, twinRoute: true, swarmId: item.swarm_id ?? null, state: item.state,
        waypoints: item.route.map(point => [point.lat, point.lon, point.alt]),
        remainingWaypoints: (item.remaining_route ?? []).map(point => [point.lat, point.lon, point.alt]),
        activeWaypointIndex: item.active_waypoint_index ?? 0,
      }));
    missionRoutesRef.current = [
      ...missionRoutesRef.current.filter(route => !route.twinRoute),
      ...twinRoutesRef.current,
    ];
    notify({ type: "simulation-state", state });
  }, [notify]);
  const pushAlert = useCallback((msg, type = "warning") => {
    const entry = { msg, type, timestamp: Date.now(), time: new Date().toLocaleTimeString("en-GB", { hour12: false }) };
    blackboxRef.current.alerts.push(entry);
    if (blackboxRef.current.alerts.length > BLACKBOX_ALERT_MAX) {
      blackboxRef.current.alerts.splice(0, blackboxRef.current.alerts.length - BLACKBOX_ALERT_MAX);
    }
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

  const recombine = useCallback(() => {
    const nextAircraft = Array.from(missionByIdRef.current.values());
    acRef.current = nextAircraft;
    missionRoutesRef.current = Array.from(missionsRef.current.values())
      .filter(m => m.routeWaypoints)
      .map(m => ({
        key: m.localKey, swarmId: m.routeSwarmId ?? m.swarmId, waypoints: m.routeWaypoints,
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
      }))
      .concat(groundProfileRoutesRef.current, groundLoiterRoutesRef.current, twinRoutesRef.current);
    const ids = nextAircraft.map(ac => ac.id).sort((a, b) => String(a).localeCompare(String(b))).join(",");
    if (ids !== fleetIdsRef.current) {
      fleetIdsRef.current = ids;
      setFleetVersion(v => v + 1);
    }
    notify();
  }, [notify]);

  // Cleans up bookkeeping for a mission whose socket closed (naturally
  // finished, or disconnected). Keep its last position briefly for a stable
  // UI handoff, then reclaim every unowned aircraft and sample timestamp.
  // Ids already redirected away to a different mission are left alone.
  const handleMissionSocketClosed = useCallback((localKey) => {
    const meta = missionsRef.current.get(localKey);
    if (!meta) return;
    meta.dispatchedIdSet.forEach(id => {
      if (missionOwnerRef.current.get(id) === localKey) {
        missionOwnerRef.current.delete(id);
        staleAircraftSinceRef.current.set(id, Date.now());
      }
    });
    missionsRef.current.delete(localKey);
    recomputeWsStatus();
    recombine();
  }, [recomputeWsStatus, recombine]);

  useEffect(() => {
    const purgeStaleAircraft = () => {
      const cutoff = Date.now() - STALE_AIRCRAFT_RETENTION_MS;
      let changed = false;
      for (const [id, disconnectedAt] of staleAircraftSinceRef.current) {
        if (disconnectedAt > cutoff || missionOwnerRef.current.has(id)) continue;
        staleAircraftSinceRef.current.delete(id);
        lastBlackboxSampleAtRef.current.delete(id);
        changed = missionByIdRef.current.delete(id) || changed;
      }
      if (changed) recombine();
    };
    const timer = setInterval(purgeStaleAircraft, 60_000);
    return () => clearInterval(timer);
  }, [recombine]);

  // localKey: which mission this batch of decoded frames belongs to — no
  // need to search for it, each mission's onMessages closure already knows.
  const handleMavlinkMessages = useCallback((localKey, messages) => {
    const meta = missionsRef.current.get(localKey);
    if (!meta) return; // mission was torn down in the meantime

    if (!meta.handedOff) {
      meta.handedOff = true;
      meta.dispatchedIdSet.forEach(id => {
        missionOwnerRef.current.set(id, localKey);
        staleAircraftSinceRef.current.delete(id);
      });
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
      // FEET (UnitDetailsPanel.jsx and related detail views assume this, no conversion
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
    const poll = async () => {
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

      const alarmResults = await Promise.all(metasWithMission.map(async (meta) => {
        try {
          const alarms = await fetchMissionAlarms(meta.missionId, DEFAULT_API_BASE_URL);
          return alarms.map(a => ({
            ...a,
            aircraftId: meta.originalAircraft[a.aircraftId - 1]?.id ?? a.aircraftId,
          }));
        } catch {
          return []; // mission may have been torn down in the meantime — skip silently
        }
      }));

      const missionSummaries = await Promise.all(metasWithMission.map(async (meta) => {
        try {
          const extra = await fetchMissionTelemetryExtra(meta.missionId, DEFAULT_API_BASE_URL);
          for (const a of extra.aircraft ?? []) {
            const realId = meta.originalAircraft[a.aircraftId - 1]?.id;
            const ac = realId != null ? missionByIdRef.current.get(realId) : null;
            if (!ac) continue;
            ac.riskScore = a.riskScore;
            ac.riskLevel = riskLevelFromScore(a.riskScore);
            ac.batteryMinutesRemaining = a.batteryMinutesRemaining;
            ac.fuelRangeKm = a.fuelRangeKm;
          }
          return {
            id: meta.localKey,
            target: meta.goal,
            aircraftIds: [...meta.dispatchedIdSet],
            aircraftCount: meta.dispatchedIdSet.size,
            progress: extra.mission?.progress ?? 0,
            etaSeconds: extra.mission?.etaSeconds ?? null,
            status: extra.mission?.status ?? "ACTIVE",
            commandStatus: null,
          };
        } catch {
          return null;
        }
      }));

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

    poll();
    const timer = setInterval(poll, ALARM_POLL_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [active, notify, pushAlert]);

  // Single choke point every command dispatches through. points: array of
  // [lat,lon] (or [lat,lon,alt], alt ignored — see MISSION_REQUEST_ALTITUDE)
  // waypoints, goal = last point, via-points = the rest; null when
  // orbitRadiusMeters is set (circular loiter has no drawn path). Returns
  // {ok, acknowledged, error?} so callers (useRouteTool.js's existing
  // `if (result?.ok === false) notify(result.error)` pattern) keep working.
  const dispatchToBackend = useCallback(async (points, selectedIds, formationMode, orbitOptions = null) => {
    const pendingIds = allPendingIds();
    const liveRedirectSources = new Map(); // aircraftId -> ownerMeta
    const idleSelected = [];
    const liveSelected = [];

    for (const rawId of selectedIds ?? []) {
      const numericId = Number(rawId);
      if (Number.isFinite(numericId) && pendingIds.has(numericId)) {
        const ownerKey = missionOwnerRef.current.get(numericId);
        const ownerMeta = ownerKey != null ? missionsRef.current.get(ownerKey) : null;
        const liveAc = missionByIdRef.current.get(numericId);
        if (!ownerMeta || !liveAc) continue; // owning mission hasn't handed off yet — neither idle nor redirectable
        liveSelected.push({
          id: numericId, name: liveAc.name, tailNumber: liveAc.tailNumber,
          assignedGcsId: liveAc.assignedGcsId ?? null, startPosition: liveAc.currentCoords,
          heading: liveAc.heading, speed: liveAc.speed, altitudeMslFt: liveAc.altitudeMslFt,
          backendSwarmId: liveAc.backendSwarmId ?? liveAc.fleetConfig?.backendSwarmId ?? null,
        });
        liveRedirectSources.set(numericId, ownerMeta);
        continue;
      }

      const configured = resolveConfiguredAircraft(rawId, fleetStoreRef.current);
      if (!configured) { pushAlert(`Aircraft ${rawId} is not configured in the Fleet.`, "warning"); continue; }
      if (configured.properties?.enabled === false) {
        pushAlert(`${configured.properties?.name || rawId} is disabled.`, "warning");
        continue;
      }
      const groundState = groundStatesRef.current.get(String(configured.id))
        ?? groundStatesRef.current.get(String(configured.properties?.systemId ?? ""));
      const groundPosition = groundState?.position;
      let systemId = Number.isFinite(configured.properties?.systemId) ? configured.properties.systemId : null;
      const lastTelemetry = systemId != null ? missionByIdRef.current.get(systemId) : null;
      const hasGroundPosition = Number.isFinite(groundPosition?.lat) && Number.isFinite(groundPosition?.lon);
      const hasTelemetryPosition = Array.isArray(lastTelemetry?.currentCoords)
        && Number.isFinite(lastTelemetry.currentCoords[0])
        && Number.isFinite(lastTelemetry.currentCoords[1]);
      // A fresh ground operation wins while the aircraft is parked, taxiing,
      // or taking off. Once it has left the static ground model, retain the
      // last real telemetry position rather than snapping back to its takeoff
      // departure point or its Fleet configuration.
      const phaseContinuesInFlight = ["AIRBORNE_LOITER", "LOITERING", "EXECUTING_COMMAND"].includes(groundState?.phase);
      const useGroundPosition = hasGroundPosition
        && (!hasTelemetryPosition || !phaseContinuesInFlight);
      const operationalPosition = useGroundPosition
        ? [groundPosition.lat, groundPosition.lon]
        : hasTelemetryPosition
          ? lastTelemetry.currentCoords
          : hasGroundPosition
            ? [groundPosition.lat, groundPosition.lon]
            : configured.position;
      const startAltitudeMsl = useGroundPosition && Number.isFinite(groundPosition?.alt) && groundPosition.alt > 0
        ? groundPosition.alt
        : hasTelemetryPosition && Number.isFinite(lastTelemetry?.altitudeMslFt)
          ? lastTelemetry.altitudeMslFt / FEET_PER_METER
          : Number.isFinite(groundPosition?.alt) && groundPosition.alt > 0
            ? groundPosition.alt
            : null;
      if (!Array.isArray(operationalPosition) || !Number.isFinite(operationalPosition[0]) || !Number.isFinite(operationalPosition[1])) {
        pushAlert(`${configured.properties?.name || rawId} has no operational position configured — set one before dispatch.`, "warning");
        continue;
      }
      if (systemId == null) {
        systemId = findFreeSystemId(fleetStoreRef.current);
        if (systemId == null) { pushAlert("No free MAVLink system id (1-255) available to assign.", "danger"); continue; }
        fleetStoreRef.current.update(configured.id, { properties: { systemId } });
      }
      idleSelected.push({
        id: systemId,
        name: configured.properties?.name || configured.id,
        tailNumber: configured.properties?.callsign || configured.id,
        assignedGcsId: configured.properties?.assignedGcsId ?? null,
        startPosition: operationalPosition,
        startAltitudeMsl,
        // Keep the ground lifecycle identity even when live telemetry is the
        // visual source. A loiter redirect must plan from the latest ground
        // position and then release the ground twin to EXECUTING_COMMAND.
        groundPhase: hasGroundPosition ? groundState?.phase ?? null : null,
        operationalSource: useGroundPosition ? "ground" : hasTelemetryPosition ? "telemetry" : "configured",
        groundAircraftId: hasGroundPosition ? String(configured.id) : null,
        backendSwarmId: configured.properties?.backendSwarmId ?? null,
      });
    }

    const selected = [...idleSelected, ...liveSelected];
    if (selected.length === 0) {
      if (selectedIds?.size > 0) {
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
    // Every point defaults to "AGL 0" (right at the ground here, let the
    // backend's own terrain-based safe-altitude clamp pick something safe) —
    // formalizes what sending alt=0 already implicitly meant (see
    // models.py#GeoPoint.alt_reference). Overridden below only for an
    // explicit-altitude loiter.
    const leaderStartAltitudeMsl = Number.isFinite(leader.startAltitudeMsl)
      ? leader.startAltitudeMsl
      : leaderLiveState && Number.isFinite(leaderLiveState.altitudeMslFt)
        ? leaderLiveState.altitudeMslFt / FEET_PER_METER
        : null;
    const defaultAltSpec = Number.isFinite(leaderStartAltitudeMsl)
      ? { alt: leaderStartAltitudeMsl, alt_reference: "MSL" }
      : { alt: MISSION_REQUEST_ALTITUDE, alt_reference: "AGL" };
    const continuityKinematics = !leaderLiveState && Number.isFinite(leaderStartAltitudeMsl)
      && (["AIRBORNE_LOITER", "LOITERING"].includes(leader.groundPhase) || leader.operationalSource === "telemetry")
      ? { hold_altitude_msl: leaderStartAltitudeMsl, center_formation_on_route: true }
      : {};
    let goal, viaPoints, orbitCenter = null, entrancePoint = null, orbitAltSpec = defaultAltSpec;
    const radiusMeters = orbitOptions?.radiusMeters ?? null;
    if (radiusMeters != null) {
      orbitCenter = orbitOptions.center ?? leader.startPosition;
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
      const dLat = leader.startPosition[0] - orbitCenter[0];
      const dLon = (leader.startPosition[1] - orbitCenter[1]) * cosLat;
      const approachLen = Math.hypot(dLat, dLon);
      const [unitLat, unitLon] = approachLen > 1e-6 ? [dLat / approachLen, dLon / approachLen] : [1, 0];
      entrancePoint = [
        orbitCenter[0] + (radiusMeters / metersPerDegLat) * unitLat,
        orbitCenter[1] + (radiusMeters / (metersPerDegLat * cosLat)) * unitLon,
      ];
      goal = entrancePoint;
      viaPoints = [];
    } else {
      goal = points[points.length - 1];
      viaPoints = points.slice(0, -1);
    }

    const backendFormation = toBackendFormationName(formationMode);
    // Restricted zones are safety constraints, not a visual optimisation.
    // Sending every valid restricted zone prevents a large polygon that spans
    // the route corridor but has no vertex inside the old bounding-box filter
    // from silently disappearing before it reaches the backend planner.
    const restrictedAreas = restrictedAreasFromDrawings(drawingsRef?.current);

    const missionSwarmId = MISSION_SWARM_ID_BASE + (++missionSwarmCounterRef.current);
    // The mission-dispatch id is internal telemetry bookkeeping. A route for
    // an operator-created swarm instead carries that swarm's canonical id so
    // AircraftLayer and MissionRouteLayer resolve the same colour.
    const selectedBackendSwarmIds = new Set(selected.map(aircraft => aircraft.backendSwarmId).filter(Boolean));
    const routeSwarmId = selectedBackendSwarmIds.size === 1 ? [...selectedBackendSwarmIds][0] : null;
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
      localKey, missionId: null, originalAircraft: selected, dispatchedIdSet,
      swarmId: missionSwarmId, routeSwarmId,
      socket: null, abortController, handedOff: false, status: WS_STATUS.CONNECTING,
      // viaPoints: the SPARSE points this mission was actually dispatched
      // with (as opposed to routeWaypoints below — the backend's dense,
      // terrain-resampled polyline, render-only). Kept so "Edit Route" has
      // something meaningful to show/mutate instead of hundreds of
      // resampled points (see resolveSelectionMission/getMissionRouteForEdit).
      goal, viaPoints, formationMode, orbitCenter, entrancePoint,
    };
    missionsRef.current.set(localKey, meta);
    recomputeWsStatus();
    recombine();

    try {
      const { missionId } = await planMission({
        start: { lat: leader.startPosition[0], lon: leader.startPosition[1], ...defaultAltSpec },
        goal: { lat: goal[0], lon: goal[1], ...orbitAltSpec },
        waypoints: viaPoints.length > 0 ? viaPoints.map(([lat, lon]) => ({ lat, lon, ...defaultAltSpec })) : null,
        formation: backendFormation,
        N: selected.length,
        restricted_areas: restrictedAreas,
        orbit_center: orbitCenter ? { lat: orbitCenter[0], lon: orbitCenter[1], ...orbitAltSpec } : null,
        orbit_radius_m: orbitCenter ? radiusMeters : null,
        ...liveKinematics, ...continuityKinematics,
      }, DEFAULT_API_BASE_URL);

      if (!missionsRef.current.has(localKey)) return { ok: false, acknowledged: false, error: "Dispatch canceled." };
      const loiteringGroundAircraftIds = idleSelected
        .filter(aircraft => aircraft.groundPhase === "LOITERING" && aircraft.groundAircraftId)
        .map(aircraft => aircraft.groundAircraftId);
      if (loiteringGroundAircraftIds.length > 0) {
        // UI/digital-twin state transition only. The route has already been
        // accepted; an observability bridge failure must not reject it.
        engageGroundAircraftCommand({ aircraft_ids: loiteringGroundAircraftIds, command_label: orbitCenter ? "LOITER" : "ROUTE" }, DEFAULT_API_BASE_URL)
          .catch(error => pushAlert(`Mission accepted, but ground state update was delayed: ${error.message}`, "warning"));
      }
      meta.missionId = missionId;

      await waitForMissionReady(missionId, DEFAULT_API_BASE_URL, { signal: abortController.signal });
      if (!missionsRef.current.has(localKey)) return { ok: false, acknowledged: false, error: "Dispatch canceled." };

      const socket = createMissionSocket(missionId, DEFAULT_WS_BASE_URL, {
        onMessages: (messages) => handleMavlinkMessages(localKey, messages),
        onClose: () => handleMissionSocketClosed(localKey),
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
        if (remainingSysids.length === 0) continue;
        reformMission(ownerMeta.missionId, {
          aircraft_ids: remainingSysids,
          formation: toBackendFormationName(ownerMeta.formationMode),
        }, DEFAULT_API_BASE_URL).catch(() => {});
      }

      // A fully redirected source mission has no browser-owned aircraft left.
      // Stop its backend loop too; otherwise an abandoned loiter remains live
      // forever even though its frames are no longer rendered.
      for (const ownerMeta of new Set(liveRedirectSources.values())) {
        if (!ownerMeta.missionId || ownerMeta.dispatchedIdSet.size !== 0) continue;
        cancelMission(ownerMeta.missionId, DEFAULT_API_BASE_URL).catch(() => {});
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
  }, [allPendingIds, pushAlert, recomputeWsStatus, recombine, handleMavlinkMessages, handleMissionSocketClosed]);

  const sendToTarget = useCallback((coordinate, selectedIds, formationMode) => {
    const lat = Number(coordinate?.[0]);
    const lon = Number(coordinate?.[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Go to target requires a valid coordinate." });
    }
    return dispatchToBackend([[lat, lon]], selectedIds, formationMode);
  }, [dispatchToBackend]);

  const sendRoute = useCallback((waypoints, selectedIds, formationMode) => {
    if (!Array.isArray(waypoints) || waypoints.length === 0) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Route assignment requires at least one waypoint." });
    }
    return dispatchToBackend(waypoints, selectedIds, formationMode);
  }, [dispatchToBackend]);

  const sendLoiter = useCallback((options, selectedIds, formationMode) => {
    if (options?.mode === "FREEFORM") {
      const waypoints = options.waypoints;
      if (!Array.isArray(waypoints) || waypoints.length < 2) {
        return Promise.resolve({ ok: false, acknowledged: false, error: "Freeform loiter requires at least two waypoints." });
      }
      // No "loop forever" concept on the backend beyond a circular orbit —
      // flies the closed loop once (see header comment).
      return dispatchToBackend([...waypoints, waypoints[0]], selectedIds, formationMode);
    }
    const radiusMeters = Number(options?.radiusMeters);
    if (!Number.isFinite(radiusMeters) || radiusMeters <= 0) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Circular loiter requires a positive radius." });
    }
    // center/altitude/altitudeReference are optional — set anywhere on the
    // map (e.g. the double-click "Loiter Here" menu), not just around the
    // selected aircraft's own current position. See dispatchToBackend's own
    // comment on how the entrance point is derived from these.
    return dispatchToBackend(null, selectedIds, formationMode, {
      radiusMeters,
      center: Array.isArray(options?.center) ? options.center : null,
      altitude: Number.isFinite(options?.altitude) ? options.altitude : null,
      altitudeReference: options?.altitudeReference ?? "AGL",
    });
  }, [dispatchToBackend]);

  const stopLoiter = useCallback((selectedIds) => {
    const liveIds = [...(selectedIds ?? [])].map(Number).filter(id => missionByIdRef.current.has(id));
    if (liveIds.length === 0) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "No currently-flying aircraft in selection to redirect." });
    }
    // Each aircraft has a different "current position" goal — cannot be
    // batched into a single shared-goal mission.
    return Promise.all(liveIds.map(id => {
      const ac = missionByIdRef.current.get(id);
      return dispatchToBackend([ac.currentCoords], new Set([id]), "NONE");
    })).then(results => {
      const failed = results.filter(r => r?.ok === false);
      if (failed.length > 0) return { ok: false, acknowledged: true, error: failed.map(f => f.error).join("; ") };
      return { ok: true, acknowledged: true };
    });
  }, [dispatchToBackend]);

  const sendRTB = useCallback((selectedIds) => {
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
    return Promise.all([...groups].map(([gcsId, ids]) => {
      const gcs = fleetStoreRef.current.getById(gcsId);
      if (!Array.isArray(gcs?.position)) {
        pushAlert(`RTB: GCS ${gcsId} has no position configured.`, "warning");
        return Promise.resolve({ ok: false, acknowledged: false, error: `GCS ${gcsId} has no position.` });
      }
      return dispatchToBackend([gcs.position], ids, "NONE");
    })).then(results => {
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
    return dispatchToBackend(null, resolved.aircraftIds, formationMode ?? resolved.meta.formationMode, {
      radiusMeters: HOLD_RADIUS_M,
      center: leaderAc.currentCoords,
      altitude,
      altitudeReference: "MSL",
    });
  }, [dispatchToBackend, resolveSelectionMission]);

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
    target: true, route: true, rtb: true, loiter: true, editRoute: true, hold: true,
    swarmManagement: false, reason: "",
  }), []);

  return useMemo(() => ({
    acRef, subscribe, syncGroundAircraftStates, syncSimulationState, blackboxRef, alertLogRef,
    missionsRef: derivedMissionsRef,
    weatherRef, centerOfMassRef, missionRoutesRef, alarmsRef,
    sendToTarget, sendRoute, sendLoiter, stopLoiter, sendRTB, sendHold,
    getMissionRouteForEdit,
    fleetVersion, wsStatus,
    telemetryUrl: DEFAULT_WS_BASE_URL,
    commandCapabilities,
    mavlinkSupport: MAVLINK_SUPPORT,
  }), [subscribe, syncGroundAircraftStates, syncSimulationState, sendToTarget, sendRoute, sendLoiter, stopLoiter, sendRTB, sendHold, getMissionRouteForEdit, fleetVersion, wsStatus, commandCapabilities]);
}
