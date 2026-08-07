// engine/fleetReconciliation.js
// Merges operator-configured Fleet aircraft (store/fleetStore.js, type
// "aircraft") with live MAVLink-derived aircraft (services/operationalState.js's
// aircraftById, surfaced as engine.acRef.current) into the ONE array every
// consumer (AircraftLayer, sidebar, popups, useSelection) renders from — see
// hooks/useFleetAwareEngine.js for how this plugs into the existing engine
// object without touching useTelemetrySocket.js's hot 30Hz path.
//
// Object-identity discipline (this is the part that makes it safe to run on
// every telemetry tick without breaking selection): telemetryReconciler.js's
// mergeMavlinkMessages mutates the SAME aircraft object in place across ticks
// for a given sysid (confirmed: `let ac = state.get(sysid); ... ac[key] =
// value`), and hooks/useSelection.js relies on exactly that — it stamps
// `.selected` directly onto whatever object currently sits in aircraftRef.
// So a "connected" (configured + live) aircraft is handled by MUTATING the
// live object in place with the configured overlay (never replacing it), and
// a "configured-only" (no live telemetry yet) aircraft is a synthetic object
// CACHED by configured-record id + updatedAt, only rebuilt when that specific
// record actually changes — both paths preserve stable identity so
// useSelection's in-place `.selected` mutation keeps working every tick.
//
// Configured aircraft "properties" shape (free-form, all optional):
//   systemId              — MAVLink system id (1-255) to reconcile against.
//                            Unset = configured-only, never expects telemetry.
//   name, callsign, aircraftType, platformCategory, model, notes
//   heading, safetyRadiusMeters, minSeparationMeters, maxSpeedKmh, maxAltitudeM
//   commSource, telemetrySource, capabilityProfile, payload
//   assignedGcsId, assignedStartZoneId, swarmId
//   enabled                — false = disabled, excluded from the active fleet.
//   autoCreated             — true if implicitly created to hold a relationship
//                             (e.g. swarm membership) for telemetry that had no
//                             prior Fleet configuration record.
//   initialAltitudeM        — used only for the configured-only synthetic entry.
//
// Merged aircraft carry these additional fields:
//   fleetStatus  — "CONFIGURED" | "AWAITING_TELEMETRY" | "CONNECTED"
//                  | "UNCONFIGURED" | "DISABLED"
//   fleetConfig  — the configured record's raw properties, or null.
//   fleetEntityId — the fleetStore record id backing this aircraft, or null.

// Real flight phases (flight_state.py, surfaced via GET /plan/telemetry-
// extra — see useBackendTelemetryEngine.js's poll merge) that count as
// physically off the ground. GROUNDED/TAXIING are deliberately excluded.
const AIRBORNE_FLIGHT_STATES = new Set(["TAKING_OFF", "AIRBORNE", "CLIMBING", "LOITERING", "DIVING"]);

// "Airborne" for ground-ops/staging-count purposes. Prefers the backend's
// real flight phase when available (a connected-but-still-GROUNDED aircraft
// — e.g. mid-taxi, or parked with telemetry already live — must NOT count as
// airborne here). Falls back to the old telemetry-presence heuristic
// (CONNECTED/UNCONFIGURED) for aircraft that never get a flightState at all
// (the mock/MAVLink engine doesn't track flight phase — see
// hooks/useTelemetrySocket.js) — mirrors SidePanel.jsx's own (previously
// duplicated, now centralized here) "GCS" ground-ops isAirborne predicate —
// NOT the map-rendering filter (see isMapVisibleAircraft below): a parked/
// staged aircraft is still shown on the map, just not counted as "airborne"
// in the ground-ops summary.
export function isAirborneAircraft(ac) {
  if (ac?.flightState != null) return AIRBORNE_FLIGHT_STATES.has(ac.flightState);
  return ac?.fleetStatus === "CONNECTED" || ac?.fleetStatus === "UNCONFIGURED";
}

// Human-readable flight-phase label for aircraft detail panels/timeline task
// text. Returns null when no real flightState is known (mock/MAVLink engine)
// so callers can fall back to their own moving/rtb-based heuristic instead of
// showing a phase that was never actually tracked.
const FLIGHT_STATE_LABELS = {
  GROUNDED: "GROUNDED",
  TAXIING: "TAXIING",
  TAKING_OFF: "TAKING OFF",
  AIRBORNE: "AIRBORNE",
  CLIMBING: "CLIMBING",
  LOITERING: "LOITERING",
  DIVING: "DIVING",
};

export function flightPhaseLabel(ac) {
  // RTB is a command, not a flight_state.py phase — FOLLOW_ROUTE/GOTO_*/RTB
  // all settle to the SAME "AIRBORNE" phase (see flight_state.py's
  // _TRANSITIONS table), so the active command has to be checked FIRST to
  // tell an ordinary route from an active return-to-base.
  if (ac?.activeCommandType === "RTB") return "RETURNING TO BASE";
  if (ac?.flightState) return FLIGHT_STATE_LABELS[ac.flightState] ?? ac.flightState;
  return null;
}

// Map-rendering filter: every fleetStatus gets drawn at its currentCoords
// (CONFIGURED/AWAITING_TELEMETRY show parked at their assigned start-zone/
// ground position — see buildConfiguredOnlyAircraft — so the operator can see
// their staged fleet before any mission dispatches) EXCEPT "enabled: false"
// records (buildDisabledAircraft) — those are the operator's explicit "take
// this airframe out of the active fleet" and must not appear anywhere on the
// map, parked or otherwise.
export function isMapVisibleAircraft(ac) {
  return ac?.fleetStatus !== "DISABLED";
}

const RELATIONSHIP_FIELDS = ["assignedGcsId", "assignedStartZoneId", "swarmId"];
const LIMIT_FIELDS = ["safetyRadiusMeters", "minSeparationMeters", "maxSpeedKmh", "maxAltitudeM"];

function applyFleetOverlay(liveAc, configured) {
  const props = configured.properties || {};
  if (props.name) liveAc.name = props.name;
  if (props.callsign) liveAc.tailNumber = props.callsign;
  for (const field of RELATIONSHIP_FIELDS) {
    liveAc[field] = props[field] ?? null;
  }
  for (const field of LIMIT_FIELDS) {
    liveAc[field] = Number.isFinite(props[field]) ? props[field] : null;
  }
  liveAc.fleetStatus = "CONNECTED";
  liveAc.fleetConfig = props;
  liveAc.fleetEntityId = configured.id;
  return liveAc;
}

function tagUnconfigured(liveAc) {
  if (liveAc.fleetStatus === "UNCONFIGURED" && liveAc.fleetConfig === null) return liveAc;
  liveAc.fleetStatus = "UNCONFIGURED";
  liveAc.fleetConfig = null;
  liveAc.fleetEntityId = null;
  return liveAc;
}

function buildConfiguredOnlyAircraft(configured, systemId) {
  const props = configured.properties || {};
  const [lat, lng] = configured.position ?? [null, null];
  return {
    // A systemId, once assigned, IS the aircraft's id — same value the
    // record will carry once live telemetry connects (see
    // applyFleetOverlay, which never changes a live aircraft's own .id) —
    // so id stays stable across CONFIGURED/AWAITING_TELEMETRY/CONNECTED
    // transitions instead of changing when the operator merely assigns a
    // systemId or telemetry arrives/drops. Only a record with NO systemId
    // (a pure planning entry that could never receive telemetry or a
    // command) falls back to the fleetStore record id.
    id: systemId ?? configured.id,
    fleetEntityId: configured.id,
    systemId,
    componentIds: [],
    swarmId: props.swarmId ?? null,
    assignedGcsId: props.assignedGcsId ?? null,
    assignedStartZoneId: props.assignedStartZoneId ?? null,
    name: props.name || configured.id.toUpperCase(),
    tailNumber: props.callsign || configured.id.toUpperCase(),
    aircraftType: props.aircraftType ?? null,
    origin: null,
    currentCoords: Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null,
    waypoints: [],
    speed: null, airspeed: null, climbRate: null,
    altitude: props.initialAltitudeM ?? null,
    altitudeMslFt: null, altitudeEllipsoidFt: null, relativeAltitudeFt: null,
    pitch: null, roll: null, heading: props.heading ?? null, yaw: null,
    battery: null, batteryTimeRemainingSeconds: null, batteryVoltageV: null, batteryCurrentA: null,
    fuel: null, signalStrength: null, signalRssiRaw: null, packetDropRatePercent: null,
    riskScore: null, riskLevel: null,
    moving: false, landedState: null, rtb: false,
    geofenceAlert: false, collisionAlert: false, selected: false,
    currentTask: null, telemetryProtocol: null, lastTelemetryAt: null,
    trail: [],
    safetyRadiusMeters: Number.isFinite(props.safetyRadiusMeters) ? props.safetyRadiusMeters : null,
    minSeparationMeters: Number.isFinite(props.minSeparationMeters) ? props.minSeparationMeters : null,
    maxSpeedKmh: Number.isFinite(props.maxSpeedKmh) ? props.maxSpeedKmh : null,
    maxAltitudeM: Number.isFinite(props.maxAltitudeM) ? props.maxAltitudeM : null,
    fleetStatus: systemId != null ? "AWAITING_TELEMETRY" : "CONFIGURED",
    fleetConfig: props,
  };
}

function buildDisabledAircraft(configured) {
  const base = buildConfiguredOnlyAircraft(configured, null);
  base.fleetStatus = "DISABLED";
  return base;
}

/**
 * @param {Array} configuredAircraft  fleetStore.getByType("aircraft") records
 * @param {Array} liveAircraft        engine.acRef.current (telemetry-derived)
 * @param {Map}   synthCache          caller-owned Map<configuredId, builtObject>,
 *                                    used to keep configured-only entries
 *                                    identity-stable across calls when unchanged.
 * @returns {Array} merged aircraft array (live objects mutated in place; new
 *                   array wrapper only — see header comment for why this is safe)
 */
export function mergeFleetAircraft(configuredAircraft, liveAircraft, synthCache = new Map()) {
  const liveBySystemId = new Map(liveAircraft.map(ac => [ac.id, ac]));
  const consumedSystemIds = new Set();
  const seenConfiguredIds = new Set();
  const merged = [];

  for (const configured of configuredAircraft) {
    seenConfiguredIds.add(configured.id);
    const props = configured.properties || {};
    if (props.enabled === false) {
      const cacheKey = `disabled:${configured.id}`;
      let cached = synthCache.get(cacheKey);
      if (!cached || cached.__updatedAt !== configured.updatedAt) {
        cached = buildDisabledAircraft(configured);
        cached.__updatedAt = configured.updatedAt;
        synthCache.set(cacheKey, cached);
      }
      merged.push(cached);
      continue;
    }

    const systemId = Number.isFinite(props.systemId) ? props.systemId : null;
    const live = systemId != null ? liveBySystemId.get(systemId) : null;
    if (live) {
      consumedSystemIds.add(systemId);
      merged.push(applyFleetOverlay(live, configured));
      continue;
    }

    let cached = synthCache.get(configured.id);
    if (!cached || cached.__updatedAt !== configured.updatedAt) {
      cached = buildConfiguredOnlyAircraft(configured, systemId);
      cached.__updatedAt = configured.updatedAt;
      synthCache.set(configured.id, cached);
    }
    merged.push(cached);
  }

  for (const key of synthCache.keys()) {
    const configuredId = key.startsWith("disabled:") ? key.slice(9) : key;
    if (!seenConfiguredIds.has(configuredId)) synthCache.delete(key);
  }

  for (const live of liveAircraft) {
    if (!consumedSystemIds.has(live.id)) merged.push(tagUnconfigured(live));
  }

  return merged;
}
