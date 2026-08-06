import { useEffect, useState } from "react";
import Icon from "./icons/Icon.jsx";

const ENTITY_LABELS = {
  AIRCRAFT: "Aircraft",
  SWARMS: "Swarms",
  GCS: "GCS",
  START_ZONES: "Staging Zones",
};

const DELETE_IMPACT = {
  AIRCRAFT: "Configurations are removed; connected telemetry can appear again.",
  SWARMS: "Aircraft are retained and their swarm assignments are cleared.",
  GCS: "Aircraft and swarms are retained and their GCS assignments are cleared.",
  START_ZONES: "Aircraft and swarms are retained and their staging assignments are cleared.",
};

function SelectionToolbar({
  entityType, selectedCount, filteredCount, totalCount,
  onSelectFiltered, onSelectAll, onClearSelection,
}) {
  return (
    <div className="fleet-management-selection">
      <span><strong>{selectedCount}</strong> selected for Fleet management</span>
      <div>
        <button type="button" className="cmd-btn ghost" disabled={filteredCount === 0} onClick={onSelectFiltered}>
          Select Filtered
        </button>
        <button type="button" className="cmd-btn ghost" disabled={totalCount === 0} onClick={onSelectAll}>
          Select All {ENTITY_LABELS[entityType]}
        </button>
        <button type="button" className="cmd-btn ghost" disabled={selectedCount === 0} onClick={onClearSelection}>
          Clear
        </button>
      </div>
    </div>
  );
}

function AssignmentAction({ label, value, onChange, options, onApply }) {
  return (
    <div className="fleet-bulk-action-row">
      <select value={value} onChange={event => onChange(event.target.value)} aria-label={label}>
        <option value="">{label}</option>
        <option value="__CLEAR__">Clear assignment</option>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      <button type="button" className="cmd-btn ghost" disabled={!value} onClick={() => onApply(value === "__CLEAR__" ? null : value)}>
        Apply
      </button>
    </div>
  );
}

function ChoiceAction({ label, value, onChange, options, onApply }) {
  return (
    <div className="fleet-bulk-action-row">
      <select value={value} onChange={event => onChange(event.target.value)} aria-label={label}>
        {options.map(option => <option key={option} value={option}>{option}</option>)}
      </select>
      <button type="button" className="cmd-btn ghost" onClick={() => onApply(value)}>Apply</button>
    </div>
  );
}

function NumberAction({ value, onChange, property, propertyOptions, onPropertyChange, onApply }) {
  const selectedOption = propertyOptions.find(option => option.key === property);
  return (
    <div className="fleet-bulk-number-row">
      <select value={property} onChange={event => onPropertyChange(event.target.value)} aria-label="Numeric property">
        {propertyOptions.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
      </select>
      <input type="number" min="0" value={value} onChange={event => onChange(event.target.value)} aria-label="Bulk numeric value"/>
      <button type="button" className="cmd-btn ghost" disabled={value === ""} onClick={() => onApply(Number(value))}>Apply</button>
      <button type="button" className="cmd-btn ghost" disabled={!selectedOption?.nullable} onClick={() => onApply(null)}>Clear</button>
    </div>
  );
}

function AircraftActions({ apply, stations, startZones, swarms, onAllocateSystemIds }) {
  const [gcsId, setGcsId] = useState("");
  const [zoneId, setZoneId] = useState("");
  const [swarmId, setSwarmId] = useState("");
  const [state, setState] = useState("CONFIGURED");
  const [numericProperty, setNumericProperty] = useState("safetyRadiusMeters");
  const [numericValue, setNumericValue] = useState("");
  return (
    <>
      <AssignmentAction label="Assign GCS" value={gcsId} onChange={setGcsId}
        options={stations.map(station => ({ value: station.id, label: station.properties.callsign || station.properties.name || station.id }))}
        onApply={assignedGcsId => apply({ assignedGcsId })}/>
      <AssignmentAction label="Assign Staging Zone" value={zoneId} onChange={setZoneId}
        options={startZones.map(zone => ({ value: zone.id, label: zone.properties.name || zone.id }))}
        onApply={assignedStartZoneId => apply({ assignedStartZoneId })}/>
      <AssignmentAction label="Assign Swarm" value={swarmId} onChange={setSwarmId}
        options={swarms.map(swarm => ({
          value: String(swarm.numericId),
          label: swarm.properties.name || `SWARM-${swarm.numericId}`,
        }))}
        onApply={value => apply({ swarmId: value == null ? null : Number(value) })}/>
      <ChoiceAction label="Aircraft operational state" value={state} onChange={setState}
        options={["CONFIGURED", "STANDBY", "ACTIVE", "MAINTENANCE"]}
        onApply={operationalState => apply({ operationalState })}/>
      <NumberAction value={numericValue} onChange={setNumericValue} property={numericProperty}
        onPropertyChange={setNumericProperty}
        propertyOptions={[
          { key: "safetyRadiusMeters", label: "Safety Radius (m)" },
          { key: "minSeparationMeters", label: "Minimum Separation (m)" },
          { key: "maxSpeedKmh", label: "Maximum Speed (km/h)", nullable: true },
          { key: "maxAltitudeM", label: "Maximum Altitude (m)", nullable: true },
        ]}
        onApply={value => apply({ [numericProperty]: value })}/>
      <div className="fleet-bulk-button-row">
        <button type="button" className="cmd-btn ghost" onClick={() => apply({ enabled: true })}>Enable</button>
        <button type="button" className="cmd-btn ghost" onClick={() => apply({ enabled: false })}>Disable</button>
        <button type="button" className="cmd-btn ghost" onClick={onAllocateSystemIds}>Allocate Missing System IDs</button>
      </div>
    </>
  );
}

function SwarmActions({ apply, stations, startZones }) {
  const [gcsId, setGcsId] = useState("");
  const [zoneId, setZoneId] = useState("");
  const [formation, setFormation] = useState("FREE");
  const [state, setState] = useState("CONFIGURED");
  const [numericProperty, setNumericProperty] = useState("formationSpacingMeters");
  const [numericValue, setNumericValue] = useState("");
  return (
    <>
      <AssignmentAction label="Assign GCS" value={gcsId} onChange={setGcsId}
        options={stations.map(station => ({ value: station.id, label: station.properties.callsign || station.properties.name || station.id }))}
        onApply={assignedGcsId => apply({ assignedGcsId })}/>
      <AssignmentAction label="Assign Staging Zone" value={zoneId} onChange={setZoneId}
        options={startZones.map(zone => ({ value: zone.id, label: zone.properties.name || zone.id }))}
        onApply={assignedStartZoneId => apply({ assignedStartZoneId })}/>
      <ChoiceAction label="Swarm formation" value={formation} onChange={setFormation}
        options={["FREE", "LINE", "V", "GRID", "CIRCLE"]}
        onApply={formationType => apply({ formationType })}/>
      <ChoiceAction label="Swarm operational state" value={state} onChange={setState}
        options={["CONFIGURED", "STANDBY", "ACTIVE", "MAINTENANCE"]}
        onApply={operationalState => apply({ operationalState })}/>
      <NumberAction value={numericValue} onChange={setNumericValue} property={numericProperty}
        onPropertyChange={setNumericProperty}
        propertyOptions={[
          { key: "formationSpacingMeters", label: "Formation Spacing (m)" },
          { key: "minSeparationMeters", label: "Minimum Separation (m)" },
          { key: "maxSwarmSize", label: "Maximum Members", nullable: true },
        ]}
        onApply={value => apply({ [numericProperty]: value })}/>
    </>
  );
}

function GcsActions({ apply }) {
  const [state, setState] = useState("ACTIVE");
  const [designation, setDesignation] = useState("PRIMARY");
  const [numericProperty, setNumericProperty] = useState("coverageRadiusMeters");
  const [numericValue, setNumericValue] = useState("");
  return (
    <>
      <ChoiceAction label="GCS operational state" value={state} onChange={setState}
        options={["ACTIVE", "INACTIVE"]} onApply={operationalState => apply({ operationalState })}/>
      <ChoiceAction label="GCS designation" value={designation} onChange={setDesignation}
        options={["PRIMARY", "BACKUP"]} onApply={value => apply({ designation: value })}/>
      <NumberAction value={numericValue} onChange={setNumericValue} property={numericProperty}
        onPropertyChange={setNumericProperty}
        propertyOptions={[
          { key: "coverageRadiusMeters", label: "Coverage Radius (m)" },
          { key: "commRangeMeters", label: "Communication Range (m)", nullable: true },
        ]}
        onApply={value => apply({ [numericProperty]: value })}/>
    </>
  );
}

function StartZoneActions({ apply }) {
  const [pattern, setPattern] = useState("GRID");
  const [priority, setPriority] = useState("NORMAL");
  const [numericProperty, setNumericProperty] = useState("maxAircraftCapacity");
  const [numericValue, setNumericValue] = useState("");
  return (
    <>
      <ChoiceAction label="Placement pattern" value={pattern} onChange={setPattern}
        options={["GRID", "LINE", "COLUMN", "RING"]} onApply={placementPattern => apply({ placementPattern })}/>
      <ChoiceAction label="Staging priority" value={priority} onChange={setPriority}
        options={["LOW", "NORMAL", "HIGH"]} onApply={value => apply({ priority: value })}/>
      <NumberAction value={numericValue} onChange={setNumericValue} property={numericProperty}
        onPropertyChange={setNumericProperty}
        propertyOptions={[
          { key: "maxAircraftCapacity", label: "Aircraft Capacity", nullable: true },
          { key: "maxSwarmCapacity", label: "Swarm Capacity", nullable: true },
          { key: "minAircraftSeparationMeters", label: "Minimum Separation (m)" },
          { key: "boundarySafetyMarginMeters", label: "Boundary Margin (m)" },
          { key: "launchHeadingDeg", label: "Launch Heading (deg)", nullable: true },
          { key: "aircraftFootprintMeters", label: "Aircraft Footprint (m)" },
          { key: "aircraftPerRow", label: "Aircraft Side-by-Side per Row" },
        ]}
        onApply={value => apply({ [numericProperty]: value })}/>
    </>
  );
}

export default function FleetBulkControls({
  entityType, selectedIds, filteredIds, allIds,
  stations = [], startZones = [], swarms = [],
  onSelectFiltered, onSelectAll, onClearSelection,
  onApply, onDelete, onAllocateSystemIds = () => {},
}) {
  const [deleteArmed, setDeleteArmed] = useState(null);
  const [deletePending, setDeletePending] = useState(false);
  const selectedCount = selectedIds.size;
  useEffect(() => setDeleteArmed(null), [entityType, selectedCount, allIds.length]);

  const apply = properties => {
    if (selectedCount === 0) return;
    onApply({ entityType, ids: [...selectedIds], properties });
  };
  const requestDelete = async scope => {
    const ids = scope === "all" ? allIds : [...selectedIds];
    if (ids.length === 0 || deletePending) return;
    if (deleteArmed !== scope) {
      setDeleteArmed(scope);
      return;
    }
    setDeletePending(true);
    try {
      const result = await onDelete({ entityType, ids });
      if (result?.ok !== false) {
        onClearSelection();
        setDeleteArmed(null);
      }
    } finally {
      setDeletePending(false);
    }
  };

  return (
    <div className="fleet-bulk-controls">
      <SelectionToolbar
        entityType={entityType}
        selectedCount={selectedCount}
        filteredCount={filteredIds.length}
        totalCount={allIds.length}
        onSelectFiltered={onSelectFiltered}
        onSelectAll={onSelectAll}
        onClearSelection={onClearSelection}
      />
      {selectedCount > 0 && (
        <div className="fleet-bulk-editor">
          <div className="fleet-bulk-editor__title"><Icon name="settings" size={11}/> Update selected {ENTITY_LABELS[entityType]}</div>
          {entityType === "AIRCRAFT" && <AircraftActions apply={apply} stations={stations} startZones={startZones} swarms={swarms} onAllocateSystemIds={() => onAllocateSystemIds([...selectedIds])}/>}
          {entityType === "SWARMS" && <SwarmActions apply={apply} stations={stations} startZones={startZones}/>}
          {entityType === "GCS" && <GcsActions apply={apply}/>}
          {entityType === "START_ZONES" && <StartZoneActions apply={apply}/>}
        </div>
      )}
      <div className="fleet-bulk-delete-row">
        <button type="button" className={`cmd-btn ${deleteArmed === "selected" ? "danger" : "ghost"}`}
          disabled={selectedCount === 0 || deletePending} onClick={() => requestDelete("selected")}>
          {deletePending && deleteArmed === "selected" ? "Deleting…" : deleteArmed === "selected" ? `Confirm Delete ${selectedCount}` : "Delete Selected"}
        </button>
        <button type="button" className={`cmd-btn ${deleteArmed === "all" ? "danger" : "ghost"}`}
          disabled={allIds.length === 0 || deletePending} onClick={() => requestDelete("all")}>
          {deletePending && deleteArmed === "all" ? "Deleting…" : deleteArmed === "all" ? `Confirm Delete All ${ENTITY_LABELS[entityType]}` : `Delete All ${ENTITY_LABELS[entityType]}`}
        </button>
      </div>
      {deleteArmed && <div className="fleet-bulk-impact"><Icon name="warning" size={11}/>{DELETE_IMPACT[entityType]} Click confirm to continue.</div>}
    </div>
  );
}
