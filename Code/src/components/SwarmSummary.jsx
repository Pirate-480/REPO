import { getSwarmColor } from "../engine/swarmColors.js";
import { SWARM_META } from "../engine/mockTelemetry.js";

// Persistent swarm summary (PRD UI-003 / SWM-002 / Issue #26): label, color,
// UAV count, always visible without requiring a click. Week 2 (Issue #30)
// adds a small alert-count badge per swarm (worst active severity among its
// members) and a button to open the inter-swarm swap dialog.
export default function SwarmSummary({ fleet, onOpenSwap }) {
  const bySwarm = new Map();
  for (const ac of fleet) {
    if (!bySwarm.has(ac.swarmId)) bySwarm.set(ac.swarmId, []);
    bySwarm.get(ac.swarmId).push(ac);
  }
  const swarmIds = [...bySwarm.keys()].sort((a, b) => a - b);

  return (
    <div className="swarm-summary">
      <div className="swarm-summary__title-row">
        <span className="swarm-summary__title">SWARMS</span>
        <button className="swarm-summary__swap-btn" onClick={onOpenSwap} title="Swap UAVs between swarms">
          ⇄
        </button>
      </div>
      {swarmIds.map((id) => {
        const members = bySwarm.get(id);
        const name = SWARM_META[id]?.name ?? `Swarm ${id}`;
        const alertCount = members.reduce((n, ac) => n + (ac.alarms?.length ?? 0) + (ac.faults?.length ?? 0), 0);
        const worstSeverity = members.reduce((sev, ac) => {
          for (const a of [...(ac.alarms ?? []), ...(ac.faults ?? [])]) {
            if (a.severity === "CRITICAL") return "CRITICAL";
            if (a.severity === "WARNING" && sev !== "CRITICAL") return "WARNING";
            if (sev == null) sev = a.severity;
          }
          return sev;
        }, null);
        return (
          <div key={id} className="swarm-summary__row">
            <span className="color-swatch" style={{ background: getSwarmColor(id) }} />
            <span className="swarm-summary__name">{name}</span>
            <span className="swarm-summary__count">{members.length} UAV{members.length === 1 ? "" : "s"}</span>
            {alertCount > 0 && (
              <span
                className={`swarm-summary__alert swarm-summary__alert--${(worstSeverity ?? "info").toLowerCase()}`}
                title={`${alertCount} active alarm/fault`}
              >
                {alertCount}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
