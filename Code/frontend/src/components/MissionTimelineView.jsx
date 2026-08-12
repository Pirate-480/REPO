import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildAircraftGroups } from "../engine/aircraftGroups.js";
import { getSwarmColor } from "../engine/swarmColors.js";
import {
  normalizeBackendCommands,
  normalizeTimelineTasks,
} from "../engine/timelineCommands.js";
import { missionConstraintsRecord } from "../config/missionConstraints.js";
import { TIMELINE_VIEW_CONFIG } from "../config/index.js";
import {
  cancelTimelineTask,
  claimTimelineTask,
  completeTimelineTask,
  createTimelineTask,
  fetchTimelineTasks,
  updateTimelineTask,
} from "@proxy/backendMissionClient.js";
import CommandDetailPanel from "./CommandDetailPanel.jsx";
import TimelineContextMenu from "./TimelineContextMenu.jsx";
import Icon from "./icons/Icon.jsx";

const LANE_HEIGHT = 42;
const MINUTE_MS = 60_000;
// Tier-1 (centralized): default command duration and the initial/"jump to
// now" view window below. MIN_VIEW_SPAN_MS/MAX_VIEW_SPAN_MS/TICK_INTERVALS_MS
// stay local (Tier 3, see config/index.js's TIMELINE_VIEW_CONFIG comment).
const DEFAULT_COMMAND_DURATION_MS = TIMELINE_VIEW_CONFIG.defaultCommandDurationMs;
const MIN_VIEW_SPAN_MS = 2 * MINUTE_MS;
const MAX_VIEW_SPAN_MS = 24 * 60 * MINUTE_MS;
const TICK_INTERVALS_MS = [
  1000, 5000, 10_000, 30_000,
  MINUTE_MS, 5 * MINUTE_MS, 10 * MINUTE_MS, 30 * MINUTE_MS,
  60 * MINUTE_MS, 3 * 60 * MINUTE_MS, 6 * 60 * MINUTE_MS,
];

const STATUS_FILTERS = [
  "ALL", "QUEUED", "READY", "WAITING", "DISPATCHING", "PLANNED",
  "EXECUTING", "COMPLETED", "FAILED", "REJECTED", "CANCELLED",
];

// A fresh id per Timeline task CREATION attempt (not per page load) —
// generated once by queueCommand and re-sent verbatim on every retry of the
// SAME logical create, so a dropped response (network blip, double-click
// before the Queue button disables) replays into the same backend task
// instead of minting a duplicate (see timeline_store.py's client_command_id
// dedup). crypto.randomUUID with a fallback, matching
// useResourceUsageLogger.js's identical pattern for the rare case crypto
// isn't available.
function createClientCommandId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `timeline-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function selectedAircraft(aircraft, selectedIds) {
  const selected = new Set([...selectedIds].map(String));
  return aircraft.filter(member => selected.has(String(member.id)));
}

function flattenGroupLanes(groups, openSwarms) {
  const lanes = [];
  for (const group of groups) {
    lanes.push({
      id: `swarm:${group.id}`,
      type: "swarm",
      groupId: group.id,
      label: group.label,
      swarmId: group.swarmId,
      aircraftIds: group.members.map(member => member.id),
    });
    if (!openSwarms.has(group.id)) continue;
    group.members.forEach(member => lanes.push({
      id: `aircraft:${member.id}`,
      type: "aircraft",
      groupId: group.id,
      label: member.name || `UAV-${member.id}`,
      swarmId: group.swarmId,
      aircraftIds: [member.id],
    }));
  }
  return lanes;
}

function scopedLanes(groups, openSwarms, scope, selectedMembers) {
  if (scope === "UAV" && selectedMembers[0]) {
    const member = selectedMembers[0];
    return [{
      id: `aircraft:${member.id}`,
      type: "aircraft",
      groupId: member.swarmId == null ? "UNASSIGNED" : String(member.swarmId),
      label: member.name || `UAV-${member.id}`,
      swarmId: member.swarmId ?? null,
      aircraftIds: [member.id],
    }];
  }
  if (scope === "SWARM" && selectedMembers.length > 0) {
    const groupId = selectedMembers[0].swarmId == null ? "UNASSIGNED" : String(selectedMembers[0].swarmId);
    return flattenGroupLanes(groups.filter(group => group.id === groupId), openSwarms);
  }
  return flattenGroupLanes(groups, openSwarms);
}

function commandsForLane(commands, lane, statusFilter) {
  const laneIds = new Set(lane.aircraftIds.map(String));
  return commands.filter(command => {
    if (statusFilter !== "ALL" && command.status !== statusFilter) return false;
    return command.aircraftIds.some(id => laneIds.has(String(id)));
  });
}

function commandEnd(command, now) {
  if (Number.isFinite(command.completedAt)) return command.completedAt;
  if (command.status === "EXECUTING") return now;
  return command.issuedAt + (command.durationMs ?? DEFAULT_COMMAND_DURATION_MS);
}

function visibleBlockStyle(command, view, plotWidth, now) {
  const span = view.end - view.start;
  const end = commandEnd(command, now);
  if (end < view.start || command.issuedAt > view.end) return null;
  const visibleStart = Math.max(view.start, command.issuedAt);
  const visibleEnd = Math.min(view.end, Math.max(end, command.issuedAt + span / Math.max(plotWidth, 1) * 3));
  return {
    left: `${(visibleStart - view.start) / span * 100}%`,
    width: `${Math.max(0, visibleEnd - visibleStart) / span * 100}%`,
  };
}

function niceTickInterval(span, width) {
  const target = span / Math.max(2, width / 90);
  return TICK_INTERVALS_MS.find(interval => interval >= target) ?? TICK_INTERVALS_MS.at(-1);
}

function rulerTicks(view, width) {
  const interval = niceTickInterval(view.end - view.start, width);
  const first = Math.ceil(view.start / interval) * interval;
  const ticks = [];
  for (let timestamp = first; timestamp <= view.end; timestamp += interval) ticks.push(timestamp);
  return ticks;
}

function formatRulerTime(timestamp, span) {
  const date = new Date(timestamp);
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
  if (span <= 6 * 60 * MINUTE_MS) return `${time}Z`;
  return `${date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" })} ${time}Z`;
}

function nowLinePosition(view, now) {
  if (now < view.start || now > view.end) return null;
  return `${(now - view.start) / (view.end - view.start) * 100}%`;
}

function TimelineCommandBlock({
  command,
  view,
  plotWidth,
  now,
  selected,
  onSelect,
  onMove,
  onResize,
}) {
  const dragRef = useRef(null);
  const resizeRef = useRef(null);
  const [previewIssuedAt, setPreviewIssuedAt] = useState(null);
  const [previewDurationMs, setPreviewDurationMs] = useState(null);
  const previewCommand = previewIssuedAt == null && previewDurationMs == null
    ? command
    : {
        ...command,
        issuedAt: previewIssuedAt ?? command.issuedAt,
        durationMs: previewDurationMs ?? command.durationMs,
      };
  const style = visibleBlockStyle(previewCommand, view, plotWidth, now);
  if (!style) return null;
  const editable = command.origin === "task" && ["QUEUED", "READY", "WAITING"].includes(command.status);

  const beginDrag = event => {
    if (!editable || resizeRef.current) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { startX: event.clientX, issuedAt: command.issuedAt };
  };

  const moveDrag = event => {
    if (!dragRef.current) return;
    const delta = (event.clientX - dragRef.current.startX) / Math.max(1, plotWidth) * (view.end - view.start);
    const snapped = Math.round((dragRef.current.issuedAt + delta) / MINUTE_MS) * MINUTE_MS;
    setPreviewIssuedAt(Math.max(Date.now() + 1000, snapped));
  };

  const endDrag = event => {
    if (!dragRef.current) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    dragRef.current = null;
    const dropLane = document.elementFromPoint(event.clientX, event.clientY)
      ?.closest?.(".mission-timeline__lane");
    const aircraftIds = dropLane?.dataset.aircraftIds
      ? JSON.parse(dropLane.dataset.aircraftIds)
      : command.aircraftIds;
    // A dropped command's scope must follow the lane it's dropped onto, or
    // it keeps a stale swarm-wide scope even after visually narrowing to one
    // aircraft. Falls back to the command's own current swarmId when dropped
    // outside any lane, matching aircraftIds' fallback just above.
    const swarmId = dropLane?.dataset.swarmScopeId !== undefined
      ? JSON.parse(dropLane.dataset.swarmScopeId)
      : command.swarmId;
    onMove(command, previewIssuedAt ?? command.issuedAt, aircraftIds, swarmId);
    setPreviewIssuedAt(null);
  };

  const beginResize = event => {
    if (!editable) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeRef.current = {
      startX: event.clientX,
      durationMs: command.durationMs ?? DEFAULT_COMMAND_DURATION_MS,
    };
  };

  const moveResize = event => {
    if (!resizeRef.current) return;
    event.stopPropagation();
    const delta = (event.clientX - resizeRef.current.startX) / Math.max(1, plotWidth) * (view.end - view.start);
    const next = Math.max(MINUTE_MS, Math.round((resizeRef.current.durationMs + delta) / MINUTE_MS) * MINUTE_MS);
    setPreviewDurationMs(next);
  };

  const endResize = event => {
    if (!resizeRef.current) return;
    event.stopPropagation();
    event.currentTarget.releasePointerCapture(event.pointerId);
    resizeRef.current = null;
    onResize(command, previewDurationMs ?? command.durationMs ?? DEFAULT_COMMAND_DURATION_MS);
    setPreviewDurationMs(null);
  };

  return (
    <button
      type="button"
      className={`mission-timeline__block is-${command.status.toLowerCase()} ${selected ? "is-selected" : ""}`}
      style={style}
      title={`${command.label} / ${command.status}${command.status === "WAITING" && command.waitReason ? ` (${command.waitReason})` : ""}${editable ? " / drag to reschedule or reassign" : ""}`}
      aria-label={`${command.code} ${command.label} ${command.status}`}
      onClick={event => {
        event.stopPropagation();
        onSelect(command.timelineId);
      }}
      onPointerDown={beginDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <b>{command.code}</b>
      <span>{command.label}</span>
      {editable && (
        <span
          className="mission-timeline__resize-handle"
          title="Drag to change expected duration"
          onPointerDown={beginResize}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
        />
      )}
    </button>
  );
}

function TimelineLane({
  lane,
  top,
  commands,
  view,
  plotWidth,
  now,
  currentTimeLeft,
  open,
  selectedCommandId,
  onToggle,
  onSelectCommand,
  onMove,
  onResize,
  onContextMenu,
}) {
  return (
    <div
      className={`mission-timeline__lane is-${lane.type}`}
      style={{ top, height: LANE_HEIGHT }}
      data-aircraft-ids={JSON.stringify(lane.aircraftIds)}
      // Same swarm-scope rule as TimelineContextMenu.jsx's submit() — only
      // the swarm's own parent lane carries a real scope; a nested
      // individual aircraft lane's data-swarm-scope-id is always "null", so
      // a command dragged onto it is correctly narrowed to that one aircraft.
      data-swarm-scope-id={JSON.stringify(lane.type === "swarm" ? (lane.swarmId ?? null) : null)}
    >
      <button
        type="button"
        className="mission-timeline__lane-label"
        onClick={() => lane.type === "swarm" && onToggle(lane.groupId)}
        disabled={lane.type !== "swarm"}
      >
        <span className="color-swatch" style={{ background: getSwarmColor(lane.swarmId) }}/>
        <strong>{lane.label}</strong>
        {lane.type === "swarm" && <small>{open ? "v" : ">"}</small>}
      </button>
      <div className="mission-timeline__lane-plot" onContextMenu={event => onContextMenu(event, lane)}>
        {currentTimeLeft && <span className="mission-timeline__now-line" style={{ left: currentTimeLeft }}/>}
        {commands.map(command => (
          <TimelineCommandBlock
            key={command.timelineId}
            command={command}
            view={view}
            plotWidth={plotWidth}
            now={now}
            selected={selectedCommandId === command.timelineId}
            onSelect={onSelectCommand}
            onMove={onMove}
            onResize={onResize}
          />
        ))}
      </div>
    </div>
  );
}

function scopeButtonLabel(scope, selectedMembers) {
  if (scope === "SWARM") {
    const swarmId = selectedMembers[0]?.swarmId;
    return swarmId == null ? "Selected Group" : `Selected SWARM-${swarmId}`;
  }
  if (scope === "UAV") return selectedMembers[0]?.name ?? "Selected UAV";
  return "All Swarms";
}

export default function MissionTimelineView({
  open,
  aircraft = [],
  timeline,
  selectedIds = new Set(),
  commandCapabilities,
  missionConstraints = {},
  targets = [],
  markers = [],
  routes = [],
  taxiRoutes = [],
  takeoffRoutes = [],
  climbRoutes = [],
  onDispatchCommand,
  onRequestPathDraw,
  onRequestMapTarget,
  onClose,
}) {
  const initialNow = Date.now();
  const rootRef = useRef(null);
  const plotRef = useRef(null);
  const scrollRef = useRef(null);
  const dispatchingRef = useRef(new Set());
  const panRef = useRef(null);
  const verticalResizeRef = useRef(null);
  const [now, setNow] = useState(initialNow);
  const [view, setView] = useState({
    start: initialNow - TIMELINE_VIEW_CONFIG.initialWindowBeforeMs,
    end: initialNow + TIMELINE_VIEW_CONFIG.initialWindowAfterMs,
  });
  const [scope, setScope] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [openSwarms, setOpenSwarms] = useState(() => new Set());
  const [taskCommands, setTaskCommands] = useState([]);
  const [timelineError, setTimelineError] = useState("");
  const [selectedCommandId, setSelectedCommandId] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const [plotWidth, setPlotWidth] = useState(1);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(400);
  // Session-only (no persistence — a fresh page load always starts back at
  // the CSS default height, see index.css's clamp(...) fallback below) —
  // null until the operator drags the resize handle at least once.
  const [timelineHeight, setTimelineHeight] = useState(null);

  const groups = useMemo(() => buildAircraftGroups(aircraft), [aircraft]);
  const selectedMembers = useMemo(() => selectedAircraft(aircraft, selectedIds), [aircraft, selectedIds]);
  const backendCommands = useMemo(() => normalizeBackendCommands(timeline?.records), [timeline?.records, timeline?.version]);
  const allCommands = useMemo(() => {
    const taskMissionIds = new Set(taskCommands.map(command => command.missionId).filter(Boolean));
    return [
      ...backendCommands.filter(command => !taskMissionIds.has(command.missionId)),
      ...taskCommands,
    ];
  }, [backendCommands, taskCommands]);
  const lanes = useMemo(
    () => scopedLanes(groups, openSwarms, scope, selectedMembers),
    [groups, openSwarms, scope, selectedMembers],
  );
  const aircraftById = useMemo(() => new Map(aircraft.map(member => [String(member.id), member])), [aircraft]);
  const selectedCommand = allCommands.find(command => command.timelineId === selectedCommandId) ?? null;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const current = Date.now();
    setView({ start: current - 15 * MINUTE_MS, end: current + 45 * MINUTE_MS });
    return undefined;
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOnEscape = event => {
      if (event.key === "Escape" && !contextMenu) onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [open, onClose, contextMenu]);

  useEffect(() => {
    if ((scope === "UAV" && selectedMembers.length === 0)
      || (scope === "SWARM" && selectedMembers.length === 0)) {
      setScope("ALL");
    }
  }, [scope, selectedMembers]);

  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return undefined;
    const resize = () => setPlotWidth(Math.max(1, plot.clientWidth));
    resize();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(resize);
    observer.observe(plot);
    return () => observer.disconnect();
  }, [open, selectedCommandId]);

  const refreshTasks = useCallback(async ({ quiet = false, signal } = {}) => {
    try {
      const tasks = await fetchTimelineTasks(undefined, { signal });
      setTaskCommands(normalizeTimelineTasks(tasks));
      setTimelineError("");
    } catch (error) {
      if (signal?.aborted) return;
      if (!quiet) setTimelineError(error instanceof Error ? error.message : "Could not load Timeline tasks.");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    const abortController = new AbortController();
    const poll = async () => {
      if (cancelled) return;
      await refreshTasks({
        quiet: taskCommands.length > 0,
        signal: abortController.signal,
      });
      if (!cancelled) timer = setTimeout(poll, TIMELINE_VIEW_CONFIG.pollIntervalMs);
    };
    poll();
    return () => {
      cancelled = true;
      abortController.abort();
      clearTimeout(timer);
    };
  }, [refreshTasks, taskCommands.length]);

  const dispatchQueued = useCallback(async command => {
    if (!command.taskId || dispatchingRef.current.has(command.taskId)) return;
    dispatchingRef.current.add(command.taskId);
    try {
      const claimed = await claimTimelineTask(command.taskId, undefined, { expectedStateVersion: command.stateVersion });
      const claimedCommand = normalizeTimelineTasks([claimed])[0];
      setTaskCommands(current => current.map(candidate =>
        candidate.taskId === command.taskId ? claimedCommand : candidate));
      let response;
      try {
        response = await onDispatchCommand(claimedCommand);
      } catch (error) {
        response = {
          ok: false,
          acknowledged: false,
          error: error instanceof Error ? error.message : "Command dispatch failed.",
        };
      }
      await completeTimelineTask(command.taskId, {
        status: response?.ok === false ? "FAILED" : response?.missionId ? "PLANNED" : "COMPLETED",
        mission_id: response?.missionId ?? null,
        error: response?.ok === false ? (response.error || "Command dispatch failed.") : "",
        result: {
          ok: response?.ok !== false,
          acknowledged: response?.acknowledged === true,
        },
        expected_state_version: claimedCommand.stateVersion,
      });
    } catch (error) {
      if (error?.status !== 400) {
        setTimelineError(error instanceof Error ? error.message : "Timeline dispatch failed.");
      }
    } finally {
      dispatchingRef.current.delete(command.taskId);
      await refreshTasks({ quiet: true });
    }
  }, [onDispatchCommand, refreshTasks]);

  useEffect(() => {
    const due = taskCommands.find(command =>
      command.status === "READY"
      && !dispatchingRef.current.has(command.taskId));
    if (due) dispatchQueued(due);
  }, [dispatchQueued, taskCommands]);

  const queueCommand = useCallback(async input => {
    try {
      const task = await createTimelineTask({
        task_type_id: input.taskTypeId,
        command_type: input.commandType,
        aircraft_ids: input.aircraftIds,
        swarm_id: input.swarmId ?? null,
        // Existing params win so a duplicated/retried task preserves the
        // constraints recorded with that command instead of adopting newer
        // operator defaults.
        params: {
          ...missionConstraintsRecord(missionConstraints),
          ...input.params,
        },
        scheduled_at: input.dispatchAt / 1000,
        duration_seconds: (input.durationMs ?? DEFAULT_COMMAND_DURATION_MS) / 1000,
        // Idempotency — a dropped response to THIS call replays into the
        // same backend task instead of creating a duplicate (see
        // createClientCommandId's own comment). Generated once here, not
        // reused across genuinely separate queueCommand calls (including
        // duplicateCommand below, which is a deliberate NEW command, not a
        // retry of an old one).
        client_command_id: input.clientCommandId ?? createClientCommandId(),
      });
      const command = normalizeTimelineTasks([task])[0];
      setTaskCommands(current => [...current, command]);
      setSelectedCommandId(command.timelineId);
      setTimelineError("");
    } catch (error) {
      setTimelineError(error instanceof Error ? error.message : "Could not create Timeline task.");
    }
  }, [missionConstraints]);

  const duplicateCommand = useCallback(command => {
    queueCommand({
      commandType: command.commandType,
      taskTypeId: command.taskTypeId,
      aircraftIds: command.aircraftIds,
      swarmId: command.swarmId,
      params: command.params,
      durationMs: command.durationMs,
      dispatchAt: Date.now() + MINUTE_MS,
    });
  }, [queueCommand]);

  const deleteCommand = useCallback(async command => {
    if (command.origin !== "task" || !command.taskId) return;
    try {
      await cancelTimelineTask(command.taskId, undefined, { expectedStateVersion: command.stateVersion });
      setSelectedCommandId(current => current === command.timelineId ? null : current);
      await refreshTasks({ quiet: true });
    } catch (error) {
      setTimelineError(error instanceof Error ? error.message : "Could not cancel Timeline task.");
    }
  }, [refreshTasks]);

  const updateTaskCommand = useCallback(async (command, patch) => {
    if (command.origin !== "task" || !command.taskId) return;
    try {
      await updateTimelineTask(command.taskId, { ...patch, expected_state_version: command.stateVersion });
      await refreshTasks({ quiet: true });
    } catch (error) {
      setTimelineError(error instanceof Error ? error.message : "Could not update Timeline task.");
      await refreshTasks({ quiet: true });
    }
  }, [refreshTasks]);

  const moveCommand = useCallback((command, issuedAt, aircraftIds, swarmId) => {
    updateTaskCommand(command, {
      scheduled_at: issuedAt / 1000,
      aircraft_ids: aircraftIds,
      swarm_id: swarmId ?? null,
    });
  }, [updateTaskCommand]);

  const resizeCommand = useCallback((command, durationMs) => {
    updateTaskCommand(command, { duration_seconds: durationMs / 1000 });
  }, [updateTaskCommand]);

  const toggleSwarm = useCallback(groupId => {
    setOpenSwarms(current => {
      const next = new Set(current);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }, []);

  const zoom = useCallback(factor => {
    setView(current => {
      const center = (current.start + current.end) / 2;
      const span = Math.max(MIN_VIEW_SPAN_MS, Math.min(MAX_VIEW_SPAN_MS, (current.end - current.start) * factor));
      return { start: center - span / 2, end: center + span / 2 };
    });
  }, []);

  const fitCommands = useCallback(() => {
    const current = Date.now();
    if (allCommands.length === 0) {
      setView({
        start: current - TIMELINE_VIEW_CONFIG.initialWindowBeforeMs,
        end: current + TIMELINE_VIEW_CONFIG.initialWindowAfterMs,
      });
      return;
    }
    const times = allCommands.flatMap(command => [command.issuedAt, commandEnd(command, current)]);
    const minimum = Math.min(current, ...times);
    const maximum = Math.max(current, ...times);
    const padding = Math.max(5 * MINUTE_MS, (maximum - minimum) * 0.1);
    setView({ start: minimum - padding, end: maximum + padding });
  }, [allCommands]);

  const zoomAtCursor = event => {
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    const factor = event.deltaY > 0 ? 1.2 : 0.82;
    setView(current => {
      const anchor = current.start + ratio * (current.end - current.start);
      const span = Math.max(MIN_VIEW_SPAN_MS, Math.min(MAX_VIEW_SPAN_MS, (current.end - current.start) * factor));
      return { start: anchor - ratio * span, end: anchor + (1 - ratio) * span };
    });
  };

  const beginPan = event => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    panRef.current = { x: event.clientX, view };
  };

  const movePan = event => {
    if (!panRef.current) return;
    const span = panRef.current.view.end - panRef.current.view.start;
    const shift = -(event.clientX - panRef.current.x) / Math.max(1, plotWidth) * span;
    setView({ start: panRef.current.view.start + shift, end: panRef.current.view.end + shift });
  };

  const endPan = event => {
    if (!panRef.current) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    panRef.current = null;
  };

  const beginVerticalResize = event => {
    if (event.button !== 0 || !rootRef.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    verticalResizeRef.current = { y: event.clientY, height: rootRef.current.clientHeight };
  };

  const moveVerticalResize = event => {
    const resizing = verticalResizeRef.current;
    if (!resizing) return;
    // Dragging the top edge UP (negative clientY delta) grows the panel —
    // the panel's bottom stays pinned to the status bar (see index.css),
    // so height grows by exactly how far the drag moved against gravity.
    const maxHeight = Math.max(430, window.innerHeight - 64);
    setTimelineHeight(Math.max(430, Math.min(maxHeight, resizing.height + resizing.y - event.clientY)));
  };

  const endVerticalResize = event => {
    if (!verticalResizeRef.current) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    verticalResizeRef.current = null;
  };

  const openContextMenu = (event, lane) => {
    event.preventDefault();
    const rootBounds = rootRef.current.getBoundingClientRect();
    const plotBounds = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - plotBounds.left) / plotBounds.width));
    const timestamp = view.start + ratio * (view.end - view.start);
    setContextMenu({
      lane,
      dispatchAt: Math.max(Date.now() + 5000, timestamp),
      x: Math.max(8, Math.min(event.clientX - rootBounds.left, rootBounds.width - 294)),
      y: Math.max(44, Math.min(event.clientY - rootBounds.top, rootBounds.height - 420)),
    });
  };

  const ticks = rulerTicks(view, plotWidth);
  const currentTimeLeft = nowLinePosition(view, now);
  const overscanStart = Math.max(0, Math.floor(scrollTop / LANE_HEIGHT) - 4);
  const overscanEnd = Math.min(lanes.length, Math.ceil((scrollTop + viewportHeight) / LANE_HEIGHT) + 4);
  const visibleLanes = lanes.slice(overscanStart, overscanEnd);

  if (!open) return null;

  return (
    <section
      ref={rootRef}
      className="mission-timeline"
      style={timelineHeight == null ? undefined : { "--mission-timeline-height": `${timelineHeight}px` }}
      aria-label="Mission timeline"
    >
      <div
        className="mission-timeline__vertical-resize"
        role="separator"
        aria-label="Resize timeline height"
        aria-orientation="horizontal"
        onPointerDown={beginVerticalResize}
        onPointerMove={moveVerticalResize}
        onPointerUp={endVerticalResize}
        onPointerCancel={endVerticalResize}
      />
      <header className="mission-timeline__header">
        <div className="mission-timeline__title">
          <Icon name="expander" size={15}/>
          <div>
            <strong>Mission Timeline</strong>
            <span>Real command history / UTC</span>
          </div>
        </div>
        <div className="mission-timeline__header-stats">
          <span><b>{groups.length}</b> swarms</span>
          <span><b>{aircraft.length}</b> UAVs</span>
          <span><b>{backendCommands.length}</b> records</span>
          <span><b>{taskCommands.filter(command => ["QUEUED", "READY"].includes(command.status)).length}</b> queued</span>
          <span><b>{taskCommands.filter(command => command.status === "WAITING").length}</b> waiting</span>
        </div>
        <button type="button" className="mission-timeline__close" onClick={onClose} title="Close full timeline">
          <Icon name="close" size={14}/>
        </button>
      </header>

      <div className="mission-timeline__toolbar">
        <div className="mission-timeline__tabs" role="tablist" aria-label="Timeline scope">
          {["ALL", "SWARM", "UAV"].map(tab => {
            const disabled = tab !== "ALL" && selectedMembers.length === 0;
            return (
              <button
                type="button"
                key={tab}
                className={scope === tab ? "is-active" : ""}
                disabled={disabled}
                onClick={() => setScope(tab)}
              >
                {scopeButtonLabel(tab, selectedMembers)}
              </button>
            );
          })}
        </div>
        <div className="mission-timeline__filters" aria-label="Command status filter">
          {STATUS_FILTERS.map(status => (
            <button
              type="button"
              key={status}
              className={statusFilter === status ? "is-active" : ""}
              onClick={() => setStatusFilter(status)}
            >
              {status}
            </button>
          ))}
        </div>
        <div className="mission-timeline__view-controls">
          <button type="button" onClick={() => zoom(1.25)} title="Zoom out">-</button>
          <button type="button" onClick={() => zoom(0.8)} title="Zoom in">+</button>
          <button type="button" onClick={fitCommands}>Fit</button>
          <button type="button" onClick={() => setOpenSwarms(new Set(groups.map(group => group.id)))}>Expand</button>
          <button type="button" onClick={() => setOpenSwarms(new Set())}>Collapse</button>
        </div>
      </div>
      {timelineError && (
        <div className="mission-timeline__error" role="alert">
          {timelineError}
          <button type="button" onClick={() => refreshTasks()}>Retry</button>
        </div>
      )}

      <div className="mission-timeline__workspace">
        <div className="mission-timeline__chart">
          <div className="mission-timeline__ruler">
            <div className="mission-timeline__corner">
              <span>Asset lanes</span>
              <small>Right-click to assign</small>
            </div>
            <div
              ref={plotRef}
              className="mission-timeline__ruler-plot"
              onWheel={zoomAtCursor}
              onPointerDown={beginPan}
              onPointerMove={movePan}
              onPointerUp={endPan}
              onPointerCancel={endPan}
            >
              {ticks.map(timestamp => (
                <span
                  key={timestamp}
                  className="mission-timeline__tick"
                  style={{ left: `${(timestamp - view.start) / (view.end - view.start) * 100}%` }}
                >
                  {formatRulerTime(timestamp, view.end - view.start)}
                </span>
              ))}
              {currentTimeLeft && <span className="mission-timeline__now-line" style={{ left: currentTimeLeft }}/>}
            </div>
          </div>

          <div
            ref={scrollRef}
            className="mission-timeline__scroller"
            onScroll={event => {
              setScrollTop(event.currentTarget.scrollTop);
              setViewportHeight(event.currentTarget.clientHeight);
            }}
          >
            <div className="mission-timeline__lane-space" style={{ height: lanes.length * LANE_HEIGHT }}>
              {visibleLanes.map((lane, visibleIndex) => (
                <TimelineLane
                  key={lane.id}
                  lane={lane}
                  top={(overscanStart + visibleIndex) * LANE_HEIGHT}
                  commands={commandsForLane(allCommands, lane, statusFilter)}
                  view={view}
                  plotWidth={plotWidth}
                  now={now}
                  currentTimeLeft={currentTimeLeft}
                  open={openSwarms.has(lane.groupId)}
                  selectedCommandId={selectedCommandId}
                  onToggle={toggleSwarm}
                  onSelectCommand={setSelectedCommandId}
                  onMove={moveCommand}
                  onResize={resizeCommand}
                  onContextMenu={openContextMenu}
                />
              ))}
              {lanes.length === 0 && (
                <div className="mission-timeline__empty">No UAV lanes match the selected scope.</div>
              )}
            </div>
          </div>
        </div>

        <CommandDetailPanel
          command={selectedCommand}
          aircraftById={aircraftById}
          now={now}
          onDuplicate={duplicateCommand}
          onDelete={deleteCommand}
          onClose={() => setSelectedCommandId(null)}
        />
      </div>

      {contextMenu && (
        <TimelineContextMenu
          {...contextMenu}
          aircraft={aircraft}
          capabilities={commandCapabilities}
          targets={targets}
          markers={markers}
          routes={routes}
          taxiRoutes={taxiRoutes}
          takeoffRoutes={takeoffRoutes}
          climbRoutes={climbRoutes}
          onQueue={queueCommand}
          onRequestPathDraw={onRequestPathDraw}
          onRequestMapTarget={onRequestMapTarget}
          onClose={() => setContextMenu(null)}
        />
      )}
    </section>
  );
}
