// components/ZoneDetailsPanel.jsx
// Zone details — name, color, icon, fill/hatch, read-only area. Renders as a
// non-blocking SidebarPopup (not a centered modal): a zone is opened for
// editing by clicking it ON THE MAP, where DrawingEditHandlesLayer shows its
// draggable vertex handles at the same time — a full-screen modal backdrop
// would sit on top of those handles and make them unclickable. Defaults to
// pinned so dragging a handle (a mousedown on the map, outside this popup)
// doesn't count as an "outside click" and close the panel mid-drag.

import { useState, useEffect } from "react";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import { filledPolygonAreaM2, isFillableBoundary } from "../engine/geometry.js";
import { formatAreaM2 } from "../engine/formatters.js";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import { ZONE_KIND, zoneKindOf } from "../config/zoneKinds.js";
import SidebarPopup from "./SidebarPopup.jsx";
import PointCoordinateList from "./PointCoordinateList.jsx";
import EditReviewControls from "./EditReviewControls.jsx";
import Icon from "./icons/Icon.jsx";

const ZONE_ICONS = ["🚫", "⚠️", "🛑", "☣️", "🌊", "🏭"];

function toPoints(zone) {
  const alts = zone.properties.altitudesM || [];
  return zone.coordinates.map((c, i) => ({ lat: c[0], lng: c[1], altitude: alts[i] ?? 0 }));
}

export default function ZoneDetailsPanel({
  zone, onSave, onDelete, onClose, onRequestPinpoint = () => {}, onCenterPoint = () => {}, sidebarWidth = 208,
  reviewMode = false, canUndo = false, canRedo = false, onUndo = () => {}, onRedo = () => {},
  onValidationError = () => {},
  datumMode = DATUM_DISPLAY_MODE.COMBINED,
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
  const [zoneNotes, setZoneNotes] = useState(zone.properties.notes || "");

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
    setZoneNotes(zone.properties.notes || "");
  }, [zone.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Vertex coordinates are NEVER mirrored into local state — same reasoning
  // as RouteDetailsPanel.jsx's header comment: PointCoordinateList always
  // renders straight from `zone.coordinates`/`altitudesM`, so a drag on the
  // map and an edit made here (typed+confirmed or pinned-on-map) each show up
  // on the other side immediately, with nothing here to go stale.
  const points = toPoints(zone);

  const commitPoint = (index, next) => {
    const coordinates = zone.coordinates.map((c, i) => i === index ? [next.lat, next.lng] : c);
    if (!isFillableBoundary(coordinates)) {
      onValidationError("Zone vertex rejected: the boundary must keep at least one enclosed area.");
      return false;
    }
    onSave(zone.id, {
      coordinates,
      properties: {
        altitudesM: points.map((p, i) => i === index ? next.altitude : (p.altitude ?? 0)),
        altitudeDatum: HEIGHT_DATUM.EGM96_MSL,
      },
    });
    return true;
  };

  const requestPinpoint = (index) => {
    onCenterPoint(zone.coordinates[index]);
    onRequestPinpoint(
      (latlng) => commitPoint(index, { ...points[index], lat: latlng[0], lng: latlng[1] }),
      `vertex ${index + 1}`,
      { type: "zone", drawingId: zone.id, index },
    );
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
        notes: zoneNotes,
      };
    }
    onSave(zone.id, patch);
    onClose();
  };

  // onDelete (see MapWindow.jsx's deleteReviewed) already closes the editor
  // itself, unconditionally — it must NOT also call onClose() here, which
  // would route through the review-comparison gate and pop the "Review
  // Changes" modal for a drawing that was just deleted.
  const handleDelete = () => {
    onDelete(zone.id);
  };
  const [confirmingDelete, triggerDelete] = useConfirmAction(handleDelete);

  const areaM2 = filledPolygonAreaM2(zone.coordinates);

  return (
    <SidebarPopup
      title={<span><Icon name="poly-shape" size={11}/> {isStartZone ? "Ground Start Zone" : "Zone"} Details</span>}
      onClose={onClose}
      pinned={pinned}
      onTogglePin={() => setPinned(p => !p)}
      sidebarWidth={sidebarWidth}
      topOffset={90}
      width={320}
    >
      <div style={{ padding: 12 }}>
        {reviewMode && <EditReviewControls canUndo={canUndo} canRedo={canRedo} onUndo={onUndo} onRedo={onRedo}/>}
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

        {isStartZone && (
          <>
            <div style={{ display: "flex", gap: 8 }}>
              <FormRow label="Max Aircraft">
                <input type="number" min="0" value={maxAircraft} onChange={e => setMaxAircraft(e.target.value)} style={inputStyle} placeholder="Unlimited"/>
              </FormRow>
              <FormRow label="Max Swarms">
                <input type="number" min="0" value={maxSwarms} onChange={e => setMaxSwarms(e.target.value)} style={inputStyle} placeholder="Unlimited"/>
              </FormRow>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <FormRow label="Min Aircraft Separation (m)">
                <input type="number" min="0" value={minSeparationM} onChange={e => setMinSeparationM(e.target.value)} style={inputStyle}/>
              </FormRow>
              <FormRow label="Boundary Safety Margin (m)">
                <input type="number" min="0" value={boundaryMarginM} onChange={e => setBoundaryMarginM(e.target.value)} style={inputStyle}/>
              </FormRow>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <FormRow label="Launch Heading (deg, optional)">
                <input type="number" min="0" max="359" value={launchHeading} onChange={e => setLaunchHeading(e.target.value)} style={inputStyle} placeholder="Any"/>
              </FormRow>
              <FormRow label="Priority">
                <select value={priority} onChange={e => setPriority(e.target.value)} style={inputStyle}>
                  {["LOW", "NORMAL", "HIGH"].map(p => <option key={p} value={p} style={{ background: "var(--c-bg)" }}>{p}</option>)}
                </select>
              </FormRow>
            </div>
            <FormRow label="Notes">
              <textarea value={zoneNotes} onChange={e => setZoneNotes(e.target.value)} style={{ ...inputStyle, minHeight: 44, resize: "vertical" }}/>
            </FormRow>
          </>
        )}

        <FormRow label={`Edges (${points.length})`}>
          <PointCoordinateList
            points={points}
            pointLabel="Vertex"
            onCommitPoint={commitPoint}
            onRequestPinpoint={requestPinpoint}
            datumMode={datumMode}
          />
        </FormRow>

        <div style={{ display:"flex", gap:8, marginTop:4 }}>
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
