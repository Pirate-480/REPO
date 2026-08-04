import { useEffect, useMemo, useRef, useState } from "react";
import { timelineCommandCapability, timelineMenuCommands } from "../engine/timelineCommands.js";
import Icon from "./icons/Icon.jsx";

function toLocalDateTime(timestamp) {
  const date = new Date(timestamp - new Date().getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
}

function groupCenter(members) {
  const coordinates = members.map(member => member.currentCoords).filter(Array.isArray);
  if (coordinates.length === 0) return ["", ""];
  const totals = coordinates.reduce(
    ([lat, lon], coordinate) => [lat + Number(coordinate[0]), lon + Number(coordinate[1])],
    [0, 0],
  );
  return [(totals[0] / coordinates.length).toFixed(6), (totals[1] / coordinates.length).toFixed(6)];
}

function parseCoordinate(latText, lonText) {
  const coordinate = [Number(latText), Number(lonText)];
  const valid = coordinate.every(Number.isFinite)
    && coordinate[0] >= -90 && coordinate[0] <= 90
    && coordinate[1] >= -180 && coordinate[1] <= 180;
  return valid ? coordinate : null;
}

function parseRoute(routeText) {
  const rows = routeText.split(/[\n;]+/).map(row => row.trim()).filter(Boolean);
  const waypoints = rows.map(row => {
    const [latitude, longitude] = row.split(/[,\s]+/);
    return parseCoordinate(latitude, longitude);
  });
  return waypoints.length > 0 && waypoints.every(Boolean) ? waypoints : null;
}

function commandParameters(commandType, form) {
  if (commandType === "RTB") return {};
  if (commandType === "FOLLOW_ROUTE") {
    const waypoints = parseRoute(form.route);
    return waypoints ? { waypoints } : null;
  }
  const coordinate = parseCoordinate(form.latitude, form.longitude);
  if (commandType === "LOITER") {
    const radiusMeters = Number(form.radius);
    if (!Number.isFinite(radiusMeters) || radiusMeters <= 0) return null;
    return { center: coordinate, radiusMeters };
  }
  return coordinate ? { coordinate } : null;
}

function commandHint(commandType) {
  if (commandType === "FOLLOW_ROUTE") return "One latitude, longitude pair per line.";
  if (commandType === "RTB") return "Uses each UAV's assigned GCS.";
  if (commandType === "LOITER") return "Center is optional; blank uses the current group position.";
  return "Enter the destination in WGS84 latitude / longitude.";
}

export default function TimelineContextMenu({
  x,
  y,
  lane,
  aircraft,
  dispatchAt,
  capabilities,
  onQueue,
  onClose,
}) {
  const [selectedType, setSelectedType] = useState(null);
  const [error, setError] = useState("");
  const rootRef = useRef(null);
  const members = useMemo(() => {
    const ids = new Set(lane.aircraftIds.map(String));
    return aircraft.filter(member => ids.has(String(member.id)));
  }, [aircraft, lane.aircraftIds]);
  const [defaultLatitude, defaultLongitude] = groupCenter(members);
  const [form, setForm] = useState({
    dispatchAt: toLocalDateTime(dispatchAt),
    latitude: defaultLatitude,
    longitude: defaultLongitude,
    radius: "250",
    route: "",
    durationMinutes: "5",
  });

  useEffect(() => {
    const dismissOutside = event => {
      if (rootRef.current && !rootRef.current.contains(event.target)) onClose();
    };
    const dismissOnEscape = event => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", dismissOutside, true);
    window.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("mousedown", dismissOutside, true);
      window.removeEventListener("keydown", dismissOnEscape);
    };
  }, [onClose]);

  const selectedDefinition = selectedType
    ? timelineMenuCommands().find(command => command.commandType === selectedType)
    : null;

  const update = (field, value) => {
    setError("");
    setForm(current => ({ ...current, [field]: value }));
  };

  const submit = () => {
    const parameters = commandParameters(selectedType, form);
    const scheduledAt = new Date(form.dispatchAt).getTime();
    const durationMinutes = Number(form.durationMinutes);
    if (!parameters || !Number.isFinite(scheduledAt)
      || !Number.isFinite(durationMinutes) || durationMinutes <= 0 || durationMinutes > 1440) {
      setError("Complete the required command parameters and schedule time.");
      return;
    }
    onQueue({
      commandType: selectedType,
      taskTypeId: selectedDefinition.taskTypeId,
      aircraftIds: lane.aircraftIds,
      params: parameters,
      dispatchAt: Math.max(Date.now() + 1000, scheduledAt),
      durationMs: durationMinutes * 60_000,
    });
    onClose();
  };

  return (
    <div
      ref={rootRef}
      className="context-menu timeline-context-menu"
      style={{ left: x, top: y }}
      onContextMenu={event => event.preventDefault()}
      onMouseDown={event => event.stopPropagation()}
    >
      <div className="context-menu__header">
        <span>{selectedDefinition ? selectedDefinition.label : `Assign / ${lane.label}`}</span>
        <button type="button" className="context-menu__close" onClick={onClose} aria-label="Close timeline actions">
          <Icon name="close" size={11}/>
        </button>
      </div>

      {!selectedDefinition && timelineMenuCommands().map(definition => {
        const available = definition.phase === 1 && timelineCommandCapability(definition, capabilities);
        const unavailableLabel = definition.phase === 2 ? "Phase 2" : "Unavailable";
        return (
          <button
            type="button"
            key={definition.taskTypeId}
            className="context-menu__item timeline-context-menu__item"
            disabled={!available}
            aria-label={`${definition.code} ${definition.label}${available ? "" : `, ${unavailableLabel}`}`}
            title={available ? "" : definition.phase === 2 ? "Requires Phase 2 backend flight-state support" : "Unavailable on the active command transport"}
            onClick={() => setSelectedType(definition.commandType)}
          >
            <span className="timeline-context-menu__code">{definition.code}</span>
            <span>{definition.label}</span>
            {!available && <small>{unavailableLabel}</small>}
          </button>
        );
      })}

      {selectedDefinition && (
        <div className="context-menu__form timeline-context-menu__form">
          <label>
            <span>Dispatch time</span>
            <input
              className="context-menu__input"
              type="datetime-local"
              value={form.dispatchAt}
              onChange={event => update("dispatchAt", event.target.value)}
            />
          </label>

          <label>
            <span>Expected duration (minutes)</span>
            <input
              className="context-menu__input"
              type="number"
              min="0.02"
              max="1440"
              step="1"
              value={form.durationMinutes}
              onChange={event => update("durationMinutes", event.target.value)}
            />
          </label>

          {selectedType === "FOLLOW_ROUTE" && (
            <label>
              <span>Route coordinates</span>
              <textarea
                className="context-menu__input"
                rows="4"
                placeholder={"41.0123, 29.1234\n41.0180, 29.1420"}
                value={form.route}
                onChange={event => update("route", event.target.value)}
              />
            </label>
          )}

          {["GOTO_POINT", "GOTO_TARGET", "LOITER"].includes(selectedType) && (
            <div className="timeline-context-menu__coordinates">
              <label>
                <span>Latitude</span>
                <input
                  className="context-menu__input"
                  inputMode="decimal"
                  value={form.latitude}
                  onChange={event => update("latitude", event.target.value)}
                />
              </label>
              <label>
                <span>Longitude</span>
                <input
                  className="context-menu__input"
                  inputMode="decimal"
                  value={form.longitude}
                  onChange={event => update("longitude", event.target.value)}
                />
              </label>
            </div>
          )}

          {selectedType === "LOITER" && (
            <label>
              <span>Radius (m)</span>
              <input
                className="context-menu__input"
                type="number"
                min="1"
                step="10"
                value={form.radius}
                onChange={event => update("radius", event.target.value)}
              />
            </label>
          )}

          <p>{commandHint(selectedType)}</p>
          {error && <div className="timeline-context-menu__error">{error}</div>}
          <div className="context-menu__form-actions">
            <button type="button" className="btn" onClick={submit}>Queue</button>
            <button type="button" className="btn" onClick={() => setSelectedType(null)}>Back</button>
          </div>
        </div>
      )}
    </div>
  );
}
