// components/TakeoffBehaviorModal.jsx
// Second stage of the Takeoff draw flow (bkz. useGroundPhaseTool.js'in
// onPathReady deseni, ClimbAltitudeModal.jsx'in AYNI iki-asamali deseni) —
// path (liftoff->cruise noktasi) cizildikten SONRA, gonderilmeden ONCE
// operator ucak seyir irtifasina (drawn 2. nokta = goal, bkz.
// uav_adapter.py'nin ground_hugging_points'i) ulastiktan SONRA ne
// yapacagini secer: backend'in HER komut icin ortak "rota bitince dur"
// davranisi (bkz. physics.py#CoordinatedUAVEngine.update) Takeoff icin
// varsayilan olarak KALIR — bu modal operatore o varsayilani ACIKCA
// degistirme secenegi verir.
import { useEffect, useState } from "react";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

const BEHAVIORS = [
  { value: "LOITER", label: "Loiter at cruise altitude", hint: "Circles safely at the altitude reached after climb-out until redirected." },
  { value: "CONTINUE", label: "Continue straight & level", hint: "Keeps flying forward on the current heading/altitude until redirected." },
  { value: "CLIMB_THEN_LOITER", label: "Climb further, then loiter", hint: "Climbs out again at a shallow angle, then holds once it reaches the altitude below." },
];

export default function TakeoffBehaviorModal({ points, selectedAircraft, onConfirm, onClose }) {
  const [behavior, setBehavior] = useState("LOITER");
  const [cruiseAltitudeM, setCruiseAltitudeM] = useState("600");

  useEffect(() => {
    setBehavior("LOITER");
    setCruiseAltitudeM("600");
  }, [points]);

  useEscapeToClose(onClose);

  if (!points || points.length < 2) return null;

  const needsCruiseAltitude = behavior === "CLIMB_THEN_LOITER";
  const cruiseAltitude = Number(cruiseAltitudeM);
  const canConfirm = !needsCruiseAltitude || (Number.isFinite(cruiseAltitude) && cruiseAltitude > 0);

  const handleConfirm = () => {
    if (!canConfirm) return;
    onConfirm(behavior, needsCruiseAltitude ? cruiseAltitude : null);
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 400 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Post-takeoff behavior">
        <div className="modal-header">
          <span className="modal-title"><Icon name="chart"/> AFTER TAKEOFF</span>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close post-takeoff behavior"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="report-row">
            <span className="report-row__label">Affected UAVs</span>
            <span className="report-row__val">{selectedAircraft?.length ?? 0}</span>
          </div>

          <div style={{ marginTop: 12 }}>
            <div className="report-section__title">Once the aircraft reaches cruise altitude</div>
            {BEHAVIORS.map(option => (
              <label key={option.value} style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 8, cursor: "pointer" }}>
                <input
                  type="radio"
                  name="post-takeoff-behavior"
                  value={option.value}
                  checked={behavior === option.value}
                  onChange={() => setBehavior(option.value)}
                  style={{ marginTop: 3 }}
                />
                <span>
                  <div>{option.label}</div>
                  <div className="swarm-create__member-battery">{option.hint}</div>
                </span>
              </label>
            ))}
          </div>

          {needsCruiseAltitude && (
            <div style={{ marginTop: 10 }}>
              <div className="report-section__title">Cruise Altitude (m MSL)</div>
              <input
                className="context-menu__input"
                type="number"
                value={cruiseAltitudeM}
                onChange={e => setCruiseAltitudeM(e.target.value)}
                autoFocus
              />
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn subtle" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={!canConfirm} onClick={handleConfirm}>
            <Icon name="check" size={13}/> Send Takeoff
          </button>
        </div>
      </div>
    </div>
  );
}
