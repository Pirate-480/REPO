// components/RunwayPickConfirmModal.jsx
// Confirm step for useRunwayPickTool.js's map-picked runway — same
// .modal-overlay/.modal-box skeleton as RouteConfirmModal.jsx. Body reuses
// the same runway summary fields ExpanderPanel.jsx's CommandEditor already
// shows in its "BACKEND RUNWAY" dropdown option labels.
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import Icon from "./icons/Icon.jsx";

export default function RunwayPickConfirmModal({ runway, onConfirm, onContinueEditing }) {
  useEscapeToClose(onContinueEditing);

  if (!runway) return null;

  return (
    <div className="modal-overlay" onClick={onContinueEditing}>
      <div className="modal-box" style={{ maxWidth: 400 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="CONFIRM RUNWAY">
        <div className="modal-header">
          <span className="modal-title"><Icon name="route"/> CONFIRM RUNWAY</span>
          <button className="modal-close" onClick={onContinueEditing} title="Continue editing (Esc)" aria-label="Continue editing"><Icon name="close" size={12}/></button>
        </div>
        <div className="modal-body">
          <div className="report-row">
            <span className="report-row__label">Runway</span>
            <span className="report-row__val">{runway.runway_id}</span>
          </div>
          <div className="report-row">
            <span className="report-row__label">Status</span>
            <span className="report-row__val">{runway.available ? "available" : runway.reason ?? "unavailable"}</span>
          </div>
          <div className="report-row">
            <span className="report-row__label">Queue</span>
            <span className="report-row__val">{runway.queue_length}/{runway.capacity}</span>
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
