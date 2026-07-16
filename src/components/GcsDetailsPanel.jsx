// components/GcsDetailsPanel.jsx
// GCS details/edit popup — mirrors TargetDetailsPanel.jsx's structure
// (SidebarPopup, local-state-synced-from-prop form, Save/Delete with
// confirm, "Show on Map") since GCS is architecturally the same shape as a
// Target: a single named/colored point with a details form, opened by
// clicking it on the map or from the Fleet hub.
import { useState, useEffect } from "react";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import SidebarPopup from "./SidebarPopup.jsx";
import Icon from "./icons/Icon.jsx";

const OPERATIONAL_STATES = ["ACTIVE", "INACTIVE"];
const DESIGNATIONS = ["PRIMARY", "BACKUP"];

export default function GcsDetailsPanel({
  gcs, acs = [], onSave, onDelete, onClose, onGoTo = () => {}, onRequestReposition = () => {},
  onAssignAircraft = () => {}, sidebarWidth = 208,
}) {
  const p = gcs.properties;
  const [name, setName] = useState(p.name || "");
  const [callsign, setCallsign] = useState(p.callsign || "");
  const [coverageRadiusMeters, setCoverageRadiusMeters] = useState(p.coverageRadiusMeters ?? 5000);
  const [commRangeMeters, setCommRangeMeters] = useState(p.commRangeMeters ?? "");
  const [operationalState, setOperationalState] = useState(p.operationalState || "ACTIVE");
  const [designation, setDesignation] = useState(p.designation || "PRIMARY");
  const [notes, setNotes] = useState(p.notes || "");
  const [pinned, setPinned] = useState(true);

  useEffect(() => {
    setName(p.name || "");
    setCallsign(p.callsign || "");
    setCoverageRadiusMeters(p.coverageRadiusMeters ?? 5000);
    setCommRangeMeters(p.commRangeMeters ?? "");
    setOperationalState(p.operationalState || "ACTIVE");
    setDesignation(p.designation || "PRIMARY");
    setNotes(p.notes || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gcs.id]);

  const handleSave = () => {
    onSave(gcs.id, {
      properties: {
        name, callsign,
        coverageRadiusMeters: Number(coverageRadiusMeters) || 0,
        commRangeMeters: commRangeMeters === "" ? null : Number(commRangeMeters) || null,
        operationalState, designation, notes,
      },
    });
    onClose();
  };

  const handleDelete = () => { onDelete(gcs.id); onClose(); };
  const [confirmingDelete, triggerDelete] = useConfirmAction(handleDelete);

  const assignedAircraft = acs.filter(a => a.assignedGcsId === gcs.id);
  const [lat, lng] = gcs.position;

  return (
    <SidebarPopup
      title={<span><Icon name="hash" size={11}/> GCS Details</span>}
      onClose={onClose}
      pinned={pinned}
      onTogglePin={() => setPinned(p2 => !p2)}
      sidebarWidth={sidebarWidth}
      topOffset={170}
      width={330}
    >
      <div style={{ padding: 12 }}>
        <button className="btn" style={{ width: "100%", marginBottom: 8 }} onClick={onGoTo} title="Focus the camera on this GCS">
          <Icon name="locate" size={13}/> Show on Map
        </button>
        <button
          className="btn"
          style={{ width: "100%", marginBottom: 12 }}
          onClick={() => onRequestReposition(gcs.id)}
          title="Click a new point on the map to move this GCS"
        >
          <Icon name="move" size={13}/> Reposition on Map
        </button>

        <FormRow label="Name">
          <input value={name} onChange={e => setName(e.target.value)} style={inputStyle} placeholder="GCS name"/>
        </FormRow>
        <FormRow label="Callsign">
          <input value={callsign} onChange={e => setCallsign(e.target.value)} style={inputStyle} placeholder="e.g. GROUND-1"/>
        </FormRow>

        <FormRow label="Position (WGS84)">
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--c-text)" }}>
            {lat.toFixed(6)}, {lng.toFixed(6)}
          </div>
        </FormRow>

        <FormRow label="Operational State">
          <div className="hud-barometer-modes" role="group" aria-label="GCS operational state">
            {OPERATIONAL_STATES.map(s => (
              <button key={s} type="button"
                className={`hud-barometer-mode ${operationalState === s ? "active" : ""}`}
                onClick={() => setOperationalState(s)}
              >{s}</button>
            ))}
          </div>
        </FormRow>

        <FormRow label="Designation">
          <div className="hud-barometer-modes" role="group" aria-label="GCS designation">
            {DESIGNATIONS.map(d => (
              <button key={d} type="button"
                className={`hud-barometer-mode ${designation === d ? "active" : ""}`}
                onClick={() => setDesignation(d)}
              >{d}</button>
            ))}
          </div>
        </FormRow>

        <FormRow label="Coverage Radius (m)">
          <input type="number" min="0" value={coverageRadiusMeters}
            onChange={e => setCoverageRadiusMeters(e.target.value)} style={inputStyle}/>
          <div className="hud-cfg-inline-note">
            A configured range estimate for map display only — not a terrain-aware radio-propagation analysis.
          </div>
        </FormRow>

        <FormRow label="Comm Range (m, optional)">
          <input type="number" min="0" value={commRangeMeters}
            onChange={e => setCommRangeMeters(e.target.value)} style={inputStyle} placeholder="Unset"/>
        </FormRow>

        <FormRow label={`Assigned Aircraft (${assignedAircraft.length})`}>
          <div style={{ maxHeight: 140, overflowY: "auto", border: "1px solid var(--c-border)", borderRadius: 4 }}>
            {acs.length === 0 && <div className="flyout-empty">No aircraft in fleet.</div>}
            {acs.map(ac => (
              <label key={ac.id} style={{
                display: "flex", alignItems: "center", gap: 6, padding: "4px 8px",
                fontSize: 11.5, fontFamily: "var(--font-mono)", color: "var(--c-text)",
              }}>
                <input
                  type="checkbox"
                  checked={ac.assignedGcsId === gcs.id}
                  onChange={e => onAssignAircraft(ac.id, e.target.checked ? gcs.id : null)}
                />
                {ac.name} <span style={{ color: "var(--c-muted)" }}>({ac.fleetStatus || "UNCONFIGURED"})</span>
              </label>
            ))}
          </div>
        </FormRow>

        <FormRow label="Notes">
          <textarea value={notes} onChange={e => setNotes(e.target.value)} style={{ ...inputStyle, minHeight: 50, resize: "vertical" }}/>
        </FormRow>

        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn" style={{ flex: 1 }} onClick={handleSave}>Save</button>
          <button className="btn danger" style={{ flex: 1 }} onClick={triggerDelete}>{confirmingDelete ? "Confirm Delete?" : "Delete"}</button>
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
