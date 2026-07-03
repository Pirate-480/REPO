import { useEffect, useState } from "react";
import { formatM2 } from "../utils/format.js";

const ICONS = ["▲", "●", "■", "⚑", "◆"];

// Area Details panel (PRD DRW-010-017, Issue #24): name, color, icon,
// hatch-pattern toggle, and area in m² (recalculated at creation time).
export default function AreaDetailsPanel({ area, onSave, onDelete, onClose }) {
  const [name, setName] = useState(area.properties.name);
  const [color, setColor] = useState(area.properties.color);
  const [icon, setIcon] = useState(area.properties.icon);
  const [hatch, setHatch] = useState(area.properties.hatch);
  const [saveError, setSaveError] = useState(null);

  useEffect(() => {
    setName(area.properties.name);
    setColor(area.properties.color);
    setIcon(area.properties.icon);
    setHatch(area.properties.hatch);
    setSaveError(null);
  }, [area.id]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>AREA DETAILS ({area.properties.shape === "circle" ? "Circle" : "Polygon"})</span>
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
            <span>Icon</span>
            <select value={icon} onChange={(e) => setIcon(e.target.value)}>
              {ICONS.map((ic) => (
                <option key={ic} value={ic}>
                  {ic}
                </option>
              ))}
            </select>
          </label>
          <label className="form-row form-row--checkbox">
            <span>Hatched display</span>
            <input type="checkbox" checked={hatch} onChange={(e) => setHatch(e.target.checked)} />
          </label>
          <div className="form-row">
            <span>Size</span>
            <div className="form-value">{formatM2(area.properties.sizeM2)}</div>
          </div>
          {saveError && <div className="form-error">{saveError}</div>}
        </div>
        <div className="modal-footer">
          <button
            className="btn"
            onClick={() => {
              const ok = onSave(area.id, { properties: { name, color, icon, hatch } });
              if (ok) onClose();
              else setSaveError("Save failed — changes were not persisted. Try again.");
            }}
          >
            Save
          </button>
          <button
            className="btn btn--danger"
            onClick={() => {
              onDelete(area.id);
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
