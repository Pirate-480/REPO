import Icon from "./icons/Icon.jsx";

function formatTimestamp(timestamp) {
  if (!Number.isFinite(timestamp)) return "Not started";
  const formatted = new Date(timestamp).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
  return `${formatted}Z`;
}

function formatDuration(command, now) {
  const start = command.startedAt ?? command.issuedAt;
  const end = command.completedAt ?? (command.status === "EXECUTING" ? now : null);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    const expectedSeconds = Number(command.durationMs) / 1000;
    if (!Number.isFinite(expectedSeconds)) return "Pending";
    return expectedSeconds < 60
      ? `${Math.round(expectedSeconds)} sec expected`
      : `${Math.round(expectedSeconds / 60)} min expected`;
  }
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes} min ${remainder} sec`;
}

function assignedNames(command, aircraftById) {
  return command.aircraftIds
    .map(id => aircraftById.get(String(id))?.name ?? `UAV-${id}`)
    .join(", ");
}

function parameterSummary(command) {
  const params = command.params ?? {};
  if (command.commandType === "LOITER") {
    const radius = params.radiusMeters ?? params.orbit_radius_m;
    return radius ? `${Math.round(radius)} m radius` : "Current-position loiter";
  }
  if (command.commandType === "FOLLOW_ROUTE") {
    const count = params.waypoints?.length ?? 0;
    return `${count} waypoint${count === 1 ? "" : "s"}`;
  }
  const coordinate = params.coordinate ?? params.goal;
  if (Array.isArray(coordinate)) {
    const latitude = Number(coordinate[0]);
    const longitude = Number(coordinate[1]);
    if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
      return `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
    }
  }
  if (coordinate?.lat != null && coordinate?.lon != null) {
    return `${Number(coordinate.lat).toFixed(5)}, ${Number(coordinate.lon).toFixed(5)}`;
  }
  return params.formation ? `Formation ${params.formation}` : "No additional parameters";
}

export default function CommandDetailPanel({
  command,
  aircraftById,
  now,
  onDuplicate,
  onDelete,
  onClose,
}) {
  if (!command) {
    return (
      <aside className="command-detail command-detail--empty">
        <Icon name="expander" size={20}/>
        <strong>Select a command</strong>
        <span>Inspect timing, assignment, and backend execution state.</span>
      </aside>
    );
  }

  const editableTask = command.origin === "task" && ["QUEUED", "READY", "WAITING"].includes(command.status);
  return (
    <aside className="command-detail">
      <div className="command-detail__header">
        <div>
          <span className="command-detail__eyebrow">{command.code} / COMMAND</span>
          <h3>{command.label}</h3>
          <small>{command.id}</small>
        </div>
        <button type="button" onClick={onClose} aria-label="Close command details">
          <Icon name="close" size={13}/>
        </button>
      </div>

      <div className={`command-detail__status is-${String(command.status).toLowerCase()}`}>
        <span>Status</span>
        <strong>{command.status}</strong>
      </div>

      <dl className="command-detail__facts">
        <div>
          <dt>Assigned</dt>
          <dd>{assignedNames(command, aircraftById)}</dd>
        </div>
        <div>
          <dt>Scheduled</dt>
          <dd>{formatTimestamp(command.issuedAt)}</dd>
        </div>
        <div>
          <dt>Started</dt>
          <dd>{formatTimestamp(command.startedAt)}</dd>
        </div>
        <div>
          <dt>Duration</dt>
          <dd>{formatDuration(command, now)}</dd>
        </div>
        <div>
          <dt>Ended</dt>
          <dd>{formatTimestamp(command.completedAt)}</dd>
        </div>
        <div>
          <dt>Parameters</dt>
          <dd>{parameterSummary(command)}</dd>
        </div>
        {command.missionId && (
          <div>
            <dt>Mission</dt>
            <dd>{command.missionId}</dd>
          </div>
        )}
        {command.status === "WAITING" && command.waitReason && (
          <div>
            <dt>Waiting on</dt>
            <dd>{command.waitReason}</dd>
          </div>
        )}
      </dl>

      {command.error && <div className="command-detail__error">{command.error}</div>}
      {command.result && (
        <div className="command-detail__result">
          Result: {command.result.acknowledged ? "acknowledged" : command.result.ok ? "accepted" : "recorded"}
        </div>
      )}

      <div className="command-detail__actions">
        <button type="button" onClick={() => onDuplicate(command)}>
          <Icon name="plus" size={12}/> Duplicate
        </button>
        <button
          type="button"
          className="is-danger"
          disabled={!editableTask}
          title={editableTask ? "Cancel this scheduled task" : "Executing and historical commands are immutable operational records."}
          onClick={() => onDelete(command)}
        >
          <Icon name="trash" size={12}/> Cancel
        </button>
      </div>
      {!editableTask && (
        <p className="command-detail__note">
          Executing and historical commands are immutable operational records. Issue RTB or a superseding command instead.
        </p>
      )}
    </aside>
  );
}
