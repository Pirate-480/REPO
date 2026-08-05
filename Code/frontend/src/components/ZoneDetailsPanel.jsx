// components/ZoneDetailsPanel.jsx
// Zone details editor. Map-clicked zones keep the compact popup; Fleet-opened
// staging zones use the wide pinned-child popup.
import { useEffect, useState } from "react";
import { HEIGHT_DATUM, DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import { PINPOINT_CAMERA_MODE } from "../config/hudConfig.js";
import { polylineLengthMeters } from "../engine/geometry.js";
import { drawingAreaIsValid, drawingAreaMeters } from "../engine/drawingGeometry.js";
import { formatAreaM2 } from "../engine/formatters.js";
import { estimateZoneCapacity, DEFAULT_AIRCRAFT_FOOTPRINT_METERS } from "../engine/zoneCapacity.js";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import { ZONE_KIND, zoneKindOf } from "../config/zoneKinds.js";
import SidebarPopup from "./SidebarPopup.jsx";
import ConfigSectionPager, { DetailFormRow as FormRow } from "./ConfigSectionPager.jsx";
import PointCoordinateList from "./PointCoordinateList.jsx";
import EditReviewControls from "./EditReviewControls.jsx";
import Icon from "./icons/Icon.jsx";
import { FLEET_HUB_WIDTH, FLEET_CHILD_Z_BOOST } from "./SidePanel.jsx";

// components/icons/Icon.jsx names (see paths.js's "Zone type palette"
// section) — was raw platform emoji before (docs/IMPLEMENTATION_PROGRESS_AUDIT.md
// #29's flagged inconsistency: every other icon in the app already followed
// the tactical stroke-icon language).
const ZONE_ICONS = ["zone-restricted", "warning", "zone-hard-stop", "zone-hazard", "zone-maritime", "zone-industrial"];

function staticStagingById(groundSites, stagingZoneId) {
  return groundSites.flatMap(site => site.staging_zones ?? []).find(zone => zone.staging_zone_id === stagingZoneId) ?? null;
}

function toPoints(zone) {
  const alts = zone.properties.altitudesM || [];
  return zone.coordinates.map((coordinate, index) => ({
    lat: coordinate[0],
    lng: coordinate[1],
    altitude: alts[index] ?? 0,
  }));
}

export default function ZoneDetailsPanel({
  zone, onSave, onDelete, onClose, onRequestPinpoint = () => {}, pinpointActiveRef = null, onCenterPoint = () => {}, sidebarWidth = 208,
  onCenterGeometry = () => {},
  selectedCount = 0,
  commandEnabled = false,
  onCommandPoint = null,
  reviewMode = false, canUndo = false, canRedo = false, onUndo = () => {}, onRedo = () => {},
  onValidationError = () => {},
  datumMode = DATUM_DISPLAY_MODE.COMBINED,
  acs = [], swarmEntities = [], conflicts = [], onAssignAircraft = () => {}, onAssignSwarm = () => {},
  onAutoPlace = () => {}, onApplySimulation = () => {}, groundSites = [], groundOperationStatus = { aircraft: [], runways: [], staging_zones: [] },
  wide = false,
  geometryMode,
  enforceBoundaryRules = true,
  pinpointCameraMode = PINPOINT_CAMERA_MODE.CONTEXT,
  viewer = null,
  showElevation = true,
}) {
  const [name, setName] = useState(zone.properties.name || "");
  const [color, setColor] = useState(zone.properties.color || "#ff3b55");
  const [icon, setIcon] = useState(zone.properties.icon || ZONE_ICONS[0]);
  const [hatch, setHatch] = useState(!!zone.properties.hatch);
  const [pinned, setPinned] = useState(true);

  const isStartZone = zoneKindOf(zone) === ZONE_KIND.GROUND_START;
  const [maxAircraft, setMaxAircraft] = useState(zone.properties.maxAircraftCapacity ?? "");
  const [maxSwarms, setMaxSwarms] = useState(zone.properties.maxSwarmCapacity ?? "");
  const [minSeparationM, setMinSeparationM] = useState(zone.properties.minAircraftSeparationMeters ?? 15);
  const [boundaryMarginM, setBoundaryMarginM] = useState(zone.properties.boundarySafetyMarginMeters ?? 10);
  const [launchHeading, setLaunchHeading] = useState(zone.properties.launchHeadingDeg ?? "");
  const [priority, setPriority] = useState(zone.properties.priority ?? "NORMAL");
  const [placementPattern, setPlacementPattern] = useState(zone.properties.placementPattern ?? "GRID");
  const [zoneNotes, setZoneNotes] = useState(zone.properties.notes || "");
  const [staticGroundStagingZoneId, setStaticGroundStagingZoneId] = useState(zone.properties.staticGroundStagingZoneId || "");
  const [linkedRunwayIds, setLinkedRunwayIds] = useState(zone.properties.linkedRunwayIds || []);
  const [defaultPostTakeoffBehavior, setDefaultPostTakeoffBehavior] = useState(zone.properties.defaultPostTakeoffBehavior || "LOITER");
  const [defaultLoiterRadiusM, setDefaultLoiterRadiusM] = useState(zone.properties.defaultLoiterPattern?.radius_m ?? 300);
  const [defaultLoiterAltitudeMsl, setDefaultLoiterAltitudeMsl] = useState(zone.properties.defaultLoiterPattern?.altitude_msl ?? 1200);
  const [footprintM, setFootprintM] = useState(zone.properties.aircraftFootprintMeters ?? DEFAULT_AIRCRAFT_FOOTPRINT_METERS);

  useEffect(() => {
    setName(zone.properties.name || "");
    setColor(zone.properties.color || "#ff3b55");
    setIcon(zone.properties.icon || ZONE_ICONS[0]);
    setHatch(!!zone.properties.hatch);
    setMaxAircraft(zone.properties.maxAircraftCapacity ?? "");
    setMaxSwarms(zone.properties.maxSwarmCapacity ?? "");
    setMinSeparationM(zone.properties.minAircraftSeparationMeters ?? 15);
    setBoundaryMarginM(zone.properties.boundarySafetyMarginMeters ?? 10);
    setLaunchHeading(zone.properties.launchHeadingDeg ?? "");
    setPriority(zone.properties.priority ?? "NORMAL");
    setPlacementPattern(zone.properties.placementPattern ?? "GRID");
    setZoneNotes(zone.properties.notes || "");
    setStaticGroundStagingZoneId(zone.properties.staticGroundStagingZoneId || "");
    setLinkedRunwayIds(zone.properties.linkedRunwayIds || []);
    setDefaultPostTakeoffBehavior(zone.properties.defaultPostTakeoffBehavior || "LOITER");
    setDefaultLoiterRadiusM(zone.properties.defaultLoiterPattern?.radius_m ?? 300);
    setDefaultLoiterAltitudeMsl(zone.properties.defaultLoiterPattern?.altitude_msl ?? 1200);
    setFootprintM(zone.properties.aircraftFootprintMeters ?? DEFAULT_AIRCRAFT_FOOTPRINT_METERS);
  }, [zone.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const points = toPoints(zone);
  const commitPoint = (index, next) => {
    const coordinates = zone.coordinates.map((coordinate, coordinateIndex) =>
      coordinateIndex === index ? [next.lat, next.lng] : coordinate);
    if (!drawingAreaIsValid(coordinates, geometryMode, enforceBoundaryRules)) {
      onValidationError("Zone vertex rejected: the boundary must keep at least one enclosed area.");
      return false;
    }
    onSave(zone.id, {
      coordinates,
      properties: {
        altitudesM: points.map((point, pointIndex) => pointIndex === index ? next.altitude : (point.altitude ?? 0)),
        altitudeDatum: HEIGHT_DATUM.EGM96_MSL,
      },
    });
    return true;
  };

  const requestPinpoint = (index) => {
    if (pinpointCameraMode === PINPOINT_CAMERA_MODE.FOCUS) onCenterPoint(zone.coordinates[index]);
    else onCenterGeometry(zone.coordinates);
    onRequestPinpoint(
      latlng => commitPoint(index, { ...points[index], lat: latlng[0], lng: latlng[1] }),
      `vertex ${index + 1}`,
      { type: "zone", drawingId: zone.id, index },
    );
  };

  const goToPoint = (index) => {
    const coordinate = zone.coordinates[index];
    if (selectedCount > 0 && commandEnabled && onCommandPoint) return onCommandPoint(coordinate);
    return onCenterPoint(coordinate);
  };

  const handleSave = () => {
    const patch = { properties: { name, color, icon, hatch } };
    if (isStartZone) {
      patch.properties = {
        ...patch.properties,
        maxAircraftCapacity: maxAircraft === "" ? null : Number(maxAircraft) || null,
        maxSwarmCapacity: maxSwarms === "" ? null : Number(maxSwarms) || null,
        minAircraftSeparationMeters: Number(minSeparationM) || 0,
        boundarySafetyMarginMeters: Number(boundaryMarginM) || 0,
        launchHeadingDeg: launchHeading === "" ? null : Number(launchHeading) || null,
        priority,
        placementPattern,
        notes: zoneNotes,
        staticGroundStagingZoneId: staticGroundStagingZoneId || null,
        linkedRunwayIds,
        defaultPostTakeoffBehavior,
        defaultLoiterPattern: {
          radius_m: Number(defaultLoiterRadiusM) || 300,
          altitude_msl: Number(defaultLoiterAltitudeMsl) || 1200,
        },
        aircraftFootprintMeters: Number(footprintM) || DEFAULT_AIRCRAFT_FOOTPRINT_METERS,
      };
    }
    onSave(zone.id, patch);
    onClose();
  };

  const handleDelete = () => onDelete(zone.id);
  const [confirmingDelete, triggerDelete] = useConfirmAction(handleDelete);
  const areaM2 = drawingAreaMeters(zone.coordinates, geometryMode, enforceBoundaryRules);
  const perimeterM = polylineLengthMeters([...zone.coordinates, zone.coordinates[0]]);
  const capacityEstimate = isStartZone ? estimateZoneCapacity({
    areaM2, perimeterM,
    minSeparationMeters: Number(minSeparationM) || 0,
    boundaryMarginMeters: Number(boundaryMarginM) || 0,
    aircraftFootprintMeters: Number(footprintM) || DEFAULT_AIRCRAFT_FOOTPRINT_METERS,
  }) : null;
  const assignedAircraft = acs.filter(aircraft => aircraft.assignedStartZoneId === zone.id);
  const assignedSwarms = swarmEntities.filter(swarm => swarm.properties?.assignedStartZoneId === zone.id);
  const staticStaging = staticStagingById(groundSites, staticGroundStagingZoneId);
  const staticStatus = (groundOperationStatus.staging_zones ?? []).find(item => item.staging_zone_id === staticGroundStagingZoneId) ?? null;
  const sections = [
    identitySection({ name, setName, icon, setIcon, color, setColor, hatch, setHatch }),
    geometrySection(areaM2),
    ...(isStartZone ? [
      capacitySafetySection({
        maxAircraft, setMaxAircraft, maxSwarms, setMaxSwarms,
        minSeparationM, setMinSeparationM, boundaryMarginM, setBoundaryMarginM,
        footprintM, setFootprintM, capacityEstimate,
      }),
      operationsSection({
        launchHeading, setLaunchHeading, priority, setPriority,
        placementPattern, setPlacementPattern, zoneNotes, setZoneNotes,
        staticGroundStagingZoneId, setStaticGroundStagingZoneId, groundSites,
        staticStaging, linkedRunwayIds, setLinkedRunwayIds,
        defaultPostTakeoffBehavior, setDefaultPostTakeoffBehavior,
        defaultLoiterRadiusM, setDefaultLoiterRadiusM, defaultLoiterAltitudeMsl, setDefaultLoiterAltitudeMsl,
      }),
      assignmentsSection({
        zone, acs, swarmEntities, assignedAircraft, assignedSwarms,
        placementPattern, onAssignAircraft, onAssignSwarm, onAutoPlace,
        onApplySimulation, staticGroundStagingZoneId, linkedRunwayIds,
        defaultPostTakeoffBehavior, defaultLoiterRadiusM, defaultLoiterAltitudeMsl,
      }),
      stagingOperationalSection(staticStatus, assignedAircraft.length),
    ] : []),
    ...validationSections(conflicts),
    edgesSection({ points, commitPoint, requestPinpoint, goToPoint, datumMode, viewer, showElevation }),
  ];

  return (
    <SidebarPopup
      title={<span><Icon name="poly-shape" size={11}/> {isStartZone ? "Staging Zone" : "Zone"} Details</span>}
      onClose={onClose}
      pinned={pinned}
      onTogglePin={() => setPinned(current => !current)}
      pinpointActiveRef={pinpointActiveRef}
      sidebarWidth={sidebarWidth}
      topOffset={90}
      width={wide ? FLEET_HUB_WIDTH : 380}
      zIndexBoost={wide ? FLEET_CHILD_Z_BOOST : 0}
    >
      <div style={{ padding: 12 }}>
        {reviewMode && <EditReviewControls canUndo={canUndo} canRedo={canRedo} onUndo={onUndo} onRedo={onRedo}/>}

        <ConfigSectionPager
          sections={sections}
          storageKey="gcs.zone-details-popup-view.v1"
          ariaLabel={isStartZone ? "Staging Zone details" : "Zone details"}
        />

        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <button className="btn" style={{ flex: 1 }} onClick={handleSave}>Save</button>
          <button className="btn danger" style={{ flex: 1 }} onClick={triggerDelete}>{confirmingDelete ? "Confirm Delete?" : "Delete"}</button>
        </div>
      </div>
    </SidebarPopup>
  );
}

function identitySection({ name, setName, icon, setIcon, color, setColor, hatch, setHatch }) {
  return {
    id: "identity",
    title: "Identity",
    icon: "hash",
    content: (
      <div className="config-grid">
        <FormRow className="config-grid__full" label="Name">
          <input value={name} onChange={event => setName(event.target.value)} style={inputStyle} placeholder="Zone name"/>
        </FormRow>
        <FormRow label="Icon">
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {ZONE_ICONS.map(candidate => (
              <button
                key={candidate}
                onClick={() => setIcon(candidate)}
                title={candidate}
                style={{
                  display: "flex", padding: "7px 10px", borderRadius: 5, cursor: "pointer",
                  color: candidate === icon ? "var(--c-accent)" : "var(--c-text)",
                  border: candidate === icon ? "1px solid var(--c-accent)" : "1px solid var(--c-border)",
                  background: candidate === icon ? "rgba(0,194,255,.2)" : "rgba(0,15,40,.6)",
                }}
              >
                <Icon name={candidate} size={16}/>
              </button>
            ))}
          </div>
        </FormRow>
        <FormRow label="Color">
          <input
            type="color" value={color} onChange={event => setColor(event.target.value)}
            style={{ ...inputStyle, padding: 2, height: 30, width: 60 }}
          />
        </FormRow>
        <FormRow label="Appearance">
          <div style={{ display: "flex", gap: 6 }}>
            <button className={`quick-select-btn ${!hatch ? "active" : ""}`} onClick={() => setHatch(false)}>Filled</button>
            <button className={`quick-select-btn ${hatch ? "active" : ""}`} onClick={() => setHatch(true)}>Hatched</button>
          </div>
        </FormRow>
      </div>
    ),
  };
}

function geometrySection(areaM2) {
  return {
    id: "geometry",
    title: "Geometry",
    icon: "poly-shape",
    content: (
      <FormRow label="Size">
        <div style={{ fontFamily: "var(--font-mono)", fontSize: 13, fontWeight: 700, color: "var(--c-accent)" }}>
          {formatAreaM2(areaM2)}
        </div>
      </FormRow>
    ),
  };
}

function capacitySafetySection({
  maxAircraft, setMaxAircraft, maxSwarms, setMaxSwarms,
  minSeparationM, setMinSeparationM, boundaryMarginM, setBoundaryMarginM,
  footprintM, setFootprintM, capacityEstimate,
}) {
  return {
    id: "capacity",
    title: "Capacity & Safety",
    shortTitle: "Capacity",
    icon: "warning",
    content: (
      <div className="config-grid">
        <FormRow label="Max Aircraft">
          <input type="number" min="0" value={maxAircraft} onChange={event => setMaxAircraft(event.target.value)} style={inputStyle} placeholder="Unlimited"/>
        </FormRow>
        <FormRow label="Max Swarms">
          <input type="number" min="0" value={maxSwarms} onChange={event => setMaxSwarms(event.target.value)} style={inputStyle} placeholder="Unlimited"/>
        </FormRow>
        <FormRow label="Min Aircraft Separation (m)">
          <input type="number" min="0" value={minSeparationM} onChange={event => setMinSeparationM(event.target.value)} style={inputStyle}/>
        </FormRow>
        <FormRow label="Boundary Safety Margin (m)">
          <input type="number" min="0" value={boundaryMarginM} onChange={event => setBoundaryMarginM(event.target.value)} style={inputStyle}/>
        </FormRow>
        <FormRow label="Typical Aircraft Footprint (m)">
          <input type="number" min="0.5" step="0.5" value={footprintM} onChange={event => setFootprintM(event.target.value)} style={inputStyle}/>
        </FormRow>
        <FormRow label={`Capacity Estimate (${formatAreaM2(capacityEstimate.usableAreaM2)} usable)`}>
          <div style={{ display: "flex", gap: 6, alignItems: "center", height: 32 }}>
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 15, fontWeight: 700, color: "var(--c-accent)", minWidth: 28 }}>
              {capacityEstimate.capacity}
            </div>
            <button type="button" className="quick-select-btn" onClick={() => setMaxAircraft(String(capacityEstimate.capacity))} title="Set Max Aircraft to this estimate">
              Use as Max
            </button>
          </div>
        </FormRow>
      </div>
    ),
  };
}

function operationsSection({
  launchHeading, setLaunchHeading, priority, setPriority, placementPattern, setPlacementPattern, zoneNotes, setZoneNotes,
  staticGroundStagingZoneId, setStaticGroundStagingZoneId, groundSites, staticStaging,
  linkedRunwayIds, setLinkedRunwayIds, defaultPostTakeoffBehavior, setDefaultPostTakeoffBehavior,
  defaultLoiterRadiusM, setDefaultLoiterRadiusM, defaultLoiterAltitudeMsl, setDefaultLoiterAltitudeMsl,
}) {
  return {
    id: "operations",
    title: "Operations",
    icon: "settings",
    content: (
      <div className="config-grid">
        <FormRow label="Launch Heading (deg, optional)">
          <input type="number" min="0" max="359" value={launchHeading} onChange={event => setLaunchHeading(event.target.value)} style={inputStyle} placeholder="Any"/>
        </FormRow>
        <FormRow label="Priority">
          <select value={priority} onChange={event => setPriority(event.target.value)} style={inputStyle}>
            {["LOW", "NORMAL", "HIGH"].map(item => <option key={item} value={item} style={{ background: "var(--c-bg)" }}>{item}</option>)}
          </select>
        </FormRow>
        <FormRow label="Auto-Placement Pattern">
          <select value={placementPattern} onChange={event => setPlacementPattern(event.target.value)} style={inputStyle}>
            <option value="SQUARE">Square Formation (rows/columns)</option>
            <option value="GRID">Compact Grid</option>
            <option value="LINE">Line</option>
            <option value="COLUMN">Column</option>
            <option value="RING">Ring</option>
          </select>
        </FormRow>
        <FormRow className="config-grid__full" label="Static Ground Staging Link">
          <select value={staticGroundStagingZoneId} onChange={event => setStaticGroundStagingZoneId(event.target.value)} style={inputStyle}>
            <option value="">No backend runway/taxi link</option>
            {groundSites.flatMap(site => site.staging_zones.map(staging => (
              <option key={staging.staging_zone_id} value={staging.staging_zone_id}>
                {site.airport_id} · {staging.name}
              </option>
            )))}
          </select>
        </FormRow>
        <FormRow className="config-grid__full" label="Linked Runways">
          {!staticGroundStagingZoneId && <span className="hud-cfg-inline-note">Select a static staging link to configure runways.</span>}
          {staticStaging && <div className="fleet-assignment-list">
            {(groundSites.find(site => site.airport_id === staticStaging.airport_id)?.runways ?? []).map(runway => (
              <label key={runway.runway_id}>
                <input type="checkbox" checked={linkedRunwayIds.includes(runway.runway_id)} onChange={event => setLinkedRunwayIds(current => event.target.checked ? [...new Set([...current, runway.runway_id])] : current.filter(id => id !== runway.runway_id))}/>
                <span>{runway.runway_id}</span><small>{runway.active === false ? "Inactive" : "Available"}</small>
              </label>
            ))}
          </div>}
        </FormRow>
        <FormRow label="Post-Takeoff">
          <select value={defaultPostTakeoffBehavior} onChange={event => setDefaultPostTakeoffBehavior(event.target.value)} style={inputStyle}>
            <option value="LOITER">Loiter until commanded</option>
          </select>
        </FormRow>
        <FormRow label="Loiter Radius (m)">
          <input type="number" min="25" value={defaultLoiterRadiusM} onChange={event => setDefaultLoiterRadiusM(event.target.value)} style={inputStyle}/>
        </FormRow>
        <FormRow label="Loiter MSL Altitude (m)">
          <input type="number" min="1" value={defaultLoiterAltitudeMsl} onChange={event => setDefaultLoiterAltitudeMsl(event.target.value)} style={inputStyle}/>
        </FormRow>
        <FormRow className="config-grid__full" label="Default Behavior">
          <div className="hud-cfg-inline-note"><Icon name="orbit" size={12}/> No destination selected — will loiter after takeoff.</div>
        </FormRow>
        <FormRow className="config-grid__full" label="Notes">
          <textarea value={zoneNotes} onChange={event => setZoneNotes(event.target.value)} style={{ ...inputStyle, minHeight: 60, resize: "vertical" }}/>
        </FormRow>
      </div>
    ),
  };
}

function assignmentsSection({
  zone, acs, swarmEntities, assignedAircraft, assignedSwarms,
  placementPattern, onAssignAircraft, onAssignSwarm, onAutoPlace,
  onApplySimulation, staticGroundStagingZoneId, linkedRunwayIds,
  defaultPostTakeoffBehavior, defaultLoiterRadiusM, defaultLoiterAltitudeMsl,
}) {
  return {
    id: "assignments",
    title: "Assignments",
    icon: "route",
    content: (
      <div className="config-grid">
        <FormRow className="config-grid__full" label={`Assigned Aircraft (${assignedAircraft.length})`}>
          {acs.length > 0 && (
            <div className="fleet-assignment-list__actions">
              <button
                type="button"
                className="btn subtle"
                disabled={assignedAircraft.length === acs.length}
                onClick={() => acs.forEach(aircraft => {
                  if (aircraft.assignedStartZoneId !== zone.id) onAssignAircraft(aircraft.id, zone.id);
                })}
              >
                <Icon name="checkall" size={12}/> Select All
              </button>
              <button
                type="button"
                className="btn subtle"
                disabled={assignedAircraft.length === 0}
                onClick={() => assignedAircraft.forEach(aircraft => onAssignAircraft(aircraft.id, null))}
              >
                Clear All
              </button>
            </div>
          )}
          <div className="fleet-assignment-list">
            {acs.length === 0 && <div className="flyout-empty">No aircraft in the Fleet.</div>}
            {acs.map(aircraft => (
              <label key={aircraft.id}>
                <input
                  type="checkbox"
                  checked={aircraft.assignedStartZoneId === zone.id}
                  onChange={event => onAssignAircraft(aircraft.id, event.target.checked ? zone.id : null)}
                />
                <span>{aircraft.name}</span><small>{aircraft.fleetStatus || "UNCONFIGURED"}</small>
              </label>
            ))}
          </div>
        </FormRow>
        <FormRow className="config-grid__full" label={`Assigned Swarms (${assignedSwarms.length})`}>
          <div className="fleet-assignment-list">
            {swarmEntities.length === 0 && <div className="flyout-empty">No configured swarms.</div>}
            {swarmEntities.map(swarm => (
              <label key={swarm.id}>
                <input
                  type="checkbox"
                  checked={swarm.properties?.assignedStartZoneId === zone.id}
                  onChange={event => onAssignSwarm(swarm.id, event.target.checked ? zone.id : null)}
                />
                <span>{swarm.properties?.name || swarm.id.toUpperCase()}</span>
              </label>
            ))}
          </div>
        </FormRow>
        <button type="button" className="btn config-grid__full" onClick={() => onAutoPlace(placementPattern)}>
          <Icon name="move" size={12}/> Auto Arrange Safe Ground Positions
        </button>
        <button type="button" className="btn config-grid__full" disabled={!staticGroundStagingZoneId || linkedRunwayIds.length === 0 || assignedAircraft.length === 0} onClick={() => onApplySimulation({
          staticGroundStagingZoneId,
          linkedRunwayIds,
          defaultPostTakeoffBehavior,
          defaultLoiterPattern: { radius_m: Number(defaultLoiterRadiusM), altitude_msl: Number(defaultLoiterAltitudeMsl) },
        })} title={!staticGroundStagingZoneId ? "Link a static staging zone first" : linkedRunwayIds.length === 0 ? "Link at least one runway first" : assignedAircraft.length === 0 ? "Assign one or more aircraft first" : "Apply design and park assigned aircraft in the simulation"}>
          <Icon name="check" size={12}/> Apply Staging to Simulation
        </button>
      </div>
    ),
  };
}

function stagingOperationalSection(status, assignedCount) {
  const runwayText = status?.linked_runways?.map(runway => `${runway.runway_id}: ${runway.available ? `available (${runway.queue_length}/${runway.capacity})` : runway.reason}`).join(" · ") ?? "Not applied to simulation";
  const errors = status?.validation_errors ?? [];
  return {
    id: "staging-status",
    title: "Validation Status",
    shortTitle: "Status",
    icon: errors.length > 0 ? "warning" : "check",
    content: (
      <div className="config-grid">
        <FormRow label="Park Capacity"><span>{status ? `${status.occupied}/${status.capacity} parked · ${status.available_parking} free` : `${assignedCount} assigned locally · pending apply`}</span></FormRow>
        <FormRow className="config-grid__full" label="Linked Runways"><span>{runwayText}</span></FormRow>
        <FormRow className="config-grid__full" label="Validation"><span className={errors.length > 0 ? "hud-cfg-inline-note" : "hud-cfg-inline-note"}><Icon name={errors.length > 0 ? "warning" : "check"} size={12}/> {errors.length > 0 ? errors.join(", ") : "Ready when aircraft are explicitly applied."}</span></FormRow>
      </div>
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

function edgesSection({ points, commitPoint, requestPinpoint, goToPoint, datumMode, viewer, showElevation }) {
  return {
    id: "edges",
    title: `Edges (${points.length})`,
    icon: "poly-shape",
    content: (
      <FormRow>
        <PointCoordinateList
          points={points}
          pointLabel="Point"
          title={`Edges (${points.length})`}
          onCommitPoint={commitPoint}
          onRequestPinpoint={requestPinpoint}
          onGoToPoint={goToPoint}
          datumMode={datumMode}
          viewer={viewer}
          showElevation={showElevation}
        />
      </FormRow>
    ),
  };
}

const inputStyle = {
  width: "100%", background: "rgba(0,15,40,0.8)", border: "1px solid var(--c-border)",
  borderRadius: 4, color: "var(--c-text)", fontSize: 12, fontFamily: "var(--font-ui)",
  padding: "6px 8px",
};
