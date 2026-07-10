// components/ZoneDetailsPanel.jsx
// "Alan Detayları" ekranı — TargetDetailsPanel.jsx deseninde: alan adı, rengi,
// ikonu, taramalı/dolu görünümü ve salt-okunur m² büyüklüğü. Not: tam görev
// atama işlevi Hafta 4 kapsamında — bu sadece Hafta 1'in panel iskeleti.

import { useState, useEffect } from "react";
import { polygonAreaM2 } from "../engine/geometry.js";
import { formatAreaM2 } from "../engine/formatters.js";
import { useEscapeToClose } from "../hooks/useEscapeToClose.js";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import Icon from "./icons/Icon.jsx";

const ZONE_ICONS = ["🚫", "⚠️", "🛑", "☣️", "🌊", "🏭"];

export default function ZoneDetailsPanel({ zone, onSave, onDelete, onClose }) {
  const [name, setName] = useState(zone.properties.name || "");
  const [color, setColor] = useState(zone.properties.color || "#ff3b55");
  const [icon, setIcon] = useState(zone.properties.icon || ZONE_ICONS[0]);
  const [hatch, setHatch] = useState(!!zone.properties.hatch);

  useEffect(() => {
    setName(zone.properties.name || "");
    setColor(zone.properties.color || "#ff3b55");
    setIcon(zone.properties.icon || ZONE_ICONS[0]);
    setHatch(!!zone.properties.hatch);
  }, [zone.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSave = () => {
    onSave(zone.id, { properties: { name, color, icon, hatch } });
    onClose();
  };

  const handleDelete = () => {
    onDelete(zone.id);
    onClose();
  };
  const [confirmingDelete, triggerDelete] = useConfirmAction(handleDelete);

  useEscapeToClose(onClose);

  const areaM2 = polygonAreaM2(zone.coordinates);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 380 }} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Zone details">
        <div className="modal-header">
          <span className="modal-title"><Icon name="poly-shape"/> ZONE DETAILS</span>
          <button className="modal-close" onClick={onClose}>CLOSE</button>
        </div>

        <div style={{ padding: 16 }}>
          <FormRow label="Name">
            <input
              value={name} onChange={e => setName(e.target.value)}
              style={inputStyle} placeholder="Zone name"
            />
          </FormRow>

          <FormRow label="Color">
            <input
              type="color" value={color} onChange={e => setColor(e.target.value)}
              style={{ ...inputStyle, padding: 2, height: 30, width: 60 }}
            />
          </FormRow>

          <FormRow label="Icon">
            <div style={{ display:"flex", gap:6 }}>
              {ZONE_ICONS.map(ic => (
                <button
                  key={ic}
                  onClick={() => setIcon(ic)}
                  style={{
                    fontSize:16, padding:"5px 9px", borderRadius:5, cursor:"pointer",
                    border: ic === icon ? "1px solid var(--c-accent)" : "1px solid var(--c-border)",
                    background: ic === icon ? "rgba(0,194,255,.2)" : "rgba(0,15,40,.6)",
                  }}
                >
                  {ic}
                </button>
              ))}
            </div>
          </FormRow>

          <FormRow label="Appearance">
            <div style={{ display:"flex", gap:6 }}>
              <button
                className={`quick-select-btn ${!hatch ? "active" : ""}`}
                onClick={() => setHatch(false)}
              >Filled</button>
              <button
                className={`quick-select-btn ${hatch ? "active" : ""}`}
                onClick={() => setHatch(true)}
              >Hatched</button>
            </div>
          </FormRow>

          <FormRow label="Size">
            <div style={{ fontFamily:"var(--font-mono)", fontSize:13, fontWeight:700, color:"var(--c-accent)" }}>
              {formatAreaM2(areaM2)}
            </div>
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
