import { useEffect, useState } from "react";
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
  onDisbandAll = () => {}, onSave = () => {}, gcsStations = [], startZones = [], conflicts = [],
}) {
  const summary = summarizeSwarm(group.members);
  const selectedCount = group.members.filter(unit => selectedIds.has(unit.id)).length;
  const fullySelected = selectedCount === group.members.length;
  const color = getSwarmColor(group.swarmId);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(swarmEntity?.properties?.name || "");
  const leaderId = swarmEntity?.properties?.leaderId ?? null;
  const backupLeaderId = swarmEntity?.properties?.backupLeaderId ?? null;
  const [assignedGcsId, setAssignedGcsId] = useState(swarmEntity?.properties?.assignedGcsId || "");
  const [assignedStartZoneId, setAssignedStartZoneId] = useState(swarmEntity?.properties?.assignedStartZoneId || "");
  const [formationType, setFormationType] = useState(swarmEntity?.properties?.formationType || "FREE");
  const [formationSpacingMeters, setFormationSpacingMeters] = useState(swarmEntity?.properties?.formationSpacingMeters ?? 25);
  const [minSeparationMeters, setMinSeparationMeters] = useState(swarmEntity?.properties?.minSeparationMeters ?? 20);
  const [maxSwarmSize, setMaxSwarmSize] = useState(swarmEntity?.properties?.maxSwarmSize ?? "");
  const [operationalState, setOperationalState] = useState(swarmEntity?.properties?.operationalState || "CONFIGURED");

  useEffect(() => {
    const properties = swarmEntity?.properties ?? {};
    setNameDraft(properties.name || "");
    setAssignedGcsId(properties.assignedGcsId || "");
    setAssignedStartZoneId(properties.assignedStartZoneId || "");
    setFormationType(properties.formationType || "FREE");
    setFormationSpacingMeters(properties.formationSpacingMeters ?? 25);
    setMinSeparationMeters(properties.minSeparationMeters ?? 20);
    setMaxSwarmSize(properties.maxSwarmSize ?? "");
    setOperationalState(properties.operationalState || "CONFIGURED");
  }, [swarmEntity?.id, swarmEntity?.updatedAt]);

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

      {swarmEntity && (
        <div className="swarm-popup__configuration">
          <div className="swarm-popup__section-title"><span>Assignments &amp; Constraints</span><span>Saved configuration</span></div>
          <div className="swarm-popup__config-grid">
            <label><span>Assigned GCS</span>
              <select value={assignedGcsId} onChange={event => setAssignedGcsId(event.target.value)}>
                <option value="">Unassigned</option>
                {gcsStations.map(gcs => <option key={gcs.id} value={gcs.id}>{gcs.properties?.callsign || gcs.properties?.name || gcs.id}</option>)}
              </select>
            </label>
            <label><span>Staging Zone</span>
              <select value={assignedStartZoneId} onChange={event => setAssignedStartZoneId(event.target.value)}>
                <option value="">Unassigned</option>
                {startZones.map(zone => <option key={zone.id} value={zone.id}>{zone.properties?.name || zone.id}</option>)}
              </select>
            </label>
            <label><span>Formation</span>
              <select value={formationType} onChange={event => setFormationType(event.target.value)}>
                {["FREE", "LINE", "V", "GRID", "CIRCLE"].map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <label><span>Operational State</span>
              <select value={operationalState} onChange={event => setOperationalState(event.target.value)}>
                {["CONFIGURED", "STANDBY", "ACTIVE", "MAINTENANCE"].map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <label><span>Formation Spacing (m)</span><input type="number" min="0" value={formationSpacingMeters} onChange={event => setFormationSpacingMeters(event.target.value)}/></label>
            <label><span>Minimum Separation (m)</span><input type="number" min="0" value={minSeparationMeters} onChange={event => setMinSeparationMeters(event.target.value)}/></label>
            <label><span>Maximum Members</span><input type="number" min="1" value={maxSwarmSize} onChange={event => setMaxSwarmSize(event.target.value)} placeholder="Unlimited"/></label>
          </div>
          <button type="button" className="btn" style={{ width: "100%" }} onClick={() => onSave({
            assignedGcsId: assignedGcsId || null,
            assignedStartZoneId: assignedStartZoneId || null,
            formationType,
            operationalState,
            formationSpacingMeters: Number(formationSpacingMeters) || 0,
            minSeparationMeters: Number(minSeparationMeters) || 0,
            maxSwarmSize: maxSwarmSize === "" ? null : Number(maxSwarmSize) || null,
          })}>Save Swarm Configuration</button>
        </div>
      )}

      {conflicts.length > 0 && (
        <div className="fleet-validation-list">
          {conflicts.map(conflict => (
            <div key={conflict.id} className={`fleet-validation-item fleet-validation-item--${conflict.severity}`}>
              <Icon name="warning" size={11}/><span>{conflict.message}</span>
            </div>
          ))}
        </div>
      )}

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

// Same crit/warn threshold convention as UnitDetailsPanel.jsx's batClass/
// sigClass — kept local rather than shared since the two components render
// wildly different layouts (a compact grid card vs. a full telemetry panel)
// and coupling them for two three-line functions isn't worth the indirection.
function levelClass(value, warnBelow, critBelow) {
  return Number.isFinite(value) ? (value < critBelow ? "crit" : value < warnBelow ? "warn" : "") : "";
}

function SwarmAircraftCard({
  unit, selected, inspected, onInspect, isLeader, isBackupLeader, onSetLeader, onSetBackupLeader, onRemove,
}) {
  const battery = Number(unit.battery);
  const signal = Number(unit.signalStrength);
  const batClass = levelClass(battery, 40, 20);
  const sigClass = levelClass(signal, 50, 30);
  const cardClass = [
    "swarm-popup__aircraft",
    selected && "is-selected",
    inspected && "is-inspected",
    isLeader && "is-leader",
    isBackupLeader && "is-backup-leader",
  ].filter(Boolean).join(" ");

  return (
    <div className={cardClass}>
      <button
        type="button"
        className="swarm-popup__aircraft-clickzone"
        aria-pressed={inspected}
        onClick={() => onInspect(unit.id)}
        title={`Open ${unit.name} telemetry`}
      >
        <span className={`swarm-popup__aircraft-status ${unit.moving ? "moving" : "idle"} ${unit.rtb ? "rtb" : ""}`}/>
        <span className="swarm-popup__aircraft-identity">
          <span className="swarm-popup__aircraft-name">{unit.name}</span>
          {isLeader && <span className="swarm-popup__aircraft-rank swarm-popup__aircraft-rank--leader" title="Leader"><Icon name="check" size={8}/>LEAD</span>}
          {isBackupLeader && <span className="swarm-popup__aircraft-rank swarm-popup__aircraft-rank--backup" title="Backup leader">BKP</span>}
        </span>
        <span className="swarm-popup__aircraft-tail">{unit.tailNumber}</span>
        <span className="swarm-popup__aircraft-metrics">
          <span className={`swarm-popup__aircraft-metric ${batClass}`}>
            <span className="swarm-popup__aircraft-meter"><i style={{ width: `${Math.max(0, Math.min(100, battery || 0))}%` }}/></span>
            {Number.isFinite(battery) ? `${Math.round(battery)}%` : "—"}
          </span>
          <span className={`swarm-popup__aircraft-metric ${sigClass}`}>RSSI {Number.isFinite(signal) ? Math.round(signal) : "—"}</span>
        </span>
      </button>
      {(onSetLeader || onSetBackupLeader || onRemove) && (
        <div className="swarm-popup__aircraft-actions">
          {onSetLeader && !isLeader && (
            <button type="button" className="cmd-btn ghost" onClick={onSetLeader} title="Set as leader">Leader</button>
          )}
          {onSetBackupLeader && !isBackupLeader && (
            <button type="button" className="cmd-btn ghost" onClick={onSetBackupLeader} title="Set as backup leader">Backup</button>
          )}
          {onRemove && (
            <button type="button" className="cmd-btn ghost swarm-popup__aircraft-remove" onClick={onRemove} title="Remove from swarm">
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
