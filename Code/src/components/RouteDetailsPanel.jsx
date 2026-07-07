import { useEffect, useState } from "react";
import { polylineLengthMeters, reverseRoute } from "../engine/geometry.js";
import { formatMeters } from "../utils/format.js";

// Route Details panel (PRD DRW-002-006, Issue #24): name, per-vertex
// WGS84 + altitude, single-action reversal, total length, save/delete.
// Altitude is plain WGS84 ellipsoidal height — no EGM96 geoid conversion
// exists anywhere in this codebase (PRD OQ-05 defers that question to
// Week 3), so the column is deliberately not labeled "EGM96".
export default function RouteDetailsPanel({ route, onSave, onDelete, onClose, onSaveSuccess }) {
  const [name, setName] = useState(route.properties.name);
  const [coordinates, setCoordinates] = useState(route.coordinates);
  const [altitudes, setAltitudes] = useState(route.properties.altitudes || route.coordinates.map(() => 0));
  const [saveError, setSaveError] = useState(null);

  useEffect(() => {
    setName(route.properties.name);
    setCoordinates(route.coordinates);
    setAltitudes(route.properties.altitudes || route.coordinates.map(() => 0));
    setSaveError(null);
  }, [route.id]);

  const updateVertex = (i, field, value) => {
    if (field === "alt") {
      const next = [...altitudes];
      next[i] = parseFloat(value) || 0;
      setAltitudes(next);
    } else {
      const next = coordinates.map((c) => [...c]);
      next[i][field === "lat" ? 0 : 1] = parseFloat(value) || 0;
      setCoordinates(next);
    }
  };

  const handleReverse = () => {
    setCoordinates(reverseRoute(coordinates));
    setAltitudes([...altitudes].reverse());
  };

  const length = polylineLengthMeters(coordinates);

  return (
    <div className="details-drawer">
      <div className="details-drawer__header">
        <span>ROUTE DETAILS</span>
        <button className="details-drawer__close" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="details-drawer__body">
        <label className="form-row">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="form-row">
          <span>Total length</span>
          <div className="form-value">{formatMeters(length)}</div>
        </div>
        <table className="vertex-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Lat (WGS84)</th>
              <th>Lon (WGS84)</th>
              <th>Alt (m)</th>
            </tr>
          </thead>
          <tbody>
            {coordinates.map((c, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>
                  <input type="number" value={c[0]} onChange={(e) => updateVertex(i, "lat", e.target.value)} />
                </td>
                <td>
                  <input type="number" value={c[1]} onChange={(e) => updateVertex(i, "lon", e.target.value)} />
                </td>
                <td>
                  <input type="number" value={altitudes[i] ?? 0} onChange={(e) => updateVertex(i, "alt", e.target.value)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="form-hint">Lat/Lon: WGS84. Alt: WGS84 ellipsoidal height — EGM96 conversion not yet implemented (PRD OQ-05).</div>
        <button className="btn" onClick={handleReverse}>
          Reverse Route
        </button>
        {saveError && <div className="form-error">{saveError}</div>}
      </div>
      <div className="details-drawer__footer">
        <button
          className="btn"
          onClick={() => {
            const ok = onSave(route.id, {
              coordinates,
              properties: { name, altitudes, lengthMeters: polylineLengthMeters(coordinates) },
            });
            if (ok) {
              onSaveSuccess?.("Route saved successfully.");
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
            onDelete(route.id);
            onClose();
          }}
        >
          Delete
        </button>
      </div>
    </div>
  );
}
