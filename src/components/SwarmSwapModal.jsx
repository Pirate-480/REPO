// components/SwarmSwapModal.jsx
// Sürüler arası HA yer değiştirme onayı — BlackboxReport.jsx ile AYNI
// modal-box iskeleti, ama overlay KARARTMASIZ (modal-overlay--clear, bkz.
// index.css) — bu modalın amacı harita üzerinde kaynak/aday HA'ları önizlemek
// (bkz. AircraftLayer.jsx#SWAP_SOURCE_COLOR/SWAP_CANDIDATE_COLOR), haritayı
// karartmak bu amaçla çelişirdi.
//
// Kaynak UAV artık sabit değil, KENDİ dropdown'u var (initialSourceId sadece
// başlangıç değeri — "Swap Swarm" butonuna hangi uçaktan basıldıysa) — ikisi
// de (kaynak + aday) serbestçe değiştirilebilir. Bir seçim değişir değişmez
// `onPreviewChange(sourceId, candidateId)` ile MapWindow'daki önizleme state'i
// güncellenir (harita anında iki uçağı FARKLI renklerle vurgular); onay kutusu
// işaretlenip "Yer Değiştir"e basılınca `onConfirm(sourceId, candidateId)` çağrılır.

import { useState, useEffect, useRef } from "react";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

export default function SwarmSwapModal({ aircraft, initialSourceId, onPreviewChange, onConfirm, onClose }) {
  const [sourceId, setSourceId] = useState(initialSourceId != null ? String(initialSourceId) : "");
  const [candidateId, setCandidateId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  // Pencere sürüklenebilir — kullanıcı haritayı kaynak/aday HA önizlemesini
  // izlemek için görmek istiyor, pencere tam üzerlerine denk gelirse kenara
  // çekebilmeli. dragOffset, modalın doğal (ortalanmış) konumundan piksel
  // cinsinden bir öteleme — modal-box'a transform:translate ile uygulanır.
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const dragStateRef = useRef(null);

  // Reused pattern from ZoneDetailsPanel/TargetDetailsPanel/RouteDetailsPanel
  // — re-syncs local form state if this modal is ever reopened for a
  // different source aircraft without fully unmounting first.
  useEffect(() => {
    setSourceId(initialSourceId != null ? String(initialSourceId) : "");
    setCandidateId("");
    setConfirmed(false);
    setDragOffset({ x: 0, y: 0 });
  }, [initialSourceId]);

  useEscapeToClose(onClose);

  const handleHeaderMouseDown = (e) => {
    if (e.target.closest(".modal-close")) return; // kapat butonu sürüklemeyi başlatmasın
    e.preventDefault();
    dragStateRef.current = { startX: e.clientX, startY: e.clientY, origX: dragOffset.x, origY: dragOffset.y };
    const onMove = (ev) => {
      if (!dragStateRef.current) return;
      const { startX, startY, origX, origY } = dragStateRef.current;
      setDragOffset({ x: origX + (ev.clientX - startX), y: origY + (ev.clientY - startY) });
    };
    const onUp = () => {
      dragStateRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  if (!aircraft || aircraft.length < 2) return null;

  const sourceAc = aircraft.find(ac => String(ac.id) === sourceId) ?? null;
  // Aynı sürünün üyeleri aday olarak listelenmez — ikisini "yer değiştirmek"
  // hiçbir şeyi değiştirmezdi.
  const candidates = sourceAc ? aircraft.filter(ac => ac.id !== sourceAc.id && ac.swarmId !== sourceAc.swarmId) : [];

  const handleSourceSelect = (e) => {
    const raw = e.target.value;
    setSourceId(raw);
    setCandidateId("");
    setConfirmed(false);
    onPreviewChange(raw ? Number(raw) : null, null);
  };

  const handleCandidateSelect = (e) => {
    const raw = e.target.value;
    setCandidateId(raw);
    setConfirmed(false);
    onPreviewChange(sourceAc?.id ?? null, raw ? Number(raw) : null);
  };

  const handleClose = () => {
    onPreviewChange(null, null);
    onClose();
  };

  const handleConfirm = () => {
    if (!sourceAc || !candidateId || !confirmed) return;
    onConfirm(sourceAc.id, Number(candidateId));
  };

  return (
    <div className="modal-overlay modal-overlay--clear" onClick={handleClose}>
      <div
        className="modal-box"
        style={{ maxWidth: 420, transform: `translate(${dragOffset.x}px, ${dragOffset.y}px)` }}
        onClick={e => e.stopPropagation()}
        role="dialog" aria-modal="true" aria-label="Swap swarm membership"
      >
        <div className="modal-header" onMouseDown={handleHeaderMouseDown} style={{ cursor: "move" }}>
          <span className="modal-title"><Icon name="swap"/> SWAP BETWEEN SWARMS</span>
          <button className="modal-close" onClick={handleClose} title="Close (Esc)" aria-label="Close swarm swap"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div>
            <div className="report-section__title">Source UAV</div>
            <select value={sourceId} onChange={handleSourceSelect} style={selectStyle}>
              <option value="" style={{ background: "#080b10" }}>— Select —</option>
              {aircraft.map(ac => (
                <option key={ac.id} value={ac.id} style={{ background: "#080b10" }}>
                  {ac.tailNumber} (SWARM-{ac.swarmId})
                </option>
              ))}
            </select>
          </div>

          {sourceAc && (
            <div style={{ marginTop: 12 }}>
              <div className="report-section__title">UAV to Swap With</div>
              {candidates.length === 0 ? (
                <div style={{ marginTop: 6, fontSize: 12, color: "var(--c-muted)" }}>
                  No UAV found in another swarm.
                </div>
              ) : (
                <select value={candidateId} onChange={handleCandidateSelect} style={selectStyle}>
                  <option value="" style={{ background: "#080b10" }}>— Select —</option>
                  {candidates.map(ac => (
                    <option key={ac.id} value={ac.id} style={{ background: "var(--c-bg)" }}>
                      {ac.tailNumber} (SWARM-{ac.swarmId})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {sourceAc && candidateId && (
            <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 14, fontSize: 12, cursor: "pointer" }}>
              <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
              I confirm swapping swarm membership between these two UAVs
            </label>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={handleClose}>Cancel</button>
          <button className="btn danger" disabled={!sourceAc || !candidateId || !confirmed} onClick={handleConfirm}>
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
