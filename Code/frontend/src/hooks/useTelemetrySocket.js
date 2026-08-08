import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createTelemetrySocket, WS_STATUS } from "../services/TelemetrySocket.js";
import { applyOperationalDetection } from "../services/telemetryReconciler.js";
import { MAVLINK_DIALECT_SUPPORT } from "../services/mavlinkDecoder.js";
import { createMavlinkCommandClient } from "../services/mavlinkCommandClient.js";
import { createOperationalState } from "../services/operationalState.js";
import { degToCompass } from "../services/TelemetryData.js";
import { TELEMETRY_CONFIG } from "../config/index.js";
import { createConsoleLogger } from "@proxy/consoleLogger.js";
import {
  MavCmd,
  MavDoRepositionFlags,
  MavFrame,
} from "mavlink-mappings/dist/lib/common.js";

const ALERT_COOLDOWN_MS = TELEMETRY_CONFIG.mock.alertCooldownMs;
const ALERT_LOG_MAX = TELEMETRY_CONFIG.blackbox.alertLogMax;
const BLACKBOX_RECORD_MAX = TELEMETRY_CONFIG.blackbox.recordMax;
// Shared verbatim with useBackendTelemetryEngine.js's identical constant —
// see config/index.js's TELEMETRY_BLACKBOX_LIMITS comment for why this is
// bounded but generous, not just uncapped or capped as small as ALERT_LOG_MAX.
const BLACKBOX_ALERT_MAX = TELEMETRY_CONFIG.blackbox.alertMax;
const BLACKBOX_SAMPLE_INTERVAL_MS = TELEMETRY_CONFIG.blackbox.sampleIntervalMs;
const DEFAULT_WS_URL = import.meta.env.VITE_TELEMETRY_WS_URL || "ws://127.0.0.1:8765";
const COMMANDS_CONFIGURED = import.meta.env.VITE_MAVLINK_COMMANDS_ENABLED === "true";
const GCS_SYSTEM_ID = Number(import.meta.env.VITE_GCS_SYSTEM_ID) || 254;
const GCS_COMPONENT_ID = Number(import.meta.env.VITE_GCS_COMPONENT_ID) || 190;
const FEET_PER_METER = 3.280839895;
const logger = createConsoleLogger("frontend", "telemetry");
const CONNECTION_LOGS = Object.freeze({
  [WS_STATUS.CONNECTING]: Object.freeze({
    level: "info",
    event: "connection.connecting",
    message: "The MAVLink telemetry connection is opening.",
  }),
  [WS_STATUS.OPEN]: Object.freeze({
    level: "info",
    event: "connection.opened",
    message: "The MAVLink telemetry connection is open.",
  }),
  [WS_STATUS.RECONNECTING]: Object.freeze({
    level: "warning",
    event: "connection.reconnecting",
    message: "The MAVLink telemetry connection was interrupted and will retry.",
  }),
  [WS_STATUS.CLOSED]: Object.freeze({
    level: "info",
    event: "connection.closed",
    message: "The MAVLink telemetry connection is closed.",
  }),
  [WS_STATUS.FAILED]: Object.freeze({
    level: "error",
    event: "connection.failed",
    message: "The MAVLink telemetry connection failed.",
  }),
});

function logConnectionStatus(status) {
  const diagnostic = CONNECTION_LOGS[status];
  if (!diagnostic) return;
  logger[diagnostic.level](diagnostic.event, diagnostic.message, { status });
}

function commandUnavailableReason(wsStatus) {
  if (!COMMANDS_CONFIGURED) {
    return "Set VITE_MAVLINK_COMMANDS_ENABLED=true to authorize acknowledged flight commands.";
  }
  if (wsStatus !== WS_STATUS.OPEN) return "The MAVLink command transport is not connected.";
  return null;
}

function makeBlackbox() {
  return { startTime: Date.now(), records: [], alerts: [], aircraftStats: {} };
}

function updateWeatherFromFrames(weatherRef, frames) {
  for (const frame of frames) {
    const message = frame.message;
    if (frame.messageName === "WIND_COV") {
      const north = Number(message.windX);
      const east = Number(message.windY);
      if (!Number.isFinite(north) || !Number.isFinite(east)) continue;
      const speedMps = Math.hypot(north, east);
      const direction = (Math.atan2(east, north) * 180 / Math.PI + 360) % 360;
      weatherRef.current = {
        dir: degToCompass(direction),
        degree: direction,
        speed: speedMps * 3.6,
        verticalSpeedMps: Number.isFinite(message.windZ) ? Number(message.windZ) : null,
        source: "MAVLink WIND_COV",
      };
    } else if (frame.messageName === "WIND") {
      const direction = Number(message.direction);
      const speedMps = Number(message.speed);
      if (!Number.isFinite(direction) || !Number.isFinite(speedMps)) continue;
      weatherRef.current = {
        dir: degToCompass(direction),
        degree: direction,
        speed: speedMps * 3.6,
        verticalSpeedMps: Number.isFinite(message.speedZ) ? Number(message.speedZ) : null,
        source: "MAVLink WIND",
      };
    }
  }
}

function updateSequenceStats(sequenceByLinkRef, linkStatsRef, frames) {
  for (const frame of frames) {
    const key = `${frame.sysid}:${frame.compid}`;
    const previous = sequenceByLinkRef.current.get(key);
    if (previous != null) {
      const expected = (previous + 1) & 0xff;
      const lost = (frame.sequence - expected + 256) & 0xff;
      if (lost > 0 && lost < 128) linkStatsRef.current.droppedPackets += lost;
    }
    sequenceByLinkRef.current.set(key, frame.sequence);
    linkStatsRef.current.receivedPackets += 1;
    linkStatsRef.current.protocolVersion = Math.max(
      linkStatsRef.current.protocolVersion ?? 0,
      frame.version,
    );
  }
}

export function useTelemetrySocket(active = true) {
  const acRef = useRef([]);
  const operationalStateRef = useRef(null);
  if (!operationalStateRef.current) operationalStateRef.current = createOperationalState();
  const listenersRef = useRef(new Set());
  const blackboxRef = useRef(makeBlackbox());
  const alertLogRef = useRef([]);
  const cooldownsRef = useRef({});
  const missionsRef = useRef([]);
  const operationalEventsRef = useRef(operationalStateRef.current.events);
  const weatherRef = useRef({ dir: null, degree: null, speed: null, source: null });
  const centerOfMassRef = useRef(null);
  const socketRef = useRef(null);
  const lastBlackboxSampleAtRef = useRef(new Map());
  const sequenceByLinkRef = useRef(new Map());
  const linkStatsRef = useRef({ receivedPackets: 0, droppedPackets: 0, protocolVersion: null });
  const commandClientRef = useRef(null);
  const commandEventHandlerRef = useRef(() => {});
  const [wsStatus, setWsStatus] = useState(WS_STATUS.IDLE);
  const [fleetVersion, setFleetVersion] = useState(0);
  const fleetIdsRef = useRef("");

  if (!commandClientRef.current) {
    commandClientRef.current = createMavlinkCommandClient({
      send: bytes => socketRef.current?.send(bytes) ?? false,
      systemId: GCS_SYSTEM_ID,
      componentId: GCS_COMPONENT_ID,
      onEvent: event => commandEventHandlerRef.current(event),
    });
  }

  const notify = useCallback((event) => {
    listenersRef.current.forEach(listener => listener(event));
  }, []);

  const subscribe = useCallback((listener) => {
    listenersRef.current.add(listener);
    return () => listenersRef.current.delete(listener);
  }, []);

  const publishOperationalSnapshot = useCallback((eventType = "operational-state") => {
    const state = operationalStateRef.current;
    acRef.current = Array.from(state.aircraftById.values());
    missionsRef.current = state.getMissions();
    operationalEventsRef.current = state.events;
    const fleetIds = acRef.current.map(ac => ac.id).sort((a, b) => a - b).join(",");
    if (fleetIds !== fleetIdsRef.current) {
      fleetIdsRef.current = fleetIds;
      setFleetVersion(version => version + 1);
    }
    notify({ type: eventType, timestamp: Date.now() });
  }, [notify]);

  commandEventHandlerRef.current = event => {
    operationalStateRef.current.applyCommandLifecycle(event);
    publishOperationalSnapshot("command-state");
  };

  const safeAlert = useCallback((key, msg, type = "warning") => {
    const now = Date.now();
    if (cooldownsRef.current[key] && now - cooldownsRef.current[key] < ALERT_COOLDOWN_MS) return;
    cooldownsRef.current[key] = now;
    const entry = {
      id: `${key}:${now}`,
      key,
      msg,
      type,
      timestamp: now,
      time: new Date(now).toLocaleTimeString("en-GB", { hour12: false }),
      source: "MAVLink",
    };
    const alerts = blackboxRef.current.alerts;
    alerts.push(entry);
    if (alerts.length > BLACKBOX_ALERT_MAX) alerts.splice(0, alerts.length - BLACKBOX_ALERT_MAX);
    alertLogRef.current = [...alertLogRef.current, entry].slice(-ALERT_LOG_MAX);
    notify({ type: "alert", alert: entry });
  }, [notify]);

  const captureBlackbox = useCallback((aircraft, now) => {
    const records = blackboxRef.current.records;
    for (const ac of aircraft) {
      const lastSampleAt = lastBlackboxSampleAtRef.current.get(ac.id) ?? 0;
      if (now - lastSampleAt < BLACKBOX_SAMPLE_INTERVAL_MS) continue;
      lastBlackboxSampleAtRef.current.set(ac.id, now);
      records.push({
        t: now,
        id: ac.id,
        lat: ac.currentCoords?.[0] ?? null,
        lng: ac.currentCoords?.[1] ?? null,
        spd: ac.speed ?? null,
        altMslFt: ac.altitudeMslFt ?? null,
        altEllipsoidFt: ac.altitudeEllipsoidFt ?? null,
        battery: ac.battery ?? null,
        rssi: ac.signalRssiRaw ?? null,
        heading: ac.heading ?? null,
        protocolVersion: ac.mavlinkVersion ?? null,
      });
    }
    if (records.length > BLACKBOX_RECORD_MAX) {
      records.splice(0, records.length - BLACKBOX_RECORD_MAX);
    }
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    const state = operationalStateRef.current;
    let processedOperationalEvents = state.events.length;
    const socket = createTelemetrySocket(DEFAULT_WS_URL, {
      onMessages: (frames) => {
        try {
          const now = Date.now();
          commandClientRef.current.handleFrames(frames);
          updateSequenceStats(sequenceByLinkRef, linkStatsRef, frames);
          updateWeatherFromFrames(weatherRef, frames);
          state.reconcileFrames(frames, now);
          const aircraft = applyOperationalDetection(
            Array.from(state.aircraftById.values()),
            safeAlert,
          );
          acRef.current = aircraft;
          missionsRef.current = state.getMissions();
          operationalEventsRef.current = state.events;
          captureBlackbox(aircraft, now);

          for (const event of state.events.slice(processedOperationalEvents)) {
            if (event.type === "ROUTE_DEVIATION") {
              safeAlert(
                `ROUTE_DEVIATION:${event.aircraftId}:${event.newValue}`,
                `Route ${String(event.newValue).toLowerCase()}: UNIT-${String(event.aircraftId).padStart(3, "0")} is ${Math.round(event.crossTrackErrorMeters)} m off route.`,
                event.severity === "critical" ? "danger" : "warning",
              );
            }
          }
          processedOperationalEvents = state.events.length;

          if (frames.some(frame => frame.signed && !frame.signatureVerified)) {
            safeAlert(
              "MAVLINK_SIGNATURE_UNVERIFIED",
              "Signed MAVLink telemetry received; packet signatures are not verified by the browser transport.",
              "warning",
            );
          }

          publishOperationalSnapshot("telemetry");
        } catch (error) {
          logger.error(
            "batch.rejected",
            "A MAVLink telemetry batch was rejected.",
            {
              frameCount: Array.isArray(frames) ? frames.length : null,
              receivedType: frames === null ? "null" : typeof frames,
              websocketUrl: DEFAULT_WS_URL,
              error,
            },
          );
          safeAlert("MAVLINK_BATCH_REJECTED", `MAVLink batch rejected: ${error.message}`, "danger");
        }
      },
      onStatusChange: status => {
        logConnectionStatus(status);
        state.setConnectionState(status);
        setWsStatus(status);
        publishOperationalSnapshot("connection-state");
      },
    });
    socketRef.current = socket;
    socket.connect();
    const staleTimer = setInterval(() => {
      state.refresh(Date.now());
      publishOperationalSnapshot("telemetry-age");
    }, TELEMETRY_CONFIG.mock.staleRefreshIntervalMs);
    return () => {
      clearInterval(staleTimer);
      commandClientRef.current.cancelAll("MAVLink connection closed");
      socket.disconnect();
      socketRef.current = null;
    };
  }, [active, captureBlackbox, publishOperationalSnapshot, safeAlert]);

  const commandCapabilities = useMemo(() => {
    const reason = commandUnavailableReason(wsStatus);
    const available = reason == null;
    return Object.freeze({
      target: available,
      route: available,
      rtb: available,
      loiter: available,
      dive: false,
      leaveSwarm: false,
      taxi: false,
      takeoff: false,
      climb: false,
      joinSwarm: false,
      reform: false,
      landing: false,
      swarmManagement: false,
      reason: reason ?? "MAVLink does not standardize swarm membership management, an Immediate Dive, a Reform, a Leave/Join Swarm, or Taxi/Takeoff/Climb/Landing commands.",
    });
  }, [wsStatus]);

  const unsupportedCommand = useCallback((action, reason = commandCapabilities.reason) => {
    const message = `${action} unavailable: ${reason}`;
    safeAlert(`COMMAND_UNAVAILABLE:${action}`, message, "warning");
    return { ok: false, acknowledged: false, error: message };
  }, [commandCapabilities.reason, safeAlert]);

  const aircraftForSystem = useCallback((systemId) =>
    operationalStateRef.current.aircraftById.get(Number(systemId)), []);
  const componentForSystem = useCallback((systemId) => {
    const componentIds = aircraftForSystem(systemId)?.componentIds ?? [];
    return componentIds.includes(1) ? 1 : componentIds[0] ?? 1;
  }, [aircraftForSystem]);
  const relativeAltitudeMeters = useCallback((systemId) => {
    const feet = Number(aircraftForSystem(systemId)?.relativeAltitudeFt);
    return Number.isFinite(feet) ? feet / FEET_PER_METER : Number.NaN;
  }, [aircraftForSystem]);

  const executeForSelection = useCallback(async (action, selectedIds, operation) => {
    const unavailable = commandUnavailableReason(wsStatus);
    if (unavailable) return unsupportedCommand(action, unavailable);
    const targetSystems = [...(selectedIds ?? [])]
      .map(Number)
      .filter(systemId => Number.isInteger(systemId) && systemId > 0 && systemId < 256);
    if (targetSystems.length === 0) {
      return { ok: false, acknowledged: false, error: `${action} requires at least one selected aircraft.` };
    }

    const settled = await Promise.allSettled(targetSystems.map(operation));
    const failures = settled.flatMap((result, index) => {
      if (result.status === "rejected") return [`SYS-${targetSystems[index]}: ${result.reason?.message ?? result.reason}`];
      if (result.value?.ok === false) return [`SYS-${targetSystems[index]}: ${result.value.resultName ?? "rejected"}`];
      return [];
    });
    if (failures.length > 0) {
      const error = `${action} was not accepted by every aircraft. ${failures.join("; ")}`;
      safeAlert(`COMMAND_REJECTED:${action}`, error, "danger");
      return { ok: false, acknowledged: true, error, results: settled };
    }
    return { ok: true, acknowledged: true, results: settled.map(result => result.value) };
  }, [safeAlert, unsupportedCommand, wsStatus]);

  const sendToTarget = useCallback((coordinate, selectedIds) => {
    const latitude = Number(coordinate?.[0]);
    const longitude = Number(coordinate?.[1]);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Go to target requires a valid coordinate." });
    }
    return executeForSelection("Go to target", selectedIds, systemId =>
      commandClientRef.current.sendCommandInt({
        targetSystem: systemId,
        targetComponent: componentForSystem(systemId),
        frame: MavFrame.GLOBAL_RELATIVE_ALT_INT,
        command: MavCmd.DO_REPOSITION,
        parameters: [
          -1,
          MavDoRepositionFlags.CHANGE_MODE,
          0,
          Number.NaN,
          Math.round(latitude * 1e7),
          Math.round(longitude * 1e7),
          relativeAltitudeMeters(systemId),
        ],
      }));
  }, [componentForSystem, executeForSelection, relativeAltitudeMeters]);

  const uploadRoute = useCallback((waypoints, selectedIds, { closeLoop = false } = {}) => {
    if (!Array.isArray(waypoints) || waypoints.length < 2) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Route assignment requires at least two waypoints." });
    }
    const routePoints = closeLoop ? [...waypoints, waypoints[0]] : waypoints;
    return executeForSelection(closeLoop ? "Freeform loiter" : "Route assignment", selectedIds, async systemId => {
      const altitudeMeters = relativeAltitudeMeters(systemId);
      const items = routePoints.map(point => ({
        latitude: Number(point[0]),
        longitude: Number(point[1]),
        altitudeMeters: Number.isFinite(Number(point[2])) ? Number(point[2]) : altitudeMeters,
        frame: MavFrame.GLOBAL_RELATIVE_ALT_INT,
        command: MavCmd.NAV_WAYPOINT,
      }));
      operationalStateRef.current.registerMissionUpload(systemId, items, {
        missionType: 0,
      });
      publishOperationalSnapshot("mission-state");
      const upload = await commandClientRef.current.uploadMission({
        targetSystem: systemId,
        targetComponent: componentForSystem(systemId),
        items,
      });
      if (!upload.ok) return upload;
      return commandClientRef.current.sendCommandLong({
        targetSystem: systemId,
        targetComponent: componentForSystem(systemId),
        command: MavCmd.MISSION_START,
        parameters: [0, items.length - 1, 0, 0, 0, 0, 0],
      });
    });
  }, [componentForSystem, executeForSelection, publishOperationalSnapshot, relativeAltitudeMeters]);

  const sendRoute = useCallback((waypoints, selectedIds) =>
    uploadRoute(waypoints, selectedIds), [uploadRoute]);

  const sendRTB = useCallback((selectedIds) =>
    executeForSelection("Return to base", selectedIds, systemId =>
      commandClientRef.current.sendCommandLong({
        targetSystem: systemId,
        targetComponent: componentForSystem(systemId),
        command: MavCmd.NAV_RETURN_TO_LAUNCH,
      })), [componentForSystem, executeForSelection]);

  const sendLoiter = useCallback((options, selectedIds) => {
    if (options?.mode === "FREEFORM") return uploadRoute(options.waypoints, selectedIds, { closeLoop: true });
    const radiusMeters = Number(options?.radiusMeters);
    if (!Number.isFinite(radiusMeters) || radiusMeters <= 0) {
      return Promise.resolve({ ok: false, acknowledged: false, error: "Circular loiter requires a positive radius." });
    }
    return executeForSelection("Circular loiter", selectedIds, systemId => {
      const aircraft = aircraftForSystem(systemId);
      const [latitude, longitude] = aircraft?.currentCoords ?? [];
      return commandClientRef.current.sendCommandInt({
        targetSystem: systemId,
        targetComponent: componentForSystem(systemId),
        frame: MavFrame.GLOBAL_RELATIVE_ALT_INT,
        command: MavCmd.DO_ORBIT,
        parameters: [
          radiusMeters,
          Number.NaN,
          0,
          0,
          Number.isFinite(latitude) ? Math.round(latitude * 1e7) : 0x7fffffff,
          Number.isFinite(longitude) ? Math.round(longitude * 1e7) : 0x7fffffff,
          relativeAltitudeMeters(systemId),
        ],
      });
    });
  }, [aircraftForSystem, componentForSystem, executeForSelection, relativeAltitudeMeters, uploadRoute]);

  const stopLoiter = useCallback((selectedIds) =>
    executeForSelection("Stop loiter", selectedIds, systemId => {
      const aircraft = aircraftForSystem(systemId);
      const [latitude, longitude] = aircraft?.currentCoords ?? [];
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        return Promise.reject(new Error("Current aircraft position is unavailable"));
      }
      return commandClientRef.current.sendCommandInt({
        targetSystem: systemId,
        targetComponent: componentForSystem(systemId),
        frame: MavFrame.GLOBAL_RELATIVE_ALT_INT,
        command: MavCmd.DO_REPOSITION,
        parameters: [
          -1,
          MavDoRepositionFlags.CHANGE_MODE,
          0,
          Number.NaN,
          Math.round(latitude * 1e7),
          Math.round(longitude * 1e7),
          relativeAltitudeMeters(systemId),
        ],
      });
    }), [aircraftForSystem, componentForSystem, executeForSelection, relativeAltitudeMeters]);

  const swarmCommandUnavailableReason = "MAVLink does not standardize swarm membership management.";
  const disbandSwarm = useCallback(() => unsupportedCommand("Disband swarm", swarmCommandUnavailableReason), [unsupportedCommand]);
  const formSwarm = useCallback(() => unsupportedCommand("Create swarm", swarmCommandUnavailableReason), [unsupportedCommand]);
  const swapSwarmMembership = useCallback(() => unsupportedCommand("Swap swarm membership", swarmCommandUnavailableReason), [unsupportedCommand]);

  const clearTelemetryCache = useCallback(() => {
    operationalStateRef.current.clear();
    sequenceByLinkRef.current.clear();
    lastBlackboxSampleAtRef.current.clear();
    acRef.current = [];
    fleetIdsRef.current = "";
    setFleetVersion(version => version + 1);
    notify({ type: "telemetry-cleared" });
  }, [notify]);

  return useMemo(() => ({
    acRef,
    subscribe,
    blackboxRef,
    alertLogRef,
    missionsRef,
    operationalEventsRef,
    operationalStateRef,
    weatherRef,
    centerOfMassRef,
    linkStatsRef,
    sendToTarget,
    sendRoute,
    sendLoiter,
    stopLoiter,
    sendRTB,
    disbandSwarm,
    formSwarm,
    swapSwarmMembership,
    clearTelemetryCache,
    fleetVersion,
    wsStatus,
    telemetryUrl: DEFAULT_WS_URL,
    commandCapabilities,
    mavlinkSupport: MAVLINK_DIALECT_SUPPORT,
  }), [
    subscribe,
    sendToTarget,
    sendRoute,
    sendLoiter,
    stopLoiter,
    sendRTB,
    disbandSwarm,
    formSwarm,
    swapSwarmMembership,
    clearTelemetryCache,
    fleetVersion,
    wsStatus,
    commandCapabilities,
  ]);
}
