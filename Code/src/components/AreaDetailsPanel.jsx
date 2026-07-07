import { useEffect, useState } from "react";
import { formatM2 } from "../utils/format.js";
import { circleAreaM2, polygonAreaM2 } from "../engine/geometry.js";

const ICONS = ["▲", "●", "■", "⚑", "◆"];

// Area Details panel (PRD DRW-010-017, Issue #24): name, color, icon,
// hatch-pattern toggle, and geometry (position + size), all editable without
// deleting and redrawing (DRW-017). Circle areas expose center lat/lng +
// radius; polygon areas expose a per-vertex lat/lng table, the same pattern
// RouteDetailsPanel already uses for route vertices. Size (m²) is
// recalculated from whatever geometry is about to be saved, not just shown
// as a stale value from creation time.
export default function AreaDetailsPanel({ area, onSave, onDelete, onClose, onSaveSuccess }) {
  const isCircle = area.properties.shape === "circle";

  const [name, setName] = useState(area.properties.name);
  const [color, setColor] = useState(area.properties.color);
  const [icon, setIcon] = useState(area.properties.icon);
  const [hatch, setHatch] = useState(area.properties.hatch);
  const [center, setCenter] = useState(isCircle ? area.coordinates[0] : null);
  const [radius, setRadius] = useState(area.properties.radiusMeters ?? 0);
  const [vertices, setVertices] = useState(isCircle ? null : area.coordinates);
  const [saveError, setSaveError] = useState(null);

  useEffect(() => {
    setName(area.properties.name);
    setColor(area.properties.color);
    setIcon(area.properties.icon);
    setHatch(area.properties.hatch);
    setCenter(isCircle ? area.coordinates[0] : null);
    setRadius(area.properties.radiusMeters ?? 0);
    setVertices(isCircle ? null : area.coordinates);
    setSaveError(null);
  }, [area.id]);

  const updateVertex = (i, field, value) => {
    const next = vertices.map((v) => [...v]);
    next[i][field === "lat" ? 0 : 1] = parseFloat(value) || 0;
    setVertices(next);
  };

  const currentSize = isCircle ? circleAreaM2(radius) : polygonAreaM2(vertices);

  return (
    <div className="details-drawer">
      <div className="details-drawer__header">
        <span>AREA DETAILS ({isCircle ? "Circle" : "Polygon"})</span>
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

        {isCircle ? (
          <>
            <label className="form-row">
              <span>Center (WGS84)</span>
              <div className="form-row__pair">
                <input
                  type="number"
                  step="any"
                  value={center[0]}
                  onChange={(e) => setCenter([parseFloat(e.target.value) || 0, center[1]])}
                />
                <input
                  type="number"
                  step="any"
                  value={center[1]}
                  onChange={(e) => setCenter([center[0], parseFloat(e.target.value) || 0])}
                />
              </div>
            </label>
            <label className="form-row">
              <span>Radius (m)</span>
              <input
                type="number"
                min="1"
                value={radius}
                onChange={(e) => setRadius(Math.max(parseFloat(e.target.value) || 0, 1))}
              />
            </label>
          </>
        ) : (
          <table className="vertex-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Lat (WGS84)</th>
                <th>Lon (WGS84)</th>
              </tr>
            </thead>
            <tbody>
              {vertices.map((v, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>
                    <input type="number" value={v[0]} onChange={(e) => updateVertex(i, "lat", e.target.value)} />
                  </td>
                  <td>
                    <input type="number" value={v[1]} onChange={(e) => updateVertex(i, "lon", e.target.value)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="form-row">
          <span>Size</span>
          <div className="form-value">{formatM2(currentSize)}</div>
        </div>
        {saveError && <div className="form-error">{saveError}</div>}
      </div>
      <div className="details-drawer__footer">
        <button
          className="btn"
          onClick={() => {
            const patch = isCircle
              ? {
                  coordinates: [center],
                  properties: { name, color, icon, hatch, radiusMeters: radius, sizeM2: currentSize },
                }
              : {
                  coordinates: vertices,
                  properties: { name, color, icon, hatch, sizeM2: currentSize },
                };
            const ok = onSave(area.id, patch);
            if (ok) {
              onSaveSuccess?.("Area saved successfully.");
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
            onDelete(area.id);
            onClose();
          }}
        >
          Delete
        </button>
      </div>
    </div>
  );
}
