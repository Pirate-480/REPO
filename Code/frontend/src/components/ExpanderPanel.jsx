import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "./icons/Icon.jsx";
import { fetchCommand } from "@proxy/backendMissionClient.js";

const COMMANDS = [
  { type: "taxi", label: "Taxi", tone: "ground" },
  { type: "takeoff", label: "Takeoff", tone: "ground" },
  { type: "climb", label: "Climb", tone: "flight" },
  { type: "route", label: "Route Follow", tone: "flight", needsRoute: true },
  { type: "join-swarm", label: "Join Swarm", tone: "formation", needsSwarm: true },
  { type: "leave-swarm", label: "Leave Swarm", tone: "formation", needsSwarm: true },
  { type: "target", label: "Go to Target", tone: "mission", needsTarget: true },
  { type: "orbit", label: "Orbit / Loiter", tone: "orbit", needsOrbit: true },
  { type: "return", label: "Return", tone: "emergency" },
];
const commandFor = type => COMMANDS.find(command => command.type === type);
const timeLabel = date => date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const commandDuration = type => ["route", "target", "orbit"].includes(type) ? 2.2 : 1.15;

function groupsFor(acs) {
  const groups = new Map();
  for (const aircraft of acs) {
    const id = aircraft.swarmId == null ? "unassigned" : String(aircraft.swarmId);
    if (!groups.has(id)) groups.set(id, { id, label: aircraft.swarmId == null ? "UNASSIGNED" : `SWARM-${aircraft.swarmId}`, members: [] });
    groups.get(id).members.push(aircraft);
  }
  return [...groups.values()];
}

export default function ExpanderPanel({ acs = [], routes = [], onDispatch = null, onClose }) {
  const [openGroups, setOpenGroups] = useState(() => new Set());
  const [commands, setCommands] = useState([]);
  const [backendStatus, setBackendStatus] = useState({ tone: "idle", text: "BACKEND: waiting for a command" });
  const [menu, setMenu] = useState(null);
  const [editor, setEditor] = useState(null);
  const [filter, setFilter] = useState("");
  const [zoom, setZoom] = useState("MINUTE");
  const [panelHeight, setPanelHeight] = useState(310);
  const groups = useMemo(() => groupsFor(acs), [acs]);
  const now = new Date();
  const slotCount = zoom === "MINUTE" ? 7 : zoom === "HOUR" ? 8 : 6;
  const slotMs = zoom === "MINUTE" ? 60000 : zoom === "HOUR" ? 3600000 : 86400000;
  const slots = Array.from({ length: slotCount }, (_, i) => new Date(now.getTime() + (i - 2) * slotMs));
  const live = acs.length;
  const moving = acs.filter(item => item.moving).length;
  const alerts = acs.filter(item => item.geofenceAlert || item.collisionAlert).length;
  const startResize = event => { event.preventDefault(); const startY = event.clientY; const startHeight = panelHeight; const move = moveEvent => setPanelHeight(Math.max(210, Math.min(window.innerHeight - 70, startHeight + startY - moveEvent.clientY))); const stop = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", stop); }; window.addEventListener("pointermove", move); window.addEventListener("pointerup", stop); };
  const showGroup = group => !filter || group.label.toLowerCase().includes(filter.toLowerCase()) || group.members.some(member => String(member.name ?? member.id).toLowerCase().includes(filter.toLowerCase()));
  const addCommand = async (type, target, parameters = {}, executeAt = null) => {
    const definition = commandFor(type);
    try {
      const result = await onDispatch?.({ type, targetId: target.id, parameters, executeAt });
      if (!result?.ok) { setBackendStatus({ tone: "error", text: `BACKEND: command was not accepted${result?.error ? ` · ${result.error}` : ""}` }); return; }
      setBackendStatus({ tone: "ok", text: `BACKEND: ${result.status} · ${result.commandId}` });
      setCommands(previous => [...previous, {
        id: result.commandId, type, targetId: target.id, label: definition.label,
        start: menu?.time ?? 3, duration: commandDuration(type), tone: definition.tone,
        status: result.status?.toLowerCase() ?? "accepted", parameters,
      }]);
    } finally {
      setEditor(null); setMenu(null);
    }
  };  const moveCommand = (id, targetId, start) => setCommands(previous => previous.map(command => command.id === id ? { ...command, targetId, start } : command));
  const deleteCommand = id => setCommands(previous => previous.filter(command => command.id !== id));
  const chooseCommand = definition => {
    if (definition.needsTarget || definition.needsOrbit || definition.needsRoute || definition.needsSwarm) { setEditor({ ...menu, definition }); setMenu(null); }
    else addCommand(definition.type, menu.target, {}, menu.executeAt);
  };

  return <section className="expander-panel expander-panel--timeline" style={{ height: panelHeight }}><div className="timeline-resize-handle" onPointerDown={startResize} title="Drag to resize timeline"/>
    <header className="timeline-header">
      <div className="timeline-header__title"><Icon name="expander" size={14}/> TIMELINE</div><div className="timeline-usage-hint">RIGHT-CLICK: ASSIGN COMMAND · DRAG: RESCHEDULE</div><div role="status" title="Backend command acknowledgement" style={{ color: backendStatus.tone === "error" ? "#ff7777" : backendStatus.tone === "ok" ? "#74e2a3" : "#aab5c6", fontSize: 10, whiteSpace: "nowrap" }}>{backendStatus.text}</div>
      <div className="timeline-summary"><b><span>LIVE UAVs</span>{live}</b><b><span>MOVING</span>{moving}</b><b><span>ACTIVE</span>{commands.filter(command => command.status === "running").length}</b><b className={alerts ? "is-alert" : ""}><span>ALERTS</span>{alerts}</b></div>
      <div className="timeline-header__actions">{["MINUTE", "HOUR", "DAY"].map(option => <button key={option} className={zoom === option ? "is-active" : ""} onClick={() => setZoom(option)}>{option}</button>) }<label><Icon name="search" size={12}/><input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Search"/></label><button onClick={onClose} title="Close timeline"><Icon name="close" size={13}/></button></div>
    </header>
    <div className="timeline-grid" onClick={() => setMenu(null)}>
      <aside className="timeline-entities"><div className="timeline-entities__head">ENTITY</div>{groups.filter(showGroup).map(group => <div key={group.id} className="timeline-group"><button onClick={() => setOpenGroups(previous => { const next = new Set(previous); next.has(group.id) ? next.delete(group.id) : next.add(group.id); return next; })}><span>{openGroups.has(group.id) ? "⌄" : "›"}</span><i/> {group.label} <em>{group.members.length}</em></button>{openGroups.has(group.id) && group.members.map(member => <div className="timeline-entity" key={member.id}>{member.name ?? `UAV-${member.id}`}</div>)}</div>)}</aside>
      <main className="timeline-track"><div className="timeline-scale">{slots.map((slot, index) => <span key={index}>{timeLabel(slot)}</span>)}</div>{groups.filter(showGroup).map(group => <div key={group.id} className="timeline-lane-set"><TimelineLane target={group} kind="swarm" commands={commands} onOpenMenu={setMenu} onMoveCommand={moveCommand} onDeleteCommand={deleteCommand}/>{openGroups.has(group.id) && group.members.map(member => <TimelineLane key={member.id} target={member} commands={commands} onOpenMenu={setMenu} onMoveCommand={moveCommand} onDeleteCommand={deleteCommand}/>)}</div>)}{groups.filter(showGroup).length === 0 && <div className="timeline-no-results">No matching aircraft or swarm.</div>}</main>
    </div>
    {menu && typeof document !== "undefined" && createPortal(<CommandMenu menu={menu} onChoose={chooseCommand}/>, document.body)} 
    {editor && <CommandEditor editor={editor} onCancel={() => setEditor(null)} onConfirm={(parameters) => addCommand(editor.definition.type, editor.target, parameters, editor.executeAt)} groups={groups} routes={routes}/>} 
  </section>;
}

function TimelineLane({ target, kind, commands, slotMs = 60000, onOpenMenu, onMoveCommand, onDeleteCommand }) {
  const relevant = commands.filter(command => String(command.targetId) === String(target.id));
  const openMenu = event => { event.preventDefault(); event.stopPropagation(); const bounds = event.currentTarget.getBoundingClientRect(); const time = Math.max(0, Math.min(6, Math.floor((event.clientX - bounds.left) / bounds.width * 7))); onOpenMenu({ x: event.clientX, y: event.clientY, target, time, executeAt: Math.max(Date.now() / 1000, (Date.now() + (time - 2) * slotMs) / 1000) }); };
  const dropCommand = event => { event.preventDefault(); const id = event.dataTransfer.getData("text/timeline-command"); if (!id) return; const bounds = event.currentTarget.getBoundingClientRect(); const start = Math.max(0, Math.min(6, Math.round((event.clientX - bounds.left) / bounds.width * 7))); onMoveCommand(id, target.id, start); };
  return <div className={`timeline-lane ${kind ? "timeline-lane--swarm" : ""}`} onContextMenu={openMenu} onDragOver={event => event.preventDefault()} onDrop={dropCommand} title="Right-click to assign a command">{Array.from({ length: 7 }, (_, time) => <button key={time} className="timeline-cell" onContextMenu={openMenu}/>)}{relevant.map(command => <div key={command.id} draggable onContextMenu={event => { event.preventDefault(); event.stopPropagation(); if (window.confirm(`Delete ${command.label}?`)) onDeleteCommand(command.id); }} onDragStart={event => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/timeline-command", command.id); }} className={`timeline-command timeline-command--${command.tone}`} style={{ left: `${command.start / 7 * 100}%`, width: `${command.duration / 7 * 100}%` }} title={`${command.label} · Drag to reschedule`}><Icon name={command.type === "orbit" ? "orbit" : command.type === "target" ? "target" : "route"} size={10}/>{command.label}</div>)}</div>;
}
function CommandMenu({ menu, onChoose }) { return <div className="timeline-command-menu" style={{ left: menu.x, top: menu.y }} onClick={event => event.stopPropagation()}><small>ASSIGN COMMAND</small>{COMMANDS.map(command => <button key={command.type} className={command.tone === "emergency" ? "is-emergency" : ""} onClick={() => onChoose(command)}><i className={`tone-${command.tone}`}/>{command.label}</button>)}</div>; }
function CommandEditor({ editor, onCancel, onConfirm, groups, routes }) { const [target, setTarget] = useState("TGT-07"); const [radius, setRadius] = useState(250); const orbit = editor.definition.needsOrbit; const swarm = editor.definition.needsSwarm; const route = editor.definition.needsRoute; return <div className="timeline-editor-backdrop"><form className="timeline-editor" onSubmit={event => { event.preventDefault(); onConfirm(orbit ? { radiusMeters: Number(radius), direction: "clockwise" } : swarm ? { swarmId: target } : route ? { routeId: target } : { target }); }}><header><span><Icon name={orbit ? "orbit" : "target"} size={14}/>{editor.definition.label}</span><button type="button" onClick={onCancel}><Icon name="close" size={12}/></button></header><p>{orbit ? "Assign a circular loiter around the aircraft's current position." : "Select the target for this command."}</p>{orbit ? <label>RADIUS (METERS)<input type="number" min="25" value={radius} onChange={event => setRadius(event.target.value)}/></label> : swarm ? <label>SWARM<select value={target} onChange={event => setTarget(event.target.value)}>{groups.map(group => <option key={group.id} value={group.id}>{group.label}</option>)}</select></label> : route ? <label>ROUTE<select value={target} onChange={event => setTarget(event.target.value)}>{routes.length ? routes.map(item => <option key={item.id} value={item.id}>{item.name ?? item.properties?.name ?? `Route ${item.id}`}</option>) : <option value="none">No saved routes</option>}</select></label> : <label>TARGET<select value={target} onChange={event => setTarget(event.target.value)}><option>TGT-07 · 12 min</option><option>TGT-11 · 27 min</option></select></label>}<footer><button type="button" onClick={onCancel}>CANCEL</button><button className="is-confirm" type="submit">CONFIRM COMMAND</button></footer></form></div>; }
