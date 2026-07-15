import { getSwarmColor } from "../engine/swarmColors.js";
import { summarizeSwarm } from "../engine/swarmGroups.js";

export default function SwarmDetailsPanel({ group, selectedIds, inspectedAircraftId, onInspectAircraft, onToggleSelection }) {
  const summary = summarizeSwarm(group.members);
  const selectedCount = group.members.filter(unit => selectedIds.has(unit.id)).length;
  const fullySelected = selectedCount === group.members.length;
  const color = getSwarmColor(group.swarmId);

  return (
    <div className="swarm-popup" style={{ "--swarm-color": color }}>
      <div className="swarm-popup__overview">
        <div>
          <span className="swarm-popup__eyebrow">Operational Group</span>
          <strong>{group.label}</strong>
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
        <span>Click a unit to open telemetry</span>
      </div>
      <div className="swarm-popup__aircraft-grid">
        {group.members.map(unit => (
          <SwarmAircraftCard
            key={unit.id}
            unit={unit}
            selected={selectedIds.has(unit.id)}
            inspected={inspectedAircraftId === unit.id}
            onInspect={onInspectAircraft}
          />
        ))}
      </div>
    </div>
  );
}

function SwarmAircraftCard({ unit, selected, inspected, onInspect }) {
  return (
    <button
      type="button"
      className={`swarm-popup__aircraft ${selected ? "is-selected" : ""} ${inspected ? "is-inspected" : ""}`}
      aria-pressed={inspected}
      onClick={() => onInspect(unit.id)}
      title={`Open ${unit.name} telemetry`}
    >
      <span className={`swarm-popup__aircraft-status ${unit.moving ? "moving" : "idle"} ${unit.rtb ? "rtb" : ""}`}/>
      <span className="swarm-popup__aircraft-name">{unit.name}</span>
      <span className="swarm-popup__aircraft-tail">{unit.tailNumber}</span>
      <span className="swarm-popup__aircraft-metrics">
        <span>{Math.round(unit.battery)}%</span>
        <span>RSSI {unit.signalStrength}</span>
      </span>
    </button>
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
