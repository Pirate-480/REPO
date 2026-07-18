// components/PointCoordinateList.jsx
// Shared per-point editor for Route/Zone/Measurement details panels — one row
// per vertex with editable lat/lng/altitude, a "Pin on Map" action, and a
// two-click confirm before a typed edit actually commits. Used alongside
// (not instead of) DrawingEditHandlesLayer's drag handles: both write through
// the same onCommitPoint → drawingStore.update path, so a drag on the map and
// an edit made here immediately show up on the other side — there is only
// ever one source of truth (the drawing's live `coordinates`), this list just
// renders it. A row keeps its own typed-but-unconfirmed draft locally so an
// in-progress keystroke is never lost or clobbered by an unrelated live
// update elsewhere, but as soon as there's no draft it always tracks the
// live point — including one just moved by dragging its handle on the map.
import { useEffect, useRef, useState } from "react";
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import { formatDatumAltitude } from "../engine/formatters.js";
import { sampleTerrainHeight, TERRAIN_SAMPLE_STATUS } from "../engine/terrainSampling.js";
import { ellipsoidToOperatorMslMeters, operatorMslToEllipsoidMeters } from "../engine/verticalDatum.js";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import Icon from "./icons/Icon.jsx";

export default function PointCoordinateList({
  points,          // [{ lat, lng, altitude }] — always the LIVE values
  pointLabel = "Point",
  onCommitPoint,   // (index, { lat, lng, altitude }) => void — applies immediately
  onRequestPinpoint, // (index) => void — arms "click the map" capture for that point
  onGoToPoint = null,
  showAltitude = true,
  maxHeight = 260,
  datumMode = DATUM_DISPLAY_MODE.COMBINED,
  viewer = null,
  showElevation = true, // HUD CFG "Show Point Elevation" — see SidePanel.jsx
}) {
  return (
    <div style={{ display:"flex", flexDirection:"column", gap:8, maxHeight, overflowY:"auto" }}>
      {points.map((p, i) => (
        <PointRow
          key={i}
          index={i}
          live={p}
          label={points.length > 1 ? `${pointLabel.toUpperCase()} ${i + 1}` : pointLabel.toUpperCase()}
          onCommit={onCommitPoint}
          onPinpoint={onRequestPinpoint}
          onGoTo={onGoToPoint}
          showAltitude={showAltitude}
          datumMode={datumMode}
          viewer={viewer}
          showElevation={showElevation}
        />
      ))}
    </div>
  );
}

// 6 decimal places — matches the precision already shown elsewhere in the app
// (TargetDetailsPanel's read-only position) and standard consumer/survey GPS
// display (~11cm resolution at the equator), instead of the raw 10+ digit
// float noise a Cesium pick or drag naturally produces. Only applied to the
// LIVE (not-currently-being-typed) value — a draft in progress is shown and
// stored exactly as typed, so truncating never fights the user's own input
// or silently drops precision they explicitly entered.
function formatCoord(n) {
  const num = Number(n);
  return Number.isFinite(num) ? num.toFixed(6) : n;
}

function PointRow({ index, live, label, onCommit, onPinpoint, onGoTo, showAltitude, datumMode, viewer, showElevation }) {
  const [draft, setDraft] = useState(null);
  // Real ground elevation at this point (NOT the same as `altitude` above,
  // which is the aircraft's planned/configured altitude for a route
  // waypoint and largely a vestigial 0 for zones/measurements — see
  // useRouteTool.js's onFinish). Sampled the same way the live drawing
  // altitude readout is (async, real terrain-data query, not a synchronous
  // render-dependent pick — see ZoneDrawLayer.jsx's identical comment).
  // Re-samples whenever this point's own coordinate changes (edited here,
  // dragged on the map, or relocated via Pin on Map).
  const [groundElevation, setGroundElevation] = useState(null);
  const requestSequenceRef = useRef(0);
  useEffect(() => {
    if (!viewer || !showElevation || !Number.isFinite(live.lat) || !Number.isFinite(live.lng)) {
      setGroundElevation(null);
      return;
    }
    const requestId = ++requestSequenceRef.current;
    setGroundElevation(null);
    sampleTerrainHeight(viewer, [live.lat, live.lng]).then(sample => {
      if (requestId !== requestSequenceRef.current) return;
      setGroundElevation(sample.status === TERRAIN_SAMPLE_STATUS.AVAILABLE
        ? { msl: sample.orthometricHeightMeters, ellipsoid: sample.ellipsoidHeightMeters }
        : null);
    });
  }, [viewer, showElevation, live.lat, live.lng]);
  const liveEllipsoidHeight = operatorMslToEllipsoidMeters(live.altitude, live.lat, live.lng);
  const presentedLive = {
    ...live,
    lat: formatCoord(live.lat),
    lng: formatCoord(live.lng),
    altitude: datumMode === DATUM_DISPLAY_MODE.WGS84 && liveEllipsoidHeight != null
      ? Number(liveEllipsoidHeight.toFixed(2))
      : live.altitude,
  };
  const display = draft ?? presentedLive;
  const isDirty = draft != null && (
    String(draft.lat) !== String(presentedLive.lat) ||
    String(draft.lng) !== String(presentedLive.lng) ||
    String(draft.altitude) !== String(presentedLive.altitude)
  );

  const setField = (field, value) => setDraft(d => ({ ...(d ?? presentedLive), [field]: value }));

  const commit = () => {
    const lat = Number(draft.lat) || 0;
    const lng = Number(draft.lng) || 0;
    const enteredAltitude = Number(draft.altitude) || 0;
    const altitude = datumMode === DATUM_DISPLAY_MODE.WGS84
      ? ellipsoidToOperatorMslMeters(enteredAltitude, lat, lng) ?? enteredAltitude
      : enteredAltitude;
    const accepted = onCommit(index, { lat, lng, altitude });
    if (accepted !== false) setDraft(null);
  };
  const [confirmArmed, triggerConfirm] = useConfirmAction(commit);
  const cancelEdit = () => setDraft(null);
  const ellipsoidHeight = datumMode === DATUM_DISPLAY_MODE.WGS84
    ? Number(display.altitude) || 0
    : operatorMslToEllipsoidMeters(
        Number(display.altitude) || 0,
        Number(display.lat) || 0,
        Number(display.lng) || 0,
      );
  const mslHeight = datumMode === DATUM_DISPLAY_MODE.WGS84
    ? ellipsoidToOperatorMslMeters(
        Number(display.altitude) || 0,
        Number(display.lat) || 0,
        Number(display.lng) || 0,
      )
    : Number(display.altitude) || 0;

  return (
    <div style={{ border:"1px solid var(--c-border)", borderRadius:6, padding:8, background:"rgba(0,15,40,.4)" }}>
      <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:5 }}>
        <span style={{ fontSize:9.5, fontWeight:700, color:"var(--c-muted)" }}>{label}</span>
        <div style={{ display:"flex", alignItems:"center", gap:4 }}>
          {onGoTo && (
            <button
              type="button"
              className="point-row__pin-btn"
              onClick={() => onGoTo(index, live)}
              title={`Focus the camera on ${label.toLowerCase()}`}
            >
              <Icon name="locate" size={10}/> Go To
            </button>
          )}
          <button
            type="button"
            className="point-row__pin-btn"
            onClick={() => onPinpoint(index)}
            title={`Click a new location on the map for ${label.toLowerCase()}`}
          >
            <Icon name="target" size={10}/> Pin on Map
          </button>
        </div>
      </div>

      <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:6, marginBottom:5 }}>
        <input type="number" step="0.000001" value={display.lat}
          onChange={e => setField("lat", e.target.value)} style={smallInputStyle} title="Latitude"/>
        <input type="number" step="0.000001" value={display.lng}
          onChange={e => setField("lng", e.target.value)} style={smallInputStyle} title="Longitude"/>
      </div>

      {((showElevation && viewer) || showAltitude) && (
        <div style={{
          display:"flex", flexDirection:"column", gap:3,
          borderTop:"1px solid var(--c-border)", paddingTop:4, marginBottom: isDirty ? 5 : 0,
        }}>
          {/* Read-only real terrain height at this point — NOT the same thing
              as the editable altitude below (that's the planned/configured
              value for this point, independent of the ground under it).
              Label-beside-value (not label-above-value) keeps both fields to
              one line each; the label itself still keeps them from reading
              as duplicate/conflicting numbers. */}
          {showElevation && viewer && (
            <div style={{ display:"flex", alignItems:"center", gap:6 }}>
              <span style={fieldLabelStyle}>Ground Elev.</span>
              <span style={{ fontSize:10, fontFamily:"var(--font-mono)", color:"var(--c-text)" }}>
                {groundElevation
                  ? formatDatumAltitude(groundElevation.msl, groundElevation.ellipsoid, datumMode) ?? "—"
                  : "—"}
              </span>
            </div>
          )}

          {showAltitude && (
            <div style={{ display:"flex", alignItems:"center", gap:6 }}>
              <span style={fieldLabelStyle}>Altitude</span>
              <input type="number" value={display.altitude}
                onChange={e => setField("altitude", e.target.value)} style={altitudeInputStyle}
                title={datumMode === DATUM_DISPLAY_MODE.WGS84 ? "WGS84 ellipsoid height (m)" : "Altitude above mean sea level (EGM96, m)"}/>
              <span style={{ fontSize:9, color:"var(--c-muted)", whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>
                {datumMode === DATUM_DISPLAY_MODE.WGS84
                  ? `m WGS84 h${mslHeight == null ? "" : ` · EGM96 ${mslHeight.toFixed(0)}m`}`
                  : datumMode === DATUM_DISPLAY_MODE.EGM96
                    ? "m MSL EGM96"
                    : `m MSL EGM96 · WGS84 h ${ellipsoidHeight == null ? "—" : `${ellipsoidHeight.toFixed(0)}m`}`}
              </span>
            </div>
          )}
        </div>
      )}

      {isDirty && (
        <div style={{ display:"flex", gap:6, marginTop:6 }}>
          <button type="button" className="btn" style={{ flex:1, padding:"4px 8px", fontSize:10.5 }} onClick={triggerConfirm}>
            <Icon name="check" size={10}/> {confirmArmed ? "Confirm Update?" : "Update Point"}
          </button>
          <button type="button" className="btn" style={{ padding:"4px 8px", fontSize:10.5 }} onClick={cancelEdit} title="Discard this edit">
            <Icon name="close" size={10}/>
          </button>
        </div>
      )}
    </div>
  );
}

const smallInputStyle = {
  width: "100%", background: "rgba(0,15,40,0.8)", border: "1px solid var(--c-border)",
  borderRadius: 4, color: "var(--c-text)", fontFamily: "var(--font-mono)", fontSize: 10.5,
  padding: "4px 6px",
};

// Fixed width so "Ground Elev." and "Altitude" (different lengths) still
// line up their values in a common column — label-beside-value keeps each
// field to one line instead of the label-above-value stack this replaced.
const fieldLabelStyle = {
  fontSize: 8.5, fontWeight: 700, color: "var(--c-muted)",
  textTransform: "uppercase", letterSpacing: ".04em",
  minWidth: 56, flexShrink: 0,
};

const altitudeInputStyle = {
  ...smallInputStyle,
  width: 60, flexShrink: 0,
};
