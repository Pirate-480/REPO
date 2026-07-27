// components/FormationBar.jsx
// Top command bar — only visible while a selection exists.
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
  showHint = true,  // HUD CFG — "Command Bar Hint" visibility toggle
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

      {/* dispatchToBackend already auto-groups 2+ dispatched aircraft into a
          swarm (see useHybridEngine.js) — "Create Swarm" lets the user group
          units explicitly BEFORE they move (still parked); dispatchToBackend
          later preserves that swarmId instead of overwriting it. */}
      <div className="command-bar__actions">
        <button
          className="cmd-btn ghost"
          onClick={onOpenSwarmCreate}
          disabled={count < 2}
          title={count < 2 ? "Select at least 2 units" : "Group the selected units into a swarm"}
        >
          <Icon name="plus" size={11}/> Create Swarm
        </button>
        <button className="cmd-btn ghost" onClick={onDisbandSwarm} title="Remove the selected aircraft from their swarms and neutralize">
          <Icon name="hexagon-outline" size={11}/> Disband Swarm
        </button>
        <button
          className={`cmd-btn ghost ${diveEnabled ? "active" : ""}`}
          onClick={onToggleDive}
          title="Show/hide where and when the selected unit(s) would impact if they dove at 25° now"
        >
          <Icon name="dive" size={11}/> Dive Prediction
        </button>
        <button className="cmd-btn warn" onClick={onRTB}><Icon name="rtb" size={11}/> RTB</button>
        <button className="cmd-btn ghost" onClick={onClear}><Icon name="close" size={11}/> Clear</button>
      </div>

      {showHint && <div className="command-bar__hint">MIDDLE-CLICK → Send to Point</div>}
    </div>
  );
}
