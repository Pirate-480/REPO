// components/ClimbAltitudeModal.jsx
// Second stage of the Climb draw flow (bkz. useGroundPhaseTool.js'in
// onPathReady deseni) — path cizildikten SONRA, gonderilmeden ONCE hedef
// irtifayi toplar. SwarmCreateModal.jsx/ImmediateDiveConfirmModal.jsx ile
// AYNI modal-overlay/modal-box iskeleti. Backend'in gercek fizibilite
// kontrolu (kinematik/validation.py#CLIMB_MAX_GAMMA_DEG) ile AYNI 15°
// tavanini burada da tekrarlar — round-trip'e gitmeden ERKEN, okunakli bir
// hata vermek icin, nihai dogrulama HER ZAMAN backend'de.
//
// currentAltitudeM (bkz. MapWindow.jsx'in bu modali render ederken gectigi
// prop): SADECE goruntulenir, DUZENLENEMEZ — Climb SADECE zaten ucan bir
// ucaga verilebilir (kinematik/flight_state.py'nin AIRBORNE/LOITERING/
// CLIMBING sarti), bu yuzden "mevcut irtifa" operatorun tahmini DEGIL,
// telemetriden okunan GERCEK deger olmalidir. Operator SADECE bir "tirmanis
// miktari" girer, bu miktar mevcut irtifaya EKLENIR (mutlak MSL degeri
// DEGIL) — bkz. handleConfirmClimb/sendClimb'in bunu nasil kullandigi.
import { useEffect, useState } from "react";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

const CLIMB_MAX_GAMMA_DEG = 15;
const M_PER_DEG_LAT = 111_320;
const DEFAULT_CLIMB_AMOUNT_M = 300;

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

export default function ClimbAltitudeModal({ points, selectedAircraft, currentAltitudeM, onConfirm, onClose }) {
  const [climbAmountM, setClimbAmountM] = useState(String(DEFAULT_CLIMB_AMOUNT_M));

  useEffect(() => {
    setClimbAmountM(String(DEFAULT_CLIMB_AMOUNT_M));
  }, [points]);

  useEscapeToClose(onClose);

  if (!points || points.length < 2) return null;

  const horizontalM = horizontalDistanceM(points);
  const hasKnownCurrentAltitude = Number.isFinite(currentAltitudeM);
  const start = hasKnownCurrentAltitude ? currentAltitudeM : 0;
  const climbAmount = Number(climbAmountM);
  const validNumbers = hasKnownCurrentAltitude && Number.isFinite(climbAmount);
  const target = start + (Number.isFinite(climbAmount) ? climbAmount : 0);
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
          <div className="report-row">
            <span className="report-row__label">Current Altitude</span>
            <span className="report-row__val">
              {hasKnownCurrentAltitude ? `${Math.round(currentAltitudeM).toLocaleString()} m MSL` : "Unknown"}
            </span>
          </div>

          <div style={{ marginTop: 12 }}>
            <div className="report-section__title">Climb Amount (m, added to current altitude)</div>
            <input
              className="context-menu__input"
              type="number"
              value={climbAmountM}
              onChange={e => setClimbAmountM(e.target.value)}
              autoFocus
            />
          </div>

          {!hasKnownCurrentAltitude && (
            <div className="timeline-context-menu__error" style={{ marginTop: 10 }}>
              Current altitude is unknown for this selection — cannot compute a climb target.
            </div>
          )}

          {requiredGammaDeg != null && (
            <div className={infeasible ? "timeline-context-menu__error" : "swarm-create__member-battery"} style={{ marginTop: 10 }}>
              Target altitude: {Math.round(target).toLocaleString()} m MSL · Required climb angle: {requiredGammaDeg.toFixed(1)}°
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
