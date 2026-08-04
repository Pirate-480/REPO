import { MavCmd, MissionState } from "mavlink-mappings/dist/lib/common.js";
import { MavModeFlag } from "mavlink-mappings/dist/lib/minimal.js";
import { NAVIGATION_CONFIG, OPERATIONAL_STATE_CONFIG } from "../config/index.js";
import { calculateRouteAdherence, ROUTE_DEVIATION_LEVEL } from "../engine/routeAdherence.js";
import { mergeMavlinkMessages, STALE_TIMEOUT_MS } from "./telemetryReconciler.js";

const EVENT_LIMIT = OPERATIONAL_STATE_CONFIG.eventLimit;
const MAX_COMMAND_HISTORY = OPERATIONAL_STATE_CONFIG.maxCommandHistory;
const STALE_STATE_MS = Math.min(5000, STALE_TIMEOUT_MS - 1);
const TERMINAL_MISSION_STATES = new Set(["COMPLETED", "CANCELLED", "FAILED", "REJECTED"]);

export const OPERATIONAL_MISSION_STATUS = Object.freeze({
  DISCOVERED: "DISCOVERED",
  UPLOAD_REQUESTED: "UPLOAD_REQUESTED",
  UPLOADED: "UPLOADED",
  REJECTED: "REJECTED",
  START_REQUESTED: "START_REQUESTED",
  START_ACCEPTED: "START_ACCEPTED",
  ACTIVE: "ACTIVE",
  PAUSED: "PAUSED",
  COMPLETED: "COMPLETED",
  CANCELLED: "CANCELLED",
  FAILED: "FAILED",
});

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function sourceTimestamp(message) {
  for (const key of ["timeUnixUsec", "timeUsec", "usec", "timeBootMs"]) {
    if (message?.[key] == null) continue;
    return { field: key, value: String(message[key]) };
  }
  return null;
}

function normalizedWaypoint(point, index) {
  const latitude = finite(point?.latitude ?? point?.[0]);
  const longitude = finite(point?.longitude ?? point?.[1]);
  if (latitude == null || longitude == null) return null;
  return {
    id: point?.id ?? `WP-${index + 1}`,
    sequence: index,
    coordinate: [latitude, longitude],
    altitudeMeters: finite(point?.altitudeMeters ?? point?.[2]),
    altitudeDatum: point?.altitudeDatum ?? "RELATIVE_TO_HOME",
    acceptanceRadiusMeters: finite(point?.acceptanceRadiusMeters ?? point?.param2),
  };
}

function missionStatusFromMavlink(value) {
  switch (Number(value)) {
    case MissionState.ACTIVE: return OPERATIONAL_MISSION_STATUS.ACTIVE;
    case MissionState.PAUSED: return OPERATIONAL_MISSION_STATUS.PAUSED;
    case MissionState.COMPLETE: return OPERATIONAL_MISSION_STATUS.COMPLETED;
    case MissionState.NOT_STARTED: return OPERATIONAL_MISSION_STATUS.UPLOADED;
    case MissionState.NO_MISSION: return OPERATIONAL_MISSION_STATUS.CANCELLED;
    default: return null;
  }
}

function publicMission(mission) {
  const reachedSequences = [...mission.reachedSequences].sort((a, b) => a - b);
  const itemCount = mission.waypoints.length || mission.totalItems || 0;
  const explicitCompletedItems = reachedSequences.length > 0
    ? reachedSequences.length
    : Number.isInteger(mission.currentSequence) ? mission.currentSequence : 0;
  const progress = mission.status === OPERATIONAL_MISSION_STATUS.COMPLETED
    ? 1
    : itemCount > 0 ? Math.min(1, explicitCompletedItems / itemCount) : 0;
  return {
    ...mission,
    reachedSequences,
    aircraftIds: [mission.aircraftId],
    target: mission.waypoints.at(-1)?.coordinate ?? null,
    progress,
    progressAuthority: reachedSequences.length > 0
      ? "MAVLINK_MISSION_ITEM_REACHED"
      : Number.isInteger(mission.currentSequence) ? "MAVLINK_MISSION_CURRENT" : "UNAVAILABLE",
  };
}

export function activeMissionWaypoint(mission) {
  if (!mission || mission.status !== OPERATIONAL_MISSION_STATUS.ACTIVE) return null;
  const sequence = Number(mission.currentSequence);
  if (!Number.isInteger(sequence) || sequence < 0 || sequence >= mission.waypoints.length) return null;
  if (mission.reachedSequences.has(sequence)) return null;
  return mission.waypoints[sequence] ?? null;
}

export function createOperationalState(options = {}) {
  const aircraftById = new Map();
  const lastSeenAt = new Map();
  const vehicleMetadata = new Map();
  const missionsBySystem = new Map();
  const commandsById = new Map();
  const events = [];
  let eventSequence = 0;
  let missionSequence = 0;
  let connectionState = "IDLE";
  const thresholds = {
    warningMeters: options.routeDeviationWarningMeters
      ?? NAVIGATION_CONFIG.routeDeviationWarningMeters,
    criticalMeters: options.routeDeviationCriticalMeters
      ?? NAVIGATION_CONFIG.routeDeviationCriticalMeters,
    recoveryMeters: options.routeDeviationRecoveryMeters
      ?? NAVIGATION_CONFIG.routeDeviationRecoveryMeters,
  };

  const emit = (type, detail = {}, receivedAt = Date.now()) => {
    const event = {
      id: `OP-${receivedAt}-${++eventSequence}`,
      type,
      source: detail.source ?? "MAVLink",
      sourceTimestamp: detail.sourceTimestamp ?? null,
      receivedAt,
      timestamp: receivedAt,
      ...detail,
    };
    events.push(event);
    if (events.length > EVENT_LIMIT) events.splice(0, events.length - EVENT_LIMIT);
    return event;
  };

  const syncMissionToAircraft = (systemId) => {
    const aircraft = aircraftById.get(Number(systemId));
    const mission = missionsBySystem.get(Number(systemId));
    if (!aircraft) return;
    aircraft.mission = mission ?? null;
    aircraft.waypoints = mission?.waypoints.map(waypoint => waypoint.coordinate) ?? [];
    aircraft.currentTask = mission?.status === OPERATIONAL_MISSION_STATUS.ACTIVE
      ? "EN_ROUTE"
      : aircraft.moving ? "IN_FLIGHT" : "IDLE";
  };

  const setMissionStatus = (mission, status, receivedAt, detail = {}) => {
    if (!status || mission.status === status) return false;
    if (TERMINAL_MISSION_STATES.has(mission.status)
        && mission.remoteMissionId === detail.remoteMissionId) return false;
    const previousValue = mission.status;
    mission.status = status;
    mission.updatedAt = receivedAt;
    if (status === OPERATIONAL_MISSION_STATUS.ACTIVE && mission.startedAt == null) mission.startedAt = receivedAt;
    if (TERMINAL_MISSION_STATES.has(status)) mission.completedAt = receivedAt;
    emit(status === OPERATIONAL_MISSION_STATUS.COMPLETED ? "MISSION_COMPLETED" : "MISSION_STATUS_CHANGED", {
      aircraftId: mission.aircraftId,
      missionId: mission.id,
      previousValue,
      newValue: status,
      remoteMissionId: mission.remoteMissionId,
      ...detail,
    }, receivedAt);
    return true;
  };

  const ensureMission = (systemId, receivedAt, remoteMissionId = null) => {
    const numericSystemId = Number(systemId);
    let mission = missionsBySystem.get(numericSystemId);
    if (mission && remoteMissionId != null && mission.remoteMissionId != null
        && mission.remoteMissionId !== remoteMissionId) {
      setMissionStatus(mission, OPERATIONAL_MISSION_STATUS.CANCELLED, receivedAt, {
        reason: "MISSION_REPLACED",
        remoteMissionId: mission.remoteMissionId,
      });
      mission = null;
    }
    if (!mission) {
      mission = {
        id: `SYS-${numericSystemId}-MISSION-${++missionSequence}`,
        aircraftId: numericSystemId,
        remoteMissionId,
        status: OPERATIONAL_MISSION_STATUS.DISCOVERED,
        commandStatus: null,
        missionType: 0,
        missionMode: null,
        waypoints: [],
        currentSequence: null,
        reachedSequences: new Set(),
        totalItems: null,
        activeWaypoint: null,
        createdAt: receivedAt,
        updatedAt: receivedAt,
        startedAt: null,
        completedAt: null,
        source: "MAVLink",
        stateAuthority: "VEHICLE_REPORTED",
      };
      missionsBySystem.set(numericSystemId, mission);
      emit("MISSION_DISCOVERED", {
        aircraftId: numericSystemId,
        missionId: mission.id,
        remoteMissionId,
      }, receivedAt);
    }
    if (remoteMissionId != null) mission.remoteMissionId = remoteMissionId;
    return mission;
  };

  const refreshActiveWaypoint = mission => {
    mission.activeWaypoint = activeMissionWaypoint(mission);
    syncMissionToAircraft(mission.aircraftId);
  };

  const registerMissionUpload = (systemId, waypoints, detail = {}, receivedAt = Date.now()) => {
    const numericSystemId = Number(systemId);
    const previous = missionsBySystem.get(numericSystemId);
    if (previous && !TERMINAL_MISSION_STATES.has(previous.status)) {
      setMissionStatus(previous, OPERATIONAL_MISSION_STATUS.CANCELLED, receivedAt, {
        reason: "MISSION_REPLACED",
      });
    }
    const normalizedWaypoints = (waypoints ?? [])
      .map(normalizedWaypoint)
      .filter(Boolean);
    const mission = {
      id: detail.missionId ?? `SYS-${numericSystemId}-MISSION-${++missionSequence}`,
      aircraftId: numericSystemId,
      remoteMissionId: null,
      status: OPERATIONAL_MISSION_STATUS.UPLOAD_REQUESTED,
      commandStatus: "PENDING",
      missionType: detail.missionType ?? 0,
      missionMode: null,
      waypoints: normalizedWaypoints,
      currentSequence: null,
      reachedSequences: new Set(),
      totalItems: normalizedWaypoints.length,
      activeWaypoint: null,
      createdAt: receivedAt,
      updatedAt: receivedAt,
      startedAt: null,
      completedAt: null,
      source: "GCS_MISSION_UPLOAD",
      stateAuthority: "COMMAND_PENDING",
    };
    missionsBySystem.set(numericSystemId, mission);
    syncMissionToAircraft(numericSystemId);
    emit("MISSION_UPLOAD_REQUESTED", {
      aircraftId: numericSystemId,
      missionId: mission.id,
      waypointCount: normalizedWaypoints.length,
      commandId: detail.commandId ?? null,
    }, receivedAt);
    return mission;
  };

  const applyMissionFrame = (frame, receivedAt) => {
    const systemId = Number(frame.sysid);
    const message = frame.message ?? {};
    if (frame.messageName === "MISSION_CURRENT") {
      const remoteMissionId = finite(message.missionId);
      const mission = ensureMission(systemId, receivedAt, remoteMissionId && remoteMissionId > 0 ? remoteMissionId : null);
      const sequence = finite(message.seq);
      const reportedStatus = missionStatusFromMavlink(message.missionState);
      mission.totalItems = finite(message.total) ?? mission.totalItems;
      mission.missionMode = finite(message.missionMode);
      mission.stateAuthority = "MAVLINK_MISSION_CURRENT";
      if (reportedStatus) setMissionStatus(mission, reportedStatus, receivedAt, {
        remoteMissionId: mission.remoteMissionId,
        sourceTimestamp: sourceTimestamp(message),
      });
      if (Number.isInteger(sequence) && sequence >= 0) {
        const minimumSequence = mission.reachedSequences.size > 0
          ? Math.max(...mission.reachedSequences) + 1
          : 0;
        const nextSequence = Math.max(sequence, minimumSequence);
        if (mission.currentSequence !== nextSequence) {
          const previousValue = mission.currentSequence;
          mission.currentSequence = nextSequence;
          emit("MISSION_CURRENT_WAYPOINT_CHANGED", {
            aircraftId: systemId,
            missionId: mission.id,
            previousValue,
            newValue: nextSequence,
            waypointId: mission.waypoints[nextSequence]?.id ?? null,
            sourceTimestamp: sourceTimestamp(message),
          }, receivedAt);
        }
        if (!reportedStatus && mission.status === OPERATIONAL_MISSION_STATUS.START_ACCEPTED) {
          setMissionStatus(mission, OPERATIONAL_MISSION_STATUS.ACTIVE, receivedAt, {
            reason: "VEHICLE_REPORTED_CURRENT_ITEM",
          });
        }
      }
      refreshActiveWaypoint(mission);
    } else if (frame.messageName === "MISSION_ITEM_REACHED") {
      const sequence = finite(message.seq);
      if (!Number.isInteger(sequence) || sequence < 0) return;
      const mission = ensureMission(systemId, receivedAt);
      if (mission.reachedSequences.has(sequence)) return;
      mission.reachedSequences.add(sequence);
      mission.stateAuthority = "MAVLINK_MISSION_ITEM_REACHED";
      emit("WAYPOINT_REACHED", {
        aircraftId: systemId,
        missionId: mission.id,
        waypointSequence: sequence,
        waypointId: mission.waypoints[sequence]?.id ?? null,
        coordinates: mission.waypoints[sequence]?.coordinate ?? null,
        sourceTimestamp: sourceTimestamp(message),
      }, receivedAt);
      const nextSequence = sequence + 1;
      if (mission.currentSequence == null || mission.currentSequence <= sequence) {
        mission.currentSequence = nextSequence;
      }
      if (mission.waypoints.length > 0 && sequence >= mission.waypoints.length - 1) {
        setMissionStatus(mission, OPERATIONAL_MISSION_STATUS.COMPLETED, receivedAt, {
          reason: "FINAL_WAYPOINT_REACHED",
        });
      } else if (!TERMINAL_MISSION_STATES.has(mission.status)) {
        setMissionStatus(mission, OPERATIONAL_MISSION_STATUS.ACTIVE, receivedAt, {
          reason: "WAYPOINT_REACHED_REPORT",
        });
      }
      refreshActiveWaypoint(mission);
    }
  };

  const applyVehicleMetadataFrame = (frame, receivedAt) => {
    const systemId = Number(frame.sysid);
    let metadata = vehicleMetadata.get(systemId);
    if (!metadata) {
      metadata = {};
      vehicleMetadata.set(systemId, metadata);
    }
    const message = frame.message ?? {};
    if (frame.messageName === "HEARTBEAT") {
      metadata.armed = Boolean(Number(message.baseMode) & MavModeFlag.SAFETY_ARMED);
      metadata.flightMode = {
        customMode: finite(message.customMode),
        standardMode: metadata.flightMode?.standardMode ?? null,
        baseMode: finite(message.baseMode),
        systemStatus: finite(message.systemStatus),
        source: "MAVLink HEARTBEAT",
        receivedAt,
      };
      metadata.vehicleType = finite(message.type);
      metadata.autopilotType = finite(message.autopilot);
    } else if (frame.messageName === "CURRENT_MODE") {
      metadata.flightMode = {
        customMode: finite(message.customMode),
        intendedCustomMode: finite(message.intendedCustomMode),
        standardMode: finite(message.standardMode),
        baseMode: metadata.flightMode?.baseMode ?? null,
        systemStatus: metadata.flightMode?.systemStatus ?? null,
        source: "MAVLink CURRENT_MODE",
        receivedAt,
      };
    } else if (frame.messageName === "AUTOPILOT_VERSION") {
      metadata.capabilities = {
        bits: message.capabilities == null ? null : String(message.capabilities),
        flightSoftwareVersion: finite(message.flightSwVersion),
        middlewareSoftwareVersion: finite(message.middlewareSwVersion),
        osSoftwareVersion: finite(message.osSwVersion),
        boardVersion: finite(message.boardVersion),
        vendorId: finite(message.vendorId),
        productId: finite(message.productId),
        source: "MAVLink AUTOPILOT_VERSION",
        receivedAt,
      };
    } else if (frame.messageName === "NAV_CONTROLLER_OUTPUT") {
      metadata.navigation = {
        autopilotCrossTrackErrorMeters: finite(message.xtrackError),
        altitudeErrorMeters: finite(message.altError),
        airspeedErrorMetersPerSecond: finite(message.aspdError),
        targetBearingDegrees: finite(message.targetBearing),
        waypointDistanceMeters: finite(message.wpDist),
        source: "MAVLink NAV_CONTROLLER_OUTPUT",
        receivedAt,
      };
    } else {
      return;
    }
    metadata.lastSourceTimestamp = sourceTimestamp(message);
    metadata.lastReceivedAt = receivedAt;
  };

  const updateAircraftOperationalFields = (aircraft, receivedAt) => {
    const metadata = vehicleMetadata.get(aircraft.id) ?? {};
    const previousArmed = aircraft.armed;
    const previousMode = aircraft.flightMode?.standardMode ?? aircraft.flightMode?.customMode ?? null;
    if (metadata.armed != null) aircraft.armed = metadata.armed;
    if (metadata.flightMode) aircraft.flightMode = metadata.flightMode;
    if (metadata.capabilities) aircraft.capabilities = metadata.capabilities;
    aircraft.vehicleType = metadata.vehicleType ?? aircraft.vehicleType ?? null;
    aircraft.autopilotType = metadata.autopilotType ?? aircraft.autopilotType ?? null;
    aircraft.telemetry = {
      source: "MAVLink",
      protocolVersion: aircraft.mavlinkVersion ?? null,
      signed: aircraft.signedTelemetry ?? false,
      signatureVerified: aircraft.signatureVerified ?? false,
      sourceTimestamp: metadata.lastSourceTimestamp ?? null,
      receivedAt: metadata.lastReceivedAt ?? aircraft.lastTelemetryAt ?? receivedAt,
      lastUpdateAt: aircraft.lastTelemetryAt ?? receivedAt,
      connectionState: "CONNECTED",
      stale: false,
    };
    if (previousArmed != null && previousArmed !== aircraft.armed) {
      emit("AIRCRAFT_ARMED_STATE_CHANGED", {
        aircraftId: aircraft.id,
        previousValue: previousArmed,
        newValue: aircraft.armed,
      }, receivedAt);
    }
    const nextMode = aircraft.flightMode?.standardMode ?? aircraft.flightMode?.customMode ?? null;
    if (previousMode != null && nextMode !== previousMode) {
      emit("AIRCRAFT_FLIGHT_MODE_CHANGED", {
        aircraftId: aircraft.id,
        previousValue: previousMode,
        newValue: nextMode,
        mode: aircraft.flightMode,
      }, receivedAt);
    }
    syncMissionToAircraft(aircraft.id);
  };

  const updateRouteAdherence = (aircraft, receivedAt) => {
    const mission = missionsBySystem.get(aircraft.id);
    if (!mission || mission.status !== OPERATIONAL_MISSION_STATUS.ACTIVE) {
      aircraft.navigation = {
        level: ROUTE_DEVIATION_LEVEL.UNAVAILABLE,
        reason: "NO_ACTIVE_MISSION",
      };
      return;
    }
    const previousLevel = aircraft.navigation?.level ?? ROUTE_DEVIATION_LEVEL.UNAVAILABLE;
    const metadata = vehicleMetadata.get(aircraft.id);
    const acceptanceRadiusMeters = mission.waypoints[mission.currentSequence]?.acceptanceRadiusMeters
      ?? NAVIGATION_CONFIG.defaultWaypointAcceptanceRadiusMeters;
    aircraft.navigation = calculateRouteAdherence({
      position: aircraft.currentCoords,
      waypoints: mission.waypoints.map(waypoint => waypoint.coordinate),
      currentSequence: mission.currentSequence ?? 0,
      previousLevel,
      acceptanceRadiusMeters,
      autopilotCrossTrackErrorMeters: metadata?.navigation?.autopilotCrossTrackErrorMeters,
      ...thresholds,
    });
    aircraft.navigation.updatedAt = receivedAt;
    aircraft.navigation.routeId = mission.id;
    aircraft.navigation.stateAuthority = "LOCAL_FROM_MAVLINK_POSITION";
    mission.localRouteProgress = aircraft.navigation.progress;
    mission.navigation = { ...aircraft.navigation };
    if (aircraft.navigation.level !== previousLevel) {
      if (aircraft.navigation.level === ROUTE_DEVIATION_LEVEL.WARNING
          || aircraft.navigation.level === ROUTE_DEVIATION_LEVEL.CRITICAL) {
        emit("ROUTE_DEVIATION", {
          aircraftId: aircraft.id,
          missionId: mission.id,
          previousValue: previousLevel,
          newValue: aircraft.navigation.level,
          crossTrackErrorMeters: aircraft.navigation.crossTrackErrorMeters,
          autopilotCrossTrackErrorMeters: aircraft.navigation.autopilotCrossTrackErrorMeters,
          severity: aircraft.navigation.level === ROUTE_DEVIATION_LEVEL.CRITICAL ? "critical" : "warning",
          coordinates: aircraft.currentCoords,
        }, receivedAt);
      } else if (aircraft.navigation.level === ROUTE_DEVIATION_LEVEL.NORMAL) {
        emit("ROUTE_RECOVERY", {
          aircraftId: aircraft.id,
          missionId: mission.id,
          previousValue: previousLevel,
          newValue: ROUTE_DEVIATION_LEVEL.NORMAL,
          crossTrackErrorMeters: aircraft.navigation.crossTrackErrorMeters,
          coordinates: aircraft.currentCoords,
        }, receivedAt);
      }
    }
  };

  const refresh = (receivedAt = Date.now()) => {
    const before = new Map(aircraftById);
    mergeMavlinkMessages(aircraftById, [], lastSeenAt, receivedAt);
    for (const [id, previous] of before) {
      if (!aircraftById.has(id)) {
        emit("AIRCRAFT_REMOVED", {
          aircraftId: id,
          previousValue: previous.telemetry?.connectionState ?? "CONNECTED",
          newValue: "REMOVED",
          reason: "TELEMETRY_TIMEOUT",
        }, receivedAt);
      }
    }
    for (const aircraft of aircraftById.values()) {
      const age = receivedAt - (lastSeenAt.get(aircraft.id) ?? receivedAt);
      const wasStale = Boolean(aircraft.telemetry?.stale);
      if (age > STALE_STATE_MS) {
        aircraft.telemetry = {
          ...aircraft.telemetry,
          stale: true,
          connectionState: "STALE",
          ageMs: age,
        };
        if (!wasStale) {
          emit("AIRCRAFT_STALE", {
            aircraftId: aircraft.id,
            previousValue: "CONNECTED",
            newValue: "STALE",
          }, receivedAt);
        }
        aircraft.navigation = {
          level: ROUTE_DEVIATION_LEVEL.UNAVAILABLE,
          reason: "TELEMETRY_STALE",
          updatedAt: receivedAt,
        };
        const mission = missionsBySystem.get(aircraft.id);
        if (mission) mission.navigation = { ...aircraft.navigation };
      }
    }
  };

  const reconcileFrames = (frames, receivedAt = Date.now()) => {
    if (!Array.isArray(frames)) throw new TypeError("MAVLink frame batch must be an array");
    const previousIds = new Set(aircraftById.keys());
    const previouslyStale = new Set(
      [...aircraftById.values()].filter(aircraft => aircraft.telemetry?.stale).map(aircraft => aircraft.id),
    );
    for (const frame of frames) {
      applyVehicleMetadataFrame(frame, receivedAt);
      applyMissionFrame(frame, receivedAt);
    }
    mergeMavlinkMessages(aircraftById, frames, lastSeenAt, receivedAt);
    for (const aircraft of aircraftById.values()) {
      updateAircraftOperationalFields(aircraft, receivedAt);
      updateRouteAdherence(aircraft, receivedAt);
      if (!previousIds.has(aircraft.id)) {
        emit("AIRCRAFT_CREATED", {
          aircraftId: aircraft.id,
          coordinates: aircraft.currentCoords,
          altitude: aircraft.altitudeMslFt ?? null,
          altitudeDatum: "EGM96_MSL",
        }, receivedAt);
      } else if (previouslyStale.has(aircraft.id)) {
        emit("AIRCRAFT_RECOVERED", {
          aircraftId: aircraft.id,
          previousValue: "STALE",
          newValue: "CONNECTED",
        }, receivedAt);
      }
    }
    refresh(receivedAt);
    return aircraftById;
  };

  const applyCommandLifecycle = (event) => {
    const receivedAt = event.receivedAt ?? Date.now();
    const commandId = event.commandId ?? `UNMATCHED-${receivedAt}-${commandsById.size + 1}`;
    const command = {
      ...commandsById.get(commandId),
      ...event,
      commandId,
      updatedAt: receivedAt,
    };
    commandsById.set(commandId, command);
    while (commandsById.size > MAX_COMMAND_HISTORY) {
      commandsById.delete(commandsById.keys().next().value);
    }
    emit(event.type, {
      ...event,
      aircraftId: event.targetSystem ?? event.aircraftId ?? null,
      commandId,
      source: "MAVLink command client",
    }, receivedAt);

    const systemId = Number(event.targetSystem);
    const mission = missionsBySystem.get(systemId);
    if (event.kind === "MISSION_UPLOAD" && mission) {
      mission.commandStatus = event.status;
      if (event.type === "MISSION_UPLOAD_ACKNOWLEDGED") {
        setMissionStatus(mission, OPERATIONAL_MISSION_STATUS.UPLOADED, receivedAt, {
          commandId: event.commandId,
        });
      } else if (event.type === "MISSION_UPLOAD_REJECTED") {
        setMissionStatus(mission, OPERATIONAL_MISSION_STATUS.REJECTED, receivedAt, {
          commandId: event.commandId,
          result: event.result,
        });
      } else if (["MISSION_UPLOAD_TIMEOUT", "MISSION_UPLOAD_FAILED", "MISSION_UPLOAD_CANCELLED"].includes(event.type)) {
        setMissionStatus(mission, OPERATIONAL_MISSION_STATUS.FAILED, receivedAt, {
          commandId: event.commandId,
          reason: event.error,
        });
      }
    }

    if (event.kind === "COMMAND" && mission && Number(event.command) === MavCmd.MISSION_START) {
      mission.commandStatus = event.status;
      if (event.type === "COMMAND_REQUESTED") {
        setMissionStatus(mission, OPERATIONAL_MISSION_STATUS.START_REQUESTED, receivedAt, {
          commandId: event.commandId,
        });
      } else if (event.type === "COMMAND_ACKNOWLEDGED") {
        setMissionStatus(mission, OPERATIONAL_MISSION_STATUS.START_ACCEPTED, receivedAt, {
          commandId: event.commandId,
        });
      } else if (["COMMAND_REJECTED", "COMMAND_TIMEOUT", "COMMAND_FAILED", "COMMAND_CANCELLED"].includes(event.type)) {
        setMissionStatus(mission, OPERATIONAL_MISSION_STATUS.FAILED, receivedAt, {
          commandId: event.commandId,
          reason: event.error ?? event.resultName,
        });
      }
    }

    if (event.kind === "COMMAND" && mission
        && Number(event.command) === MavCmd.NAV_RETURN_TO_LAUNCH
        && event.type === "COMMAND_ACKNOWLEDGED") {
      setMissionStatus(mission, OPERATIONAL_MISSION_STATUS.CANCELLED, receivedAt, {
        commandId: event.commandId,
        reason: "RETURN_TO_LAUNCH_ACCEPTED",
      });
    }
    if (mission) refreshActiveWaypoint(mission);
  };

  const setConnectionState = (status, receivedAt = Date.now()) => {
    if (status === connectionState) return;
    const previousValue = connectionState;
    connectionState = status;
    emit(status === "OPEN" ? "TELEMETRY_SOURCE_CONNECTED" : "TELEMETRY_SOURCE_STATUS", {
      previousValue,
      newValue: status,
      dataSource: "MAVLink WebSocket",
    }, receivedAt);
    if (status !== "OPEN") {
      for (const aircraft of aircraftById.values()) {
        aircraft.telemetry = {
          ...aircraft.telemetry,
          connectionState: status,
          stale: status === "CLOSED" || status === "FAILED",
        };
      }
    }
  };

  const clear = (receivedAt = Date.now()) => {
    for (const aircraft of aircraftById.values()) {
      emit("AIRCRAFT_REMOVED", {
        aircraftId: aircraft.id,
        reason: "OPERATOR_CACHE_CLEAR",
      }, receivedAt);
    }
    aircraftById.clear();
    lastSeenAt.clear();
    vehicleMetadata.clear();
    missionsBySystem.clear();
    commandsById.clear();
  };

  return {
    aircraftById,
    lastSeenAt,
    missionsBySystem,
    commandsById,
    events,
    registerMissionUpload,
    reconcileFrames,
    applyCommandLifecycle,
    setConnectionState,
    refresh,
    clear,
    getMissions: () => [...missionsBySystem.values()].map(publicMission),
    getConnectionState: () => connectionState,
  };
}
