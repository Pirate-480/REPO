// components/SwarmSwapModal.jsx
// Sürüler arası HA yer değiştirme onayı — BlackboxReport.jsx ile AYNI
// modal-overlay/modal-box iskeleti (bkz. index.css). Bir aday seçilir
// seçilmez `onPreviewChange` ile MapWindow'daki swapPreviewIds güncellenir
// (harita anında iki uçağı vurgular — bkz. AircraftLayer.jsx'in
// SWAP_PREVIEW_COLOR'ı); onay kutusu işaretlenip "Yer Değiştir"e basılınca
// `onConfirm(sourceId, candidateId)` çağrılır.

import { useState, useEffect } from "react";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

export default function SwarmSwapModal({ sourceAc, candidates, onPreviewChange, onConfirm, onClose }) {
  const [candidateId, setCandidateId] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  // Reused pattern from ZoneDetailsPanel/TargetDetailsPanel/RouteDetailsPanel
  // — re-syncs local form state if this modal is ever reopened for a
  // different source aircraft without fully unmounting first.
  useEffect(() => {
    setCandidateId("");
    setConfirmed(false);
  }, [sourceAc?.id]);

  useEscapeToClose(onClose);

  if (!sourceAc) return null;

  const handleSelect = (e) => {
    const raw = e.target.value;
    setCandidateId(raw);
    setConfirmed(false);
    onPreviewChange(raw ? Number(raw) : null);
  };

  const handleClose = () => {
    onPreviewChange(null);
    onClose();
  };

  const handleConfirm = () => {
    if (!candidateId || !confirmed) return;
    onConfirm(sourceAc.id, Number(candidateId));
  };

  return (
    <div className="modal-overlay" onClick={handleClose}>
      <div className="modal-box" style={{ maxWidth: 420 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Swap swarm membership">
        <div className="modal-header">
          <span className="modal-title"><Icon name="swap"/> SWAP BETWEEN SWARMS</span>
          <button className="modal-close" onClick={handleClose} title="Close (Esc)" aria-label="Close swarm swap"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="report-row">
            <span className="report-row__label">Source UAV</span>
            <span className="report-row__val">{sourceAc.tailNumber} (SWARM-{sourceAc.swarmId})</span>
          </div>

          {candidates.length === 0 ? (
            <div style={{ marginTop: 10, fontSize: 12, color: "var(--c-muted)" }}>
              No UAV found in another swarm.
            </div>
          ) : (
            <>
              <div style={{ marginTop: 12 }}>
                <div className="report-section__title">UAV to Swap With</div>
                <select value={candidateId} onChange={handleSelect} style={selectStyle}>
                  <option value="" style={{ background: "var(--c-bg)" }}>— Select —</option>
                  {candidates.map(ac => (
                    <option key={ac.id} value={ac.id} style={{ background: "var(--c-bg)" }}>
                      {ac.tailNumber} (SWARM-{ac.swarmId})
                    </option>
                  ))}
                </select>
              </div>
              {candidateId && (
                <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 14, fontSize: 12, cursor: "pointer" }}>
                  <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
                  I confirm swapping swarm membership between these two UAVs
                </label>
              )}
            </>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn subtle" onClick={handleClose}>Cancel</button>
          <button className="btn danger" disabled={!candidateId || !confirmed} onClick={handleConfirm}>
            Swap
          </button>
        </div>
      </div>
    </div>
  );
}

const selectStyle = {
  width: "100%", background: "#080d11", border: "1px solid var(--c-border-strong)",
  color: "var(--c-text)", fontSize: 11, fontFamily: "var(--font-mono)", fontWeight: 700,
  padding: "7px 8px", letterSpacing: "0.04em", cursor: "pointer", appearance: "none", marginTop: 6,
};
