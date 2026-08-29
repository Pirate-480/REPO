// components/AircraftConfigPanel.jsx
// Configured-aircraft create/edit popup. Aircraft configs are Fleet records;
// new drafts are only persisted when the operator saves the form.
import { useEffect, useState } from "react";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import SidebarPopup from "./SidebarPopup.jsx";
import ConfigSectionPager, { DetailFormRow as FormRow } from "./ConfigSectionPager.jsx";
import Icon from "./icons/Icon.jsx";
import { FLEET_HUB_WIDTH, FLEET_CHILD_Z_BOOST } from "./SidePanel.jsx";
import { MAX_FLEET_TRACKING_ID } from "../config/fleetSafety.js";

const AIRCRAFT_TYPES = ["FIXED_WING", "MULTIROTOR", "VTOL", "HELICOPTER", "OTHER"];

export default function AircraftConfigPanel({
  entity, gcsStations = [], startZones = [], swarms = [], existingAircraft = [], conflicts = [],
  onSave, onDelete, onClose, onGoTo = () => {}, sidebarWidth = 208,
  wide = true,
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
  const [assignedStartZoneId, setAssignedStartZoneId] = useState(p.assignedStartZoneId ?? "");
  const [swarmId, setSwarmId] = useState(p.swarmId ?? "");
  const [operationalState, setOperationalState] = useState(p.operationalState || "CONFIGURED");
  const [enabled, setEnabled] = useState(p.enabled !== false);
  const [notes, setNotes] = useState(p.notes || "");
  const [pinned, setPinned] = useState(true);

  useEffect(() => {
    setName(p.name || "");
    setCallsign(p.callsign || "");
    setAircraftType(p.aircraftType || AIRCRAFT_TYPES[0]);
    setSystemId(p.systemId ?? "");
    setLat(entity.position?.[0] ?? "");
    setLng(entity.position?.[1] ?? "");
    setInitialAltitudeM(p.initialAltitudeM ?? 0);
    setHeading(p.heading ?? 0);
    setSafetyRadiusMeters(p.safetyRadiusMeters ?? 15);
    setMinSeparationMeters(p.minSeparationMeters ?? 25);
    setMaxSpeedKmh(p.maxSpeedKmh ?? "");
    setMaxAltitudeM(p.maxAltitudeM ?? "");
    setAssignedGcsId(p.assignedGcsId ?? "");
    setAssignedStartZoneId(p.assignedStartZoneId ?? "");
    setSwarmId(p.swarmId ?? "");
    setOperationalState(p.operationalState || "CONFIGURED");
    setEnabled(p.enabled !== false);
    setNotes(p.notes || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity.id]);

  const validLat = lat === "" || lat == null ? NaN : Number(lat);
  const validLng = lng === "" || lng == null ? NaN : Number(lng);
  const hasValidPosition = Number.isFinite(validLat) && Number.isFinite(validLng)
    && validLat >= -90 && validLat <= 90 && validLng >= -180 && validLng <= 180;
  const parsedSystemId = systemId === "" ? null : Number(systemId);
  const systemIdInvalid = parsedSystemId != null && (!Number.isInteger(parsedSystemId) || parsedSystemId < 1 || parsedSystemId > MAX_FLEET_TRACKING_ID);
  const systemIdDuplicate = parsedSystemId != null && existingAircraft.some(candidate =>
    candidate.id !== entity.id && Number(candidate.properties?.systemId) === parsedSystemId);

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
        assignedStartZoneId: assignedStartZoneId || null,
        swarmId: swarmId === "" ? null : Number(swarmId),
        operationalState,
        enabled,
        notes,
        autoCreated: false,
      },
    });
    onClose();
  };

  const handleDelete = () => { onDelete(entity.id); onClose(); };
  const [confirmingDelete, triggerDelete] = useConfirmAction(handleDelete);
  const sections = [
    identitySection({
      name, setName, callsign, setCallsign, aircraftType, setAircraftType,
      systemId, setSystemId, systemIdInvalid, systemIdDuplicate,
    }),
    positionSection({
      lat, setLat, lng, setLng, initialAltitudeM, setInitialAltitudeM,
      heading, setHeading, hasValidPosition,
    }),
    safetySection({
      safetyRadiusMeters, setSafetyRadiusMeters, minSeparationMeters, setMinSeparationMeters,
      maxSpeedKmh, setMaxSpeedKmh, maxAltitudeM, setMaxAltitudeM,
    }),
    assignmentsSection({
      gcsStations, assignedGcsId, setAssignedGcsId,
      startZones, assignedStartZoneId, setAssignedStartZoneId,
      swarms, swarmId, setSwarmId,
    }),
    stateSection({ operationalState, setOperationalState, enabled, setEnabled }),
    notesSection(notes, setNotes),
    ...validationSections(conflicts),
  ];

  return (
    <SidebarPopup
      title={<span><Icon name="hash" size={11}/> Aircraft Configuration</span>}
      onClose={onClose}
      pinned={pinned}
      onTogglePin={() => setPinned(current => !current)}
      sidebarWidth={sidebarWidth}
      topOffset={170}
      width={wide ? FLEET_HUB_WIDTH : 380}
      zIndexBoost={wide ? FLEET_CHILD_Z_BOOST : 0}
    >
      <div style={{ padding: 12 }}>
        {hasValidPosition && (
          <button className="btn" style={{ width: "100%", marginBottom: 12 }} onClick={onGoTo} title="Focus the camera on this aircraft">
            <Icon name="locate" size={13}/> Show on Map
          </button>
        )}

        <ConfigSectionPager
          sections={sections}
          storageKey="gcs.aircraft-config-popup-view.v1"
          ariaLabel="Aircraft configuration"
        />

        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn" style={{ flex: 1 }} onClick={handleSave} disabled={!hasValidPosition || systemIdInvalid || systemIdDuplicate}>Save</button>
          <button className="btn danger" style={{ flex: 1 }} onClick={triggerDelete}>{confirmingDelete ? "Confirm Delete?" : "Delete"}</button>
        </div>
      </div>
    </SidebarPopup>
  );
}

function identitySection({
  name, setName, callsign, setCallsign, aircraftType, setAircraftType,
  systemId, setSystemId, systemIdInvalid, systemIdDuplicate,
}) {
  return {
    id: "identity",
    title: "Identity",
    icon: "hash",
    content: (
      <div className="config-grid">
        <FormRow className="config-grid__full" label="Name">
          <input value={name} onChange={event => setName(event.target.value)} style={inputStyle} placeholder="Aircraft name"/>
        </FormRow>
        <FormRow label="Callsign / Tail Number">
          <input value={callsign} onChange={event => setCallsign(event.target.value)} style={inputStyle} placeholder="e.g. UNIT-004"/>
        </FormRow>
        <FormRow label="Aircraft Type">
          <select value={aircraftType} onChange={event => setAircraftType(event.target.value)} style={inputStyle}>
            {AIRCRAFT_TYPES.map(type => <option key={type} value={type} style={{ background: "var(--c-bg)" }}>{type}</option>)}
          </select>
        </FormRow>
        <FormRow label="Tracking ID (optional)">
          <input type="number" min="1" max={MAX_FLEET_TRACKING_ID} value={systemId}
            onChange={event => setSystemId(event.target.value)} style={inputStyle} placeholder="Unassigned - planning only"/>
        </FormRow>
        {(systemIdInvalid || systemIdDuplicate) && (
          <div className="config-grid__full">
            {systemIdInvalid && <div className="hud-cfg-inline-note" style={{ color: "var(--c-danger)", marginTop: 0 }}>Must be a positive integer.</div>}
            {systemIdDuplicate && <div className="hud-cfg-inline-note" style={{ color: "var(--c-danger)", marginTop: 0 }}>This tracking id is already assigned to another aircraft.</div>}
          </div>
        )}
        <div className="hud-cfg-inline-note config-grid__full" style={{ marginTop: -4 }}>
          Once telemetry from this tracking id arrives, live position/battery/etc. reconcile into this record automatically - no duplicate is created.
        </div>
      </div>
    ),
  };
}

function positionSection({ lat, setLat, lng, setLng, initialAltitudeM, setInitialAltitudeM, heading, setHeading, hasValidPosition }) {
  return {
    id: "position",
    title: "Position & Kinematics",
    shortTitle: "Position",
    icon: "locate",
    content: (
      <div className="config-grid">
        <FormRow label="Initial Latitude">
          <input type="number" value={lat} onChange={event => setLat(event.target.value)} style={inputStyle}/>
        </FormRow>
        <FormRow label="Initial Longitude">
          <input type="number" value={lng} onChange={event => setLng(event.target.value)} style={inputStyle}/>
        </FormRow>
        <FormRow label="Initial Altitude (m)">
          <input type="number" value={initialAltitudeM} onChange={event => setInitialAltitudeM(event.target.value)} style={inputStyle}/>
        </FormRow>
        <FormRow label="Heading (deg)">
          <input type="number" min="0" max="359" value={heading} onChange={event => setHeading(event.target.value)} style={inputStyle}/>
        </FormRow>
        {!hasValidPosition && (
          <div className="hud-cfg-inline-note config-grid__full" style={{ color: "var(--c-danger)", marginTop: 0 }}>A valid initial position is required.</div>
        )}
      </div>
    ),
  };
}

function safetySection({
  safetyRadiusMeters, setSafetyRadiusMeters, minSeparationMeters, setMinSeparationMeters,
  maxSpeedKmh, setMaxSpeedKmh, maxAltitudeM, setMaxAltitudeM,
}) {
  return {
    id: "safety",
    title: "Safety Limits",
    icon: "warning",
    content: (
      <div className="config-grid">
        <FormRow label="Safety Radius (m)">
          <input type="number" min="0" value={safetyRadiusMeters} onChange={event => setSafetyRadiusMeters(event.target.value)} style={inputStyle}/>
        </FormRow>
        <FormRow label="Min Separation (m)">
          <input type="number" min="0" value={minSeparationMeters} onChange={event => setMinSeparationMeters(event.target.value)} style={inputStyle}/>
        </FormRow>
        <FormRow label="Max Speed (km/h)">
          <input type="number" min="0" value={maxSpeedKmh} onChange={event => setMaxSpeedKmh(event.target.value)} style={inputStyle} placeholder="Unset"/>
        </FormRow>
        <FormRow label="Max Altitude (m)">
          <input type="number" min="0" value={maxAltitudeM} onChange={event => setMaxAltitudeM(event.target.value)} style={inputStyle} placeholder="Unset"/>
        </FormRow>
      </div>
    ),
  };
}

function assignmentsSection({
  gcsStations, assignedGcsId, setAssignedGcsId,
  startZones, assignedStartZoneId, setAssignedStartZoneId,
  swarms, swarmId, setSwarmId,
}) {
  return {
    id: "assignments",
    title: "Assignments",
    icon: "route",
    content: (
      <div className="config-grid">
        <FormRow label="Assigned GCS">
          <select value={assignedGcsId} onChange={event => setAssignedGcsId(event.target.value)} style={inputStyle}>
            <option value="" style={{ background: "var(--c-bg)" }}>- Unassigned -</option>
            {gcsStations.map(gcs => (
              <option key={gcs.id} value={gcs.id} style={{ background: "var(--c-bg)" }}>
                {gcs.properties.callsign || gcs.properties.name || gcs.id.toUpperCase()}
              </option>
            ))}
          </select>
        </FormRow>
        <FormRow label="Assigned Staging Zone">
          <select value={assignedStartZoneId} onChange={event => setAssignedStartZoneId(event.target.value)} style={inputStyle}>
            <option value="" style={{ background: "var(--c-bg)" }}>Unassigned</option>
            {startZones.map(zone => (
              <option key={zone.id} value={zone.id} style={{ background: "var(--c-bg)" }}>
                {zone.properties?.name || zone.id.toUpperCase()}
              </option>
            ))}
          </select>
        </FormRow>
        <FormRow label="Swarm Membership">
          <select value={swarmId} onChange={event => setSwarmId(event.target.value)} style={inputStyle}>
            <option value="" style={{ background: "var(--c-bg)" }}>Solo / unassigned</option>
            {swarms.map(swarm => (
              <option key={swarm.id} value={swarm.numericId} style={{ background: "var(--c-bg)" }}>
                {swarm.properties?.name || `SWARM-${swarm.numericId}`}
              </option>
            ))}
          </select>
        </FormRow>
      </div>
    ),
  };
}

function stateSection({ operationalState, setOperationalState, enabled, setEnabled }) {
  return {
    id: "state",
    title: "State",
    icon: "settings",
    content: (
      <div className="config-grid">
        <FormRow label="Configured Operational State">
          <select value={operationalState} onChange={event => setOperationalState(event.target.value)} style={inputStyle}>
            {["CONFIGURED", "STANDBY", "ACTIVE", "MAINTENANCE"].map(state => (
              <option key={state} value={state} style={{ background: "var(--c-bg)" }}>{state}</option>
            ))}
          </select>
        </FormRow>
        <FormRow label="Enabled">
          <label style={{ display: "flex", alignItems: "center", gap: 6, height: 32, fontSize: 11.5, color: "var(--c-text)" }}>
            <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)}/>
            {enabled ? "Active in fleet" : "Disabled"}
          </label>
        </FormRow>
        <div className="hud-cfg-inline-note config-grid__full" style={{ marginTop: -4 }}>Configuration only; live flight state remains MAVLink-authoritative.</div>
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
