// components/AircraftConfigPanel.jsx
// Configured-aircraft create/edit popup — same shape as GcsDetailsPanel.jsx/
// TargetDetailsPanel.jsx (SidebarPopup, local-state-synced-from-prop form,
// Save/Delete with confirm). Edits store/fleetStore.js "aircraft" records;
// see engine/fleetReconciliation.js for how these reconcile with live
// MAVLink telemetry by systemId once connected.
import { useState, useEffect } from "react";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import SidebarPopup from "./SidebarPopup.jsx";
import Icon from "./icons/Icon.jsx";

const AIRCRAFT_TYPES = ["FIXED_WING", "MULTIROTOR", "VTOL", "HELICOPTER", "OTHER"];

export default function AircraftConfigPanel({
  entity, gcsStations = [], swarms = [], onSave, onDelete, onClose, onGoTo = () => {}, sidebarWidth = 208,
}) {
  const p = entity.properties;
  const [name, setName] = useState(p.name || "");
  const [callsign, setCallsign] = useState(p.callsign || "");
  const [aircraftType, setAircraftType] = useState(p.aircraftType || AIRCRAFT_TYPES[0]);
  const [systemId, setSystemId] = useState(p.systemId ?? "");
  const [lat, setLat] = useState(entity.position?.[0] ?? "");
  const [lng, setLng] = useState(entity.position?.[1] ?? "");
  const [initialAltitudeM, setInitialAltitudeM] = useState(p.initialAltitudeM ?? 0);
  const [heading, setHeading] = useState(p.heading ?? 0);
  const [safetyRadiusMeters, setSafetyRadiusMeters] = useState(p.safetyRadiusMeters ?? 15);
  const [minSeparationMeters, setMinSeparationMeters] = useState(p.minSeparationMeters ?? 25);
  const [maxSpeedKmh, setMaxSpeedKmh] = useState(p.maxSpeedKmh ?? "");
  const [maxAltitudeM, setMaxAltitudeM] = useState(p.maxAltitudeM ?? "");
  const [assignedGcsId, setAssignedGcsId] = useState(p.assignedGcsId ?? "");
  const [enabled, setEnabled] = useState(p.enabled !== false);
  const [notes, setNotes] = useState(p.notes || "");
  const [pinned, setPinned] = useState(true);

  useEffect(() => {
    setName(p.name || ""); setCallsign(p.callsign || "");
    setAircraftType(p.aircraftType || AIRCRAFT_TYPES[0]);
    setSystemId(p.systemId ?? "");
    setLat(entity.position?.[0] ?? ""); setLng(entity.position?.[1] ?? "");
    setInitialAltitudeM(p.initialAltitudeM ?? 0); setHeading(p.heading ?? 0);
    setSafetyRadiusMeters(p.safetyRadiusMeters ?? 15);
    setMinSeparationMeters(p.minSeparationMeters ?? 25);
    setMaxSpeedKmh(p.maxSpeedKmh ?? ""); setMaxAltitudeM(p.maxAltitudeM ?? "");
    setAssignedGcsId(p.assignedGcsId ?? ""); setEnabled(p.enabled !== false);
    setNotes(p.notes || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity.id]);

  // Number("") === 0, not NaN — an empty field must not silently pass as a
  // "valid" (0,0) position, so blank/whitespace-only input is rejected before
  // the numeric range check runs.
  const validLat = lat === "" || lat == null ? NaN : Number(lat);
  const validLng = lng === "" || lng == null ? NaN : Number(lng);
  const hasValidPosition = Number.isFinite(validLat) && Number.isFinite(validLng)
    && validLat >= -90 && validLat <= 90 && validLng >= -180 && validLng <= 180;
  const parsedSystemId = systemId === "" ? null : Number(systemId);
  const systemIdInvalid = parsedSystemId != null && (!Number.isInteger(parsedSystemId) || parsedSystemId < 1 || parsedSystemId > 255);

  const handleSave = () => {
    if (!hasValidPosition) return;
    onSave(entity.id, {
      position: [validLat, validLng],
      properties: {
        name, callsign, aircraftType,
        systemId: parsedSystemId,
        initialAltitudeM: Number(initialAltitudeM) || 0,
        heading: Number(heading) || 0,
        safetyRadiusMeters: Number(safetyRadiusMeters) || 0,
        minSeparationMeters: Number(minSeparationMeters) || 0,
        maxSpeedKmh: maxSpeedKmh === "" ? null : Number(maxSpeedKmh) || null,
        maxAltitudeM: maxAltitudeM === "" ? null : Number(maxAltitudeM) || null,
        assignedGcsId: assignedGcsId || null,
        enabled,
        notes,
        autoCreated: false,
      },
    });
    onClose();
  };

  const handleDelete = () => { onDelete(entity.id); onClose(); };
  const [confirmingDelete, triggerDelete] = useConfirmAction(handleDelete);

  return (
    <SidebarPopup
      title={<span><Icon name="hash" size={11}/> Aircraft Configuration</span>}
      onClose={onClose}
      pinned={pinned}
      onTogglePin={() => setPinned(v => !v)}
      sidebarWidth={sidebarWidth}
      topOffset={170}
      width={340}
    >
      <div style={{ padding: 12 }}>
        {hasValidPosition && (
          <button className="btn" style={{ width: "100%", marginBottom: 12 }} onClick={onGoTo} title="Focus the camera on this aircraft">
            <Icon name="locate" size={13}/> Show on Map
          </button>
        )}

        <FormRow label="Name">
          <input value={name} onChange={e => setName(e.target.value)} style={inputStyle} placeholder="Aircraft name"/>
        </FormRow>
        <FormRow label="Callsign / Tail Number">
          <input value={callsign} onChange={e => setCallsign(e.target.value)} style={inputStyle} placeholder="e.g. UNIT-004"/>
        </FormRow>
        <FormRow label="Aircraft Type">
          <select value={aircraftType} onChange={e => setAircraftType(e.target.value)} style={inputStyle}>
            {AIRCRAFT_TYPES.map(t => <option key={t} value={t} style={{ background: "var(--c-bg)" }}>{t}</option>)}
          </select>
        </FormRow>
        <FormRow label="MAVLink System ID (1-255, optional)">
          <input type="number" min="1" max="255" value={systemId}
            onChange={e => setSystemId(e.target.value)} style={inputStyle} placeholder="Unassigned — planning only"/>
          {systemIdInvalid && <div className="hud-cfg-inline-note" style={{ color: "var(--c-danger)" }}>Must be an integer 1-255.</div>}
          <div className="hud-cfg-inline-note">
            Once telemetry from this system id arrives, live position/battery/etc. reconcile into this record automatically — no duplicate is created.
          </div>
        </FormRow>

        <div style={{ display: "flex", gap: 8 }}>
          <FormRow label="Initial Latitude">
            <input type="number" value={lat} onChange={e => setLat(e.target.value)} style={inputStyle}/>
          </FormRow>
          <FormRow label="Initial Longitude">
            <input type="number" value={lng} onChange={e => setLng(e.target.value)} style={inputStyle}/>
          </FormRow>
        </div>
        {!hasValidPosition && <div className="hud-cfg-inline-note" style={{ color: "var(--c-danger)" }}>A valid initial position is required.</div>}

        <div style={{ display: "flex", gap: 8 }}>
          <FormRow label="Initial Altitude (m)">
            <input type="number" value={initialAltitudeM} onChange={e => setInitialAltitudeM(e.target.value)} style={inputStyle}/>
          </FormRow>
          <FormRow label="Heading (deg)">
            <input type="number" min="0" max="359" value={heading} onChange={e => setHeading(e.target.value)} style={inputStyle}/>
          </FormRow>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <FormRow label="Safety Radius (m)">
            <input type="number" min="0" value={safetyRadiusMeters} onChange={e => setSafetyRadiusMeters(e.target.value)} style={inputStyle}/>
          </FormRow>
          <FormRow label="Min Separation (m)">
            <input type="number" min="0" value={minSeparationMeters} onChange={e => setMinSeparationMeters(e.target.value)} style={inputStyle}/>
          </FormRow>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <FormRow label="Max Speed (km/h)">
            <input type="number" min="0" value={maxSpeedKmh} onChange={e => setMaxSpeedKmh(e.target.value)} style={inputStyle} placeholder="Unset"/>
          </FormRow>
          <FormRow label="Max Altitude (m)">
            <input type="number" min="0" value={maxAltitudeM} onChange={e => setMaxAltitudeM(e.target.value)} style={inputStyle} placeholder="Unset"/>
          </FormRow>
        </div>

        <FormRow label="Assigned GCS">
          <select value={assignedGcsId} onChange={e => setAssignedGcsId(e.target.value)} style={inputStyle}>
            <option value="" style={{ background: "var(--c-bg)" }}>— Unassigned —</option>
            {gcsStations.map(g => (
              <option key={g.id} value={g.id} style={{ background: "var(--c-bg)" }}>
                {g.properties.callsign || g.properties.name || g.id.toUpperCase()}
              </option>
            ))}
          </select>
        </FormRow>

        {swarms.length > 0 && (
          <FormRow label="Swarm Membership">
            <div style={{ fontSize: 11.5, fontFamily: "var(--font-mono)", color: "var(--c-text)" }}>
              {p.swarmId != null
                ? (swarms.find(s => s.numericId === p.swarmId)?.properties.name || `SWARM-${p.swarmId}`)
                : "Unassigned — use Fleet → Swarms to add to a swarm"}
            </div>
          </FormRow>
        )}

        <FormRow label="Enabled">
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--c-text)" }}>
            <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/>
            {enabled ? "Active in fleet" : "Disabled — excluded from active fleet lists and map"}
          </label>
        </FormRow>

        <FormRow label="Notes">
          <textarea value={notes} onChange={e => setNotes(e.target.value)} style={{ ...inputStyle, minHeight: 50, resize: "vertical" }}/>
        </FormRow>

        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn" style={{ flex: 1 }} onClick={handleSave} disabled={!hasValidPosition || systemIdInvalid}>Save</button>
          <button className="btn danger" style={{ flex: 1 }} onClick={triggerDelete}>{confirmingDelete ? "Confirm Delete?" : "Delete"}</button>
        </div>
      </div>
    </SidebarPopup>
  );
}

function FormRow({ label, children }) {
  return (
    <div style={{ marginBottom: 12, flex: 1 }}>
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
