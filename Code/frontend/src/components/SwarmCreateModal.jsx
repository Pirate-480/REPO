// components/SwarmCreateModal.jsx
// "Sürü Oluştur" onay ekranı — SwarmSwapModal.jsx ile AYNI modal-overlay/
// modal-box iskeleti (bkz. index.css). Eskiden tek tıkla, sıfır geri bildirimle
// çalışıyordu (bkz. eksikler.md #8); artık seçili unsurların bir listesini ve
// isteğe bağlı bir isim alanını gösterip AÇIKÇA onay ister — engine.formSwarm
// hâlâ tek eylemde grup kurar (renk atama tamamen otomatik/deterministik kalır,
// bkz. engine/swarmColors.js — elle renk seçimi YOK, çakışmasız renk garantisi
// bozulmasın diye), bu ekran sadece isim + görünürlük ekler.
import { useState } from "react";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

export default function SwarmCreateModal({ selectedAircraft, onConfirm, onClose }) {
  const [name, setName] = useState("");

  useEscapeToClose(onClose);

  if (!selectedAircraft || selectedAircraft.length < 2) return null;

  const existingSwarmIds = new Set(selectedAircraft.flatMap(ac => ac.swarmId == null ? [] : [ac.swarmId]));
  const includesUnassigned = selectedAircraft.some(ac => ac.swarmId == null);
  const mergesMembership = existingSwarmIds.size > 1 || (existingSwarmIds.size > 0 && includesUnassigned);

  const handleConfirm = () => {
    onConfirm(name.trim());
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 380 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Create swarm">
        <div className="modal-header">
          <span className="modal-title"><Icon name="plus"/> CREATE SWARM</span>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close create swarm"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="report-row">
            <span className="report-row__label">Selected Units</span>
            <span className="report-row__val">{selectedAircraft.length} UAV{selectedAircraft.length !== 1 ? "s" : ""}</span>
          </div>

          {mergesMembership && (
            <div className="swarm-create__merge-warning">
              This explicit action merges the selected members from {existingSwarmIds.size} existing swarm{existingSwarmIds.size === 1 ? "" : "s"}
              {includesUnassigned ? " and the selected unassigned units" : ""} into one new swarm.
            </div>
          )}

          <div style={{ marginTop: 12 }}>
            <div className="report-section__title">Members</div>
            <div style={{ maxHeight: 140, overflowY: "auto", border: "1px solid var(--c-border)", padding: "4px 8px" }}>
              {selectedAircraft.map(ac => (
                <div key={ac.id} className="swarm-create__member-row">
                  <span className={`swarm-create__member-status ${ac.moving ? "moving" : "idle"}`}/>
                  <span className="swarm-create__member-name">{ac.name}</span>
                  {Number.isFinite(Number(ac.battery)) && (
                    <span className="swarm-create__member-battery">{Math.round(ac.battery)}%</span>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div style={{ marginTop: 14 }}>
            <div className="report-section__title">Swarm Name (optional)</div>
            <input
              className="context-menu__input"
              placeholder="e.g. North Patrol"
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") handleConfirm(); }}
              autoFocus
            />
            <div style={{ marginTop: 6, fontSize: 10, color: "var(--c-muted)" }}>
              If left blank, the default "SWARM-N" label is used. Color is
              assigned automatically and never collides (see existing swarm color logic).
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn subtle" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={handleConfirm}>
            <Icon name="check" size={13}/> Create Swarm
          </button>
        </div>
      </div>
    </div>
  );
}
