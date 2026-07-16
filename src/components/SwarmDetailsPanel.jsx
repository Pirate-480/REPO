import { useState } from "react";
import { getSwarmColor } from "../engine/swarmColors.js";
import { summarizeSwarm } from "../engine/swarmGroups.js";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import Icon from "./icons/Icon.jsx";

// swarmEntity: the backing store/fleetStore.js "swarm" record (name, leaderId,
// backupLeaderId), or null for the synthetic "UNASSIGNED" pseudo-group — real
// mutation actions (rename/leader/remove-member) only render when it exists.
export default function SwarmDetailsPanel({
  group, selectedIds, inspectedAircraftId, onInspectAircraft, onToggleSelection,
  swarmEntity = null, onRename = () => {}, onSetLeader = () => {}, onRemoveMember = () => {},
  onDisbandAll = () => {},
}) {
  const summary = summarizeSwarm(group.members);
  const selectedCount = group.members.filter(unit => selectedIds.has(unit.id)).length;
  const fullySelected = selectedCount === group.members.length;
  const color = getSwarmColor(group.swarmId);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(swarmEntity?.properties?.name || "");
  const leaderId = swarmEntity?.properties?.leaderId ?? null;
  const backupLeaderId = swarmEntity?.properties?.backupLeaderId ?? null;

  const handleDisbandAll = () => onDisbandAll(group.members.map(u => u.id));
  const [confirmingDisband, triggerDisband] = useConfirmAction(handleDisbandAll);

  return (
    <div className="swarm-popup" style={{ "--swarm-color": color }}>
      <div className="swarm-popup__overview">
        <div>
          <span className="swarm-popup__eyebrow">Operational Group</span>
          {renaming ? (
            <input
              autoFocus
              className="context-menu__input"
              value={nameDraft}
              onChange={e => setNameDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter") { onRename(nameDraft.trim()); setRenaming(false); }
                if (e.key === "Escape") setRenaming(false);
              }}
              onBlur={() => { onRename(nameDraft.trim()); setRenaming(false); }}
            />
          ) : (
            <strong
              onClick={() => swarmEntity && setRenaming(true)}
              title={swarmEntity ? "Click to rename" : undefined}
              style={{ cursor: swarmEntity ? "text" : undefined }}
            >
              {group.label}
            </strong>
          )}
        </div>
        <button type="button" className="swarm-popup__select" onClick={onToggleSelection}>
          {fullySelected ? "Deselect Group" : `Select Group${selectedCount ? ` (${selectedCount}/${group.members.length})` : ""}`}
        </button>
      </div>

      <div className="swarm-popup__metrics">
        <SwarmMetric label="Units" value={group.members.length}/>
        <SwarmMetric label="En Route" value={summary.moving}/>
        <SwarmMetric label="Avg Battery" value={`${summary.averageBattery}%`} warning={summary.averageBattery < 25}/>
        <SwarmMetric label="Avg Signal" value={summary.averageSignal} warning={summary.averageSignal < 40}/>
        <SwarmMetric label="Alerts" value={summary.alerts} danger={summary.alerts > 0}/>
        <SwarmMetric label="Selected" value={selectedCount}/>
      </div>

      <div className="swarm-popup__section-title">
        <span>Aircraft</span>
        <span>{swarmEntity ? "Click a unit to open telemetry · use ★ to set leader" : "Click a unit to open telemetry"}</span>
      </div>
      <div className="swarm-popup__aircraft-grid">
        {group.members.map(unit => (
          <SwarmAircraftCard
            key={unit.id}
            unit={unit}
            selected={selectedIds.has(unit.id)}
            inspected={inspectedAircraftId === unit.id}
            onInspect={onInspectAircraft}
            isLeader={leaderId === unit.id}
            isBackupLeader={backupLeaderId === unit.id}
            onSetLeader={swarmEntity ? () => onSetLeader(unit.id, false) : null}
            onSetBackupLeader={swarmEntity ? () => onSetLeader(unit.id, true) : null}
            onRemove={swarmEntity ? () => onRemoveMember(unit.id) : null}
          />
        ))}
      </div>

      {swarmEntity && (
        <button type="button" className="btn danger" style={{ width: "100%", marginTop: 10 }} onClick={triggerDisband}>
          {confirmingDisband ? "Confirm Disband?" : "Disband Swarm"}
        </button>
      )}
    </div>
  );
}

function SwarmAircraftCard({
  unit, selected, inspected, onInspect, isLeader, isBackupLeader, onSetLeader, onSetBackupLeader, onRemove,
}) {
  return (
    <div className={`swarm-popup__aircraft ${selected ? "is-selected" : ""} ${inspected ? "is-inspected" : ""}`}>
      <button
        type="button"
        className="swarm-popup__aircraft-clickzone"
        aria-pressed={inspected}
        onClick={() => onInspect(unit.id)}
        title={`Open ${unit.name} telemetry`}
      >
        <span className={`swarm-popup__aircraft-status ${unit.moving ? "moving" : "idle"} ${unit.rtb ? "rtb" : ""}`}/>
        <span className="swarm-popup__aircraft-name">
          {isLeader && <Icon name="check" size={10} title="Leader"/>} {unit.name}
        </span>
        <span className="swarm-popup__aircraft-tail">{unit.tailNumber}{isBackupLeader ? " · backup leader" : ""}</span>
        <span className="swarm-popup__aircraft-metrics">
          <span>{Math.round(unit.battery)}%</span>
          <span>RSSI {unit.signalStrength}</span>
        </span>
      </button>
      {(onSetLeader || onRemove) && (
        <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
          {onSetLeader && (
            <button type="button" className="cmd-btn ghost" style={{ flex: 1, fontSize: 9 }}
              disabled={isLeader} onClick={onSetLeader} title="Set as leader">Leader</button>
          )}
          {onSetBackupLeader && (
            <button type="button" className="cmd-btn ghost" style={{ flex: 1, fontSize: 9 }}
              disabled={isBackupLeader} onClick={onSetBackupLeader} title="Set as backup leader">Backup</button>
          )}
          {onRemove && (
            <button type="button" className="cmd-btn ghost" style={{ flex: 1, fontSize: 9 }} onClick={onRemove} title="Remove from swarm">
              <Icon name="close" size={9}/>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function SwarmMetric({ label, value, warning = false, danger = false }) {
  return (
    <div className={`swarm-popup__metric ${warning ? "warn" : ""} ${danger ? "crit" : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
