// components/EditReviewControls.jsx
// Undo/redo row shown at the top of Route/Zone/Measurement details panels
// only while HUD CFG's Edit Review Mode is on (see useDraftEditSession.js) —
// invisible, and therefore zero behavior change, when it's off.
import Icon from "./icons/Icon.jsx";

export default function EditReviewControls({ canUndo, canRedo, onUndo, onRedo }) {
  return (
    <div className="edit-review-controls">
      <span className="edit-review-controls__badge">
        <Icon name="reverse" size={9}/> REVIEW MODE
      </span>
      <div className="edit-review-controls__buttons">
        <button type="button" className="btn" disabled={!canUndo} onClick={onUndo} title="Undo last edit">
          <Icon name="reverse" size={10}/> Undo
        </button>
        <button type="button" className="btn" disabled={!canRedo} onClick={onRedo} title="Redo">
          Redo <Icon name="reverse" size={10}/>
        </button>
      </div>
    </div>
  );
}
