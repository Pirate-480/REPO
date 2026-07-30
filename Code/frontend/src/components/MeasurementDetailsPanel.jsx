// components/MeasurementDetailsPanel.jsx
// Measurement details — kind, computed length/area/radius, per-point
// coordinates, delete. No name/color fields (measurements don't have them),
// so this is a lighter version of ZoneDetailsPanel/RouteDetailsPanel's
// non-blocking-popup pattern: opened by clicking a measurement ON THE MAP,
// where DrawingEditHandlesLayer shows its draggable point handles at the same
// time. Defaults to pinned so dragging a handle (a mousedown on the map,
// outside this popup) doesn't count as an "outside click" and close the
// panel mid-drag.
//
// Point coordinates are never mirrored into local state — same reasoning as
// RouteDetailsPanel.jsx's header comment: PointCoordinateList always renders
// straight from `measurement.coordinates`/`altitudesM`, so a drag on the map
// and an edit made here (typed+confirmed or pinned-on-map) each show up on
// the other side immediately.

import { useEffect, useState } from "react";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import { PINPOINT_CAMERA_MODE } from "../config/hudConfig.js";
import { measurementLabel } from "./MeasureLayer.jsx";
import { circleAreaM2 } from "../engine/geometry.js";
import { formatAreaM2 } from "../engine/formatters.js";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import SidebarPopup from "./SidebarPopup.jsx";
import PointCoordinateList from "./PointCoordinateList.jsx";
import EditReviewControls from "./EditReviewControls.jsx";
import Icon from "./icons/Icon.jsx";

const KIND_LABELS = { LINEAR: "Linear", AREA: "Area", CIRCLE: "Circle" };

function toPoints(measurement) {
  const alts = measurement.properties.altitudesM || [];
  return measurement.coordinates.map((c, i) => ({ lat: c[0], lng: c[1], altitude: alts[i] ?? 0 }));
}

export default function MeasurementDetailsPanel({
  measurement, onSave, onDelete, onClose, onRequestPinpoint = () => {}, pinpointActiveRef = null, onCenterPoint = () => {}, sidebarWidth = 208,
  onCenterGeometry = () => {},
  selectedCount = 0,
  commandEnabled = false,
  onCommandPoint = null,
  reviewMode = false, canUndo = false, canRedo = false, onUndo = () => {}, onRedo = () => {},
  datumMode = DATUM_DISPLAY_MODE.COMBINED,
  geometryMode,
  enforceBoundaryRules = true,
  pinpointCameraMode = PINPOINT_CAMERA_MODE.CONTEXT,
  viewer = null,
  showElevation = true,
}) {
  const [pinned, setPinned] = useState(true);

  // onDelete (see MapWindow.jsx's deleteReviewed) already closes the editor
  // itself, unconditionally — it must NOT also call onClose() here, which
  // would route through the review-comparison gate and pop the "Review
  // Changes" modal for a drawing that was just deleted.
  const handleDelete = () => {
    onDelete(measurement.id);
  };
  const [confirmingDelete, triggerDelete] = useConfirmAction(handleDelete);

  const kind = measurement.properties.kind;
  const pointCount = measurement.coordinates?.length ?? 0;
  const points = toPoints(measurement);

  const commitPoint = (index, next) => {
    onSave(measurement.id, {
      coordinates: measurement.coordinates.map((c, i) => i === index ? [next.lat, next.lng] : c),
      properties: {
        altitudesM: points.map((p, i) => i === index ? next.altitude : (p.altitude ?? 0)),
        altitudeDatum: HEIGHT_DATUM.EGM96_MSL,
      },
    });
  };

  const commitRadius = (nextRadiusMeters) => {
    onSave(measurement.id, { properties: { radiusMeters: nextRadiusMeters } });
  };

  // Fully controlled (no local draft state, unlike ZoneDetailsPanel's batched
  // name/color/hatch + explicit Save button) — this panel commits every other
  // field immediately (radius on blur, points on drag), so hatch matches that
  // same immediate-commit convention instead of introducing a second pattern.
  const commitHatch = (nextHatch) => {
    onSave(measurement.id, { properties: { hatch: nextHatch } });
  };

  const requestPinpoint = (index) => {
    const label = kind === "CIRCLE" ? "center" : `point ${index + 1}`;
    if (pinpointCameraMode === PINPOINT_CAMERA_MODE.FOCUS) onCenterPoint(measurement.coordinates[index]);
    else onCenterGeometry(measurement.coordinates);
    onRequestPinpoint(
      (latlng) => commitPoint(index, { ...points[index], lat: latlng[0], lng: latlng[1] }),
      label,
      { type: "measurement", drawingId: measurement.id, index },
    );
  };

  const goToPoint = (index) => {
    const coordinate = measurement.coordinates[index];
    if (selectedCount > 0 && commandEnabled && onCommandPoint) return onCommandPoint(coordinate);
    return onCenterPoint(coordinate);
  };

  return (
    <SidebarPopup
      title={<span><Icon name="ruler" size={11}/> Measurement Details</span>}
      onClose={onClose}
      pinned={pinned}
      onTogglePin={() => setPinned(p => !p)}
      pinpointActiveRef={pinpointActiveRef}
      sidebarWidth={sidebarWidth}
      topOffset={210}
      width={300}
    >
      <div style={{ padding: 12 }}>
        {reviewMode && <EditReviewControls canUndo={canUndo} canRedo={canRedo} onUndo={onUndo} onRedo={onRedo}/>}
        <FormRow label="Type">
          <div style={{ fontFamily:"var(--font-mono)", fontSize:12.5, fontWeight:700, color:"var(--c-text)" }}>
            {KIND_LABELS[kind] ?? kind}
          </div>
        </FormRow>

        <FormRow label={kind === "CIRCLE" ? "Radius" : kind === "AREA" ? "Area" : "Length"}>
          {kind === "CIRCLE" ? (
            <div style={{ display:"flex", alignItems:"baseline", gap:8 }}>
              <CircleRadiusInput radiusMeters={measurement.properties.radiusMeters} onCommit={commitRadius}/>
              <span style={{ fontFamily:"var(--font-mono)", fontSize:11, color:"var(--c-muted)" }}>
                m · {formatAreaM2(circleAreaM2(measurement.properties.radiusMeters))}
              </span>
            </div>
          ) : (
            <div style={{ fontFamily:"var(--font-mono)", fontSize:13, fontWeight:700, color:"var(--c-accent)" }}>
              {measurementLabel(measurement, geometryMode, enforceBoundaryRules)}
            </div>
          )}
        </FormRow>

        {kind === "AREA" && (
          <FormRow label="Appearance">
            <div style={{ display: "flex", gap: 6 }}>
              <button
                className={`quick-select-btn ${!measurement.properties.hatch ? "active" : ""}`}
                onClick={() => commitHatch(false)}
              >
                Filled
              </button>
              <button
                className={`quick-select-btn ${measurement.properties.hatch ? "active" : ""}`}
                onClick={() => commitHatch(true)}
              >
                Hatched
              </button>
            </div>
          </FormRow>
        )}

        <FormRow>
          <PointCoordinateList
            points={points}
            pointLabel={kind === "CIRCLE" ? "Center" : "Point"}
            title={kind === "CIRCLE" ? "Center" : `Points (${points.length})`}
            onCommitPoint={commitPoint}
            onRequestPinpoint={requestPinpoint}
            onGoToPoint={goToPoint}
            datumMode={datumMode}
            viewer={viewer}
            showElevation={showElevation}
          />
        </FormRow>

        <div style={{
          display:"flex", alignItems:"flex-start", gap:6, padding:"7px 8px",
          border:"1px solid var(--c-border)", background:"rgba(0,0,0,.2)", marginBottom:12,
        }}>
          <Icon name="move" size={11} style={{ color:"var(--c-muted)", flexShrink:0, marginTop:1 }}/>
          <div style={{ fontSize:10, color:"var(--c-muted)", lineHeight:1.4 }}>
            Drag {pointCount > 1 ? "a point" : "the center"} on the map to reposition{kind === "CIRCLE" ? " (dragging keeps the radius fixed — edit Radius above to resize)" : ""}.
            Right-click while dragging to cancel.
          </div>
        </div>

        <button className="btn danger" style={{ width:"100%" }} onClick={triggerDelete}>
          {confirmingDelete ? "Confirm Delete?" : "Delete"}
        </button>
      </div>
    </SidebarPopup>
  );
}

// Radius stays a locally-typed draft (unlike PointCoordinateList's fields,
// this has no drag-on-map counterpart competing to overwrite it mid-edit —
// see this file's header comment for why THAT case needs the render-
// straight-from-props approach) and commits on blur/Enter, matching the
// rest of the app's "type freely, commit when you're done" numeric-field
// convention (see GcsDetailsPanel.jsx's coverageRadiusMeters). Invalid
// input (empty, zero, negative, non-numeric) reverts to the last committed
// radius rather than silently collapsing the circle to nothing.
function CircleRadiusInput({ radiusMeters, onCommit }) {
  const [draft, setDraft] = useState(String(Math.round(radiusMeters)));

  useEffect(() => {
    setDraft(String(Math.round(radiusMeters)));
  }, [radiusMeters]);

  const commit = () => {
    const next = Number(draft);
    if (Number.isFinite(next) && next > 0) {
      if (next !== radiusMeters) onCommit(next);
    } else {
      setDraft(String(Math.round(radiusMeters)));
    }
  };

  return (
    <input
      type="number"
      inputMode="decimal"
      min="1"
      step="any"
      value={draft}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
      title="Radius in meters"
      aria-label="Circle radius in meters"
      style={{
        width: 90, fontFamily:"var(--font-mono)", fontSize:13, fontWeight:700, color:"var(--c-accent)",
        background:"rgba(0,0,0,.2)", border:"1px solid var(--c-border)", borderRadius:3, padding:"3px 6px",
      }}
    />
  );
}

function FormRow({ label, children }) {
  return (
    <div style={{ marginBottom: 12 }}>
      {label && (
        <div style={{
          fontSize: 9, fontWeight: 700, letterSpacing: ".1em", color: "var(--c-muted)",
          textTransform: "uppercase", marginBottom: 5,
        }}>{label}</div>
      )}
      {children}
    </div>
  );
}
