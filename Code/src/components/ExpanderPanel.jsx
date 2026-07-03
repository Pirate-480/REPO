import { useState } from "react";
import { getSwarmColor } from "../engine/swarmColors.js";
import { SWARM_META, TASK_TYPES } from "../engine/mockTelemetry.js";

function taskLabel(id) {
  return TASK_TYPES.find((t) => t.id === id)?.label ?? "Standing by";
}

// Expander / Timeline — Week 1 scaffold only (PRD TML-001, Issue #25).
// Opens/closes and shows an accordion-by-swarm skeleton with each UAV's
// current instantaneous task. Drag-and-drop task assignment, history, and
// conflict detection (TML-002-009) are explicitly out of scope until Week 4
// per the issue's own framing — nothing below implements them.
export default function ExpanderPanel({ fleet, onClose }) {
  const [openSwarms, setOpenSwarms] = useState(() => new Set());

  const bySwarm = new Map();
  for (const ac of fleet) {
    if (!bySwarm.has(ac.swarmId)) bySwarm.set(ac.swarmId, []);
    bySwarm.get(ac.swarmId).push(ac);
  }
  const swarmIds = [...bySwarm.keys()].sort((a, b) => a - b);

  const toggle = (id) =>
    setOpenSwarms((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="expander-panel">
      <div className="expander-panel__header">
        <span>TIMELINE</span>
        <button className="modal-close" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="expander-panel__hint">
        Full task assignment, drag-and-drop reordering, and command history arrive in Week 4 — this is the Week 1
        skeleton (open/close + swarm accordion) only.
      </div>
      <div className="expander-panel__body">
        {swarmIds.map((id) => {
          const members = bySwarm.get(id);
          const isOpen = openSwarms.has(id);
          return (
            <div key={id} className="expander-swarm">
              <div className="expander-swarm__header" onClick={() => toggle(id)}>
                <span className="color-swatch" style={{ background: getSwarmColor(id) }} />
                <span>{SWARM_META[id]?.name ?? `Swarm ${id}`}</span>
                <span className="expander-swarm__count">{members.length}</span>
                <span>{isOpen ? "▾" : "▸"}</span>
              </div>
              {isOpen && (
                <div className="expander-swarm__body">
                  {members.map((ac) => (
                    <div key={ac.id} className="expander-row">
                      <span>{ac.tail}</span>
                      <span>{taskLabel(ac.currentTask)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
