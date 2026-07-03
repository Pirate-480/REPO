import { getSwarmColor } from "../engine/swarmColors.js";
import { SWARM_META } from "../engine/mockTelemetry.js";

// Persistent swarm summary (PRD UI-003 / SWM-002 / Issue #26): label, color,
// UAV count, always visible without requiring a click.
export default function SwarmSummary({ fleet }) {
  const bySwarm = new Map();
  for (const ac of fleet) {
    if (!bySwarm.has(ac.swarmId)) bySwarm.set(ac.swarmId, []);
    bySwarm.get(ac.swarmId).push(ac);
  }
  const swarmIds = [...bySwarm.keys()].sort((a, b) => a - b);

  return (
    <div className="swarm-summary">
      <div className="swarm-summary__title">SWARMS</div>
      {swarmIds.map((id) => {
        const members = bySwarm.get(id);
        const name = SWARM_META[id]?.name ?? `Swarm ${id}`;
        return (
          <div key={id} className="swarm-summary__row">
            <span className="color-swatch" style={{ background: getSwarmColor(id) }} />
            <span className="swarm-summary__name">{name}</span>
            <span className="swarm-summary__count">{members.length} UAV{members.length === 1 ? "" : "s"}</span>
          </div>
        );
      })}
    </div>
  );
}
