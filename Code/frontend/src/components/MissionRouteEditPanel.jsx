// components/MissionRouteEditPanel.jsx
// Waypoint CRUD (insert/delete/reorder/edit) for an ALREADY-DISPATCHED,
// in-flight mission — distinct from RouteDetailsPanel.jsx, which edits a
// PRE-dispatch drawn route and commits every point edit straight through to
// drawingStore immediately. There's no backing store entity here (a live
// mission is not a drawing) and no live map-drag-handle forcing instant
// reflection, so this panel buffers all edits in local state until the
// operator explicitly hits "Apply to Mission" — committing per-keystroke
// would mean spamming POST /plan and flickering the aircraft's route on
// every edit.
//
// Points carry no altitude: useBackendTelemetryEngine.js's dispatchToBackend
// always sends every via-point (and, outside an orbit, the goal too) as
// alt=0/alt_reference=AGL regardless of what's set client-side — the SAME is
// already true for pre-dispatch route drawings (RouteDetailsPanel's own
// altitude fields are cosmetic for this exact reason). Exposing an altitude
// control here would silently do nothing, so it's left off (showAltitude=false).
import { useState } from "react";
import {
  DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M,
  DEFAULT_CHECKPOINT_MODE,
  checkpointCaptureRadiusError,
} from "../config/missionConstraints.js";
import CheckpointConstraintFields from "./CheckpointConstraintFields.jsx";
import PointCoordinateList from "./PointCoordinateList.jsx";
import SidebarPopup from "./SidebarPopup.jsx";
import Icon from "./icons/Icon.jsx";

let nextPointKey = 1;
function makePoint(lat, lng) {
  return { id: nextPointKey++, lat, lng, altitude: 0 };
}

function pointsFromMission(rawPoints) {
  return (rawPoints || []).map(([lat, lng]) => makePoint(lat, lng));
}

export default function MissionRouteEditPanel({
  mission, // { localKey, aircraftIds, formationMode, points, missionConstraints }
  onApply, // (points: [[lat,lon], ...], missionConstraints) => Promise<{ok, error?}>
  onClose,
  sidebarWidth = 208,
}) {
  const [points, setPoints] = useState(() => pointsFromMission(mission.points));
  const [checkpointMode, setCheckpointMode] = useState(
    mission.missionConstraints?.checkpointMode ?? DEFAULT_CHECKPOINT_MODE,
  );
  const [checkpointCaptureRadius, setCheckpointCaptureRadius] = useState(
    String(
      mission.missionConstraints?.checkpointCaptureRadiusM
      ?? DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M,
    ),
  );
  const [pinned, setPinned] = useState(true);
  const [applying, setApplying] = useState(false);
  const checkpointRadiusError = checkpointCaptureRadiusError(checkpointCaptureRadius);

  const commitPoint = (index, next) => {
    setPoints(current => current.map((p, i) => (i === index ? { ...p, lat: next.lat, lng: next.lng } : p)));
  };

  const insertPoint = (afterIndex) => {
    setPoints(current => {
      const a = current[afterIndex];
      const b = current[afterIndex + 1] ?? a;
      const next = [...current];
      next.splice(afterIndex + 1, 0, makePoint((a.lat + b.lat) / 2, (a.lng + b.lng) / 2));
      return next;
    });
  };

  const deletePoint = (index) => {
    setPoints(current => (current.length <= 1 ? current : current.filter((_, i) => i !== index)));
  };

  const movePoint = (index, direction) => {
    setPoints(current => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const dirty = points.length !== mission.points.length
    || points.some((p, i) => {
      const original = mission.points[i];
      return !original || p.lat !== original[0] || p.lng !== original[1];
    });
  const constraintsDirty = checkpointMode !== (
    mission.missionConstraints?.checkpointMode ?? DEFAULT_CHECKPOINT_MODE
  ) || Number(checkpointCaptureRadius) !== (
    mission.missionConstraints?.checkpointCaptureRadiusM
    ?? DEFAULT_CHECKPOINT_CAPTURE_RADIUS_M
  );

  const handleApply = async () => {
    if (points.length === 0 || applying || checkpointRadiusError) return;
    setApplying(true);
    const result = await onApply(
      points.map(p => [p.lat, p.lng]),
      {
        ...mission.missionConstraints,
        checkpointMode,
        checkpointCaptureRadiusM: Number(checkpointCaptureRadius),
      },
    );
    setApplying(false);
    if (result?.ok !== false) onClose();
  };

  return (
    <SidebarPopup
      title={<span><Icon name="route" size={11}/> Edit Mission Route</span>}
      onClose={onClose}
      pinned={pinned}
      onTogglePin={() => setPinned(p => !p)}
      sidebarWidth={sidebarWidth}
      topOffset={130}
      width={360}
    >
      <div style={{ padding: 12 }}>
        <div style={{ fontSize: 11, color: "var(--c-muted)", marginBottom: 10, lineHeight: 1.4 }}>
          Editing the shared route for {mission.aircraftIds.size} aircraft. Applying re-plans
          the mission from its current position as a fresh dispatch — this editor closes once
          it's acknowledged.
        </div>

        <PointCoordinateList
          points={points}
          pointLabel="Waypoint"
          title={`Waypoints (${points.length})`}
          onCommitPoint={commitPoint}
          onInsertPoint={insertPoint}
          onDeletePoint={deletePoint}
          onMovePoint={movePoint}
          showAltitude={false}
        />

        <div style={{ marginTop: 12 }}>
          <CheckpointConstraintFields
            mode={checkpointMode}
            radius={checkpointCaptureRadius}
            radiusError={checkpointRadiusError}
            onModeChange={setCheckpointMode}
            onRadiusChange={setCheckpointCaptureRadius}
          />
        </div>

        <button
          type="button"
          className="btn"
          style={dirty
            ? { width: "100%", marginTop: 8, background: "rgba(74,222,128,.12)", borderColor: "rgba(74,222,128,.4)", color: "var(--c-success)" }
            : { width: "100%", marginTop: 8 }}
          onClick={handleApply}
          disabled={(!dirty && !constraintsDirty) || applying || points.length === 0 || Boolean(checkpointRadiusError)}
          title={checkpointRadiusError || (!dirty && !constraintsDirty ? "No route or checkpoint changes to apply" : "Re-dispatch the mission with this edited route")}
        >
          <Icon name="plane-send" size={14}/> {applying ? "Applying…" : "Apply to Mission"}
        </button>
        <button type="button" className="btn" style={{ width: "100%", marginTop: 8 }} onClick={onClose}>
          Cancel
        </button>
      </div>
    </SidebarPopup>
  );
}
