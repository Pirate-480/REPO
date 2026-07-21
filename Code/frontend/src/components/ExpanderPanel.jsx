import { useMemo, useState } from "react";
import { TASK_TYPES } from "../services/TelemetryData.js";
import { getSwarmColor } from "../engine/swarmColors.js";
import Icon from "./icons/Icon.jsx";

const UNASSIGNED_GROUP_ID = "UNASSIGNED";
const RECORD_LIMIT = 8;
const EVENT_LIMIT = 60;
const EVENT_FILTERS = [
  { id: "ALL", label: "All Events" },
  { id: "MISSIONS", label: "Missions" },
  { id: "AIRCRAFT", label: "Aircraft" },
  { id: "ALERTS", label: "Alerts" },
];
const RECORD_FILTERS = [
  { id: "ACTIVE", label: "Active" },
  { id: "ALL", label: "All Records" },
  { id: "MISSION", label: "Missions" },
  { id: "TRIP", label: "Trips" },
];

function taskLabel(id) {
  if (!id) return "Idle";
  return TASK_TYPES.find(task => task.id === id)?.label ?? String(id).replaceAll("_", " ");
}

function finiteNumber(value) {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function average(values) {
  const numbers = values.map(finiteNumber).filter(value => value != null);
  if (numbers.length === 0) return null;
  return Math.round(numbers.reduce((sum, value) => sum + value, 0) / numbers.length);
}

function percentFromUnit(value) {
  const parsed = finiteNumber(value);
  if (parsed == null) return 0;
  return Math.round(Math.max(0, Math.min(1, parsed)) * 100);
}

function formatNumber(value, suffix = "") {
  const parsed = finiteNumber(value);
  return parsed == null ? "--" : `${Math.round(parsed)}${suffix}`;
}

function formatBattery(value) {
  return formatNumber(value, "%");
}

function batteryClass(value) {
  const parsed = finiteNumber(value);
  if (parsed == null) return "";
  if (parsed <= 20) return "is-danger";
  if (parsed <= 35) return "is-warning";
  return "is-ok";
}

function aircraftStatus(aircraft) {
  if (aircraft.geofenceAlert) return "GEOFENCE";
  if (aircraft.collisionAlert) return "COLLISION";
  if (aircraft.rtb) return "RTB";
  if (aircraft.moving) return taskLabel(aircraft.currentTask || "EN_ROUTE");
  return taskLabel(aircraft.currentTask || "IDLE");
}

function statusClass(label) {
  if (/GEOFENCE|COLLISION|ERROR|FAIL|BREACH/.test(label)) return "is-danger";
  if (/RTB|WARN|STALE|TIMEOUT/.test(label)) return "is-warning";
  if (/IDLE/.test(label)) return "";
  return "is-ok";
}

function buildGroups(aircraft) {
  const groupsById = new Map();
  for (const member of aircraft) {
    const groupId = member.swarmId == null ? UNASSIGNED_GROUP_ID : String(member.swarmId);
    if (!groupsById.has(groupId)) {
      groupsById.set(groupId, {
        id: groupId,
        swarmId: member.swarmId ?? null,
        label: member.swarmId == null ? "UNASSIGNED" : `SWARM-${member.swarmId}`,
        members: [],
      });
    }
    groupsById.get(groupId).members.push(member);
  }
  return [...groupsById.values()].sort((left, right) => {
    if (left.id === UNASSIGNED_GROUP_ID) return 1;
    if (right.id === UNASSIGNED_GROUP_ID) return -1;
    return Number(left.id) - Number(right.id);
  });
}

function summarizeMembers(members) {
  return {
    moving: members.filter(member => member.moving).length,
    alerts: members.filter(member => member.geofenceAlert || member.collisionAlert).length,
    averageBattery: average(members.map(member => member.battery)),
  };
}

function eventLevel(event) {
  const level = String(event.level || event.severity || "").toLowerCase();
  if (/critical|danger|error|failed|breach/.test(level)) return "danger";
  if (/warn|timeout|rejected|stale|deviation/.test(level)) return "warning";
  if (/REJECTED|TIMEOUT|FAILED|DEVIATION|STALE|ALERT/.test(event.type || "")) return "warning";
  return "info";
}

function eventCategory(event) {
  const type = String(event.type || "");
  if (eventLevel(event) !== "info" || type.includes("ALERT")) return "ALERTS";
  if (type.includes("MISSION") || type.includes("TRIP")) return "MISSIONS";
  if (type.includes("AIRCRAFT") || event.aircraftId != null) return "AIRCRAFT";
  return "SYSTEM";
}

function eventTypeLabel(type) {
  return String(type || "EVENT").replaceAll("_", " ");
}

function formatTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  return date.toLocaleTimeString("en-GB", { hour12: false });
}

function recordTitle(record) {
  const prefix = record.recordType === "TRIP" ? "TRIP" : "MISSION";
  return `${prefix}-${record.missionId}`;
}

function latestSnapshot(record) {
  return record.snapshots?.at(-1) ?? null;
}

function recordProgress(record) {
  const latest = latestSnapshot(record);
  return percentFromUnit(latest?.missionProgress ?? (record.status === "DONE" ? 1 : 0));
}

function recordAge(record) {
  const timestamp = latestSnapshot(record)?.timestamp ?? record.startedAt;
  const ageSeconds = Math.max(0, Math.round((Date.now() - Number(timestamp || Date.now())) / 1000));
  return ageSeconds < 60 ? `${ageSeconds}s` : `${Math.round(ageSeconds / 60)}m`;
}

function aircraftMatches(aircraft, query, taskFilter) {
  const currentTask = aircraft.currentTask || "IDLE";
  if (taskFilter !== "ALL" && currentTask !== taskFilter) return false;
  if (!query) return true;
  const haystack = [
    aircraft.name,
    aircraft.id,
    aircraft.systemId,
    aircraft.swarmId == null ? "unassigned" : `swarm ${aircraft.swarmId}`,
    taskLabel(currentTask),
    aircraftStatus(aircraft),
  ].join(" ").toLowerCase();
  return haystack.includes(query);
}

export default function ExpanderPanel({ acs = [], timeline, onClose }) {
  const [openSwarms, setOpenSwarms] = useState(() => new Set());
  const [queryText, setQueryText] = useState("");
  const [taskFilter, setTaskFilter] = useState("ALL");
  const [recordFilter, setRecordFilter] = useState("ACTIVE");
  const [eventFilter, setEventFilter] = useState("ALL");

  const aircraft = Array.isArray(acs) ? acs : [];
  const records = timeline?.records ?? [];
  const events = timeline?.events ?? [];
  const query = queryText.trim().toLowerCase();

  const groups = useMemo(() => buildGroups(aircraft), [aircraft]);
  const taskOptions = useMemo(() => {
    const ids = new Set(aircraft.map(member => member.currentTask || "IDLE"));
    return [...ids].sort((left, right) => taskLabel(left).localeCompare(taskLabel(right)));
  }, [aircraft]);

  const filteredGroups = useMemo(() => groups
    .map(group => ({
      ...group,
      members: group.members.filter(member => aircraftMatches(member, query, taskFilter)),
    }))
    .filter(group => group.members.length > 0), [groups, query, taskFilter]);

  const visibleRecords = useMemo(() => records.filter(record => {
    if (recordFilter === "ACTIVE") return record.status === "ACTIVE";
    if (recordFilter === "MISSION") return record.recordType === "MISSION";
    if (recordFilter === "TRIP") return record.recordType === "TRIP";
    return true;
  }).slice(0, RECORD_LIMIT), [records, recordFilter]);

  const visibleEvents = useMemo(() => events
    .filter(event => eventFilter === "ALL" || eventCategory(event) === eventFilter)
    .slice(0, EVENT_LIMIT), [events, eventFilter]);

  const activeRecords = records.filter(record => record.status === "ACTIVE");
  const alertCount = aircraft.filter(member => member.geofenceAlert || member.collisionAlert).length;
  const overview = {
    live: aircraft.length,
    moving: aircraft.filter(member => member.moving).length,
    active: activeRecords.length,
    alerts: alertCount,
    averageBattery: average(aircraft.map(member => member.battery)),
  };

  const toggle = id => setOpenSwarms(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const expandVisible = () => setOpenSwarms(new Set(filteredGroups.map(group => group.id)));
  const collapseAll = () => setOpenSwarms(new Set());

  return (
    <div className="expander-panel">
      <div className="expander-panel__header">
        <span className="modal-title"><Icon name="expander"/> TIMELINE</span>
        <button className="modal-close expander-panel__close" onClick={onClose} title="Close timeline">
          <Icon name="close" size={12}/>
          <span>CLOSE</span>
        </button>
      </div>
      <div className="expander-panel__body">
        <section className="timeline-live-section timeline-live-section--records">
          <div className="timeline-live-section__title">Mission Records</div>
          <div className="timeline-overview">
            <div className="timeline-stat"><span>Live UAVs</span><strong>{overview.live}</strong></div>
            <div className="timeline-stat"><span>Moving</span><strong>{overview.moving}</strong></div>
            <div className="timeline-stat"><span>Active</span><strong>{overview.active}</strong></div>
            <div className={`timeline-stat ${overview.alerts > 0 ? "has-alert" : ""}`}><span>Alerts</span><strong>{overview.alerts}</strong></div>
            <div className={`timeline-stat ${batteryClass(overview.averageBattery)}`}><span>Avg Battery</span><strong>{formatBattery(overview.averageBattery)}</strong></div>
          </div>
          <select
            className="timeline-select timeline-select--records"
            value={recordFilter}
            onChange={event => setRecordFilter(event.target.value)}
            aria-label="Filter mission records"
          >
            {RECORD_FILTERS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
          {visibleRecords.length === 0 ? (
            <div className="telemetry-empty">No matching mission records.</div>
          ) : visibleRecords.map(record => {
            const progress = recordProgress(record);
            const sampleCount = record.snapshots?.length ?? 0;
            const memberCount = record.aircraftIds?.length ?? latestSnapshot(record)?.aircraft?.length ?? 0;
            return (
              <div key={record.key} className="timeline-mission-row">
                <div className="timeline-mission-row__main">
                  <strong>{recordTitle(record)}</strong>
                  <span>{record.source} / {record.status}</span>
                </div>
                <div className="timeline-mission-row__progress">
                  <div className="mission-item__progress-bar">
                    <div className="mission-item__progress-fill" style={{ width: `${progress}%` }}/>
                  </div>
                  <b>{progress}%</b>
                </div>
                <div className="timeline-mission-row__meta">
                  <span>{memberCount} UAV</span>
                  <span>{sampleCount} samples</span>
                  <time>{recordAge(record)} ago</time>
                </div>
              </div>
            );
          })}
        </section>

        <section className="timeline-live-section timeline-live-section--aircraft">
          <div className="timeline-live-section__title">Groups and Aircraft</div>
          <div className="timeline-toolbar">
            <label className="timeline-search">
              <Icon name="search" size={12}/>
              <input
                value={queryText}
                onChange={event => setQueryText(event.target.value)}
                placeholder="Search UAV, swarm, status"
                aria-label="Search timeline aircraft"
              />
            </label>
            <select
              className="timeline-select"
              value={taskFilter}
              onChange={event => setTaskFilter(event.target.value)}
              aria-label="Filter aircraft task"
            >
              <option value="ALL">All Tasks</option>
              {taskOptions.map(id => <option key={id} value={id}>{taskLabel(id)}</option>)}
            </select>
            <div className="timeline-actions">
              <button type="button" onClick={expandVisible}>EXPAND</button>
              <button type="button" onClick={collapseAll}>COLLAPSE</button>
            </div>
          </div>
          {filteredGroups.length === 0 && <div className="telemetry-empty">No aircraft match the current filters.</div>}
          {filteredGroups.map(group => {
            const isOpen = openSwarms.has(group.id);
            const summary = summarizeMembers(group.members);
            return (
              <div key={group.id} className="expander-swarm">
                <button type="button" className="expander-swarm__header" onClick={() => toggle(group.id)} aria-expanded={isOpen}>
                  <span className="color-swatch" style={{ background: getSwarmColor(group.swarmId) }}/>
                  <span className="expander-swarm__name">{group.label}</span>
                  <span className="expander-swarm__metric">{summary.moving}/{group.members.length} moving</span>
                  <span className={`expander-swarm__metric ${summary.alerts > 0 ? "is-danger" : ""}`}>{summary.alerts} alerts</span>
                  <span className={`expander-swarm__metric ${batteryClass(summary.averageBattery)}`}>{formatBattery(summary.averageBattery)}</span>
                  <span className="expander-swarm__count">{isOpen ? "v" : ">"}</span>
                </button>
                {isOpen && (
                  <div className="expander-swarm__body">
                    <div className="expander-row expander-row--head">
                      <span>Aircraft</span>
                      <span>Task</span>
                      <span>Speed</span>
                      <span>Alt</span>
                      <span>Battery</span>
                      <span>Status</span>
                    </div>
                    {group.members.map(member => {
                      const status = aircraftStatus(member);
                      return (
                        <div key={member.id} className={`expander-row ${statusClass(status)}`}>
                          <span className="expander-row__name">{member.name || `UAV-${member.id}`}</span>
                          <span className="expander-row__task">{taskLabel(member.currentTask || "IDLE")}</span>
                          <span>{formatNumber(member.speed, " km/h")}</span>
                          <span>{formatNumber(member.altitudeMslFt ?? member.altitude, " ft")}</span>
                          <span className={`expander-row__battery ${batteryClass(member.battery)}`}>{formatBattery(member.battery)}</span>
                          <span className="expander-row__status">{status}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </section>

        <section className="timeline-live-section timeline-live-section--events">
          <div className="timeline-live-section__title">Recent Events</div>
          <select
            className="timeline-select timeline-select--events"
            value={eventFilter}
            onChange={event => setEventFilter(event.target.value)}
            aria-label="Filter timeline events"
          >
            {EVENT_FILTERS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
          {visibleEvents.length === 0 ? (
            <div className="telemetry-empty">No timeline events captured yet.</div>
          ) : visibleEvents.map((event, index) => (
            <div key={`${event.id ?? event.timestamp}-${index}`} className={`timeline-event-row is-${eventLevel(event)}`}>
              <time>{formatTime(event.timestamp)}</time>
              <span className="timeline-event-row__type">{eventTypeLabel(event.type)}</span>
              <span>{event.message}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
