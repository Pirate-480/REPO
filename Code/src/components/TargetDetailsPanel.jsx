import { useEffect, useState } from "react";
import { PRIORITY_COLORS } from "../engine/swarmColors.js";

const PRIORITY_LEVELS = [
  { id: "LOW", label: "Low" },
  { id: "IMPORTANT", label: "Important" },
  { id: "CRITICAL", label: "Critical" },
];

// Target Details panel (PRD TGT-003/004/007, Issue #23): name, color,
// location in WGS84 (lat/lon) plus an altitude field, and the three
// priority levels, with Save/Delete. The altitude is plain WGS84
// ellipsoidal height — there is no EGM96 geoid conversion implemented
// anywhere in this codebase, so it is deliberately NOT labeled "EGM96"
// (PRD OQ-05 leaves the vertical-datum question open until Week 3).
export default function TargetDetailsPanel({ target, onSave, onDelete, onClose }) {
  const [name, setName] = useState(target.properties.name || "");
  const [color, setColor] = useState(target.properties.color);
  const [priority, setPriority] = useState(target.properties.priority);
  const [altitude, setAltitude] = useState(target.properties.altitude ?? 0);
  const [saveError, setSaveError] = useState(null);

  useEffect(() => {
    setName(target.properties.name || "");
    setColor(target.properties.color);
    setPriority(target.properties.priority);
    setAltitude(target.properties.altitude ?? 0);
    setSaveError(null);
  }, [target.id]);

  const handlePriorityChange = (id) => {
    setPriority(id);
    setColor(PRIORITY_COLORS[id]);
  };

  const [lat, lng] = target.coordinates;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>TARGET DETAILS</span>
          <button className="modal-close" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="modal-body">
          <label className="form-row">
            <span>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="form-row">
            <span>Color</span>
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
          </label>
          <label className="form-row">
            <span>Priority</span>
            <select value={priority} onChange={(e) => handlePriorityChange(e.target.value)}>
              {PRIORITY_LEVELS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <div className="form-row">
            <span>Location (WGS84)</span>
            <div className="form-value">
              {lat.toFixed(6)}°, {lng.toFixed(6)}°
            </div>
          </div>
          <label className="form-row">
            <span>Altitude (m)</span>
            <input
              type="number"
              value={altitude}
              onChange={(e) => setAltitude(parseFloat(e.target.value) || 0)}
            />
            <span className="form-hint">WGS84 ellipsoidal height — EGM96 conversion not yet implemented (PRD OQ-05)</span>
          </label>
          {saveError && <div className="form-error">{saveError}</div>}
        </div>
        <div className="modal-footer">
          <button
            className="btn"
            onClick={() => {
              const ok = onSave(target.id, { properties: { name, color, priority, altitude } });
              if (ok) onClose();
              else setSaveError("Save failed — changes were not persisted. Try again.");
            }}
          >
            Save
          </button>
          <button
            className="btn btn--danger"
            onClick={() => {
              onDelete(target.id);
              onClose();
            }}
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}
