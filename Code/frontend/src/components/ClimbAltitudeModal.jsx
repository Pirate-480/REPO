// components/ClimbAltitudeModal.jsx
// Second stage of the Climb draw flow (bkz. useGroundPhaseTool.js'in
// onPathReady deseni) — path cizildikten SONRA, gonderilmeden ONCE hedef
// irtifayi toplar. SwarmCreateModal.jsx/ImmediateDiveConfirmModal.jsx ile
// AYNI modal-overlay/modal-box iskeleti. Backend'in gercek fizibilite
// kontrolu (kinematik/validation.py#CLIMB_MAX_GAMMA_DEG) ile AYNI 15°
// tavanini burada da tekrarlar — round-trip'e gitmeden ERKEN, okunakli bir
// hata vermek icin, nihai dogrulama HER ZAMAN backend'de.
import { useEffect, useState } from "react";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

const CLIMB_MAX_GAMMA_DEG = 15;
const M_PER_DEG_LAT = 111_320;

function horizontalDistanceM(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const [lat1, lon1] = points[i - 1];
    const [lat2, lon2] = points[i];
    const cosLat = Math.cos((lat1 * Math.PI) / 180);
    const dLat = (lat2 - lat1) * M_PER_DEG_LAT;
    const dLon = (lon2 - lon1) * M_PER_DEG_LAT * cosLat;
    total += Math.hypot(dLat, dLon);
  }
  return total;
}

export default function ClimbAltitudeModal({ points, selectedAircraft, onConfirm, onClose }) {
  const [startAltitudeM, setStartAltitudeM] = useState("300");
  const [targetAltitudeM, setTargetAltitudeM] = useState("400");

  useEffect(() => {
    setStartAltitudeM("300");
    setTargetAltitudeM("400");
  }, [points]);

  useEscapeToClose(onClose);

  if (!points || points.length < 2) return null;

  const horizontalM = horizontalDistanceM(points);
  const start = Number(startAltitudeM);
  const target = Number(targetAltitudeM);
  const validNumbers = Number.isFinite(start) && Number.isFinite(target);
  const requiredGammaDeg = validNumbers && horizontalM > 0
    ? (Math.atan2(target - start, horizontalM) * 180) / Math.PI
    : null;
  const infeasible = requiredGammaDeg != null && Math.abs(requiredGammaDeg) > CLIMB_MAX_GAMMA_DEG;
  const canConfirm = validNumbers && !infeasible;

  const handleConfirm = () => {
    if (!canConfirm) return;
    onConfirm(start, target);
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 400 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Climb altitude">
        <div className="modal-header">
          <span className="modal-title"><Icon name="chart"/> CLIMB PROFILE</span>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close climb altitude"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="report-row">
            <span className="report-row__label">Path Length</span>
            <span className="report-row__val">{Math.round(horizontalM).toLocaleString()} m</span>
          </div>
          <div className="report-row">
            <span className="report-row__label">Affected UAVs</span>
            <span className="report-row__val">{selectedAircraft?.length ?? 0}</span>
          </div>

          <div style={{ marginTop: 12 }}>
            <div className="report-section__title">Start Altitude (m MSL)</div>
            <input
              className="context-menu__input"
              type="number"
              value={startAltitudeM}
              onChange={e => setStartAltitudeM(e.target.value)}
            />
          </div>
          <div style={{ marginTop: 10 }}>
            <div className="report-section__title">Target Altitude (m MSL)</div>
            <input
              className="context-menu__input"
              type="number"
              value={targetAltitudeM}
              onChange={e => setTargetAltitudeM(e.target.value)}
              autoFocus
            />
          </div>

          {requiredGammaDeg != null && (
            <div className={infeasible ? "timeline-context-menu__error" : "swarm-create__member-battery"} style={{ marginTop: 10 }}>
              Required climb angle: {requiredGammaDeg.toFixed(1)}°
              {infeasible ? ` — exceeds the ${CLIMB_MAX_GAMMA_DEG}° feasibility limit` : ""}
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn subtle" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={!canConfirm} onClick={handleConfirm}>
            <Icon name="check" size={13}/> Send Climb
          </button>
        </div>
      </div>
    </div>
  );
}
