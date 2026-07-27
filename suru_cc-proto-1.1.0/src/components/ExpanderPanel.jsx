// components/ExpanderPanel.jsx
// "Expander" butonuyla açılan zaman çizelgesi ekranının 1.Hafta durağı — sürü
// akordeonu ve HA'ların ANLIK görev durumunu (currentTask) gösterir.
// Sürükle-bırak görev planlama ve geçmiş kayıtlar 4.Hafta'da bu panelin
// üzerine eklenecek (services/TelemetryData.js#TASK_TYPES zaten hazır).

import { useState } from "react";
import { TASK_TYPES } from "../services/TelemetryData.js";
import { getSwarmColor } from "../engine/swarmColors.js";
import Icon from "./icons/Icon.jsx";

function taskLabel(id) {
  return TASK_TYPES.find(t => t.id === id)?.label ?? "Idle";
}

export default function ExpanderPanel({ acs, onClose }) {
  const [openSwarms, setOpenSwarms] = useState(() => new Set());

  const bySwarm = new Map();
  for (const ac of acs) {
    if (ac.swarmId == null) continue; // nötr (henüz bir sürüye atanmamış) uçaklar listelenmez
    if (!bySwarm.has(ac.swarmId)) bySwarm.set(ac.swarmId, []);
    bySwarm.get(ac.swarmId).push(ac);
  }
  const swarmIds = [...bySwarm.keys()].sort((a, b) => a - b);

  const toggle = (id) => setOpenSwarms(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div className="expander-panel">
      <div className="expander-panel__header">
        <span className="modal-title"><Icon name="expander"/> TIMELINE</span>
        <button className="modal-close" onClick={onClose}>CLOSE</button>
      </div>
      <div className="expander-panel__hint">
        Drag-and-drop mission planning is coming in Week 4 — for now, each UAV's current task status is shown.
      </div>
      <div className="expander-panel__body">
        {swarmIds.map(id => {
          const members = bySwarm.get(id);
          const isOpen = openSwarms.has(id);
          return (
            <div key={id} className="expander-swarm">
              <button
                type="button"
                className="expander-swarm__header"
                onClick={() => toggle(id)}
                aria-expanded={isOpen}
              >
                <span className="color-swatch" style={{ background: getSwarmColor(id) }}/>
                <span>SWARM-{id}</span>
                <span className="expander-swarm__count">{members.length} UAV{members.length !== 1 ? "s" : ""}</span>
                <span>{isOpen ? "▾" : "▸"}</span>
              </button>
              {isOpen && (
                <div className="expander-swarm__body">
                  {members.map(ac => (
                    <div key={ac.id} className="expander-row">
                      <span className="expander-row__name">{ac.name}</span>
                      <span className="expander-row__task">{taskLabel(ac.currentTask)}</span>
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
