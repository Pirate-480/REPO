// components/GcsDetailsPanel.jsx
// Ground Control Station details/edit popup. Opens from either map selection
// or Fleet Management; Fleet-opened sessions use the wider pinned-child layout.
import { useEffect, useState } from "react";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import SidebarPopup from "./SidebarPopup.jsx";
import ConfigSectionPager, { DetailFormRow as FormRow } from "./ConfigSectionPager.jsx";
import Icon from "./icons/Icon.jsx";
import { FLEET_HUB_WIDTH, FLEET_CHILD_Z_BOOST } from "./SidePanel.jsx";

const OPERATIONAL_STATES = ["ACTIVE", "INACTIVE"];
const DESIGNATIONS = ["PRIMARY", "BACKUP"];

export default function GcsDetailsPanel({
  gcs, acs = [], swarms = [], conflicts = [], onSave, onDelete, onClose,
  onGoTo = () => {}, onRequestReposition = () => {}, pinpointActiveRef = null,
  onAssignAircraft = () => {}, onAssignSwarm = () => {}, sidebarWidth = 208,
  wide = false,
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
  const assignedAircraft = acs.filter(aircraft => aircraft.assignedGcsId === gcs.id);
  const assignedSwarms = swarms.filter(swarm => swarm.properties?.assignedGcsId === gcs.id);
  const [lat, lng] = gcs.position;
  const sections = [
    identitySection({ name, setName, callsign, setCallsign }),
    positionStateSection({ lat, lng, operationalState, setOperationalState, designation, setDesignation }),
    coverageSection({ coverageRadiusMeters, setCoverageRadiusMeters, commRangeMeters, setCommRangeMeters }),
    assignmentsSection({ gcs, acs, swarms, assignedAircraft, assignedSwarms, onAssignAircraft, onAssignSwarm }),
    notesSection(notes, setNotes),
    ...validationSections(conflicts),
  ];

  return (
    <SidebarPopup
      title={<span><Icon name="hash" size={11}/> GCS Details</span>}
      onClose={onClose}
      pinned={pinned}
      onTogglePin={() => setPinned(current => !current)}
      pinpointActiveRef={pinpointActiveRef}
      sidebarWidth={sidebarWidth}
      topOffset={170}
      width={wide ? FLEET_HUB_WIDTH : 360}
      zIndexBoost={wide ? FLEET_CHILD_Z_BOOST : 0}
    >
      <div style={{ padding: 12 }}>
        <div className="config-row" style={{ marginBottom: 12 }}>
          <button className="btn" style={{ flex: 1 }} onClick={onGoTo} title="Focus the camera on this GCS">
            <Icon name="locate" size={13}/> Show on Map
          </button>
          <button
            className="btn"
            style={{ flex: 1 }}
            onClick={() => onRequestReposition(gcs.id)}
            title="Click a new point on the map to move this GCS"
          >
            <Icon name="move" size={13}/> Reposition
          </button>
        </div>

        <ConfigSectionPager
          sections={sections}
          storageKey="gcs.gcs-details-popup-view.v1"
          ariaLabel="GCS details"
        />

        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn" style={{ flex: 1 }} onClick={handleSave}>Save</button>
          <button className="btn danger" style={{ flex: 1 }} onClick={triggerDelete}>{confirmingDelete ? "Confirm Delete?" : "Delete"}</button>
        </div>
      </div>
    </SidebarPopup>
  );
}

function identitySection({ name, setName, callsign, setCallsign }) {
  return {
    id: "identity",
    title: "Identity",
    icon: "hash",
    content: (
      <div className="config-grid">
        <FormRow label="Name">
          <input value={name} onChange={event => setName(event.target.value)} style={inputStyle} placeholder="GCS name"/>
        </FormRow>
        <FormRow label="Callsign">
          <input value={callsign} onChange={event => setCallsign(event.target.value)} style={inputStyle} placeholder="e.g. GROUND-1"/>
        </FormRow>
      </div>
    ),
  };
}

function positionStateSection({ lat, lng, operationalState, setOperationalState, designation, setDesignation }) {
  return {
    id: "state",
    title: "Position & State",
    shortTitle: "State",
    icon: "locate",
    content: (
      <div className="config-grid">
        <FormRow label="Position (WGS84)">
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--c-text)", padding: "6px 0" }}>
            {lat.toFixed(6)}, {lng.toFixed(6)}
          </div>
        </FormRow>
        <FormRow label="Operational State">
          <div className="hud-barometer-modes" role="group" aria-label="GCS operational state">
            {OPERATIONAL_STATES.map(state => (
              <button key={state} type="button"
                className={`hud-barometer-mode ${operationalState === state ? "active" : ""}`}
                onClick={() => setOperationalState(state)}
              >{state}</button>
            ))}
          </div>
        </FormRow>
        <FormRow label="Designation">
          <div className="hud-barometer-modes" role="group" aria-label="GCS designation">
            {DESIGNATIONS.map(item => (
              <button key={item} type="button"
                className={`hud-barometer-mode ${designation === item ? "active" : ""}`}
                onClick={() => setDesignation(item)}
              >{item}</button>
            ))}
          </div>
        </FormRow>
      </div>
    ),
  };
}

function coverageSection({ coverageRadiusMeters, setCoverageRadiusMeters, commRangeMeters, setCommRangeMeters }) {
  return {
    id: "coverage",
    title: "Coverage & Comm",
    icon: "circle-shape",
    content: (
      <div className="config-grid">
        <FormRow label="Coverage Radius (m)">
          <input type="number" min="0" value={coverageRadiusMeters}
            onChange={event => setCoverageRadiusMeters(event.target.value)} style={inputStyle}/>
        </FormRow>
        <FormRow label="Comm Range (m, optional)">
          <input type="number" min="0" value={commRangeMeters}
            onChange={event => setCommRangeMeters(event.target.value)} style={inputStyle} placeholder="Unset"/>
        </FormRow>
        <div className="hud-cfg-inline-note config-grid__full" style={{ marginTop: -4 }}>
          Coverage radius is a configured range estimate for map display only - not a terrain-aware radio-propagation analysis.
        </div>
      </div>
    ),
  };
}

function assignmentsSection({ gcs, acs, swarms, assignedAircraft, assignedSwarms, onAssignAircraft, onAssignSwarm }) {
  return {
    id: "assignments",
    title: "Assignments",
    icon: "route",
    content: (
      <div className="config-grid">
        <FormRow className="config-grid__full" label={`Assigned Aircraft (${assignedAircraft.length})`}>
          <div className="fleet-assignment-list">
            {acs.length === 0 && <div className="flyout-empty">No aircraft in fleet.</div>}
            {acs.map(aircraft => (
              <label key={aircraft.id}>
                <input
                  type="checkbox"
                  checked={aircraft.assignedGcsId === gcs.id}
                  onChange={event => onAssignAircraft(aircraft.id, event.target.checked ? gcs.id : null)}
                />
                <span>{aircraft.name}</span><small>{aircraft.fleetStatus || "UNCONFIGURED"}</small>
              </label>
            ))}
          </div>
        </FormRow>
        <FormRow className="config-grid__full" label={`Assigned Swarms (${assignedSwarms.length})`}>
          <div className="fleet-assignment-list">
            {swarms.length === 0 && <div className="flyout-empty">No configured swarms.</div>}
            {swarms.map(swarm => (
              <label key={swarm.id}>
                <input
                  type="checkbox"
                  checked={swarm.properties?.assignedGcsId === gcs.id}
                  onChange={event => onAssignSwarm(swarm.id, event.target.checked ? gcs.id : null)}
                />
                <span>{swarm.properties?.name || swarm.id.toUpperCase()}</span>
              </label>
            ))}
          </div>
        </FormRow>
      </div>
    ),
  };
}

function notesSection(notes, setNotes) {
  return {
    id: "notes",
    title: "Notes",
    icon: "list",
    content: (
      <FormRow label="Notes">
        <textarea value={notes} onChange={event => setNotes(event.target.value)} style={{ ...inputStyle, minHeight: 84, resize: "vertical" }}/>
      </FormRow>
    ),
  };
}

function validationSections(conflicts) {
  if (conflicts.length === 0) return [];
  return [{
    id: "validation",
    title: `Validation Findings (${conflicts.length})`,
    shortTitle: `Validation ${conflicts.length}`,
    icon: "warning",
    content: (
      <FormRow label={`Validation Findings (${conflicts.length})`}>
        <div className="fleet-validation-list">
          {conflicts.map(conflict => (
            <div key={conflict.id} className={`fleet-validation-item fleet-validation-item--${conflict.severity}`}>
              <Icon name="warning" size={11}/><span>{conflict.message}</span>
            </div>
          ))}
        </div>
      </FormRow>
    ),
  }];
}

const inputStyle = {
  width: "100%", background: "rgba(0,15,40,0.8)", border: "1px solid var(--c-border)",
  borderRadius: 4, color: "var(--c-text)", fontSize: 12, fontFamily: "var(--font-ui)",
  padding: "6px 8px",
};
