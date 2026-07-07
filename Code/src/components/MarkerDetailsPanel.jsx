import { useEffect, useState } from "react";

// Marker Details panel (PRD Glossary "Marker", SAVE-003): name and an
// editable WGS84 location, with Save/Delete — deliberately simpler than
// Target's panel since a marker carries no priority/color.
export default function MarkerDetailsPanel({ marker, onSave, onDelete, onClose, onSaveSuccess }) {
  const [name, setName] = useState(marker.properties.name || "");
  const [lat, setLat] = useState(marker.coordinates[0]);
  const [lng, setLng] = useState(marker.coordinates[1]);
  const [saveError, setSaveError] = useState(null);

  useEffect(() => {
    setName(marker.properties.name || "");
    setLat(marker.coordinates[0]);
    setLng(marker.coordinates[1]);
    setSaveError(null);
  }, [marker.id]);

  return (
    <div className="details-drawer">
      <div className="details-drawer__header">
        <span>MARKER DETAILS</span>
        <button className="details-drawer__close" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="details-drawer__body">
        <label className="form-row">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="form-row">
          <span>Location (WGS84)</span>
          <div className="form-row__pair">
            <input type="number" step="any" value={lat} onChange={(e) => setLat(parseFloat(e.target.value) || 0)} />
            <input type="number" step="any" value={lng} onChange={(e) => setLng(parseFloat(e.target.value) || 0)} />
          </div>
        </label>
        {saveError && <div className="form-error">{saveError}</div>}
      </div>
      <div className="details-drawer__footer">
        <button
          className="btn"
          onClick={() => {
            const ok = onSave(marker.id, { coordinates: [lat, lng], properties: { name } });
            if (ok) {
              onSaveSuccess?.("Marker saved successfully.");
              onClose();
            } else {
              setSaveError("Save failed — changes were not persisted. Try again.");
            }
          }}
        >
          Save
        </button>
        <button
          className="btn btn--danger"
          onClick={() => {
            onDelete(marker.id);
            onClose();
          }}
        >
          Delete
        </button>
      </div>
    </div>
  );
}
