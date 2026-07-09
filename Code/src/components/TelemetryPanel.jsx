import { useMemo, useState } from "react";
import { SWARM_META } from "../engine/mockTelemetry.js";
import {
  distanceAndEta,
  estimatedRangeMeters,
  formatDistanceMeters,
  formatEtaSeconds,
  remainingFlightTimeHours,
} from "../engine/telemetryMath.js";

// Selected-UAV summary/telemetry panel (PRD Issue #29). Reads the same
// throttled snapshot regardless of how the UAV was selected (map click,
// circular drag-select) — there is only one selection source in this
// codebase (hooks/useSelection.js), so "same data model regardless of
// selection source" falls out for free rather than needing to be enforced
// here.
//
// Every field is either read directly off the simulated UAV object or
// derived from it via engine/telemetryMath.js — none of it is live/real
// data. Fuel, wind, and center-of-gravity are explicitly simulated inputs
// (see Docs/week02/phase-a-plan.md §4); this panel labels them as such
// rather than presenting them as verified telemetry.
export default function TelemetryPanel({ fleet, selectedIds, targets, markers, onCenterUav, diveEnabled, onToggleDive }) {
  const [referenceId, setReferenceId] = useState("HOME");

  const ac = selectedIds.size === 1 ? fleet.find((a) => selectedIds.has(a.id)) : null;

  // UAV-003e: "any marker or target" — both lists share the same drawingStore
  // id space, so a plain lookup-by-id later (referenceTarget/referenceMarker
  // below) can't collide between the two types.
  const referenceOptions = useMemo(
    () => [
      { id: "HOME", name: "Home reference" },
      ...targets.map((t) => ({ id: t.id, name: `Target: ${t.properties?.name || "Target"}` })),
      ...(markers ?? []).map((m) => ({ id: m.id, name: `Marker: ${m.properties?.name || "Marker"}` })),
    ],
    [targets, markers]
  );

  if (!ac) {
    return (
      <div className="telemetry-panel">
        <div className="telemetry-panel__title">UAV TELEMETRY</div>
        <div className="telemetry-panel__hint">Select exactly one UAV to view its telemetry.</div>
      </div>
    );
  }

  const swarmName = SWARM_META[ac.swarmId]?.name ?? `Swarm ${ac.swarmId}`;
  const rangeMeters = estimatedRangeMeters(ac.fuel, ac.speed);
  const flightTimeHours = remainingFlightTimeHours(ac.fuel);

  // Falls back through targets then markers; if the selected reference was
  // deleted since being chosen, both lookups miss and referencePoint is
  // null — distanceAndEta already renders that as "—" rather than throwing
  // or showing a stale value, so a deleted marker/target can't break the panel.
  const selectedReference =
    referenceId === "HOME"
      ? null
      : targets.find((t) => t.id === referenceId) ?? (markers ?? []).find((m) => m.id === referenceId);
  const referencePoint = referenceId === "HOME" ? ac.homeReference : selectedReference?.coordinates ?? null;
  const { distanceMeters: refDistance, etaSeconds: refEta } = distanceAndEta([ac.lat, ac.lon], referencePoint, ac.speed);
  const { distanceMeters: homeDistance } = distanceAndEta([ac.lat, ac.lon], ac.homeReference, ac.speed);

  const freshnessMs = Date.now() - ac.lastUpdatedAt;
  const alerts = [...(ac.faults ?? []), ...(ac.alarms ?? [])];

  return (
    <div className="telemetry-panel">
      <div className="telemetry-panel__title">UAV TELEMETRY — {ac.tail}</div>

      <div className="telemetry-panel__row">
        <span>Swarm</span>
        <span>{swarmName}</span>
      </div>
      <div className="telemetry-panel__row">
        <span>Speed</span>
        <span>{ac.speed.toFixed(1)} m/s</span>
      </div>
      <div className="telemetry-panel__row">
        <span>Altitude</span>
        <span>{Math.round(ac.alt)} m</span>
      </div>
      <div className="telemetry-panel__row">
        <span>Position</span>
        <span>
          {ac.lat.toFixed(5)}°, {ac.lon.toFixed(5)}°
        </span>
      </div>
      <div className="telemetry-panel__row">
        <span>Fuel (simulated)</span>
        <span>{ac.fuel.remainingPct.toFixed(1)}%</span>
      </div>
      <div className="telemetry-panel__row">
        <span>Flight time remaining</span>
        <span>{flightTimeHours != null ? `${flightTimeHours.toFixed(2)} h` : "—"}</span>
      </div>
      <div className="telemetry-panel__row">
        <span>Estimated range (simulated)</span>
        <span>{formatDistanceMeters(rangeMeters)}</span>
      </div>
      <div className="telemetry-panel__row">
        <span>Wind (simulated)</span>
        <span>
          {Math.round(ac.wind.directionDeg)}° @ {ac.wind.speedMps.toFixed(1)} m/s
        </span>
      </div>
      <div className="telemetry-panel__row">
        <span>Distance to home</span>
        <span>{formatDistanceMeters(homeDistance)}</span>
      </div>
      <label className="telemetry-panel__row telemetry-panel__row--select">
        <span>Reference</span>
        <select value={referenceId} onChange={(e) => setReferenceId(e.target.value)}>
          {referenceOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </label>
      <div className="telemetry-panel__row">
        <span>Distance / ETA to reference</span>
        <span>
          {formatDistanceMeters(refDistance)} / {formatEtaSeconds(refEta)}
        </span>
      </div>
      <div className="telemetry-panel__row">
        <span>Center of gravity (simulated)</span>
        <span>
          lon {ac.centerOfGravity.longitudinalPct.toFixed(1)}% / lat {ac.centerOfGravity.lateralPct.toFixed(1)}%
        </span>
      </div>
      <div className="telemetry-panel__row">
        <span>Telemetry freshness</span>
        <span>{freshnessMs < 1000 ? "live" : `${(freshnessMs / 1000).toFixed(1)}s ago`}</span>
      </div>

      <div className="telemetry-panel__alerts">
        {alerts.length === 0 ? (
          <div className="telemetry-panel__alerts-empty">No active alarms or faults.</div>
        ) : (
          alerts.map((a, i) => (
            <div key={i} className={`telemetry-panel__alert telemetry-panel__alert--${a.severity.toLowerCase()}`}>
              <span className="telemetry-panel__alert-type">{a.type}</span>
              <span>{a.message}</span>
            </div>
          ))
        )}
      </div>

      <div className="telemetry-panel__actions">
        <button className="btn btn--ghost" onClick={() => onCenterUav(ac)}>
          Center UAV
        </button>
        <button
          className={`btn btn--ghost ${diveEnabled ? "btn--ghost-active" : ""}`}
          onClick={onToggleDive}
          title="Toggle a 25° simulated dive projection from this UAV's current heading"
        >
          {diveEnabled ? "Hide Dive Projection" : "Show Dive Projection"}
        </button>
      </div>
    </div>
  );
}
