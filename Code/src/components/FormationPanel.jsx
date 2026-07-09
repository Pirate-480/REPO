import { FORMATION_LIST, resolveEligibleSwarm } from "../engine/formations.js";
import { SWARM_META } from "../engine/mockTelemetry.js";

// Formation command panel (PRD Issue #28). Eligibility is derived fresh
// from the current selection on every render (resolveEligibleSwarm) rather
// than tracked as separate state, so it can never drift out of sync with
// what's actually selected.
export default function FormationPanel({ fleet, selectedIds, activeFormations, onCommand, onClear }) {
  const { eligible, reason, swarmId } = resolveEligibleSwarm(selectedIds, fleet);
  const active = swarmId != null ? activeFormations[swarmId] : null;
  const swarmName = swarmId != null ? SWARM_META[swarmId]?.name ?? `Swarm ${swarmId}` : null;

  return (
    <div className="formation-panel">
      <div className="formation-panel__title">FORMATION</div>
      {!eligible ? (
        <div className="formation-panel__hint">{reason}</div>
      ) : (
        <>
          <div className="formation-panel__hint">
            {swarmName}
            {active ? ` — ${active.type}` : ""}
          </div>
          <div className="formation-panel__buttons">
            {FORMATION_LIST.map((f) => (
              <button
                key={f.id}
                className={`formation-panel__btn ${active?.type === f.id ? "formation-panel__btn--active" : ""}`}
                onClick={() => onCommand(swarmId, f.id)}
                title={`Command ${f.label} formation for ${swarmName}`}
              >
                {f.label}
              </button>
            ))}
          </div>
          {active && (
            <button className="formation-panel__clear" onClick={() => onClear(swarmId)}>
              Break formation
            </button>
          )}
        </>
      )}
    </div>
  );
}
