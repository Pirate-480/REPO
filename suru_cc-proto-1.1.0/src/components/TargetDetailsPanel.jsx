// components/TargetDetailsPanel.jsx
// "Hedef Detayları" ekranı — hedefin adı, rengi, konumu (WGS84) ve önem
// seviyesini görüntüler/düzenler. Ekler bölümündeki istere göre: Adı, Rengi,
// Konumu, Önem seviyesi, Silme, Kaydetme.

import { useState, useEffect } from "react";
import { TARGET_IMPORTANCE_LEVELS } from "../services/TelemetryData.js";
import { orthometricAltitudeM } from "../engine/egm96Placeholder.js";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import Icon from "./icons/Icon.jsx";

export default function TargetDetailsPanel({ target, onSave, onDelete, onClose, onGoTo = () => {} }) {
  const [name, setName] = useState(target.properties.name || "");
  const [color, setColor] = useState(target.properties.color);
  const [importance, setImportance] = useState(target.properties.importance);
  const [altitude, setAltitude] = useState(target.properties.altitude ?? 0);

  // Farklı bir hedef seçildiğinde formu onunla senkronla
  useEffect(() => {
    setName(target.properties.name || "");
    setColor(target.properties.color);
    setImportance(target.properties.importance);
    setAltitude(target.properties.altitude ?? 0);
  }, [target.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleImportanceChange = (id) => {
    setImportance(id);
    const preset = TARGET_IMPORTANCE_LEVELS.find(l => l.id === id);
    if (preset) setColor(preset.color);
  };

  const handleSave = () => {
    onSave(target.id, { properties: { name, color, importance, altitude: parseFloat(altitude) || 0 } });
    onClose();
  };

  const handleDelete = () => {
    onDelete(target.id);
    onClose();
  };
  const [confirmingDelete, triggerDelete] = useConfirmAction(handleDelete);

  useEscapeToClose(onClose);

  const [lat, lng] = target.coordinates;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 380 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Target details">
        <div className="modal-header">
          <span className="modal-title"><Icon name="target"/> TARGET DETAILS</span>
          <div style={{ display:"flex", gap:8, alignItems:"center" }}>
            <button className="btn" onClick={onGoTo} title="Focus the camera on this target">
              <Icon name="locate" size={13}/> Show on Map
            </button>
            <button className="modal-close" onClick={onClose}>CLOSE</button>
          </div>
        </div>

        <div style={{ padding: 16 }}>
          <FormRow label="Name">
            <input
              value={name} onChange={e => setName(e.target.value)}
              style={inputStyle} placeholder="Target name"
            />
          </FormRow>

          <FormRow label="Color">
            <input
              type="color" value={color} onChange={e => setColor(e.target.value)}
              style={{ ...inputStyle, padding: 2, height: 30, width: 60 }}
            />
          </FormRow>

          <FormRow label="Importance Level">
            <select value={importance} onChange={e => handleImportanceChange(e.target.value)} style={inputStyle}>
              {TARGET_IMPORTANCE_LEVELS.map(l => (
                <option key={l.id} value={l.id} style={{ background:"#080b10" }}>{l.label}</option>
              ))}
            </select>
          </FormRow>

          <FormRow label="Position (WGS84)">
            <div style={{ fontFamily:"var(--font-mono)", fontSize:11.5, color:"var(--c-text)" }}>
              {lat.toFixed(6)}, {lng.toFixed(6)}
            </div>
          </FormRow>

          <FormRow label="Altitude (WGS84 Ellipsoidal, m)">
            <input
              type="number" value={altitude} onChange={e => setAltitude(e.target.value)}
              style={inputStyle}
            />
          </FormRow>

          <FormRow label="Approximate Orthometric Altitude (EGM96, rough)">
            <div style={{ fontFamily:"var(--font-mono)", fontSize:11.5, color:"var(--c-text)" }}>
              {orthometricAltitudeM(parseFloat(altitude) || 0, lat).toFixed(1)} m
            </div>
            <div style={{ fontSize:9, opacity:.6, marginTop:3 }}>*Not real geoid data — an approximation.</div>
          </FormRow>
        </div>

        <div className="modal-footer">
          <button className="btn" onClick={handleSave}>Save</button>
          <button className="btn danger" onClick={triggerDelete}>{confirmingDelete ? "Confirm Delete?" : "Delete"}</button>
        </div>
      </div>
    </div>
  );
}

function FormRow({ label, children }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{
        fontSize: 9, fontWeight: 700, letterSpacing: ".1em", color: "var(--c-muted)",
        textTransform: "uppercase", marginBottom: 5,
      }}>{label}</div>
      {children}
    </div>
  );
}

const inputStyle = {
  width: "100%", background: "rgba(0,15,40,0.8)", border: "1px solid var(--c-border)",
  borderRadius: 4, color: "var(--c-text)", fontSize: 12, fontFamily: "var(--font-ui)",
  padding: "6px 8px",
};
