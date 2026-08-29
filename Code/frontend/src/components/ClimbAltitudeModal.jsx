// components/ClimbAltitudeModal.jsx
// Second stage of the Climb draw flow (bkz. useRouteTool.js'in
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

// Mirrors kinematik/physics.py's SwarmEngine default V_max/SIM_CRUISE_SPEED_MPS
// — the aircraft's normal (unconstrained) cruise airspeed, sent to the
// backend as climb_speed_mps only when this formula computes something
// LOWER (see physics.py's climb_speed_mps handling — it's a ceiling-capped
// override, never lets a mission fly FASTER than normal cruise).
const SIM_CRUISE_SPEED_MPS = 25;
// Never drops the whole-flight climb speed below this fraction of cruise —
// a real fixed-wing UAV needs enough airspeed for controllable flight
// regardless of how short/steep/twisty the drawn climb path is.
const MIN_CLIMB_SPEED_FRACTION = 0.35;
// Distance factor: a long, gentle climb leg has room to fly at full cruise;
// a very short one (tight quarters, little time to stabilize) is flown more
// conservatively. Linear ramp between the two, clamped outside this range.
const CLIMB_DISTANCE_FULL_SPEED_M = 1500;
const CLIMB_DISTANCE_MIN_SPEED_M = 150;
const CLIMB_DISTANCE_FLOOR_FRACTION = 0.6;
// Angle factor: linear from full cruise at a shallow/zero climb angle down
// to half cruise right at the feasibility ceiling (CLIMB_MAX_GAMMA_DEG) — a
// steep climb trades forward speed for climb rate, same way a real aircraft
// would need to.
const CLIMB_ANGLE_FLOOR_FRACTION = 0.5;
// Waypoint factor: every additional operator-drawn point beyond a plain
// start->goal leg is another turn to fly through cleanly — each one trims a
// little more speed, floored so a heavily way-pointed climb still has a
// controllable, non-negligible airspeed.
const CLIMB_WAYPOINT_PENALTY_PER_POINT = 0.08;
const CLIMB_WAYPOINT_FLOOR_FRACTION = 0.7;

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

// Derives a climb-specific airspeed from the drawn route's own geometry —
// distance, waypoint count, and required climb angle — instead of every
// Climb command flying at the same fixed cruise speed regardless of how
// short/steep/twisty its path is. Each factor is independently bounded
// ([floor, 1]), so the combination can only ever REDUCE speed below cruise,
// never exceed it. Returns null when there isn't enough information yet
// (mirrors requiredGammaDeg's own null-when-incomplete contract).
function computeClimbSpeedMps({ horizontalM, waypointCount, requiredGammaDeg }) {
  if (!Number.isFinite(horizontalM) || horizontalM <= 0 || !Number.isFinite(requiredGammaDeg)) return null;
  const distanceFraction = horizontalM >= CLIMB_DISTANCE_FULL_SPEED_M
    ? 1
    : CLIMB_DISTANCE_FLOOR_FRACTION + (1 - CLIMB_DISTANCE_FLOOR_FRACTION)
      * Math.max(0, Math.min(1, (horizontalM - CLIMB_DISTANCE_MIN_SPEED_M) / (CLIMB_DISTANCE_FULL_SPEED_M - CLIMB_DISTANCE_MIN_SPEED_M)));
  const angleFraction = 1 - (1 - CLIMB_ANGLE_FLOOR_FRACTION)
    * Math.max(0, Math.min(1, Math.abs(requiredGammaDeg) / CLIMB_MAX_GAMMA_DEG));
  const intermediateWaypoints = Math.max(0, (waypointCount ?? 2) - 2);
  const waypointFraction = Math.max(CLIMB_WAYPOINT_FLOOR_FRACTION, 1 - intermediateWaypoints * CLIMB_WAYPOINT_PENALTY_PER_POINT);
  const fraction = Math.max(MIN_CLIMB_SPEED_FRACTION, distanceFraction * angleFraction * waypointFraction);
  return SIM_CRUISE_SPEED_MPS * fraction;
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
  const climbSpeedMps = !infeasible
    ? computeClimbSpeedMps({ horizontalM, waypointCount: points.length, requiredGammaDeg })
    : null;

  const handleConfirm = () => {
    if (!canConfirm) return;
    onConfirm(start, target, climbSpeedMps);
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

          {climbSpeedMps != null && (
            <div className="report-row" style={{ marginTop: 6 }}>
              <span className="report-row__label">Climb Speed</span>
              <span className="report-row__val">
                {climbSpeedMps.toFixed(1)} m/s
                {climbSpeedMps < SIM_CRUISE_SPEED_MPS
                  ? ` (${Math.round((climbSpeedMps / SIM_CRUISE_SPEED_MPS) * 100)}% of cruise — reduced for this path's distance/angle/waypoints)`
                  : " (full cruise)"}
              </span>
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
