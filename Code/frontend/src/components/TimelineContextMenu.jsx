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
  if (commandType === "RTB" || commandType === "LEAVE_SWARM") return {};
  if (commandType === "FOLLOW_ROUTE") {
    const waypoints = parseRoute(form.route);
    return waypoints ? { waypoints } : null;
  }
  if (commandType === "IMMEDIATE_DIVE") {
    // Number("") is 0 (finite!), not NaN — an emptied field must still fail.
    const diveAngleDeg = form.diveAngleDeg === "" ? NaN : Number(form.diveAngleDeg);
    if (!Number.isFinite(diveAngleDeg)) return null;
    const terminalAltitudeM = form.terminalAltitudeM === "" ? null : Number(form.terminalAltitudeM);
    if (terminalAltitudeM != null && !Number.isFinite(terminalAltitudeM)) return null;
    return { diveAngleDeg, terminalAltitudeM };
  }
  if (commandType === "JOIN_SWARM") {
    const targetAircraftId = form.targetAircraftId === "" ? NaN : Number(form.targetAircraftId);
    return Number.isFinite(targetAircraftId) ? { targetAircraftId } : null;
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
  if (commandType === "LEAVE_SWARM") return "Selected aircraft enter a safe holding pattern.";
  if (commandType === "IMMEDIATE_DIVE") return "Terminal altitude is optional; blank uses a default descent relative to each aircraft's own altitude.";
  if (commandType === "JOIN_SWARM") return "Pick any swarm currently in the air; the selected aircraft joins its formation.";
  return "Enter the destination in WGS84 latitude / longitude.";
}

// Taxi/Takeoff/Climb need a drawn multi-point path, which this form's
// lat/lon fields can't collect — scheduling one hands off to the map's draw
// tool instead (see onRequestPathDraw / MapWindow.jsx's scheduledDrawRequest).
const PATH_DRAW_COMMAND_TYPES = new Set(["TAXI", "TAKEOFF", "CLIMB"]);

export default function TimelineContextMenu({
  x,
  y,
  lane,
  aircraft,
  dispatchAt,
  capabilities,
  targets = [],
  markers = [],
  routes = [],
  taxiRoutes = [],
  takeoffRoutes = [],
  climbRoutes = [],
  onQueue,
  onRequestPathDraw,
  onRequestMapTarget,
  onRequestMapMarker,
  onClose,
}) {
  const [selectedType, setSelectedType] = useState(null);
  const [error, setError] = useState("");
  const [selectedLocationId, setSelectedLocationId] = useState("");
  const [selectedPathRouteId, setSelectedPathRouteId] = useState("");
  const [leaveConfirmed, setLeaveConfirmed] = useState(false);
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
    diveAngleDeg: "45",
    terminalAltitudeM: "",
    targetAircraftId: "",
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

  // Which already-drawn map paths a path-draw command type may pick from —
  // segregated by commandType the same way RouteDrawLayer.jsx/useRouteTool.js
  // keep Taxi/Takeoff/Climb paths visually and functionally distinct from a
  // plain Follow-Route (different validation/styling).
  const pathRoutesByType = { TAXI: taxiRoutes, TAKEOFF: takeoffRoutes, CLIMB: climbRoutes };
  const availablePathRoutes = pathRoutesByType[selectedType] ?? [];
  const selectedPathRoute = availablePathRoutes.find(route => String(route.id) === selectedPathRouteId);

  const update = (field, value) => {
    setError("");
    setForm(current => ({ ...current, [field]: value }));
  };

  // GOTO_TARGET and GOTO_MARKER are the same "pick a point already placed on
  // the map" picker over two different drawingStore entity types (see
  // MapWindow.jsx's targetTool/marker plumbing) — selectedType decides which
  // list/kind is active, everything else is shared.
  const locationKind = selectedType === "GOTO_TARGET" ? "target"
    : selectedType === "GOTO_MARKER" ? "marker" : null;
  const locations = locationKind === "target" ? targets : locationKind === "marker" ? markers : [];

  const selectLocation = value => {
    if (value === "__add__") {
      if (locationKind === "target") onRequestMapTarget?.();
      else onRequestMapMarker?.();
      onClose();
      return;
    }
    setSelectedLocationId(value);
    const location = locations.find(item => String(item.id) === value);
    if (Array.isArray(location?.coordinates)) {
      setForm(current => ({ ...current, latitude: String(location.coordinates[0]), longitude: String(location.coordinates[1]) }));
    }
  };

  const submit = () => {
    if (selectedType === "LEAVE_SWARM" && !leaveConfirmed) {
      setError("Confirm that the selected UAV will leave its swarm.");
      return;
    }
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
      // A command's true scope is "swarm" only when queued from the swarm's
      // own parent lane — an individual aircraft's lane (nested under an
      // expanded swarm) carries lane.swarmId too, but only for its color
      // swatch, and must never leak it into the command's scope.
      swarmId: lane.type === "swarm" ? (lane.swarmId ?? null) : null,
      params: parameters,
      dispatchAt: Math.max(Date.now() + 1000, scheduledAt),
      durationMs: durationMinutes * 60_000,
    });
    onClose();
  };

  // existingWaypoints (from a route picked in the dropdown below) skips the
  // live map-drawing step — MapWindow.jsx's handleRequestPathDraw recognizes
  // it and feeds the route's own coordinates directly into the same
  // pending-points/modal flow a fresh drawing would have produced.
  const requestDraw = (existingWaypoints = null) => {
    const scheduledAt = new Date(form.dispatchAt).getTime();
    const durationMinutes = Number(form.durationMinutes);
    if (!Number.isFinite(scheduledAt) || !Number.isFinite(durationMinutes) || durationMinutes <= 0 || durationMinutes > 1440) {
      setError("Set a valid schedule time and duration before drawing.");
      return;
    }
    const request = {
      commandType: selectedType,
      taskTypeId: selectedDefinition.taskTypeId,
      lane,
      dispatchAt: Math.max(Date.now() + 1000, scheduledAt),
      durationMs: durationMinutes * 60_000,
    };
    onRequestPathDraw(existingWaypoints ? { ...request, existingWaypoints } : request);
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
        // All 12 commands are schedulable now (backend flight-state legality
        // checking, see kinematik/flight_state.py, makes it safe to claim/
        // dispatch any of them at an unknown future time) — "available" is
        // purely a capability/transport gate now, not a phase gate.
        const available = timelineCommandCapability(definition, capabilities);
        return (
          <button
            type="button"
            key={definition.taskTypeId}
            className="context-menu__item timeline-context-menu__item"
            disabled={!available}
            aria-label={`${definition.code} ${definition.label}${available ? "" : ", Unavailable"}`}
            title={available ? "" : "Unavailable on the active command transport"}
            onClick={() => setSelectedType(definition.commandType)}
          >
            <span className="timeline-context-menu__code">{definition.code}</span>
            <span>{definition.label}</span>
            {!available && <small>Unavailable</small>}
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

          {PATH_DRAW_COMMAND_TYPES.has(selectedType) ? (
            <>
              <p>
                {selectedDefinition.label} needs a path — pick one already drawn on the map, or
                draw a new one. It will be scheduled for the time above, not sent immediately.
              </p>
              <label>
                <span>Existing route on the map</span>
                <select
                  className="context-menu__input"
                  value={selectedPathRouteId}
                  onChange={event => setSelectedPathRouteId(event.target.value)}
                >
                  <option value="">— None, draw a new path —</option>
                  {availablePathRoutes.map(route => (
                    <option key={route.id} value={route.id}>
                      {route.properties?.name || `Route ${route.id}`}
                    </option>
                  ))}
                </select>
              </label>
              {error && <div className="timeline-context-menu__error">{error}</div>}
              <div className="context-menu__form-actions">
                {selectedPathRoute ? (
                  <button type="button" className="btn" onClick={() => requestDraw(selectedPathRoute.coordinates)}>
                    Use selected route
                  </button>
                ) : (
                  <button type="button" className="btn" onClick={() => requestDraw()}>Draw path on map…</button>
                )}
                <button type="button" className="btn" onClick={() => { setSelectedPathRouteId(""); setSelectedType(null); }}>Back</button>
              </div>
            </>
          ) : (
            <>
              {selectedType === "FOLLOW_ROUTE" && (
                <>
                  <label>
                    <span>Existing route on the map</span>
                    <select
                      className="context-menu__input"
                      value=""
                      onChange={event => {
                        const route = routes.find(item => String(item.id) === event.target.value);
                        if (Array.isArray(route?.coordinates)) {
                          update("route", route.coordinates.map(([lat, lon]) => `${lat}, ${lon}`).join("\n"));
                        }
                      }}
                    >
                      <option value="">— Pick a route drawn on the map —</option>
                      {routes.map(route => (
                        <option key={route.id} value={route.id}>
                          {route.properties?.name || `Route ${route.id}`}
                        </option>
                      ))}
                    </select>
                  </label>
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
                </>
              )}

              {["GOTO_POINT", "GOTO_TARGET", "GOTO_MARKER", "LOITER"].includes(selectedType) && (
                <>
                  {locationKind && (
                    <label>
                      <span>Map {locationKind}</span>
                      <select
                        className="context-menu__input"
                        value={selectedLocationId}
                        onChange={event => selectLocation(event.target.value)}
                      >
                        <option value="">— Select {locationKind} —</option>
                        {locations.map(location => (
                          <option key={location.id} value={location.id}>
                            {location.properties?.name || location.properties?.label || String(location.id)}
                          </option>
                        ))}
                        {/* Markers have no "arm a mode, click to place" flow
                            like targets do (see MapCommandPanel.jsx —
                            they're only created from its own map right-click
                            menu at an already-clicked point) — only offer
                            this shortcut where onRequestMap{Target,Marker}
                            actually has something to arm. */}
                        {(locationKind === "target" ? onRequestMapTarget : onRequestMapMarker) && (
                          <option value="__add__">+ Add {locationKind} on map</option>
                        )}
                      </select>
                    </label>
                  )}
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
                </>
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

              {selectedType === "IMMEDIATE_DIVE" && (
                <>
                  <label>
                    <span>Dive angle (degrees)</span>
                    <input
                      className="context-menu__input"
                      type="number"
                      min="20"
                      max="80"
                      step="1"
                      value={form.diveAngleDeg}
                      onChange={event => update("diveAngleDeg", event.target.value)}
                    />
                  </label>
                  <label>
                    <span>Terminal altitude (m MSL, optional)</span>
                    <input
                      className="context-menu__input"
                      type="number"
                      value={form.terminalAltitudeM}
                      onChange={event => update("terminalAltitudeM", event.target.value)}
                    />
                  </label>
                </>
              )}

              {selectedType === "JOIN_SWARM" && (
                <label>
                  <span>Swarm to join</span>
                  <select
                    className="context-menu__input"
                    value={form.targetAircraftId}
                    onChange={event => update("targetAircraftId", event.target.value)}
                  >
                    <option value="">— Select swarm —</option>
                    {[...new Map(
                      aircraft
                        .filter(member => member.swarmId != null && !lane.aircraftIds.map(String).includes(String(member.id)))
                        .map(member => [String(member.swarmId), member]),
                    ).values()].map(member => (
                      <option key={member.swarmId} value={member.id}>
                        SWARM-{member.swarmId} ({member.name || `UAV-${member.id}`})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {selectedType === "LEAVE_SWARM" && (
                <label className="timeline-context-menu__confirm">
                  <input
                    type="checkbox"
                    checked={leaveConfirmed}
                    onChange={event => setLeaveConfirmed(event.target.checked)}
                  />
                  <span>I confirm: remove this UAV from its swarm and show it as an individual timeline lane.</span>
                </label>
              )}

              <p>{commandHint(selectedType)}</p>
              {error && <div className="timeline-context-menu__error">{error}</div>}
              <div className="context-menu__form-actions">
                <button type="button" className="btn" onClick={submit}>Queue</button>
                <button type="button" className="btn" onClick={() => setSelectedType(null)}>Back</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
