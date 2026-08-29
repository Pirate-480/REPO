import { TASK_TYPES } from "../services/TelemetryData.js";

const labelByTaskType = new Map(TASK_TYPES.map(task => [task.id, task.label]));

export const TIMELINE_COMMANDS = [
  { taskTypeId: "TAKSI", code: "TXI", commandType: "TAXI", phase: 1 },
  { taskTypeId: "KALKIS", code: "TKO", commandType: "TAKEOFF", phase: 1 },
  { taskTypeId: "TIRMAN", code: "CLB", commandType: "CLIMB", phase: 1 },
  { taskTypeId: "ROTA_TAKIP", code: "RTE", commandType: "FOLLOW_ROUTE", phase: 1 },
  { taskTypeId: "LOITER", code: "LOI", commandType: "LOITER", phase: 1 },
  { taskTypeId: "SURUYE_KATIL", code: "JON", commandType: "JOIN_SWARM", phase: 1 },
  { taskTypeId: "SURUDEN_AYRIL", code: "LEV", commandType: "LEAVE_SWARM", phase: 1 },
  { taskTypeId: "NOKTAYA_GIT", code: "GTP", commandType: "GOTO_POINT", phase: 1 },
  { taskTypeId: "HEDEFE_GIT", code: "GTT", commandType: "GOTO_TARGET", phase: 1 },
  { taskTypeId: "ISARETE_GIT", code: "GTM", commandType: "GOTO_MARKER", phase: 1 },
  { taskTypeId: "HEMEN_DAL", code: "DVE", commandType: "IMMEDIATE_DIVE", phase: 1 },
  { taskTypeId: "PISTE_DON", code: "RTB", commandType: "RTB", phase: 1 },
];

const definitionByCommandType = new Map(
  TIMELINE_COMMANDS
    .filter(definition => definition.commandType)
    .map(definition => [definition.commandType, definition]),
);

const reformDefinition = {
  taskTypeId: "REFORM",
  label: "Reform Swarm",
  code: "RFM",
  commandType: "REFORM",
  phase: 1,
};

export function timelineCommandDefinition(commandType) {
  if (commandType === "REFORM") return reformDefinition;
  const definition = definitionByCommandType.get(commandType);
  if (!definition) {
    return {
      taskTypeId: commandType,
      label: String(commandType || "Command").replaceAll("_", " "),
      code: "CMD",
      commandType,
      phase: 1,
    };
  }
  return {
    ...definition,
    label: labelByTaskType.get(definition.taskTypeId) ?? definition.taskTypeId,
  };
}

export function timelineMenuCommands() {
  return TIMELINE_COMMANDS.map(definition => ({
    ...definition,
    label: labelByTaskType.get(definition.taskTypeId) ?? definition.taskTypeId,
  }));
}

export function epochMilliseconds(timestamp) {
  if (timestamp == null || timestamp === "") return null;
  const numeric = Number(timestamp);
  if (!Number.isFinite(numeric)) return null;
  return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
}

function backendCommand(record, command) {
  const definition = timelineCommandDefinition(command.command_type);
  const aircraftIds = command.aircraft_ids?.length
    ? command.aircraft_ids
    : record.aircraftIds ?? [];
  return {
    timelineId: `backend:${record.key}:${command.id}`,
    id: command.id,
    missionId: command.mission_id ?? record.missionId,
    recordKey: record.key,
    commandType: command.command_type,
    taskTypeId: definition.taskTypeId,
    label: definition.label,
    code: definition.code,
    status: command.status,
    aircraftIds: [...aircraftIds],
    params: command.params ?? {},
    issuedAt: epochMilliseconds(command.issued_at) ?? record.startedAt,
    startedAt: epochMilliseconds(command.started_at),
    completedAt: epochMilliseconds(command.completed_at),
    origin: "backend",
  };
}

export function normalizeBackendCommands(records = []) {
  return records
    .flatMap(record => (record.commands ?? []).map(command => backendCommand(record, command)))
    .sort((left, right) => left.issuedAt - right.issuedAt);
}

export function normalizeTimelineTasks(tasks = []) {
  return tasks.map(task => {
    const definition = timelineCommandDefinition(task.command_type);
    return {
      timelineId: `task:${task.id}`,
      id: task.id.slice(0, 8),
      taskId: task.id,
      missionId: task.mission_id,
      commandType: task.command_type,
      taskTypeId: task.task_type_id ?? definition.taskTypeId,
      label: definition.label,
      code: definition.code,
      status: task.status,
      aircraftIds: [...(task.aircraft_ids ?? [])],
      swarmId: task.swarm_id ?? null,
      params: task.params ?? {},
      issuedAt: epochMilliseconds(task.scheduled_at),
      durationMs: Number(task.duration_seconds ?? 300) * 1000,
      startedAt: epochMilliseconds(task.started_at),
      completedAt: epochMilliseconds(task.completed_at),
      origin: "task",
      error: task.error ?? "",
      result: task.result ?? null,
      // Optimistic concurrency (timeline_store.py's state_version) — sent
      // back as expected_state_version on the next mutation of this SAME
      // task (update/cancel/claim/complete), so a mutation based on stale
      // data (the task moved under the operator — claimed by the READY
      // poll, auto-transitioned, edited elsewhere) is refused with a clear
      // 409 instead of silently clobbering whatever it became.
      stateVersion: task.state_version ?? null,
      // Only meaningful while status is WAITING — see timeline_store.py's
      // _resolve_status_for_schedule.
      waitReason: task.wait_reason ?? null,
    };
  }).sort((left, right) => left.issuedAt - right.issuedAt);
}

export function timelineCommandCapability(definition, capabilities = {}) {
  if (!definition.commandType) return false;
  if (definition.commandType === "RTB") return capabilities.rtb !== false;
  if (definition.commandType === "LOITER") return capabilities.loiter !== false;
  if (definition.commandType === "FOLLOW_ROUTE") return capabilities.route !== false;
  if (definition.commandType === "IMMEDIATE_DIVE") return capabilities.dive !== false;
  if (definition.commandType === "LEAVE_SWARM") return capabilities.leaveSwarm !== false;
  if (definition.commandType === "JOIN_SWARM") return capabilities.joinSwarm !== false;
  if (definition.commandType === "TAXI") return capabilities.taxi !== false;
  if (definition.commandType === "TAKEOFF") return capabilities.takeoff !== false;
  if (definition.commandType === "CLIMB") return capabilities.climb !== false;
  return capabilities.target !== false;
}
