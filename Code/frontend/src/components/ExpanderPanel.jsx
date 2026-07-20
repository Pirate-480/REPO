import { useState } from "react";
import { TASK_TYPES } from "../services/TelemetryData.js";
import { getSwarmColor } from "../engine/swarmColors.js";
import Icon from "./icons/Icon.jsx";

function taskLabel(id) {
  return TASK_TYPES.find(task => task.id === id)?.label ?? "Idle";
}

export default function ExpanderPanel({ acs, timeline, onClose }) {
  const [openSwarms, setOpenSwarms] = useState(() => new Set());
  const bySwarm = new Map();
  for (const aircraft of acs) {
    if (aircraft.swarmId == null) continue;
    if (!bySwarm.has(aircraft.swarmId)) bySwarm.set(aircraft.swarmId, []);
    bySwarm.get(aircraft.swarmId).push(aircraft);
  }

  const swarmIds = [...bySwarm.keys()].sort((a, b) => a - b);
  const activeRecords = (timeline?.records ?? []).filter(record => record.status === "ACTIVE");
  const recentEvents = (timeline?.events ?? []).slice(0, 20);

  const toggle = id => setOpenSwarms(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  return (
    <div className="expander-panel">
      <div className="expander-panel__header">
        <span className="modal-title"><Icon name="expander"/> TIMELINE</span>
        <button className="modal-close" onClick={onClose}>CLOSE</button>
      </div>
      <div className="expander-panel__hint">
        Live inspection only. Scrubbing and playback are isolated in History and never alter the live map.
      </div>
      <div className="expander-panel__body">
        {activeRecords.length > 0 && (
          <section className="timeline-live-section">
            <div className="timeline-live-section__title">Active Missions</div>
            {activeRecords.map(record => {
              const latest = record.snapshots.at(-1);
              const progress = Math.round((latest?.missionProgress ?? 0) * 100);
              return (
                <div key={record.key} className="timeline-mission-row">
                  <span>{record.source} / {record.recordType === "TRIP" ? "TRIP" : "MISSION"}-{record.missionId}</span>
                  <div className="mission-item__progress-bar">
                    <div className="mission-item__progress-fill" style={{ width: `${progress}%` }}/>
                  </div>
                  <strong>{progress}%</strong>
                </div>
              );
            })}
          </section>
        )}

        <section className="timeline-live-section">
          <div className="timeline-live-section__title">Groups and Aircraft</div>
          {swarmIds.length === 0 && <div className="telemetry-empty">No active swarms.</div>}
          {swarmIds.map(id => {
            const members = bySwarm.get(id);
            const isOpen = openSwarms.has(id);
            return (
              <div key={id} className="expander-swarm">
                <button type="button" className="expander-swarm__header" onClick={() => toggle(id)} aria-expanded={isOpen}>
                  <span className="color-swatch" style={{ background: getSwarmColor(id) }}/>
                  <span>SWARM-{id}</span>
                  <span className="expander-swarm__count">{members.length} UAV{members.length !== 1 ? "s" : ""}</span>
                  <span>{isOpen ? "v" : ">"}</span>
                </button>
                {isOpen && (
                  <div className="expander-swarm__body">
                    {members.map(aircraft => (
                      <div key={aircraft.id} className="expander-row">
                        <span className="expander-row__name">{aircraft.name}</span>
                        <span className="expander-row__task">{taskLabel(aircraft.currentTask)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </section>

        <section className="timeline-live-section">
          <div className="timeline-live-section__title">Recent System Events</div>
          {recentEvents.length === 0 ? (
            <div className="telemetry-empty">No timeline events captured yet.</div>
          ) : recentEvents.map(event => (
            <div key={event.id} className="timeline-event-row">
              <time>{new Date(event.timestamp).toLocaleTimeString("en-GB", { hour12: false })}</time>
              <span>{event.message}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
