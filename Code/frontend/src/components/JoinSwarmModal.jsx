// components/JoinSwarmModal.jsx
// Join Swarm onay ekranı — SwarmSwapModal.jsx ile AYNI aday-secim deseni
// (bir HEDEF ucak secilir, o ucagin uyesi oldugu mission "katilinacak
// swarm" sayilir — bkz. useBackendTelemetryEngine.js#sendJoinSwarm'in
// missionOwnerRef uzerinden bu hedef ucagin GERCEK mission'ini cozdugu
// yer). Katilan ucak(lar) GERCEKTEN o mission'in SwarmEngine'ine eklenir
// (bkz. kinematik/physics.py#SwarmEngine.absorb_aircraft) — bu, client-
// side "Create Swarm" (fleet gruplama metadata'si) ile KARISTIRILMAMALI.
import { useState, useEffect } from "react";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

export default function JoinSwarmModal({ selectedAircraft, candidates, onConfirm, onClose }) {
  const [targetId, setTargetId] = useState("");

  useEffect(() => { setTargetId(""); }, [selectedAircraft]);

  useEscapeToClose(onClose);

  if (!selectedAircraft || selectedAircraft.length === 0) return null;

  const handleConfirm = () => {
    if (!targetId) return;
    onConfirm(Number(targetId));
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 420 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Join swarm">
        <div className="modal-header">
          <span className="modal-title"><Icon name="hexagon-outline"/> JOIN SWARM</span>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close join swarm"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="report-row">
            <span className="report-row__label">Joining UAV{selectedAircraft.length !== 1 ? "s" : ""}</span>
            <span className="report-row__val">{selectedAircraft.length}</span>
          </div>
          <div style={{ marginTop: 8, maxHeight: 100, overflowY: "auto", border: "1px solid var(--c-border)", padding: "4px 8px" }}>
            {selectedAircraft.map(ac => (
              <div key={ac.id} className="swarm-create__member-row">
                <span className={`swarm-create__member-status ${ac.moving ? "moving" : "idle"}`}/>
                <span className="swarm-create__member-name">{ac.name ?? ac.tailNumber ?? `UAV-${ac.id}`}</span>
              </div>
            ))}
          </div>

          {candidates.length === 0 ? (
            <div style={{ marginTop: 12, fontSize: 12, color: "var(--c-muted)" }}>
              No currently-flying UAV found in another swarm to join.
            </div>
          ) : (
            <div style={{ marginTop: 12 }}>
              <div className="report-section__title">Swarm to Join (pick any of its members)</div>
              <select value={targetId} onChange={e => setTargetId(e.target.value)} className="context-menu__input">
                <option value="">— Select —</option>
                {candidates.map(ac => (
                  <option key={ac.id} value={ac.id}>
                    {ac.tailNumber ?? ac.name ?? ac.id}{ac.swarmId != null ? ` (SWARM-${ac.swarmId})` : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn subtle" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={!targetId} onClick={handleConfirm}>
            <Icon name="check" size={13}/> Join
          </button>
        </div>
      </div>
    </div>
  );
}
