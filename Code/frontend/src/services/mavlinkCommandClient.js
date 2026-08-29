import {
  CommandInt,
  CommandLong,
  MavMissionResult,
  MavMissionType,
  MavResult,
  MissionCount,
  MissionItem,
  MissionItemInt,
} from "mavlink-mappings/dist/lib/common.js";
import { encodeMavlinkV2 } from "./mavlinkEncoder.js";
import { MAVLINK_CONFIG } from "../config/index.js";

const DEFAULT_ACK_TIMEOUT_MS = MAVLINK_CONFIG.ackTimeoutMs;
const DEFAULT_RETRIES = MAVLINK_CONFIG.commandRetries;
const MISSION_TYPE = MavMissionType.MISSION;

const RESULT_NAMES = Object.fromEntries(
  Object.entries(MavResult).filter(([key]) => /^\d+$/.test(key)),
);
const MISSION_RESULT_NAMES = Object.fromEntries(
  Object.entries(MavMissionResult).filter(([key]) => /^\d+$/.test(key)),
);

function commandKey(targetSystem, command) {
  return `${targetSystem}:${command}`;
}

function assignParameters(message, parameters = []) {
  for (let index = 0; index < 7; index += 1) {
    message[`_param${index + 1}`] = parameters[index] ?? 0;
  }
  return message;
}

function missionItemMessage(ItemClass, targetSystem, targetComponent, item, sequence) {
  const message = new ItemClass();
  message.targetSystem = targetSystem;
  message.targetComponent = targetComponent;
  message.seq = sequence;
  message.frame = item.frame;
  message.command = item.command;
  message.current = sequence === 0 ? 1 : 0;
  message.autocontinue = 1;
  message.param1 = item.param1 ?? 0;
  message.param2 = item.param2 ?? 0;
  message.param3 = item.param3 ?? 0;
  message.param4 = item.param4 ?? Number.NaN;
  message.x = ItemClass === MissionItemInt ? Math.round(item.latitude * 1e7) : item.latitude;
  message.y = ItemClass === MissionItemInt ? Math.round(item.longitude * 1e7) : item.longitude;
  message.z = item.altitudeMeters;
  message.missionType = MISSION_TYPE;
  return message;
}

export function createMavlinkCommandClient({
  send,
  onEvent = () => {},
  systemId = 254,
  componentId = 190,
  ackTimeoutMs = DEFAULT_ACK_TIMEOUT_MS,
  retries = DEFAULT_RETRIES,
} = {}) {
  if (typeof send !== "function") throw new TypeError("send(bytes) is required");
  const pendingCommands = new Map();
  const pendingMissions = new Map();
  let sequence = 0;
  let commandSequence = 0;

  const emit = (type, pending, detail = {}) => {
    onEvent({
      type,
      commandId: pending.commandId,
      kind: pending.kind,
      targetSystem: pending.targetSystem,
      targetComponent: pending.targetComponent,
      command: pending.command ?? null,
      attempt: pending.attempts,
      receivedAt: Date.now(),
      ...detail,
    });
  };

  const transmit = (message) => send(encodeMavlinkV2(message, {
    sequence: sequence++,
    systemId,
    componentId,
  }));

  const settleCommand = (key, result, error) => {
    const pending = pendingCommands.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingCommands.delete(key);
    if (error) {
      const cancelled = error.code === "CANCELLED";
      emit(cancelled ? "COMMAND_CANCELLED" : error.code === "TIMEOUT" ? "COMMAND_TIMEOUT" : "COMMAND_FAILED", pending, {
        status: cancelled ? "CANCELLED" : error.code === "TIMEOUT" ? "TIMEOUT" : "FAILED",
        error: error.message,
      });
    } else {
      emit(result.ok ? "COMMAND_ACKNOWLEDGED" : "COMMAND_REJECTED", pending, {
        status: result.ok ? "ACKNOWLEDGED" : "REJECTED",
        result: result.result,
        resultName: result.resultName,
        progress: result.progress,
      });
    }
    if (error) pending.reject(error);
    else pending.resolve(result);
  };

  const armCommandTimeout = (key) => {
    const pending = pendingCommands.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      if (pending.attempts > retries) {
        const error = new Error(`MAVLink command ${pending.command} timed out for system ${pending.targetSystem}`);
        error.code = "TIMEOUT";
        settleCommand(key, null, error);
        return;
      }
      pending.attempts += 1;
      emit("COMMAND_RETRYING", pending, { status: "PENDING" });
      if (pending.message instanceof CommandLong) pending.message.confirmation = pending.attempts - 1;
      if (!transmit(pending.message)) {
        settleCommand(key, null, new Error("MAVLink command transport is not open"));
        return;
      }
      armCommandTimeout(key);
    }, ackTimeoutMs);
  };

  const sendCommand = (message) => {
    const key = commandKey(message.targetSystem, message.command);
    if (pendingCommands.has(key)) {
      return Promise.reject(new Error(`MAVLink command ${message.command} is already pending for system ${message.targetSystem}`));
    }
    return new Promise((resolve, reject) => {
      const pending = {
        commandId: `CMD-${Date.now()}-${++commandSequence}`,
        kind: "COMMAND",
        targetSystem: message.targetSystem,
        targetComponent: message.targetComponent,
        command: message.command,
        message,
        attempts: 1,
        timer: null,
        resolve,
        reject,
      };
      pendingCommands.set(key, pending);
      emit("COMMAND_REQUESTED", pending, { status: "PENDING" });
      if (!transmit(message)) {
        settleCommand(key, null, new Error("MAVLink command transport is not open"));
        return;
      }
      armCommandTimeout(key);
    });
  };

  const sendCommandLong = ({ targetSystem, targetComponent = 1, command, parameters = [] }) => {
    const message = assignParameters(new CommandLong(), parameters);
    message.targetSystem = targetSystem;
    message.targetComponent = targetComponent;
    message.command = command;
    message.confirmation = 0;
    return sendCommand(message);
  };

  const sendCommandInt = ({
    targetSystem,
    targetComponent = 1,
    frame,
    command,
    parameters = [],
  }) => {
    const message = assignParameters(new CommandInt(), parameters);
    message.targetSystem = targetSystem;
    message.targetComponent = targetComponent;
    message.frame = frame;
    message.command = command;
    message.current = 0;
    message.autocontinue = 0;
    return sendCommand(message);
  };

  const settleMission = (targetSystem, result, error) => {
    const pending = pendingMissions.get(targetSystem);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingMissions.delete(targetSystem);
    if (error) {
      const cancelled = error.code === "CANCELLED";
      emit(cancelled ? "MISSION_UPLOAD_CANCELLED" : error.code === "TIMEOUT" ? "MISSION_UPLOAD_TIMEOUT" : "MISSION_UPLOAD_FAILED", pending, {
        status: cancelled ? "CANCELLED" : error.code === "TIMEOUT" ? "TIMEOUT" : "FAILED",
        error: error.message,
      });
    } else {
      emit(result.ok ? "MISSION_UPLOAD_ACKNOWLEDGED" : "MISSION_UPLOAD_REJECTED", pending, {
        status: result.ok ? "ACKNOWLEDGED" : "REJECTED",
        result: result.result,
        resultName: result.resultName,
      });
    }
    if (error) pending.reject(error);
    else pending.resolve(result);
  };

  const sendMissionCount = (pending) => {
    const count = new MissionCount();
    count.targetSystem = pending.targetSystem;
    count.targetComponent = pending.targetComponent;
    count.count = pending.items.length;
    count.missionType = MISSION_TYPE;
    return transmit(count);
  };

  const armMissionTimeout = (targetSystem) => {
    const pending = pendingMissions.get(targetSystem);
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      if (pending.attempts > retries) {
        const error = new Error(`Mission upload timed out for system ${targetSystem}`);
        error.code = "TIMEOUT";
        settleMission(targetSystem, null, error);
        return;
      }
      pending.attempts += 1;
      emit("MISSION_UPLOAD_RETRYING", pending, { status: "PENDING" });
      const sent = pending.lastSequence == null
        ? sendMissionCount(pending)
        : transmit(missionItemMessage(
          pending.lastRequestWasInt ? MissionItemInt : MissionItem,
          pending.targetSystem,
          pending.targetComponent,
          pending.items[pending.lastSequence],
          pending.lastSequence,
        ));
      if (!sent) {
        settleMission(targetSystem, null, new Error("MAVLink command transport is not open"));
        return;
      }
      armMissionTimeout(targetSystem);
    }, ackTimeoutMs);
  };

  const uploadMission = ({ targetSystem, targetComponent = 1, items }) => {
    if (!Array.isArray(items) || items.length === 0) {
      return Promise.reject(new Error("Mission requires at least one item"));
    }
    if (pendingMissions.has(targetSystem)) {
      return Promise.reject(new Error(`A mission upload is already pending for system ${targetSystem}`));
    }
    return new Promise((resolve, reject) => {
      const pending = {
        commandId: `MISSION-${Date.now()}-${++commandSequence}`,
        kind: "MISSION_UPLOAD",
        targetSystem,
        targetComponent,
        items,
        attempts: 1,
        lastSequence: null,
        lastRequestWasInt: true,
        timer: null,
        resolve,
        reject,
      };
      pendingMissions.set(targetSystem, pending);
      emit("MISSION_UPLOAD_REQUESTED", pending, {
        status: "PENDING",
        waypointCount: items.length,
      });
      if (!sendMissionCount(pending)) {
        settleMission(targetSystem, null, new Error("MAVLink command transport is not open"));
        return;
      }
      armMissionTimeout(targetSystem);
    });
  };

  const handleFrames = (frames) => {
    for (const frame of frames) {
      if (frame.messageName === "COMMAND_ACK") {
        const key = commandKey(frame.sysid, Number(frame.message.command));
        const pending = pendingCommands.get(key);
        if (!pending) continue;
        const result = Number(frame.message.result);
        if (result === MavResult.IN_PROGRESS) {
          emit("COMMAND_IN_PROGRESS", pending, {
            status: "IN_PROGRESS",
            progress: Number(frame.message.progress),
          });
          armCommandTimeout(key);
          continue;
        }
        const accepted = result === MavResult.ACCEPTED;
        settleCommand(key, {
          ok: accepted,
          acknowledged: true,
          targetSystem: frame.sysid,
          command: pending.command,
          result,
          resultName: RESULT_NAMES[result] ?? `RESULT_${result}`,
          progress: Number(frame.message.progress),
        });
      } else if (frame.messageName === "MISSION_REQUEST_INT" || frame.messageName === "MISSION_REQUEST") {
        const pending = pendingMissions.get(frame.sysid);
        if (!pending) continue;
        const requestedSequence = Number(frame.message.seq);
        if (!Number.isInteger(requestedSequence) || !pending.items[requestedSequence]) {
          settleMission(frame.sysid, null, new Error(`Vehicle requested invalid mission item ${requestedSequence}`));
          continue;
        }
        pending.lastSequence = requestedSequence;
        pending.lastRequestWasInt = frame.messageName === "MISSION_REQUEST_INT";
        pending.attempts = 1;
        const ItemClass = pending.lastRequestWasInt ? MissionItemInt : MissionItem;
        if (!transmit(missionItemMessage(
          ItemClass,
          pending.targetSystem,
          pending.targetComponent,
          pending.items[requestedSequence],
          requestedSequence,
        ))) {
          settleMission(frame.sysid, null, new Error("MAVLink command transport is not open"));
          continue;
        }
        armMissionTimeout(frame.sysid);
      } else if (frame.messageName === "MISSION_ACK") {
        const pending = pendingMissions.get(frame.sysid);
        if (!pending) continue;
        const result = Number(frame.message.type);
        settleMission(frame.sysid, {
          ok: result === MavMissionResult.ACCEPTED,
          acknowledged: true,
          targetSystem: frame.sysid,
          result,
          resultName: MISSION_RESULT_NAMES[result] ?? `MISSION_RESULT_${result}`,
        });
      }
    }
  };

  const cancelAll = (reason = "MAVLink command client closed") => {
    const error = new Error(reason);
    error.code = "CANCELLED";
    for (const key of pendingCommands.keys()) settleCommand(key, null, error);
    for (const targetSystem of pendingMissions.keys()) settleMission(targetSystem, null, error);
  };

  return { sendCommandLong, sendCommandInt, uploadMission, handleFrames, cancelAll };
}
