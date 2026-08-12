// components/RouteDetailsPanel.jsx
// Route details — name, per-point editable WGS84 (+ approximate EGM96)
// position, reverse, total length, preflight warnings, save/delete/dispatch.
// Renders as a non-blocking SidebarPopup (not a centered modal): a route is
// opened for editing by clicking it ON THE MAP, where DrawingEditHandlesLayer
// shows its draggable waypoint handles at the same time — a full-screen modal
// backdrop would sit on top of those handles and make them unclickable.
// Defaults to pinned so dragging a handle (a mousedown on the map, outside
// this popup) doesn't count as an "outside click" and close the panel
// mid-drag.
//
// Point coordinates are NEVER mirrored into local state — PointCoordinateList
// always renders straight from `route.coordinates`/`altitudesM`, so a drag on
// the map (or an edit from this very panel) shows up on the other side
// immediately, with no stale copy that a later "Save" could silently revert
// (that used to be a real bug: dragging a waypoint while this panel was open
// left the panel's fields stale, and Save re-committed the stale values,
// undoing the drag). Only `name` is free text with no map-visible effect, so
// it alone stays as a locally-buffered field committed by the Save button —
// every point-level edit (typed+confirmed, pinned-on-map, or Reverse) commits
// straight to the store the moment it happens.

import { useState, useEffect } from "react";
import { HEIGHT_DATUM } from "../config/geodesy.js";
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import { PINPOINT_CAMERA_MODE } from "../config/hudConfig.js";
import {
  DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M,
  DEFAULT_CHECKPOINT_MODE,
  checkpointCaptureRadiusError,
} from "../config/missionConstraints.js";
import { polylineLengthMeters } from "../engine/geometry.js";
import { formatDistanceMeters } from "../engine/formatters.js";
import { useConfirmAction } from "../hooks/useConfirmAction.js";
import CheckpointConstraintFields from "./CheckpointConstraintFields.jsx";
import SidebarPopup from "./SidebarPopup.jsx";
import PointCoordinateList from "./PointCoordinateList.jsx";
import EditReviewControls from "./EditReviewControls.jsx";
import Icon from "./icons/Icon.jsx";

function toPoints(route) {
  const alts = route.properties.altitudesM || [];
  return route.coordinates.map((c, i) => ({ lat: c[0], lng: c[1], altitude: alts[i] ?? 0 }));
}

export default function RouteDetailsPanel({
  route, onSave, onDelete, onClose, selCount = 0, onSendToSelection = () => {}, onRequestPinpoint = () => {}, pinpointActiveRef = null, onCenterPoint = () => {},
  onCenterGeometry = () => {},
  commandEnabled = false,
  onCommandPoint = null,
  preflight = null, sidebarWidth = 208,
  datumMode = DATUM_DISPLAY_MODE.COMBINED,
  pinpointCameraMode = PINPOINT_CAMERA_MODE.CONTEXT,
  reviewMode = false, canUndo = false, canRedo = false, onUndo = () => {}, onRedo = () => {},
  viewer = null,
  showElevation = true,
}) {
  const [name, setName] = useState(route.properties.name || "");
  const [checkpointMode, setCheckpointMode] = useState(
    route.properties.checkpointMode ?? DEFAULT_CHECKPOINT_MODE,
  );
  const [checkpointCaptureRadius, setCheckpointCaptureRadius] = useState(
    String(route.properties.checkpointCaptureRadiusM ?? DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M),
  );
  const [pinned, setPinned] = useState(true);

  useEffect(() => {
    setName(route.properties.name || "");
    setCheckpointMode(route.properties.checkpointMode ?? DEFAULT_CHECKPOINT_MODE);
    setCheckpointCaptureRadius(
      String(route.properties.checkpointCaptureRadiusM ?? DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M),
    );
  }, [route.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const points = toPoints(route);
  const checkpointRadiusError = checkpointCaptureRadiusError(checkpointCaptureRadius);
  const checkpointConstraints = {
    checkpointMode,
    checkpointCaptureRadiusM: Number(checkpointCaptureRadius),
  };

  const commitPoint = (index, next) => {
    onSave(route.id, {
      coordinates: route.coordinates.map((c, i) => i === index ? [next.lat, next.lng] : c),
      properties: {
        altitudesM: points.map((p, i) => i === index ? next.altitude : (p.altitude ?? 0)),
        altitudeDatum: HEIGHT_DATUM.EGM96_MSL,
      },
    });
  };

  const requestPinpoint = (index) => {
    if (pinpointCameraMode === PINPOINT_CAMERA_MODE.FOCUS) onCenterPoint(route.coordinates[index]);
    else onCenterGeometry(route.coordinates);
    onRequestPinpoint(
      (latlng) => commitPoint(index, { ...points[index], lat: latlng[0], lng: latlng[1] }),
      `waypoint ${index + 1}`,
      { type: "route", drawingId: route.id, index },
    );
  };

  const goToPoint = (index) => {
    const coordinate = route.coordinates[index];
    if (selCount > 0 && commandEnabled && onCommandPoint) return onCommandPoint(coordinate);
    return onCenterPoint(coordinate);
  };

  const handleReverse = () => {
    onSave(route.id, {
      coordinates: [...route.coordinates].reverse(),
      properties: { altitudesM: [...(route.properties.altitudesM || [])].reverse() },
    });
  };

  const handleSave = () => {
    if (checkpointRadiusError) return;
    onSave(route.id, { properties: { name, ...checkpointConstraints } });
    onClose();
  };

  // Seçili İHA'ları BU ANKİ rotayla (waypoint'leri her zaman canlı/kaydedilmiş
  // hâliyle — artık paneldeki bekleyen/kaydedilmemiş bir kopya yok) gönderir.
  //
  // onSave is ONLY called here if the checkpoint fields were actually
  // touched — BUG FIX: under Edit Review Mode, onSave routes through
  // useDraftEditSession's applyPatch (MapWindow.jsx), which unconditionally
  // appends to the draft history (and therefore flips hasChanges to true)
  // every time it's called, regardless of whether the patch actually
  // differs from what's already stored. This button used to call onSave
  // UNCONDITIONALLY as a "make sure current constraints are persisted"
  // safety net — so simply opening a Taxi route and immediately clicking
  // "Send Selected UAVs to This Route" (never touching checkpoint mode/
  // radius) still registered as an "edit," popping the Review Changes
  // dialog on close for a route that was never actually modified.
  const handleSendToSelection = () => {
    if (selCount === 0 || checkpointRadiusError) return;
    const constraintsChanged = checkpointMode !== (route.properties.checkpointMode ?? DEFAULT_CHECKPOINT_MODE)
      || Number(checkpointCaptureRadius) !== (route.properties.checkpointCaptureRadiusM ?? DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M);
    if (constraintsChanged) onSave(route.id, { properties: checkpointConstraints });
    // Carry each waypoint's configured ALT MSL (points[i].altitude, already
    // live off route.properties.altitudesM — see toPoints above) alongside
    // its position, as [lat, lng, altitude] — dispatchToBackend's
    // altSpecFromPoint reads index 2 as a real MSL target altitude instead
    // of falling back to its AGL-0 default. Previously this sent bare
    // route.coordinates, silently discarding every altitude the operator
    // configured here (see useBackendTelemetryEngine.js's dispatchToBackend).
    onSendToSelection(points.map(p => [p.lat, p.lng, p.altitude]), checkpointConstraints);
  };

  // onDelete (see MapWindow.jsx's deleteReviewed) already closes the editor
  // itself, unconditionally — it must NOT also call onClose() here, which
  // would route through the review-comparison gate and pop the "Review
  // Changes" modal for a drawing that was just deleted.
  const handleDelete = () => {
    onDelete(route.id);
  };
  const [confirmingDelete, triggerDelete] = useConfirmAction(handleDelete);

  const totalLength = polylineLengthMeters(route.coordinates);

  return (
    <SidebarPopup
      title={<span><Icon name="route" size={11}/> Route Details</span>}
      onClose={onClose}
      pinned={pinned}
      onTogglePin={() => setPinned(p => !p)}
      pinpointActiveRef={pinpointActiveRef}
      sidebarWidth={sidebarWidth}
      topOffset={130}
      width={360}
    >
        <div style={{ padding: 12 }}>
          {reviewMode && <EditReviewControls canUndo={canUndo} canRedo={canRedo} onUndo={onUndo} onRedo={onRedo}/>}
          <FormRow label="Name">
            <input
              value={name} onChange={e => setName(e.target.value)}
              style={inputStyle} placeholder="Route name"
            />
          </FormRow>

          <FormRow label={`Total Length`}>
            <div style={{ fontFamily:"var(--font-mono)", fontSize:13, fontWeight:700, color:"var(--c-accent)" }}>
              {formatDistanceMeters(totalLength)}
            </div>
          </FormRow>

          <FormRow label="Checkpoint constraints">
            <CheckpointConstraintFields
              mode={checkpointMode}
              radius={checkpointCaptureRadius}
              radiusError={checkpointRadiusError}
              onModeChange={setCheckpointMode}
              onRadiusChange={setCheckpointCaptureRadius}
            />
          </FormRow>

          <FormRow>
            <PointCoordinateList
              points={points}
              pointLabel="Waypoint"
              title={`Waypoints (${points.length})`}
              onCommitPoint={commitPoint}
              onRequestPinpoint={requestPinpoint}
              onGoToPoint={goToPoint}
              datumMode={datumMode}
              viewer={viewer}
              showElevation={showElevation}
            />
          </FormRow>

          {preflight && (
            <FormRow label="Preflight">
              {preflight.warnings.length === 0 ? (
                <div style={{ display:"flex", alignItems:"center", gap:6, fontSize:11, color:"var(--c-success)" }}>
                  <Icon name="check" size={12}/> No issues detected
                </div>
              ) : (
                <div style={{ display:"flex", flexDirection:"column", gap:6 }}>
                  {preflight.warnings.map((w, i) => (
                    <div key={i} style={{
                      display:"flex", alignItems:"flex-start", gap:6, padding:"6px 8px", borderRadius:4,
                      border:`1px solid ${w.severity === "danger" ? "var(--c-danger)" : "var(--c-warning)"}`,
                      background: w.severity === "danger" ? "rgba(255,59,48,.08)" : "rgba(232,168,48,.08)",
                    }}>
                      <Icon name="warning" size={12}
                        style={{ color: w.severity === "danger" ? "var(--c-danger)" : "var(--c-warning)", flexShrink:0, marginTop:1 }}/>
                      <div>
                        <div style={{ fontSize:11, fontWeight:700, color: w.severity === "danger" ? "var(--c-danger)" : "var(--c-warning)" }}>
                          {w.label}
                        </div>
                        <div style={{ fontSize:10, color:"var(--c-muted)" }}>{w.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </FormRow>
          )}

          <button className="btn" style={{ width:"100%" }} onClick={handleReverse}>
            <Icon name="reverse" size={14}/> Reverse (1-2-3 → 3-2-1)
          </button>

          <button
            className="btn"
            style={preflight && !preflight.ok
              ? { width:"100%", marginTop:8, background:"rgba(255,59,48,.12)", borderColor:"var(--c-danger)", color:"var(--c-danger)" }
              : { width:"100%", marginTop:8, background:"rgba(74,222,128,.12)", borderColor:"rgba(74,222,128,.4)", color:"var(--c-success)" }}
            onClick={handleSendToSelection}
            disabled={selCount === 0 || Boolean(checkpointRadiusError)}
            title={
              selCount === 0 ? "Select a unit/swarm on the map first"
              : checkpointRadiusError ? checkpointRadiusError
              : preflight && !preflight.ok ? `Send anyway — this route has ${preflight.warnings.filter(w => w.severity === "danger").length} unresolved warning(s)`
              : `Send the selected ${selCount} UAV(s) to this route`
            }
          >
            <Icon name={preflight && !preflight.ok ? "warning" : "plane-send"} size={14}/> Send Selected UAVs to This Route{selCount > 0 ? ` (${selCount})` : ""}
          </button>

          <div style={{ display:"flex", gap:8, marginTop:8 }}>
            <button className="btn" style={{ flex:1 }} onClick={handleSave} disabled={Boolean(checkpointRadiusError)}>Save</button>
            <button className="btn danger" style={{ flex:1 }} onClick={triggerDelete}>{confirmingDelete ? "Confirm Delete?" : "Delete"}</button>
          </div>
        </div>
    </SidebarPopup>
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

const inputStyle = {
  width: "100%", background: "rgba(0,15,40,0.8)", border: "1px solid var(--c-border)",
  borderRadius: 4, color: "var(--c-text)", fontSize: 12, fontFamily: "var(--font-ui)",
  padding: "6px 8px",
};
