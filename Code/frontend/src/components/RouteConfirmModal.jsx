// components/RouteConfirmModal.jsx
// Draw-then-confirm step for Route/Taxi drawing (spec: cift tik bitirir,
// ONAYLA/DUZENLEMEYE DEVAM ET modali gonderimden ONCE acilir) — same
// modal-overlay/modal-box skeleton as ClimbAltitudeModal.jsx, but generic:
// no altitude collection, just a waypoint-count/length summary and the two
// choices the spec defines. "Continue editing" does not discard the drawn
// points — see useRouteTool.js/useGroundPhaseTool.js's resumePoints, fed
// back into RouteDrawLayer/GroundPhaseDrawLayer's `initialPoints` so the
// operator resumes exactly where they left off.
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

const M_PER_DEG_LAT = 111_320;

function pathLengthM(points) {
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

export default function RouteConfirmModal({
  title = "CONFIRM ROUTE",
  waypoints,
  selectedAircraft,
  onConfirm,
  onContinueEditing,
}) {
  useEscapeToClose(onContinueEditing);

  if (!waypoints || waypoints.length < 2) return null;

  return (
    <div className="modal-overlay" onClick={onContinueEditing}>
      <div className="modal-box" style={{ maxWidth: 400 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-header">
          <span className="modal-title"><Icon name="route"/> {title}</span>
          <button className="modal-close" onClick={onContinueEditing} title="Continue editing (Esc)" aria-label="Continue editing"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="report-row">
            <span className="report-row__label">Waypoints</span>
            <span className="report-row__val">{waypoints.length}</span>
          </div>
          <div className="report-row">
            <span className="report-row__label">Path Length</span>
            <span className="report-row__val">{Math.round(pathLengthM(waypoints)).toLocaleString()} m</span>
          </div>
          <div className="report-row">
            <span className="report-row__label">Affected UAVs</span>
            <span className="report-row__val">{selectedAircraft?.length ?? 0}</span>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn subtle" onClick={onContinueEditing}>Continue Editing</button>
          <button className="btn" onClick={onConfirm}>
            <Icon name="check" size={13}/> Confirm
          </button>
        </div>
      </div>
    </div>
  );
}
