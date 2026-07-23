// components/FormationBar.jsx
// Top command bar — only visible while a selection exists.
// Single selection: aircraft name + telemetry summary.
// Multi selection: + formation modes.

import { FORMATION_MODES } from "../services/TelemetryData.js";
import Icon from "./icons/Icon.jsx";

function metric(value, suffix = "") {
  return Number.isFinite(value) ? `${Math.round(value).toLocaleString()}${suffix}` : "N/A";
}

export default function FormationBar({
  selectedIds,      // Set<number>
  singleAc,         // aircraft | null
  activeFormation,  // string
  onFormationChange,// (mode) => void
  onRTB,            // () => void
  onEditRoute,      // () => void — opens MissionRouteEditPanel for the selection's mission
  onHold,           // () => void — loiter in place at the selection's current position
  onClear,          // () => void
  onDisbandSwarm,   // () => void
  onOpenSwarmCreate,// () => void — opens SwarmCreateModal.jsx
  diveEnabled,      // boolean
  onToggleDive,     // () => void
  showHint = true,  // HUD CFG — "Command Bar Hint" visibility toggle
  commandCapabilities = {},
}) {
  const count = selectedIds.size;
  if (count === 0) return null;

  return (
    <div className="command-bar">

      {/* Left: selection summary */}
      <div className="command-bar__info">
        <span className="command-bar__selection-tag">SELECTED</span>
        <span className="command-bar__identity">
          <span className="command-bar__label">
            {singleAc ? singleAc.name : `${count} Units`}
          </span>
          {singleAc && <span className="command-bar__tail">{singleAc.tailNumber}</span>}
        </span>
        {singleAc && <span className={`command-bar__count ${Number.isFinite(singleAc.battery) && singleAc.battery < 20 ? "warn" : ""}`}>
          BAT {metric(singleAc.battery, "%")} · SPD {metric(singleAc.speed, " km/h")} · ALT {metric(singleAc.altitudeMslFt, " FT")} · HDG {metric(singleAc.heading, "°")}
        </span>}
      </div>

      {/* Center: formation — shown at 2+ selected */}
      {count > 1 && (
        <div className="command-bar__formations" role="group" aria-label="Formation controls">
          {FORMATION_MODES.map(fm => (
            <button
              key={fm.id}
              className={`formation-btn ${activeFormation === fm.id ? "active" : ""}`}
              onClick={() => onFormationChange(fm.id)}
              title={fm.label}
              aria-label={fm.label}
              aria-pressed={activeFormation === fm.id}
              disabled={!commandCapabilities.route}
            >
              <span className="formation-btn__icon">{fm.icon}</span>
            </button>
          ))}
        </div>
      )}

      <div className="command-bar__actions">
        <button
          className="cmd-btn ghost"
          onClick={onOpenSwarmCreate}
          disabled={count < 2 || !commandCapabilities.swarmManagement}
          title={!commandCapabilities.swarmManagement ? commandCapabilities.reason : count < 2 ? "Select at least 2 units" : "Group the selected units into a swarm"}
        >
          <Icon name="plus" size={11}/><span className="cmd-btn__label">Create Swarm</span>
        </button>
        <button className="cmd-btn ghost" onClick={onDisbandSwarm} disabled={!commandCapabilities.swarmManagement} title={commandCapabilities.swarmManagement ? "Remove the selected aircraft from their swarms and neutralize" : commandCapabilities.reason}>
          <Icon name="hexagon-outline" size={11}/><span className="cmd-btn__label">Disband Swarm</span>
        </button>
        <button
          className={`cmd-btn ghost ${diveEnabled ? "active" : ""}`}
          onClick={onToggleDive}
          title="Show/hide where and when the selected unit(s) would impact if they dove at 25° now"
        >
          <Icon name="dive" size={11}/><span className="cmd-btn__label">Dive Prediction</span>
        </button>
        <button className="cmd-btn ghost" onClick={onEditRoute} disabled={!commandCapabilities.editRoute} title={commandCapabilities.editRoute ? "Insert, delete, reorder, or move waypoints on the selection's active mission" : commandCapabilities.reason}><Icon name="route" size={11}/><span className="cmd-btn__label">Edit Route</span></button>
        <button className="cmd-btn ghost" onClick={onHold} disabled={!commandCapabilities.hold} title={commandCapabilities.hold ? "Cancel the remaining route and loiter at the current position" : commandCapabilities.reason}><Icon name="orbit" size={11}/><span className="cmd-btn__label">Hold Position</span></button>
        <button className="cmd-btn warn" onClick={onRTB} disabled={!commandCapabilities.rtb} title={commandCapabilities.rtb ? "Return selected aircraft to base" : commandCapabilities.reason}><Icon name="rtb" size={11}/><span className="cmd-btn__label">RTB</span></button>
        <button className="cmd-btn ghost" onClick={onClear}><Icon name="close" size={11}/><span className="cmd-btn__label">Clear</span></button>
      </div>

      {showHint && <div className="command-bar__hint">{commandCapabilities.target ? "MIDDLE-CLICK → SEND TO POINT" : "COMMAND LINK READ-ONLY"}</div>}
    </div>
  );
}
