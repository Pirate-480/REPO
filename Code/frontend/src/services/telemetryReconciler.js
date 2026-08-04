import { metersToFeet } from "../engine/units.js";
import { makeAircraftName, makeTailNumber } from "./TelemetryData.js";
import { detectCollisionsGrid } from "../engine/spatialGrid.js";
import { TELEMETRY_CONFIG } from "../config/index.js";

const DEFAULT_TRAIL_POINT_LIMIT = 600;
const MIN_TRAIL_DISTANCE_METERS = TELEMETRY_CONFIG.trail.minDistanceMeters;
const STATIONARY_POSITION_TOLERANCE_METERS = TELEMETRY_CONFIG.trail.stationaryPositionToleranceMeters;
const STATIONARY_ALTITUDE_TOLERANCE_FEET = TELEMETRY_CONFIG.trail.stationaryAltitudeToleranceFeet;
const MAX_TRAIL_SAMPLE_GAP_MS = TELEMETRY_CONFIG.trail.maxSampleGapMs;
const COLLISION_HORIZONTAL_METERS = TELEMETRY_CONFIG.collision.horizontalMeters;
const COLLISION_VERTICAL_METERS = TELEMETRY_CONFIG.collision.verticalMeters;
const DEGREES_PER_METER = 1 / 111_320;

export const STALE_TIMEOUT_MS = TELEMETRY_CONFIG.staleTimeoutMs;
export const TRAIL_MAX = clampInteger(
  Number(import.meta.env.VITE_TRAIL_POINT_LIMIT),
  20,
  5000,
  DEFAULT_TRAIL_POINT_LIMIT,
);

function clampInteger(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function finite(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function validLatitude(value) {
  return Number.isFinite(value) && value >= -90 && value <= 90;
}

function validLongitude(value) {
  return Number.isFinite(value) && value >= -180 && value <= 180;
}

function normalizeHeading(value) {
  if (!Number.isFinite(value) || value === 655.35 || value === 36000) return null;
  return ((value % 360) + 360) % 360;
}

function messageTimestamp(message) {
  for (const field of ["timeUnixUsec", "timeUsec", "usec", "timeBootMs"]) {
    if (message?.[field] != null) return { field, value: String(message[field]) };
  }
  return null;
}

function setPrioritized(update, field, value, source, priority, sourceTime) {
  if (!Number.isFinite(value)) return;
  const priorityField = `_${field}Priority`;
  if ((update[priorityField] ?? Number.NEGATIVE_INFINITY) > priority) return;
  update[field] = value;
  update[priorityField] = priority;
  update[`${field}Source`] = source;
  update[`${field}SourceTimestamp`] = sourceTime;
}

function haversineMeters(a, b) {
  const lat1 = a[0] * Math.PI / 180;
  const lat2 = b[0] * Math.PI / 180;
  const dLat = lat2 - lat1;
  const dLon = (b[1] - a[1]) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6_371_008.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

function createTrailRing() {
  return {
    buffer: Array.from({ length: TRAIL_MAX }),
    cursor: 0,
    count: 0,
    cachedLinear: null,
    lastPoint: null,
    lastSampleAt: 0,
  };
}

function pushTrailPoint(ring, point, now) {
  if (ring.lastPoint) {
    const moved = haversineMeters(ring.lastPoint, point);
    if (moved < MIN_TRAIL_DISTANCE_METERS && now - ring.lastSampleAt < MAX_TRAIL_SAMPLE_GAP_MS) return;
  }
  ring.buffer[ring.cursor] = point;
  ring.cursor = (ring.cursor + 1) % TRAIL_MAX;
  if (ring.count < TRAIL_MAX) ring.count += 1;
  ring.cachedLinear = null;
  ring.lastPoint = point;
  ring.lastSampleAt = now;
}

function materializeTrail(ring) {
  if (ring.cachedLinear) return ring.cachedLinear;
  const start = ring.count < TRAIL_MAX ? 0 : ring.cursor;
  ring.cachedLinear = Array.from(
    { length: ring.count },
    (_, index) => ring.buffer[(start + index) % TRAIL_MAX],
  );
  return ring.cachedLinear;
}

function attachTrail(ac, ring) {
  Object.defineProperty(ac, "_trailRing", {
    value: ring,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(ac, "trail", {
    enumerable: true,
    configurable: true,
    get: () => materializeTrail(ac._trailRing),
  });
}

function makeAircraft(sysid, now) {
  const ac = {
    id: sysid,
    systemId: sysid,
    componentIds: [],
    swarmId: null,
    name: makeAircraftName(sysid - 1),
    tailNumber: makeTailNumber(sysid - 1),
    origin: null,
    currentCoords: null,
    waypoints: [],
    speed: null,
    airspeed: null,
    climbRate: null,
    altitude: null,
    altitudeMslFt: null,
    altitudeEllipsoidFt: null,
    relativeAltitudeFt: null,
    pitch: null,
    roll: null,
    heading: null,
    yaw: null,
    battery: null,
    batteryTimeRemainingSeconds: null,
    batteryVoltageV: null,
    batteryCurrentA: null,
    fuel: null,
    signalStrength: null,
    signalRssiRaw: null,
    packetDropRatePercent: null,
    riskScore: null,
    riskLevel: null,
    moving: false,
    landedState: null,
    rtb: false,
    geofenceAlert: false,
    collisionAlert: false,
    selected: false,
    currentTask: null,
    telemetryProtocol: "MAVLink",
    lastTelemetryAt: now,
  };
  attachTrail(ac, createTrailRing());
  return ac;
}

function ensureUpdate(updates, sysid) {
  let update = updates.get(sysid);
  if (!update) {
    update = { sysid, componentIds: new Set(), hasPosition: false };
    updates.set(sysid, update);
  }
  return update;
}

function setPosition(update, lat, lon, options = {}) {
  if (!validLatitude(lat) || !validLongitude(lon)) return;
  update.currentCoords = [lat, lon];
  update.hasPosition = true;
  setPrioritized(
    update,
    "altitudeMslFt",
    options.altitudeMslFt,
    options.altitudeSource,
    options.altitudePriority ?? 0,
    options.sourceTimestamp,
  );
  if (Number.isFinite(options.altitudeEllipsoidFt)) update.altitudeEllipsoidFt = options.altitudeEllipsoidFt;
  if (Number.isFinite(options.relativeAltitudeFt)) update.relativeAltitudeFt = options.relativeAltitudeFt;
  if (Number.isFinite(options.speedKmh)) update.speed = options.speedKmh;
  if (Number.isFinite(options.climbRateMps)) update.climbRate = options.climbRateMps;
  const heading = normalizeHeading(options.headingDeg);
  if (heading != null) update.heading = heading;
}

function collectUpdates(frames) {
  const updates = new Map();
  for (const frame of frames) {
    if (!Number.isInteger(frame.sysid) || frame.sysid <= 0 || frame.sysid >= 255) continue;
    const update = ensureUpdate(updates, frame.sysid);
    update.componentIds.add(frame.compid);
    update.protocolVersion = frame.version;
    update.signed = Boolean(frame.signed);
    update.signatureVerified = Boolean(frame.signatureVerified);
    const message = frame.message;
    const sourceTime = messageTimestamp(message);

    switch (frame.messageName) {
      case "GLOBAL_POSITION_INT":
        setPosition(update, message.lat / 1e7, message.lon / 1e7, {
          altitudeMslFt: metersToFeet(message.alt / 1000),
          relativeAltitudeFt: metersToFeet(message.relativeAlt / 1000),
          speedKmh: Math.hypot(message.vx, message.vy) / 100 * 3.6,
          climbRateMps: -message.vz / 100,
          headingDeg: message.hdg === 65535 ? null : message.hdg / 100,
          altitudeSource: "MAVLink GLOBAL_POSITION_INT.alt",
          altitudePriority: 30,
          sourceTimestamp: sourceTime,
        });
        break;
      case "GPS_RAW_INT":
      case "GPS2_RAW":
        if (message.altEllipsoid && message.altEllipsoid !== 0) {
          update.altitudeEllipsoidFt = metersToFeet(message.altEllipsoid / 1000);
        }
        if (!update.hasPosition) {
          setPosition(update, message.lat / 1e7, message.lon / 1e7, {
            altitudeMslFt: metersToFeet(message.alt / 1000),
            altitudeEllipsoidFt: update.altitudeEllipsoidFt,
            speedKmh: message.vel === 65535 ? null : message.vel / 100 * 3.6,
            headingDeg: message.cog === 65535 ? null : message.cog / 100,
            altitudeSource: `MAVLink ${frame.messageName}.alt`,
            altitudePriority: 20,
            sourceTimestamp: sourceTime,
          });
        }
        update.gpsFixType = finite(message.fixType);
        update.satellitesVisible = message.satellitesVisible === 255 ? null : finite(message.satellitesVisible);
        break;
      case "ATTITUDE":
        update.roll = Number.isFinite(message.roll) ? message.roll * 180 / Math.PI : null;
        update.pitch = Number.isFinite(message.pitch) ? message.pitch * 180 / Math.PI : null;
        update.yaw = Number.isFinite(message.yaw) ? message.yaw * 180 / Math.PI : null;
        if (update.heading == null) update.heading = normalizeHeading(update.yaw);
        break;
      case "VFR_HUD":
        if (Number.isFinite(message.groundspeed)) update.speed = message.groundspeed * 3.6;
        if (Number.isFinite(message.airspeed) && message.airspeed >= 0) update.airspeed = message.airspeed * 3.6;
        setPrioritized(update, "altitudeMslFt", metersToFeet(message.alt), "MAVLink VFR_HUD.alt", 10, sourceTime);
        if (Number.isFinite(message.climb)) update.climbRate = message.climb;
        if (update.heading == null) update.heading = normalizeHeading(message.heading);
        break;
      case "ALTITUDE":
        setPrioritized(update, "altitudeMslFt", metersToFeet(message.altitudeAmsl), "MAVLink ALTITUDE.altitudeAmsl", 40, sourceTime);
        if (Number.isFinite(message.altitudeRelative)) update.relativeAltitudeFt = metersToFeet(message.altitudeRelative);
        if (Number.isFinite(message.altitudeTerrain)) update.terrainAltitudeFt = metersToFeet(message.altitudeTerrain);
        if (Number.isFinite(message.bottomClearance)) update.bottomClearanceFt = metersToFeet(message.bottomClearance);
        break;
      case "SYS_STATUS":
        if (message.batteryRemaining >= 0) update.battery = message.batteryRemaining;
        if (message.voltageBattery !== 65535) update.batteryVoltageV = message.voltageBattery / 1000;
        if (message.currentBattery !== -1) update.batteryCurrentA = message.currentBattery / 100;
        update.packetDropRatePercent = message.dropRateComm / 100;
        break;
      case "BATTERY_STATUS":
        if (message.batteryRemaining >= 0) update.battery = message.batteryRemaining;
        if (message.timeRemaining >= 0) update.batteryTimeRemainingSeconds = message.timeRemaining;
        if (message.currentBattery !== -1) update.batteryCurrentA = message.currentBattery / 100;
        break;
      case "RADIO_STATUS":
        update.signalRssiRaw = finite(message.rssi);
        update.signalStrength = Number.isFinite(message.rssi)
          ? Math.round(Math.max(0, Math.min(100, message.rssi / 254 * 100)))
          : null;
        break;
      case "EXTENDED_SYS_STATE":
        update.landedState = finite(message.landedState);
        break;
      default:
        break;
    }
  }
  return updates;
}

/** Merge decoded MAVLink messages into stable aircraft objects. */
export function mergeMavlinkMessages(state, frames, lastSeenAt, now = Date.now()) {
  if (!Array.isArray(frames)) throw new TypeError("MAVLink frame batch must be an array");
  const updates = collectUpdates(frames);

  for (const update of updates.values()) {
    let ac = state.get(update.sysid);
    if (!ac && !update.hasPosition) continue;
    if (!ac) {
      ac = makeAircraft(update.sysid, now);
      state.set(update.sysid, ac);
    }

    lastSeenAt.set(update.sysid, now);
    ac.lastTelemetryAt = now;
    ac.componentIds = [...new Set([...ac.componentIds, ...update.componentIds])].sort((a, b) => a - b);
    ac.mavlinkVersion = update.protocolVersion ?? ac.mavlinkVersion;
    ac.signedTelemetry = update.signed ?? ac.signedTelemetry ?? false;
    ac.signatureVerified = update.signatureVerified ?? ac.signatureVerified ?? false;
    const previousAltitudeMslFt = ac.altitudeMslFt;
    const previousAltitudeSource = ac.altitudeMslFtSource;
    const previousAltitudeSourceTimestamp = ac.altitudeMslFtSourceTimestamp;

    for (const [key, value] of Object.entries(update)) {
      if (["sysid", "componentIds", "hasPosition", "protocolVersion", "signed", "signatureVerified"].includes(key)
          || key.startsWith("_")) continue;
      if (value !== undefined) ac[key] = value;
    }

    if (update.currentCoords) {
      const previousCoords = ac.currentCoords;
      const reportedSpeed = finite(update.speed ?? ac.speed);
      const reportedLandedState = update.landedState ?? ac.landedState;
      const stationary = reportedLandedState === 1 || (reportedSpeed != null && reportedSpeed < 1);
      const positionJitter = previousCoords
        ? haversineMeters(previousCoords, update.currentCoords)
        : Number.POSITIVE_INFINITY;
      ac.currentCoords = stationary && positionJitter < STATIONARY_POSITION_TOLERANCE_METERS
        ? previousCoords
        : update.currentCoords;
      pushTrailPoint(ac._trailRing, [
        ac.currentCoords[0],
        ac.currentCoords[1],
        ac.altitudeMslFt,
        ac.altitudeEllipsoidFt,
      ], now);
    }
    const stationaryVertical = ac.landedState === 1
      || ((finite(ac.speed) ?? 0) < 1 && Math.abs(finite(ac.climbRate) ?? 0) < 0.3);
    if (stationaryVertical
        && Number.isFinite(update.altitudeMslFt)
        && Number.isFinite(previousAltitudeMslFt)
        && Math.abs(update.altitudeMslFt - previousAltitudeMslFt) < STATIONARY_ALTITUDE_TOLERANCE_FEET) {
      ac.altitudeMslFt = previousAltitudeMslFt;
      ac.altitudeMslFtSource = previousAltitudeSource;
      ac.altitudeMslFtSourceTimestamp = previousAltitudeSourceTimestamp;
    }
    ac.altitudeState = {
      msl: Number.isFinite(ac.altitudeMslFt) ? {
        valueFeet: ac.altitudeMslFt,
        datum: "EGM96_MSL",
        source: ac.altitudeMslFtSource ?? null,
        sourceTimestamp: ac.altitudeMslFtSourceTimestamp ?? null,
        receivedAt: now,
      } : null,
      ellipsoid: Number.isFinite(ac.altitudeEllipsoidFt) ? {
        valueFeet: ac.altitudeEllipsoidFt,
        datum: "WGS84_ELLIPSOID",
        source: "MAVLink GPS_RAW_INT.altEllipsoid",
        receivedAt: now,
      } : null,
      relative: Number.isFinite(ac.relativeAltitudeFt) ? {
        valueFeet: ac.relativeAltitudeFt,
        datum: "RELATIVE_TO_HOME",
        source: "MAVLink GLOBAL_POSITION_INT.relativeAlt",
        receivedAt: now,
      } : null,
    };
    ac.altitude = ac.altitudeMslFt;
    const speed = finite(ac.speed);
    ac.moving = ac.landedState === 1 ? false : speed != null && speed >= 1;
    ac.currentTask = ac.moving ? "EN_ROUTE" : "IDLE";
  }

  for (const [id] of state) {
    const lastSeen = lastSeenAt.get(id) ?? now;
    if (now - lastSeen <= STALE_TIMEOUT_MS) continue;
    lastSeenAt.delete(id);
    state.delete(id);
  }

  return state;
}

export function applyOperationalDetection(list, onAlert = () => {}) {
  for (const ac of list) ac.collisionAlert = false;
  const positioned = list.filter(ac => Array.isArray(ac.currentCoords));
  const pairs = detectCollisionsGrid(positioned, COLLISION_HORIZONTAL_METERS * DEGREES_PER_METER);
  const byId = new Map(positioned.map(ac => [ac.id, ac]));

  for (const [idA, idB] of pairs) {
    const a = byId.get(idA);
    const b = byId.get(idB);
    if (!a || !b) continue;
    const aAlt = finite(a.altitudeMslFt);
    const bAlt = finite(b.altitudeMslFt);
    if (aAlt != null && bAlt != null) {
      const verticalMeters = Math.abs(aAlt - bAlt) / 3.280839895;
      if (verticalMeters >= COLLISION_VERTICAL_METERS) continue;
    }
    a.collisionAlert = true;
    b.collisionAlert = true;
    onAlert(`COL:${idA}-${idB}`, `CRITICAL PROXIMITY - ${a.name} / ${b.name}`, "danger");
  }
  return list;
}
