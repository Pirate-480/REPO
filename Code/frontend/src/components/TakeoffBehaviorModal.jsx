// components/TakeoffBehaviorModal.jsx
// Second stage of the Takeoff draw flow (bkz. useRouteTool.js'in
// onPathReady deseni, ClimbAltitudeModal.jsx'in AYNI iki-asamali deseni) —
// path cizildikten SONRA, gonderilmeden ONCE operator iki sey secer:
// (1) her ara noktanin (son nokta = goal HARIC) GROUND (hala yer-tasima/
// kalkis kosusu) mi yoksa CLIMB (havada, bir sonraki noktaya tirmanan) mi
// oldugu — bkz. backend/models.py'nin takeoff_waypoint_stages yorumu,
// uav_adapter.py#plan_uav_mission'in bunu nasil kullandigi — ve (2) ucak
// seyir irtifasina (goal) ulastiktan SONRA ne yapacagi: backend'in HER komut
// icin ortak "rota bitince dur" davranisi (bkz. physics.py#
// CoordinatedUAVEngine.update) Takeoff icin varsayilan olarak KALIR — bu
// modal operatore o varsayilani ACIKCA degistirme secenegi verir.
import { useEffect, useState } from "react";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

const BEHAVIORS = [
  { value: "LOITER", label: "Loiter at cruise altitude", hint: "Circles safely at the altitude reached after climb-out until redirected." },
  { value: "CONTINUE", label: "Continue straight & level", hint: "Keeps flying forward on the current heading/altitude until redirected." },
  { value: "CLIMB_THEN_LOITER", label: "Climb further, then loiter", hint: "Climbs out again at a shallow angle, then holds once it reaches the altitude below." },
];

// The FIRST intermediate point can never be toggled to CLIMB — the backend
// (validation.py#_resolve_takeoff_stages) requires at least one GROUND
// stage (MIN_TAKEOFF_DISTANCE_M can only be verified over ground actually
// covered), so pinning index 0 to GROUND guarantees every stage array this
// modal can produce is valid by construction, no client-side rejection path
// needed. Toggling GROUND->CLIMB at index i cascades forward (everything
// after must also be airborne); toggling CLIMB->GROUND at index i cascades
// backward (a plane can't taxi again after it's already climbing) — bkz.
// backend's identical monotonic-sequence rule.
function cascadeStageToggle(stages, index) {
  const next = [...stages];
  if (next[index] === "GROUND") {
    for (let i = index; i < next.length; i++) next[i] = "CLIMB";
  } else {
    for (let i = 0; i <= index; i++) next[i] = "GROUND";
  }
  return next;
}

export default function TakeoffBehaviorModal({ points, selectedAircraft, onConfirm, onClose }) {
  const [behavior, setBehavior] = useState("LOITER");
  const [cruiseAltitudeM, setCruiseAltitudeM] = useState("600");
  const [stages, setStages] = useState([]);
  // Descend back to the ground at the final point instead of reaching
  // cruise altitude — cancels this takeoff (bkz. backend/models.py'nin
  // takeoff_emergency_landing yorumu). Mutually exclusive with post-takeoff
  // behavior (backend rejects both together — landed already implies "stop
  // there", the same default freeze every other command gets).
  const [emergencyLanding, setEmergencyLanding] = useState(false);
  // Optional — only meaningful for a multi-aircraft dispatch (bkz. backend/
  // models.py'nin formation_transition_altitude_m yorumu, physics.py#
  // SwarmEngine.takeoff_line_active/_update_formation_phase): adds an
  // altitude gate on TOP of the existing distance-based "reform out of
  // ground-safe LINE into the requested cruise formation" switch, since a
  // Takeoff's distance is mostly covered LOW. Blank (default) = existing
  // distance-only behavior, unchanged.
  const [formationAltitudeM, setFormationAltitudeM] = useState("");
  // Runway-config batching — only meaningful for a multi-aircraft dispatch.
  // Blank batchSize (default) = every selected aircraft launches together,
  // exactly like today. A runway that can only safely release K aircraft at
  // once needs the selection split into ceil(N/K)-sized groups, each
  // launched batchIntervalS apart (bkz. MapWindow.jsx#handleConfirmTakeoff's
  // staggered-dispatch loop) — separate Takeoff missions, same drawn path/
  // stages/behavior for each.
  const [batchSize, setBatchSize] = useState("");
  const [batchIntervalS, setBatchIntervalS] = useState("30");

  useEffect(() => {
    setBehavior("LOITER");
    setCruiseAltitudeM("600");
    setEmergencyLanding(false);
    setFormationAltitudeM("");
    setBatchSize("");
    setBatchIntervalS("30");
    // One stage per drawn point EXCEPT the last (always goal, never part of
    // takeoff_waypoint_stages) — defaults to all-GROUND, reproducing the
    // original single-liftoff-point behavior when the operator leaves it
    // untouched.
    setStages(points ? Array.from({ length: Math.max(points.length - 1, 0) }, () => "GROUND") : []);
  }, [points]);

  const hasClimbStage = stages.includes("CLIMB");

  // Toggling the last Climb stage back to Ground (cascadeStageToggle) can
  // invalidate an already-checked Emergency Landing — uncheck it rather than
  // leaving the checkbox disabled-but-checked, an inconsistent state that
  // would otherwise still let handleConfirm submit a combination the
  // backend rejects (at least one CLIMB stage is required).
  useEffect(() => {
    if (!hasClimbStage) setEmergencyLanding(false);
  }, [hasClimbStage]);

  useEscapeToClose(onClose);

  if (!points || points.length < 2) return null;
  const needsCruiseAltitude = !emergencyLanding && behavior === "CLIMB_THEN_LOITER";
  const cruiseAltitude = Number(cruiseAltitudeM);
  const aircraftCount = selectedAircraft?.length ?? 0;
  const showFormationAltitude = aircraftCount > 1 && !emergencyLanding;
  const formationAltitudeTrimmed = formationAltitudeM.trim();
  const formationAltitude = Number(formationAltitudeTrimmed);
  const formationAltitudeInvalid = showFormationAltitude
    && formationAltitudeTrimmed !== ""
    && (!Number.isFinite(formationAltitude) || formationAltitude <= 0);
  const showBatching = aircraftCount > 1;
  const batchSizeTrimmed = batchSize.trim();
  const batchSizeValue = Number(batchSizeTrimmed);
  const batchingActive = showBatching && batchSizeTrimmed !== "" && batchSizeValue < aircraftCount;
  const batchSizeInvalid = showBatching
    && batchSizeTrimmed !== ""
    && (!Number.isInteger(batchSizeValue) || batchSizeValue < 1);
  const batchIntervalValue = Number(batchIntervalS);
  const batchIntervalInvalid = batchingActive && (!Number.isFinite(batchIntervalValue) || batchIntervalValue <= 0);
  const canConfirm = (!needsCruiseAltitude || (Number.isFinite(cruiseAltitude) && cruiseAltitude > 0))
    && !formationAltitudeInvalid && !batchSizeInvalid && !batchIntervalInvalid;

  const handleConfirm = () => {
    if (!canConfirm) return;
    onConfirm(
      emergencyLanding ? null : behavior,
      needsCruiseAltitude ? cruiseAltitude : null,
      stages,
      emergencyLanding,
      showFormationAltitude && formationAltitudeTrimmed !== "" ? formationAltitude : null,
      batchingActive ? batchSizeValue : null,
      batchingActive ? batchIntervalValue : null,
    );
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 420 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Post-takeoff behavior">
        <div className="modal-header">
          <span className="modal-title"><Icon name="chart"/> TAKEOFF STAGES</span>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close post-takeoff behavior"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="report-row">
            <span className="report-row__label">Affected UAVs</span>
            <span className="report-row__val">{selectedAircraft?.length ?? 0}</span>
          </div>

          <div style={{ marginTop: 12 }}>
            <div className="report-section__title">Mark each drawn point's stage</div>
            {stages.map((stage, index) => (
              <div key={index} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 6 }}>
                <span>Point {index + 1}{index === 0 ? " (liftoff)" : ""}</span>
                <div className="segmented-toggle" role="group" aria-label={`Point ${index + 1} stage`}>
                  <button
                    type="button"
                    className={`btn subtle small${stage === "GROUND" ? " active" : ""}`}
                    disabled={index === 0}
                    title={index === 0 ? "The first point must stay Ground — Takeoff always needs a real ground roll." : "Still on the ground (ground roll)"}
                    onClick={() => setStages(prev => cascadeStageToggle(prev, index))}
                  >
                    Ground
                  </button>
                  <button
                    type="button"
                    className={`btn subtle small${stage === "CLIMB" ? " active" : ""}`}
                    disabled={index === 0}
                    title={index === 0 ? "The first point must stay Ground — Takeoff always needs a real ground roll." : "Already airborne, climbing toward the next point"}
                    onClick={() => setStages(prev => cascadeStageToggle(prev, index))}
                  >
                    Climb
                  </button>
                </div>
              </div>
            ))}
            <div className="swarm-create__member-battery" style={{ marginTop: 6 }}>
              Point {stages.length + 1} (last drawn point) is {emergencyLanding
                ? "the emergency-landing point — reached by descending."
                : "always cruise altitude — reached by climbing."}
            </div>
          </div>

          <div style={{ marginTop: 12 }}>
            <label style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: hasClimbStage ? "pointer" : "not-allowed" }}>
              <input
                type="checkbox"
                checked={emergencyLanding}
                disabled={!hasClimbStage}
                onChange={e => setEmergencyLanding(e.target.checked)}
                style={{ marginTop: 3 }}
              />
              <span>
                <div>Emergency landing</div>
                <div className="swarm-create__member-battery">
                  {hasClimbStage
                    ? "Descend back to the ground at the final point instead of reaching cruise altitude — cancels this takeoff."
                    : "Mark at least one point Climb first — a takeoff that never leaves the ground can't emergency-land."}
                </div>
              </span>
            </label>
          </div>

          {showFormationAltitude && (
            <div style={{ marginTop: 12 }}>
              <div className="report-section__title">Formation reform altitude (m MSL) — optional</div>
              <input
                className="context-menu__input"
                type="number"
                placeholder="Reform as soon as clear of the ground track (default)"
                value={formationAltitudeM}
                onChange={e => setFormationAltitudeM(e.target.value)}
              />
              <div className="swarm-create__member-battery" style={{ marginTop: 4 }}>
                The group stays in ground-safe line spacing until BOTH clear of the takeoff track AND at/above this altitude, then reforms into the requested formation. Leave blank to reform based on distance alone.
              </div>
            </div>
          )}

          {showBatching && (
            <div style={{ marginTop: 12 }}>
              <div className="report-section__title">Runway batch size — optional</div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="context-menu__input"
                  type="number"
                  placeholder={`All ${aircraftCount} at once (default)`}
                  value={batchSize}
                  onChange={e => setBatchSize(e.target.value)}
                  style={{ flex: 1 }}
                />
                {batchingActive && (
                  <input
                    className="context-menu__input"
                    type="number"
                    aria-label="Seconds between batches"
                    value={batchIntervalS}
                    onChange={e => setBatchIntervalS(e.target.value)}
                    style={{ width: 90 }}
                  />
                )}
              </div>
              <div className="swarm-create__member-battery" style={{ marginTop: 4 }}>
                {batchingActive
                  ? `${Math.ceil(aircraftCount / batchSizeValue)} batches of up to ${batchSizeValue}, ${batchIntervalS || "?"}s apart — each batch is its own Takeoff mission on the same path.`
                  : `How many of these ${aircraftCount} aircraft the runway can release at once. Leave blank to launch all ${aircraftCount} together.`}
              </div>
            </div>
          )}

          {!emergencyLanding && (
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
          )}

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
