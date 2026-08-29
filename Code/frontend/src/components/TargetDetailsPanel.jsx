// components/TargetDetailsPanel.jsx
// Target details — name, color, position (WGS84), importance level.
// Renders as a non-blocking SidebarPopup (not a centered modal) for the same
// reason as ZoneDetailsPanel/RouteDetailsPanel: opened by clicking the target
// ON THE MAP, so a full-screen backdrop would block further map interaction
// (re-centering, selecting other targets/aircraft) while it's open. Defaults
// to pinned so it doesn't disappear the moment you click elsewhere on the map.

import { useState, useEffect } from "react";
import { TARGET_IMPORTANCE_LEVELS } from "../services/TelemetryData.js";
import { ellipsoidToOperatorMslMeters, operatorMslToEllipsoidMeters } from "../engine/verticalDatum.js";
import { DATUM_DISPLAY_MODE, HEIGHT_DATUM } from "../config/geodesy.js";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import SidebarPopup from "./SidebarPopup.jsx";
import ColorSwatchPicker from "./ColorSwatchPicker.jsx";
import Icon from "./icons/Icon.jsx";

// Bounded to the same three colors as TARGET_IMPORTANCE_LEVELS — was
// previously a native <input type="color"> allowing an arbitrary RGB
// independent of the chosen importance level.
const TARGET_COLOR_SWATCHES = TARGET_IMPORTANCE_LEVELS.map(l => ({ value: l.color, label: l.label }));

export default function TargetDetailsPanel({
  target, onSave, onDelete, onClose, onGoTo = () => {}, sidebarWidth = 208,
  datumMode = DATUM_DISPLAY_MODE.COMBINED,
  selectedAircraftCount = 0,
  commandEnabled = false,
  commandUnavailableReason = "MAVLink command link unavailable",
  onSendSelected = () => {},
}) {
  const [name, setName] = useState(target.properties.name || "");
  const [color, setColor] = useState(target.properties.color);
  const [importance, setImportance] = useState(target.properties.importance);
  const [altitude, setAltitude] = useState(target.properties.altitude ?? 0);
  const [pinned, setPinned] = useState(true);
  const [sending, setSending] = useState(false);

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
    onSave(target.id, {
      properties: {
        name, color, importance, altitude: parseFloat(altitude) || 0,
        altitudeDatum: HEIGHT_DATUM.EGM96_MSL,
      },
    });
    onClose();
  };

  const handleDelete = () => {
    onDelete(target.id);
    onClose();
  };
  const [confirmingDelete, triggerDelete] = useConfirmAction(handleDelete);

  const [lat, lng] = target.coordinates;
  const ellipsoidAltitude = operatorMslToEllipsoidMeters(parseFloat(altitude) || 0, lat, lng);
  const displayedAltitude = datumMode === DATUM_DISPLAY_MODE.WGS84
    ? ellipsoidAltitude ?? altitude
    : altitude;

  const handleAltitudeChange = (value) => {
    if (datumMode !== DATUM_DISPLAY_MODE.WGS84) {
      setAltitude(value);
      return;
    }
    const ellipsoidMeters = Number(value);
    setAltitude(Number.isFinite(ellipsoidMeters)
      ? ellipsoidToOperatorMslMeters(ellipsoidMeters, lat, lng) ?? ellipsoidMeters
      : value);
  };

  return (
    <SidebarPopup
      title={<span><Icon name="target" size={11}/> Target Details</span>}
      onClose={onClose}
      pinned={pinned}
      onTogglePin={() => setPinned(p => !p)}
      sidebarWidth={sidebarWidth}
      topOffset={170}
      width={320}
    >
        <div style={{ padding: 12 }}>
          <button className="btn" style={{ width:"100%", marginBottom:12 }} onClick={onGoTo} title="Focus the camera on this target">
            <Icon name="locate" size={13}/> Show on Map
          </button>

          <button
            className="btn"
            style={{ width:"100%", marginBottom:12 }}
            disabled={!commandEnabled || selectedAircraftCount === 0 || sending}
            onClick={async () => {
              setSending(true);
              try { await onSendSelected(target.coordinates); }
              finally { setSending(false); }
            }}
            title={!commandEnabled
              ? commandUnavailableReason
              : selectedAircraftCount === 0
                ? "Select at least one aircraft"
                : `Send ${selectedAircraftCount} selected aircraft to this target`}
          >
            <Icon name="target" size={13}/>{" "}
            {sending ? "Awaiting Command ACK" : `Go to Target (${selectedAircraftCount})`}
          </button>

          <FormRow label="Name">
            <input
              value={name} onChange={e => setName(e.target.value)}
              style={inputStyle} placeholder="Target name"
            />
          </FormRow>

          <FormRow label="Color">
            <ColorSwatchPicker value={color} onChange={setColor} swatches={TARGET_COLOR_SWATCHES} />
          </FormRow>

          <FormRow label="Importance Level">
            <select value={importance} onChange={e => handleImportanceChange(e.target.value)} style={inputStyle}>
              {TARGET_IMPORTANCE_LEVELS.map(l => (
                <option key={l.id} value={l.id} style={{ background:"var(--c-bg)" }}>{l.label}</option>
              ))}
            </select>
          </FormRow>

          <FormRow label="Position (WGS84)">
            <div style={{ fontFamily:"var(--font-mono)", fontSize:11.5, color:"var(--c-text)" }}>
              {lat.toFixed(6)}, {lng.toFixed(6)}
            </div>
          </FormRow>

          <FormRow label={datumMode === DATUM_DISPLAY_MODE.WGS84 ? "WGS84 Ellipsoid Height (m)" : "Altitude MSL (EGM96, m)"}>
            <input
              type="number" value={displayedAltitude} onChange={e => handleAltitudeChange(e.target.value)}
              style={inputStyle}
            />
          </FormRow>

          {datumMode === DATUM_DISPLAY_MODE.COMBINED && <FormRow label="WGS84 Ellipsoid Height">
            <div style={{ fontFamily:"var(--font-mono)", fontSize:11.5, color:"var(--c-text)" }}>
              {ellipsoidAltitude == null ? "Calibration unavailable" : `${ellipsoidAltitude.toFixed(1)} m`}
            </div>
          </FormRow>}

          <div style={{ display:"flex", gap:8 }}>
            <button className="btn" style={{ flex:1 }} onClick={handleSave}>Save</button>
            <button className="btn danger" style={{ flex:1 }} onClick={triggerDelete}>{confirmingDelete ? "Confirm Delete?" : "Delete"}</button>
          </div>
        </div>
    </SidebarPopup>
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
