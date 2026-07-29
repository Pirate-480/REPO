import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "./icons/Icon.jsx";
import {
  fetchCommandTimeline,
  fetchSimTime,
  rescheduleCommand,
  submitCommand,
  syncSimulationFleet,
} from "@proxy/backendMissionClient.js";

const COMMANDS = [
  ["TAXI", "Taxi", "ground"],
  ["TAKEOFF", "Takeoff", "ground"],
  ["CLIMB", "Climb", "flight"],
  ["FOLLOW_ROUTE", "Follow route", "flight"],
  ["JOIN_SWARM", "Join swarm", "formation"],
  ["LEAVE_SWARM", "Leave swarm", "formation"],
  ["GO_TO_POINT", "Go to point", "mission"],
  ["GO_TO_TARGET", "Go to target", "mission"],
  ["DIVE_NOW", "Dive now", "emergency"],
  ["RETURN_TO_RUNWAY", "Return to runway", "emergency"],
].map(([type, label, tone]) => ({ type, label, tone }));

const DEFAULT_PARAMETERS = {
  TAXI: { airport_id: "TR-MARMARA-01", start_node_id: "APRON-A", destination_node_id: "HOLD-09", max_ground_speed_mps: 12, hold_short: true },
  TAKEOFF: { airport_id: "TR-MARMARA-01", runway_id: "RWY-09-27", target_altitude_msl: 1200, initial_heading_deg: 90, formation_takeoff_mode: "SEQUENTIAL", separation_seconds: 15 },
  CLIMB: { target_altitude_msl: 2000, target_speed_mps: 25, rate_limit_mps: 3, resume_route: true },
  FOLLOW_ROUTE: { route_id: "", waypoints: [], restricted_areas: [], formation: "V", replan_policy: "SAFE_REPLACE" },
  JOIN_SWARM: { target_mission_id: "", target_swarm_id: "", formation: "V", join_strategy: "REAR_SAFE_SLOT", rendezvous_timeout_s: 180 },
  LEAVE_SWARM: { exit_direction: "RIGHT", separation_distance_m: 100, next_action: "LOITER" },
  GO_TO_POINT: { point: { lat: null, lon: null, alt: 1200 }, arrival_radius_m: 80, hold_after_arrival: false, allow_auto_launch: false },
  GO_TO_TARGET: { target_id: "", target: null, approach_mode: "STANDOFF", standoff_distance_m: 300, heading_constraint_deg: null, hold_after_arrival: true },
  DIVE_NOW: { target: { lat: null, lon: null, alt: 600 }, min_agl_m: 150, max_descent_rate_mps: 12, pullout_altitude_msl: 900, post_dive_action: "CLIMB" },
  RETURN_TO_RUNWAY: { airport_id: "", runway_id: "", arrival_altitude_msl: 900, go_around_policy: "AUTO", land_sequentially: true },
};

const labelTime = seconds => new Date(seconds * 1000).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const stableId = () => globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
const TIMELINE_MIN_HEIGHT = 220;
const TIMELINE_BOTTOM_OFFSET = 28;
const TIMELINE_HEIGHT_STORAGE_KEY = "uav-gcs.timeline-height";

function readTimelineHeight() {
  try {
    const saved = Number(globalThis.localStorage?.getItem(TIMELINE_HEIGHT_STORAGE_KEY));
    return Number.isFinite(saved) ? Math.max(TIMELINE_MIN_HEIGHT, saved) : 390;
  } catch {
    return 390;
  }
}

function makeEntities(acs, swarmRecords) {
  const aircraftByFleetId = new Map(acs.map(aircraft => [String(aircraft.fleetEntityId ?? aircraft.id), aircraft]));
  const assignedAircraftIds = new Set();
  const swarms = (swarmRecords ?? []).map(record => {
    const members = record.member_ids
      .map(memberId => aircraftByFleetId.get(String(memberId)))
      .filter(Boolean);
    members.forEach(member => assignedAircraftIds.add(member.id));
    return {
      id: String(record.swarm_id),
      label: record.name,
      kind: "swarm",
      members,
      record,
    };
  });
  const singles = acs
    .filter(aircraft => !assignedAircraftIds.has(aircraft.id))
    .map(aircraft => ({ id: String(aircraft.id), label: aircraft.name ?? `UAV-${aircraft.id}`, kind: "aircraft", aircraft }));
  return [...swarms, ...singles];
}
function hasScheduledTaxiBefore(target, commands, executeAt) {
  return commands.some(command =>
    command.type === "TAXI"
    && ["ACCEPTED", "SCHEDULED", "EXECUTING"].includes(command.status)
    && command.scheduledFor <= executeAt
    && (target.kind === "swarm"
      ? command.swarmId === target.id
      : !command.swarmId && command.aircraftIds.includes(target.id))
  );
}

function takeoffContext(target, groundOperationStatus, taxiScheduledBefore = false) {
  const members = target.kind === "swarm" ? target.members : [target.aircraft].filter(Boolean);
  const states = groundOperationStatus?.aircraft ?? [];
  const runways = groundOperationStatus?.runways ?? [];
  const stagingZones = groundOperationStatus?.staging_zones ?? [];
  const waiting = [];
  const linkedRunwaySets = [];
  const stagingZoneIds = new Set();
  for (const aircraft of members) {
    const state = states.find(item => String(item.aircraft_id) === String(aircraft.fleetEntityId ?? aircraft.id) || String(item.aircraft_id) === String(aircraft.id));
    if (!state) {
      if (!taxiScheduledBefore) waiting.push(`${aircraft.name ?? aircraft.id}: not applied to staging simulation`);
    } else if (state.phase !== "QUEUED_FOR_TAKEOFF") {
      if (!taxiScheduledBefore) waiting.push(`${aircraft.name ?? aircraft.id}: ${state.phase}`);
    } else {
      const staging = stagingZones.find(item => item.staging_zone_id === state.staging_zone_id);
      const linkedRunways = staging?.linked_runways ?? [];
      if (linkedRunways.length === 0) waiting.push(`${aircraft.name ?? aircraft.id}: no linked runway in staging zone`);
      else {
        linkedRunwaySets.push(new Set(linkedRunways.map(runway => runway.runway_id)));
        stagingZoneIds.add(state.staging_zone_id);
      }
    }
  }
  if (waiting.length) return { ok: false, reason: waiting.join("; ") };
  const commonRunwayIds = linkedRunwaySets.reduce((common, ids) => new Set([...common].filter(id => ids.has(id))), linkedRunwaySets[0] ?? new Set());
  const available = runways.find(runway => commonRunwayIds.has(runway.runway_id) && runway.available);
  if (linkedRunwaySets.length > 0 && !available) return { ok: false, reason: "No common linked active runway with available queue capacity" };
  if (taxiScheduledBefore) {
    return {
      ok: true,
      runway: available ?? null,
      message: "Taxi is scheduled first. Takeoff will wait at hold-short, then proceed to the configured runway and default loiter.",
    };
  }
  return { ok: true, runway: available, message: `Staging ${[...stagingZoneIds].join(", ")} → Runway ${available.runway_id} · no destination selected — will loiter after takeoff.` };
}

function replayCommands(events) {
  const records = new Map();
  for (const event of [...events].sort((a, b) => a.event_id - b.event_id)) {
    const payload = event.payload ?? {};
    let record = records.get(event.command_id);
    if (!record && event.type === "COMMAND_ACCEPTED") {
      record = {
        commandId: event.command_id,
        type: payload.command_type ?? "UNKNOWN",
        swarmId: payload.swarm_id ?? null,
        aircraftIds: event.aircraft_ids ?? [],
        scheduledFor: payload.scheduled_for ?? event.sim_time,
        status: payload.command_status ?? "ACCEPTED", stateVersion: payload.state_version,
      };
      records.set(event.command_id, record);
    }
    if (!record) continue;
    if (Number.isFinite(payload.scheduled_for)) record.scheduledFor = payload.scheduled_for;
    if (payload.command_status) record.status = payload.command_status; if (payload.outcomes) record.aircraftOutcomes = payload.outcomes; if (Number.isInteger(payload.state_version)) record.stateVersion = payload.state_version;
  }
  return [...records.values()];
}

export default function ExpanderPanel({ acs = [], swarms = [], routes = [], targets = [], markers = [], groundOperationStatus = { aircraft: [], runways: [] }, onReset, onClose }) {
  const [events, setEvents] = useState([]);
  const [simTime, setSimTime] = useState(null);
  const [menu, setMenu] = useState(null);
  const [editor, setEditor] = useState(null);
  const [previews, setPreviews] = useState({});
  const [notice, setNotice] = useState("BACKEND TIMELINE: connecting");
  const [zoom, setZoom] = useState("HOUR");
  const [openSwarms, setOpenSwarms] = useState(() => new Set());
  const [timelineHeight, setTimelineHeight] = useState(readTimelineHeight);
  const [isResizing, setIsResizing] = useState(false);
  const gridRef = useRef(null);
  const resizePointerId = useRef(null);
  const latestEventId = useRef(0);
  const entities = useMemo(() => makeEntities(acs, swarms), [acs, swarms]);
  const commands = useMemo(() => replayCommands(events), [events]);
  const latestGroundAudit = groundOperationStatus.history?.at(-1) ?? null;
  const pixelsPerSecond = zoom === "MINUTE" ? 1.2 : zoom === "HOUR" ? 0.16 : 0.025;
  const unit = zoom === "MINUTE" ? 60 : zoom === "HOUR" ? 900 : 3600;
  const span = unit * 80;
  const startTime = (simTime ?? 0) - span / 2;

  const maxTimelineHeight = () => Math.max(TIMELINE_MIN_HEIGHT, (globalThis.innerHeight || 900) - TIMELINE_BOTTOM_OFFSET - 30);
  const clampTimelineHeight = value => Math.round(Math.min(maxTimelineHeight(), Math.max(TIMELINE_MIN_HEIGHT, value)));
  const resizeFromPointer = clientY => setTimelineHeight(clampTimelineHeight((globalThis.innerHeight || 900) - clientY - TIMELINE_BOTTOM_OFFSET));
  const finishResize = event => {
    if (resizePointerId.current !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId);
    resizePointerId.current = null;
    setIsResizing(false);
  };
  const startResize = event => {
    event.preventDefault();
    resizePointerId.current = event.pointerId;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setIsResizing(true);
    resizeFromPointer(event.clientY);
  };
  const resizeWithKeyboard = event => {
    const step = event.shiftKey ? 80 : 24;
    if (event.key === "ArrowUp") setTimelineHeight(value => clampTimelineHeight(value + step));
    else if (event.key === "ArrowDown") setTimelineHeight(value => clampTimelineHeight(value - step));
    else if (event.key === "Home") setTimelineHeight(TIMELINE_MIN_HEIGHT);
    else if (event.key === "End") setTimelineHeight(maxTimelineHeight());
    else return;
    event.preventDefault();
  };

  useEffect(() => {
    try { globalThis.localStorage?.setItem(TIMELINE_HEIGHT_STORAGE_KEY, String(timelineHeight)); } catch { /* Storage is optional. */ }
  }, [timelineHeight]);

  const refresh = async () => {
    const [clock, replay] = await Promise.all([fetchSimTime(), fetchCommandTimeline(latestEventId.current)]);
    setSimTime(clock.time);
    if (replay.events?.length) {
      latestEventId.current = Math.max(latestEventId.current, ...replay.events.map(event => event.event_id));
      setEvents(previous => {
        const known = new Set(previous.map(event => event.event_id));
        return [...previous, ...replay.events.filter(event => !known.has(event.event_id))].slice(-10000);
      });
    }
    setNotice(`BACKEND TIMELINE · SIM ${clock.paused ? "PAUSED" : `${clock.scale}×`}`);
  };

  useEffect(() => {
    refresh().catch(error => setNotice(`BACKEND UNAVAILABLE · ${error.message}`));
    const timer = window.setInterval(() => refresh().catch(error => setNotice(`BACKEND UNAVAILABLE · ${error.message}`)), 1500);
    return () => window.clearInterval(timer);
  }, []);

  const twinFleetPayload = acs.map((aircraft, index) => {
    const coords = aircraft.currentCoords ?? aircraft.position;
    return {
      aircraft_id: String(aircraft.fleetEntityId ?? aircraft.id),
      position: Array.isArray(coords) && Number.isFinite(coords[0]) && Number.isFinite(coords[1])
        ? { lat: coords[0], lon: coords[1], alt: Number(coords[2]) || Number(aircraft.altitudeMslFt) / 3.280839895 || 1200 }
        : { lat: 40.976 + index * 0.0001, lon: 28.814, alt: 1200 },
    };
  });
  const dispatch = async (definition, target, executeAt, parameters) => {
    const takeoff = definition.type === "TAKEOFF" ? takeoffContext(target, groundOperationStatus, hasScheduledTaxiBefore(target, commands, executeAt)) : null;
    if (takeoff && !takeoff.ok) {
      setNotice(`TAKEOFF BLOCKED · ${takeoff.reason}`);
      return;
    }
    const resolvedParameters = takeoff?.runway
      ? { ...parameters, runway_id: takeoff.runway.runway_id }
      : parameters;
    const envelope = {
      client_command_id: `timeline-${stableId()}`,
      type: definition.type,
      execute_at: executeAt,
      parameters: resolvedParameters,
      ...(target.kind === "swarm" ? { swarm_id: target.id } : { aircraft_ids: [target.id] }),
    };
    try {
      await syncSimulationFleet(twinFleetPayload);
      await submitCommand(envelope);
      setNotice("BACKEND ACCEPTED · replay updated");
      setEditor(null);
      setMenu(null);
      await refresh();
    } catch (error) {
      setNotice(`BACKEND REJECTED · ${error.message}`);
    }
  };

  const requestReschedule = async (command, executeAt) => {
    const previous = previews[command.commandId];
    setPreviews(items => ({ ...items, [command.commandId]: executeAt }));
    try {
      const current = commands.find(item => item.commandId === command.commandId);
      await rescheduleCommand(command.commandId, { execute_at: executeAt, expected_state_version: current?.stateVersion });
      setPreviews(items => { const next = { ...items }; delete next[command.commandId]; return next; });
      setNotice("BACKEND RESCHEDULED · replay updated");
      await refresh();
    } catch (error) {
      setPreviews(items => {
        const next = { ...items };
        if (previous === undefined) delete next[command.commandId]; else next[command.commandId] = previous;
        return next;
      });
      setNotice(`RESCHEDULE ROLLED BACK · ${error.message}`);
      await refresh().catch(() => {});
    }
  };

  const onLaneMenu = (event, target) => {
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    const left = gridRef.current?.scrollLeft ?? 0;
    const executeAt = startTime + (left + event.clientX - bounds.left) / pixelsPerSecond;
    setMenu({ x: event.clientX, y: event.clientY, target, executeAt });
  };

  const commandForEntity = entity => commands.filter(command =>
    entity.kind === "swarm"
      ? command.swarmId === entity.id
      : command.aircraftIds.includes(entity.id) && !command.swarmId
  );
  const getTakeoffContext = (target, executeAt) => takeoffContext(
    target,
    groundOperationStatus,
    hasScheduledTaxiBefore(target, commands, executeAt),
  );

  return <section className={`expander-panel expander-panel--timeline${isResizing ? " is-resizing" : ""}`} style={{ "--timeline-height": `${timelineHeight}px` }}>
    <div
      className="timeline-resize-handle"
      role="separator"
      aria-label="Resize command timeline vertically"
      aria-orientation="horizontal"
      aria-valuemin={TIMELINE_MIN_HEIGHT}
      aria-valuemax={maxTimelineHeight()}
      aria-valuenow={timelineHeight}
      tabIndex={0}
      onPointerDown={startResize}
      onPointerMove={event => { if (resizePointerId.current === event.pointerId) resizeFromPointer(event.clientY); }}
      onPointerUp={finishResize}
      onPointerCancel={finishResize}
      onKeyDown={resizeWithKeyboard}
      title="Drag to resize. Arrow keys resize; Shift + Arrow changes faster."
    />
    <header className="timeline-header">
      <div className="timeline-header__title"><Icon name="expander" size={14}/> COMMAND TIMELINE</div>
      <div className="timeline-usage-hint">RIGHT-CLICK: ADD · DRAG: RESCHEDULE · SIM TIME</div>
      <div role="status" className="timeline-usage-hint">{notice}</div>
      <div className="timeline-usage-hint"><Icon name="orbit" size={11}/> TAKEOFF DEFAULT · No destination selected — will loiter after takeoff.</div>
      {latestGroundAudit && <div className="timeline-usage-hint"><Icon name="list" size={11}/> GROUND AUDIT · {latestGroundAudit.type} · {(latestGroundAudit.aircraft_ids ?? []).join(", ") || latestGroundAudit.staging_zone_id || "system"}</div>}
      <div className="timeline-header__actions">
        {["MINUTE", "HOUR", "DAY"].map(value => <button key={value} className={zoom === value ? "is-active" : ""} onClick={() => setZoom(value)}>{value}</button>)}
        <button onClick={() => refresh().catch(error => setNotice(error.message))}>REFRESH</button>{onReset && <button className="is-emergency" onClick={onReset} title="Remove all volatile simulation data; airport infrastructure remains">RESET SIMULATION</button>}
        <button onClick={onClose} title="Close timeline"><Icon name="close" size={13}/></button>
      </div>
    </header>
    <div className="timeline-grid" ref={gridRef}>
      <aside className="timeline-entities">
        <div className="timeline-entities__head">COMMAND TARGET</div>
        {entities.map(entity => <div key={entity.kind + entity.id}>
          {entity.kind === "swarm"
            ? <button className="timeline-group" type="button" aria-expanded={openSwarms.has(entity.id)} title={`Swarm: ${entity.label} (${entity.members.length} aircraft)`} onClick={() => setOpenSwarms(current => { const next = new Set(current); if (next.has(entity.id)) next.delete(entity.id); else next.add(entity.id); return next; })}>
                <span className="timeline-group__chevron" aria-hidden="true">{openSwarms.has(entity.id) ? "⌄" : "›"}</span><i className="timeline-group__dot"/><span className="timeline-target-kind">SWARM</span><span className="timeline-target-label">{entity.label}</span><em>{entity.members.length} UAV</em>
              </button>
            : <div className="timeline-entity timeline-entity--single" title={`Individual aircraft: ${entity.label}`}><span className="timeline-target-kind">UAV</span><span className="timeline-target-label">{entity.label}</span></div>}
          {entity.kind === "swarm" && openSwarms.has(entity.id) && entity.members.map(member => <div className="timeline-entity timeline-entity--member" key={member.id} title={`Member of ${entity.label}: ${member.name ?? `UAV-${member.id}`}`}><span className="timeline-entity__branch" aria-hidden="true">↳</span><span className="timeline-target-kind">UAV</span><span className="timeline-target-label">{member.name ?? `UAV-${member.id}`}</span></div>)}
        </div>)}
      </aside>
      <main className="timeline-track" style={{ minWidth: Math.max(900, span * pixelsPerSecond) }}>
        <div className="timeline-scale">{Array.from({ length: 9 }, (_, index) => <span key={index}>{labelTime(startTime + index * span / 8)}</span>)}</div>
        {entities.map(entity => <div key={entity.kind + entity.id}>
          <TimelineLane target={entity} commands={commandForEntity(entity)} startTime={startTime} span={span} pixelsPerSecond={pixelsPerSecond} previews={previews} onContextMenu={onLaneMenu} onReschedule={requestReschedule}/>
          {entity.kind === "swarm" && openSwarms.has(entity.id) && entity.members.map(member => <TimelineLane key={member.id} target={{ id: String(member.id), kind: "aircraft", label: member.name ?? `UAV-${member.id}` }} commands={commands.filter(command => !command.swarmId && command.aircraftIds.includes(String(member.id)))} startTime={startTime} span={span} pixelsPerSecond={pixelsPerSecond} previews={previews} onContextMenu={onLaneMenu} onReschedule={requestReschedule}/>)}
        </div>)}
      </main>
    </div>
    {menu && createPortal(<CommandMenu menu={menu} takeoff={getTakeoffContext(menu.target, menu.executeAt)} onChoose={definition => { setEditor({ ...menu, definition }); setMenu(null); }}/>, document.body)}
    {editor && <CommandEditor editor={editor} takeoff={editor.definition.type === "TAKEOFF" ? getTakeoffContext(editor.target, editor.executeAt) : null} routes={routes} targets={targets} markers={markers} swarms={swarms} onCancel={() => setEditor(null)} onConfirm={parameters => dispatch(editor.definition, editor.target, editor.executeAt, parameters)}/>}
  </section>;
}

function TimelineLane({ target, commands, startTime, span, pixelsPerSecond, previews, onContextMenu, onReschedule }) {
  const drop = event => {
    event.preventDefault();
    const raw = event.dataTransfer.getData("text/timeline-command");
    const command = commands.find(item => item.commandId === raw);
    if (!command) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const scrollLeft = event.currentTarget.closest(".timeline-grid")?.scrollLeft ?? 0;
    onReschedule(command, startTime + (scrollLeft + event.clientX - bounds.left) / pixelsPerSecond);
  };
  return <div className={`timeline-lane ${target.kind === "swarm" ? "timeline-lane--swarm" : ""}`} onContextMenu={event => onContextMenu(event, target)} onDragOver={event => event.preventDefault()} onDrop={drop}>
    {commands.map(command => {
      const scheduledFor = previews[command.commandId] ?? command.scheduledFor;
      const left = (scheduledFor - startTime) / span * 100;
      const definition = COMMANDS.find(item => item.type === command.type);
      const failed = Object.entries(command.aircraftOutcomes ?? {}).filter(([, outcome]) => outcome !== "APPLIED"); const outcomeText = failed.map(([id, outcome]) => `${id}: ${outcome}`).join("; "); return <div key={command.commandId} draggable onDragStart={event => event.dataTransfer.setData("text/timeline-command", command.commandId)} className={`timeline-command timeline-command--${definition?.tone ?? "flight"} timeline-command--${command.status.toLowerCase()}`} style={{ left: `${left}%`, width: "146px" }} title={`${definition?.label ?? command.type} · ${command.status}${outcomeText ? ` · ${outcomeText}` : ""} · ${labelTime(scheduledFor)}`}><Icon name={failed.length ? "warning" : "route"} size={10}/><span>{definition?.label ?? command.type}</span><small>{failed.length ? `${failed.length} UAV blocked` : command.status}</small></div>;
    })}
  </div>;
}

function CommandMenu({ menu, takeoff, onChoose }) {
  return <div className="timeline-command-menu" style={{ left: menu.x, top: menu.y }}>
    <small>{menu.target.label} · {labelTime(menu.executeAt)}</small>
    {COMMANDS.map(command => {
      const blocked = command.type === "TAKEOFF" && !takeoff?.ok;
      return <button key={command.type} disabled={blocked} title={blocked ? takeoff.reason : command.type === "TAKEOFF" ? takeoff.message : ""} className={command.tone === "emergency" ? "is-emergency" : ""} onClick={() => onChoose(command)}><i className={`tone-${command.tone}`}/>{command.label}{blocked ? " · unavailable" : ""}</button>;
    })}
  </div>;
}

function drawingLabel(item, fallback) {
  return item?.properties?.name?.trim() || item?.name?.trim() || `${fallback} ${item?.id ?? ""}`.trim();
}

function drawingPoint(item) {
  const coordinate = Array.isArray(item?.coordinates?.[0]) ? item.coordinates[0] : item?.coordinates;
  if (!Array.isArray(coordinate) || !Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1])) return null;
  const altitude = Number(item?.properties?.altitude);
  return { lat: coordinate[0], lon: coordinate[1], alt: Number.isFinite(altitude) ? altitude : 1200 };
}

function routeWaypoints(route) {
  return (route?.coordinates ?? [])
    .map(([lat, lon], index) => {
      const altitude = Number(route?.properties?.altitudesM?.[index]);
      return Number.isFinite(lat) && Number.isFinite(lon)
        ? { lat, lon, alt: Number.isFinite(altitude) ? altitude : 1200 }
        : null;
    })
    .filter(Boolean);
}

function CommandEditor({ editor, takeoff, routes = [], targets = [], markers = [], swarms = [], onCancel, onConfirm }) {
  const [value, setValue] = useState(() => JSON.stringify(DEFAULT_PARAMETERS[editor.definition.type], null, 2));
  const [error, setError] = useState("");
  const parameters = (() => { try { return JSON.parse(value); } catch { return {}; } })();
  const updateParameters = patch => {
    try {
      setValue(JSON.stringify({ ...JSON.parse(value), ...patch }, null, 2));
      setError("");
    } catch {
      setError("Fix the JSON before selecting a map resource.");
    }
  };
  const submit = event => {
    event.preventDefault();
    try { onConfirm(JSON.parse(value)); } catch { setError("Parameters must be valid JSON and match the selected command contract."); }
  };
  const mapPoints = [
    ...targets.map(item => ({ item, label: `Target - ${drawingLabel(item, "Target")}` })),
    ...markers.map(item => ({ item, label: `Marker - ${drawingLabel(item, "Marker")}` })),
  ].filter(option => drawingPoint(option.item));
  return <div className="timeline-editor-backdrop"><form className="timeline-editor" onSubmit={submit}>
    <header><span><Icon name="target" size={14}/>{editor.definition.label}</span><button type="button" onClick={onCancel}><Icon name="close" size={12}/></button></header>
    <p>Target: <b>{editor.target.label}</b> - execution: <b>{labelTime(editor.executeAt)}</b>. The backend validates these parameters before accepting the command.</p>
    {takeoff?.ok && <p><Icon name="runway" size={12}/> {takeoff.message} The linked runway is selected automatically.</p>}
    {editor.definition.type === "FOLLOW_ROUTE" && <label>MAP ROUTE<select aria-label="Map route" value={parameters.route_id ?? ""} onChange={event => { const route = routes.find(item => String(item.id) === event.target.value); if (route) updateParameters({ route_id: String(route.id), waypoints: routeWaypoints(route) }); }}><option value="">Select a saved route</option>{routes.map(route => <option key={route.id} value={route.id}>{drawingLabel(route, "Route")}</option>)}</select></label>}
    {editor.definition.type === "GO_TO_TARGET" && <label>MAP TARGET<select aria-label="Map target" value={parameters.target_id ?? ""} onChange={event => { const target = targets.find(item => String(item.id) === event.target.value); const point = drawingPoint(target); if (target && point) updateParameters({ target_id: String(target.id), target: point }); }}><option value="">Select a map target</option>{targets.map(target => <option key={target.id} value={target.id}>{drawingLabel(target, "Target")}</option>)}</select></label>}
    {editor.definition.type === "GO_TO_POINT" && <label>MAP POINT<select aria-label="Map point" value="" onChange={event => { const option = mapPoints.find(item => String(item.item.id) === event.target.value); const point = drawingPoint(option?.item); if (point) updateParameters({ point }); }}><option value="">Select a target or marker</option>{mapPoints.map(option => <option key={option.item.id} value={option.item.id}>{option.label}</option>)}</select></label>}
    {editor.definition.type === "JOIN_SWARM" && <label>TARGET SWARM<select aria-label="Target swarm" value={parameters.target_swarm_id ?? ""} onChange={event => { const swarm = swarms.find(item => String(item.swarm_id) === event.target.value); if (swarm) updateParameters({ target_swarm_id: swarm.swarm_id, target_mission_id: swarm.active_mission_id ?? "" }); }}><option value="">Select a backend swarm</option>{swarms.map(swarm => <option key={swarm.swarm_id} value={swarm.swarm_id}>{swarm.name} - {swarm.member_ids.length} aircraft</option>)}</select></label>}
    {editor.definition.type === "LEAVE_SWARM" && <label>NEXT ACTION<select aria-label="Leave swarm next action" value={parameters.next_action ?? "LOITER"} onChange={event => updateParameters({ next_action: event.target.value })}><option value="LOITER">Loiter</option><option value="FOLLOW_ROUTE">Follow route</option></select></label>}
    <label>COMMAND PARAMETERS (JSON)<textarea value={value} onChange={event => setValue(event.target.value)} rows="10"/></label>
    {error && <p className="timeline-editor__error">{error}</p>}
    <footer><button type="button" onClick={onCancel}>CANCEL</button><button className="is-confirm" type="submit">SUBMIT TO BACKEND</button></footer>
  </form></div>;
}