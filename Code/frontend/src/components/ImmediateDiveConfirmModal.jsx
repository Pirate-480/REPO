// components/ImmediateDiveConfirmModal.jsx
// Immediate Dive onay ekranı — SwarmCreateModal.jsx/SwarmSwapModal.jsx ile
// AYNI modal-overlay/modal-box iskeleti ve "onay kutusu işaretlenmeden
// eylem butonu açılmaz" deseni (bkz. index.css). Spec 4.6: etkilenen
// UAV(lar)ı açıkça listeler ve operatör onayı ister; komut ANCAK burada
// onaylandıktan sonra gönderilir (bkz. MapWindow.jsx#handleConfirmImmediateDive).
//
// Açı/irtifa sınırları backend'in gerçek kabul ettiği aralıkla AYNI olmalı
// (bkz. kinematik/physics.py#MIN_DIVE_ANGLE_DEG/MAX_DIVE_ANGLE_DEG/
// DIVE_MIN_DESCENT_M) — burada sadece round-trip'e gitmeden ERKEN, okunaklı
// bir hata vermek için tekrarlanır; nihai doğrulama HER ZAMAN backend'de.
import { useEffect, useState } from "react";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

const MIN_DIVE_ANGLE_DEG = 20;
const MAX_DIVE_ANGLE_DEG = 80;
const MIN_DESCENT_M = 30;
const DEFAULT_DIVE_ANGLE_DEG = 45;
// useBackendTelemetryEngine.js/useTelemetrySocket.js ile AYNI sabit —
// aircraft nesneleri irtifayı feet (altitudeMslFt) taşır, backend'in dalış
// doğrulaması metre cinsindendir (bkz. kinematik/physics.py#DIVE_MIN_DESCENT_M).
const FEET_PER_METER = 3.280839895;

function altitudeMslMeters(ac) {
  return Number.isFinite(ac?.altitudeMslFt) ? ac.altitudeMslFt / FEET_PER_METER : null;
}

function angleError(rawAngle) {
  const angle = Number(rawAngle);
  if (!Number.isFinite(angle)) return "Dive angle must be a number.";
  if (angle < MIN_DIVE_ANGLE_DEG || angle > MAX_DIVE_ANGLE_DEG) {
    return `Dive angle must be between ${MIN_DIVE_ANGLE_DEG}° and ${MAX_DIVE_ANGLE_DEG}°.`;
  }
  return "";
}

function terminalAltitudeError(rawAltitude, selectedAircraft) {
  if (rawAltitude === "" || rawAltitude == null) return "";
  const altitude = Number(rawAltitude);
  if (!Number.isFinite(altitude)) return "Terminal altitude must be a number.";
  const tooHigh = selectedAircraft.filter(ac => {
    const currentM = altitudeMslMeters(ac);
    return currentM != null && altitude > currentM - MIN_DESCENT_M;
  });
  if (tooHigh.length > 0) {
    return `Terminal altitude must be at least ${MIN_DESCENT_M} m below every selected aircraft's current altitude.`;
  }
  return "";
}

export default function ImmediateDiveConfirmModal({ selectedAircraft, onConfirm, onClose }) {
  const [diveAngleDeg, setDiveAngleDeg] = useState(String(DEFAULT_DIVE_ANGLE_DEG));
  const [terminalAltitudeM, setTerminalAltitudeM] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    setDiveAngleDeg(String(DEFAULT_DIVE_ANGLE_DEG));
    setTerminalAltitudeM("");
    setConfirmed(false);
  }, [selectedAircraft]);

  useEscapeToClose(onClose);

  if (!selectedAircraft || selectedAircraft.length === 0) return null;

  const angleErrorText = angleError(diveAngleDeg);
  const altitudeErrorText = terminalAltitudeError(terminalAltitudeM, selectedAircraft);
  const canConfirm = confirmed && !angleErrorText && !altitudeErrorText;

  const handleConfirm = () => {
    if (!canConfirm) return;
    onConfirm(Number(diveAngleDeg), terminalAltitudeM === "" ? null : Number(terminalAltitudeM));
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 420 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Confirm Immediate Dive">
        <div className="modal-header">
          <span className="modal-title"><Icon name="dive"/> CONFIRM IMMEDIATE DIVE</span>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close Immediate Dive confirmation"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="swarm-create__merge-warning">
            This issues an irreversible steep descent command to the aircraft below, effective
            immediately. Confirm the affected units and dive parameters before proceeding.
          </div>

          <div style={{ marginTop: 12 }}>
            <div className="report-section__title">Affected UAV{selectedAircraft.length !== 1 ? "s" : ""}</div>
            <div style={{ maxHeight: 140, overflowY: "auto", border: "1px solid var(--c-border)", padding: "4px 8px" }}>
              {selectedAircraft.map(ac => (
                <div key={ac.id} className="swarm-create__member-row">
                  <span className="swarm-create__member-status moving"/>
                  <span className="swarm-create__member-name">{ac.name ?? ac.tailNumber ?? `UAV-${ac.id}`}</span>
                  {altitudeMslMeters(ac) != null && (
                    <span className="swarm-create__member-battery">{Math.round(altitudeMslMeters(ac))} m MSL</span>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div style={{ marginTop: 14 }}>
            <div className="report-section__title">Dive Angle (°)</div>
            <input
              className="context-menu__input"
              type="number"
              min={MIN_DIVE_ANGLE_DEG}
              max={MAX_DIVE_ANGLE_DEG}
              step="1"
              value={diveAngleDeg}
              onChange={e => { setDiveAngleDeg(e.target.value); setConfirmed(false); }}
              aria-invalid={angleErrorText ? "true" : undefined}
            />
          </div>

          <div style={{ marginTop: 10 }}>
            <div className="report-section__title">Terminal Altitude (m MSL, optional)</div>
            <input
              className="context-menu__input"
              type="number"
              step="10"
              placeholder="Default: descend a fixed amount below current altitude"
              value={terminalAltitudeM}
              onChange={e => { setTerminalAltitudeM(e.target.value); setConfirmed(false); }}
              aria-invalid={altitudeErrorText ? "true" : undefined}
            />
          </div>

          {(angleErrorText || altitudeErrorText) && (
            <div className="timeline-context-menu__error" style={{ marginTop: 8 }}>
              {angleErrorText || altitudeErrorText}
            </div>
          )}

          <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 14, fontSize: 12, cursor: "pointer" }}>
            <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
            I confirm this Immediate Dive command for the {selectedAircraft.length} listed UAV{selectedAircraft.length !== 1 ? "s" : ""}
          </label>
        </div>
        <div className="modal-footer">
          <button className="btn subtle" onClick={onClose}>Cancel</button>
          <button className="btn danger" disabled={!canConfirm} onClick={handleConfirm}>
            <Icon name="dive" size={13}/> Dive Now
          </button>
        </div>
      </div>
    </div>
  );
}
