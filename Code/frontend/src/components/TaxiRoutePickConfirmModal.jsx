// components/TaxiRoutePickConfirmModal.jsx
// Confirm step for useTaxiNodePickTool.js's map-picked taxi-graph chain —
// same .modal-overlay/.modal-box skeleton as RouteConfirmModal.jsx, but the
// body summarizes node IDs (a graph chain) instead of a waypoint/length
// preview, since RouteConfirmModal's own body assumes free-drawn geometry.
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

export default function TaxiRoutePickConfirmModal({
  destinationNodeId,
  waypointNodeIds = [],
  isValidDestination = true,
  onConfirm,
  onContinueEditing,
}) {
  useEscapeToClose(onContinueEditing);

  if (!destinationNodeId) return null;

  return (
    <div className="modal-overlay" onClick={onContinueEditing}>
      <div className="modal-box" style={{ maxWidth: 400 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="CONFIRM TAXI ROUTE">
        <div className="modal-header">
          <span className="modal-title"><Icon name="route"/> CONFIRM TAXI ROUTE</span>
          <button className="modal-close" onClick={onContinueEditing} title="Continue editing (Esc)" aria-label="Continue editing"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="report-row">
            <span className="report-row__label">Destination Node</span>
            <span className="report-row__val">{destinationNodeId}</span>
          </div>
          <div className="report-row">
            <span className="report-row__label">Waypoint Chain</span>
            <span className="report-row__val">{waypointNodeIds.length ? waypointNodeIds.join(" → ") : "—"}</span>
          </div>
          {!isValidDestination && (
            <div className="report-row">
              <span className="report-row__label">Warning</span>
              <span className="report-row__val">Not a recognized hold-short node for the selected aircraft — the backend validates this at execution time.</span>
            </div>
          )}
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
