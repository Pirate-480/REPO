import { useMemo } from "react";
import { getSwarmColor } from "../engine/swarmColors.js";
import { buildSwarmGroups, summarizeSwarm } from "../engine/swarmGroups.js";
import DisclosureSection from "./DisclosureSection.jsx";

export default function SwarmRosterPanel({
  aircraft,
  selectedIds,
  inspectedAircraftId,
  swarmNames = {},
  authoritativeGroups = null,
  onInspectAircraft,
  onToggleGroupSelection,
}) {
  const groups = useMemo(
    () => authoritativeGroups ?? buildSwarmGroups(aircraft, selectedIds, swarmNames),
    [authoritativeGroups, aircraft, selectedIds, swarmNames],
  );

  return (
    <div className="swarm-roster">
      {groups.map(group => {
        const summary = summarizeSwarm(group.members);
        const color = group.swarmId == null ? "var(--c-muted)" : getSwarmColor(group.swarmId);
        const selectedMemberCount = group.members.filter(item => selectedIds.has(item.id)).length;
        const fullySelected = selectedMemberCount === group.members.length;
        const partiallySelected = selectedMemberCount > 0 && !fullySelected;
        const selectionState = fullySelected ? "selected" : partiallySelected ? "partial" : "clear";

        return (
          <DisclosureSection
            key={group.id}
            className="swarm-roster__group"
            toggleClassName="swarm-roster__group-toggle"
            contentClassName="swarm-roster__group-content"
            defaultOpen={selectedMemberCount > 0}
            leadingAction={(
              <button
                type="button"
                className={`swarm-roster__group-select is-${selectionState}`}
                aria-label={`${fullySelected ? "Deselect" : "Select"} all units in ${group.label}`}
                aria-pressed={fullySelected ? "true" : partiallySelected ? "mixed" : "false"}
                title={`${fullySelected ? "Deselect" : "Select"} entire ${group.label}`}
                onClick={() => onToggleGroupSelection(group.members.map(unit => unit.id))}
              >
                <span aria-hidden="true"/>
              </button>
            )}
            title={(
              <span className="swarm-roster__group-title">
                <span className="swarm-roster__swatch" style={{ background: color }}/>
                <span>{group.label}</span>
                <span className="swarm-roster__count">
                  {selectedMemberCount > 0 ? `${selectedMemberCount}/` : ""}{group.members.length}
                </span>
              </span>
            )}
          >
            <div className="swarm-roster__metrics">
              <RosterMetric label="En Route" value={summary.moving}/>
              <RosterMetric label="Avg Battery" value={`${summary.averageBattery}%`} warning={summary.averageBattery < 25}/>
              <RosterMetric label="Avg Signal" value={summary.averageSignal} warning={summary.averageSignal < 40}/>
              <RosterMetric label="Alerts" value={summary.alerts} danger={summary.alerts > 0}/>
            </div>
            <div className="swarm-roster__units">
              {group.members.map(unit => (
                <button
                  key={unit.id}
                  type="button"
                  className={`swarm-roster__unit ${selectedIds.has(unit.id) ? "is-selected" : ""} ${inspectedAircraftId === unit.id ? "is-inspected" : ""}`}
                  aria-pressed={inspectedAircraftId === unit.id}
                  title={`Open ${unit.name} telemetry`}
                  onClick={() => onInspectAircraft(unit.id)}
                >
                  <span className={`swarm-roster__status ${unit.moving ? "moving" : "idle"} ${unit.rtb ? "rtb" : ""}`}/>
                  <span className="swarm-roster__identity">
                    <strong>{unit.name}</strong>
                    <small>{unit.tailNumber}</small>
                  </span>
                  <span className="swarm-roster__unit-readout">
                    <span>{Math.round(unit.battery)}%</span>
                    <span>RSSI {unit.signalStrength}</span>
                  </span>
                </button>
              ))}
            </div>
          </DisclosureSection>
        );
      })}
    </div>
  );
}

function RosterMetric({ label, value, warning = false, danger = false }) {
  return (
    <div className={`swarm-roster__metric ${warning ? "warn" : ""} ${danger ? "crit" : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
