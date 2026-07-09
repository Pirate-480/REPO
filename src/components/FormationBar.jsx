// components/FormationBar.jsx
// Top command bar — visible only when a selection exists.
// Single selection: aircraft name + telemetry summary.
// Multi selection: + formation modes.

import { FORMATION_MODES } from "../services/TelemetryData.js";
import Icon from "./icons/Icon.jsx";

export default function FormationBar({
  selectedIds,      // Set<number>
  singleAc,         // aircraft | null
  activeFormation,  // string
  onFormationChange,// (mode) => void
  onRTB,            // () => void
  onClear,          // () => void
  onDisbandSwarm,   // () => void
  onOpenSwarmCreate,// () => void — opens SwarmCreateModal.jsx
  diveEnabled,      // boolean
  onToggleDive,     // () => void
}) {
  const count = selectedIds.size;
  if (count === 0) return null;

  return (
    <div className="command-bar">

      {/* Left: selection summary */}
      <div className="command-bar__info">
        <span className="command-bar__swatch" style={{ background:"var(--c-accent)" }}/>
        <span className="command-bar__label">
          {singleAc ? singleAc.name : `${count} Units Selected`}
        </span>
        {singleAc && (
          <span className={`command-bar__count ${singleAc.battery < 20 ? "warn" : ""}`}>
            {singleAc.battery.toFixed(0)}%
            &nbsp;·&nbsp;{singleAc.speed} km/h
            &nbsp;·&nbsp;{singleAc.altitude.toLocaleString()} FT
            &nbsp;·&nbsp;HDG {singleAc.heading}°
          </span>
        )}
      </div>

      {/* Center: formation — shown at 2+ selected */}
      {count > 1 && (
        <div className="command-bar__formations">
          <span className="command-bar__section-label">FORMATION</span>
          {FORMATION_MODES.map(fm => (
            <button
              key={fm.id}
              className={`formation-btn ${activeFormation === fm.id ? "active" : ""}`}
              onClick={() => onFormationChange(fm.id)}
              title={fm.label}
            >
              <span className="formation-btn__icon">{fm.icon}</span>
              <span className="formation-btn__label">{fm.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Right: action buttons — sending 2+ UAVs together already auto-forms a
          swarm via dispatchRoute (see useSimulationEngine.js), but "Form
          Swarm" lets the user explicitly group aircraft BEFORE they move
          (while still parked) — dispatchRoute later preserves that group's
          swarmId rather than overwriting it. */}
      <div className="command-bar__actions">
        <button
          className="cmd-btn ghost"
          onClick={onOpenSwarmCreate}
          disabled={count < 2}
          title={count < 2 ? "Select at least 2 units" : "Group the selected units into a swarm"}
        >
          <Icon name="plus" size={13}/> Form Swarm
        </button>
        <button className="cmd-btn ghost" onClick={onDisbandSwarm} title="Remove the selected UAVs from their swarm and make them neutral">
          <Icon name="hexagon-outline" size={13}/> Disband Swarm
        </button>
        <button
          className={`cmd-btn ghost ${diveEnabled ? "active" : ""}`}
          onClick={onToggleDive}
          title="Show/hide where and when the selected unit(s) would impact if they dove now at 25°"
        >
          <Icon name="dive" size={13}/> Dive Prediction
        </button>
        <button className="cmd-btn warn" onClick={onRTB}><Icon name="rtb" size={13}/> RTB</button>
        <button className="cmd-btn ghost" onClick={onClear}><Icon name="close" size={13}/> Clear</button>
      </div>

      <div className="command-bar__hint">MIDDLE-CLICK → Send to Point</div>
    </div>
  );
}
