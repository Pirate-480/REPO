// components/UnitDetailsPanel.jsx
// Right-side panel content — telemetry for the selected unit(s).
// Single selection: full metric card.
// Multi selection: swarm summary + a picker into one full card at a time.

import { useState } from "react";
import {
  RTB_BATTERY_THRESHOLD, LOW_SIGNAL_THRESHOLD, RISK_LEVELS,
} from "../services/TelemetryData.js";
import { getSwarmColor } from "../engine/swarmColors.js";
import { flightPhaseLabel } from "../engine/fleetReconciliation.js";
import { operatorMslToEllipsoidMeters } from "../engine/verticalDatum.js";
import { barometerReading } from "../engine/barometer.js";
import { DATUM_DISPLAY_MODE } from "../config/geodesy.js";
import { feetToMeters, metersToFeet } from "../engine/units.js";
import DisclosureSection from "./DisclosureSection.jsx";
import Icon from "./icons/Icon.jsx";
import { useTerrainHeight } from "../hooks/useTerrainHeight.js";

// targets/markers: drawingStore's type==="target"/"marker" drawings — feed the
// "Marker/Target Distance" dropdown.
// weatherRef: the latest wind data reported by the telemetry source.
// onCenterAircraft([lat,lng]) / onOpenSwapModal(aircraftId): actions from MapWindow.
export default function UnitDetailsPanel({
  displayData, missions = [], targets = [], markers = [],
  weatherRef, onCenterAircraft = () => {}, onOpenSwapModal = () => {},
  followAircraftId = null, onToggleFollow = () => {},
  viewer = null, barometer = {}, datumMode = DATUM_DISPLAY_MODE.COMBINED,
}) {
  // Read ac.selected directly from displayData — avoids a Set-lookup lag.
  const selected = displayData.filter(a => a.selected);
  const count    = selected.length;
  if (count === 0) return null;

  const single = count === 1 ? selected[0] : null;
  const cardProps = {
    missions, targets, markers, weatherRef, onCenterAircraft, onOpenSwapModal,
    followAircraftId, onToggleFollow, viewer, barometer, datumMode,
  };

  return (
    <div className="telemetry-panel">
      {single ? (
        <AircraftCard ac={single} {...cardProps}/>
      ) : (
        <MultiSummary aircraft={selected} {...cardProps}/>
      )}
    </div>
  );
}

// Rough euclidean-degree distance converted to km (1° ≈ 111km) — same formula as geoDist
function distKm(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  const lat1 = a[0] * Math.PI / 180;
  const lat2 = b[0] * Math.PI / 180;
  const dLat = lat2 - lat1;
  const dLon = (b[1] - a[1]) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

// Formats seconds as "Xm Ys" — same logic as DivePredictionLayer.jsx, kept
// local since it's not large enough to warrant sharing between the two files.
function formatEta(seconds) {
  if (!Number.isFinite(seconds)) return null;
  const s = Math.round(seconds);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

function formatTelemetryNumber(value, digits = 0) {
  return Number.isFinite(value)
    ? Number(value).toLocaleString(undefined, { maximumFractionDigits: digits })
    : null;
}

// Same order/codes as RouteOptimizer.js's WIND_DIRS (N=0°, clockwise in 45° steps)
const WIND_DIR_DEGREES = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };

// ── Full telemetry card for one aircraft ──────────────────────
// Used both for a single selection and for each row of a multi-selection
// (same complete data either way) — every selected aircraft's data stays
// reachable, not flattened into a summary table.
function AircraftCard({
  ac, missions, targets, markers, weatherRef, onCenterAircraft, onOpenSwapModal,
  followAircraftId = null, onToggleFollow = () => {}, viewer = null, barometer = {}, datumMode = DATUM_DISPLAY_MODE.COMBINED,
  title = "Active Telemetry",
}) {
  const [distTargetKey, setDistTargetKey] = useState("");
  const [activeTab, setActiveTab] = useState("flight");
  const terrainSample = useTerrainHeight(viewer, ac.currentCoords);

  const batClass = Number.isFinite(ac.battery)
    ? ac.battery < RTB_BATTERY_THRESHOLD ? "crit" : ac.battery < 25 ? "warn" : ""
    : "";
  const fuelClass = Number.isFinite(ac.fuel)
    ? ac.fuel < 15 ? "crit" : ac.fuel < 30 ? "warn" : ""
    : "";
  const sigClass = Number.isFinite(ac.signalStrength)
    ? ac.signalStrength < LOW_SIGNAL_THRESHOLD ? "crit" : ac.signalStrength < 50 ? "warn" : "good"
    : "";
  // flightPhaseLabel reflects the backend's real flight_state.py phase (and
  // active command, for RTB) when available; falls back to the old moving/
  // rtb heuristic for engines that never track a real phase (mock/MAVLink).
  const status   = ac.geofenceAlert  ? "GEOFENCE BREACH"
                 : ac.collisionAlert ? "COLLISION RISK"
                 : flightPhaseLabel(ac) ?? (ac.rtb ? "RETURNING TO BASE" : ac.moving ? "EN ROUTE" : "IDLE");

  const activeMission = missions.find(m => m.status === "ACTIVE" && m.aircraftIds.includes(ac.id));
  const activeWaypoint = activeMission?.activeWaypoint?.coordinate ?? null;
  const crossTrack = ac.navigation?.crossTrackErrorMeters;
  const routeProgress = ac.navigation?.progress;

  const distanceOptions = [
    ...targets.map(t => ({ key: `target-${t.id}`, label: t.properties?.name || "Target", coordinates: t.coordinates })),
    ...markers.map(m => ({ key: `marker-${m.id}`, label: m.properties?.label || "Marker", coordinates: m.coordinates })),
  ];
  const selectedDistTarget = distanceOptions.find(o => o.key === distTargetKey) || null;

  const wind = weatherRef?.current;
  const windDeg = wind ? (wind.degree ?? (wind.dir != null ? WIND_DIR_DEGREES[wind.dir] : null)) : null;
  const windDirLabel = wind?.dir ?? null;

  const riskScore = Number.isFinite(ac.riskScore) ? ac.riskScore : null;
  const riskLevel = riskScore == null ? null : RISK_LEVELS[ac.riskLevel] ?? RISK_LEVELS.NONE;
  const altitudeMslFt = Number.isFinite(ac.altitudeMslFt)
    ? ac.altitudeMslFt
    : Number.isFinite(ac.altitude) ? ac.altitude : null;
  const altitudeMslM = altitudeMslFt == null ? null : feetToMeters(altitudeMslFt);
  const convertedEllipsoidM = altitudeMslM == null
    ? null
    : operatorMslToEllipsoidMeters(altitudeMslM, ac.currentCoords[0], ac.currentCoords[1]);
  const altitudeEllipsoidFt = Number.isFinite(ac.altitudeEllipsoidFt)
    ? ac.altitudeEllipsoidFt
    : Number.isFinite(convertedEllipsoidM) ? metersToFeet(convertedEllipsoidM) : null;
  const terrainMslM = terrainSample?.orthometricHeightMeters;
  const altitudeAglFt = Number.isFinite(terrainMslM) && altitudeMslM != null
    ? Math.max(0, metersToFeet(altitudeMslM - terrainMslM))
    : null;
  const baro = altitudeMslFt == null ? null : barometerReading(altitudeMslFt, barometer);

  const hasAlert = ac.geofenceAlert || ac.collisionAlert;
  const alertParts = [];
  if (ac.geofenceAlert) alertParts.push("Geofence Breach");
  if (ac.collisionAlert) alertParts.push("Collision Risk");

  return (
    <>
      {title && <div className="telemetry-panel__title telemetry-panel__title--root">{title}</div>}
      <div className="unit-identity">
        <div className="unit-identity__main">
          <div className="telemetry-panel__name">{ac.name}</div>
          <div className="unit-identity__tail">{ac.tailNumber}</div>
        </div>
        <span className={`popup-badge ${ac.rtb?"rtb":ac.moving?"moving":"idle"}`}>
          {status}
        </span>
      </div>

      <TelemetryTabs activeTab={activeTab} onTabChange={setActiveTab}/>

      {activeTab === "flight" && <TelemetrySection title="Primary Flight Data" compact>
        <div className="telemetry-panel__grid">
          <Metric label="Speed"    value={ac.speed}                  unit=" km/h"/>
          <Metric
            label={datumMode === DATUM_DISPLAY_MODE.WGS84 ? "Altitude WGS84" : "Altitude MSL"}
            value={datumMode === DATUM_DISPLAY_MODE.WGS84
              ? formatTelemetryNumber(altitudeEllipsoidFt)
              : formatTelemetryNumber(altitudeMslFt)}
            unit=" FT"
          />
          <Metric label="Battery" value={formatTelemetryNumber(ac.battery)} unit="%" cls={batClass}/>
          <Metric label="Fuel" value={formatTelemetryNumber(ac.fuel)} unit="%" cls={fuelClass}/>
          {/* fuelRangeKm: backend-computed (GET /plan/telemetry-extra, see
              useBackendTelemetryEngine.js), not client-estimated — ac.rangeKm
              was never written by any producer (dead field), which left this
              metric permanently blank for every backend-driven aircraft. */}
          <Metric label="Range" value={formatTelemetryNumber(ac.fuelRangeKm)} unit=" km"/>
          <Metric label="Heading" value={formatTelemetryNumber(ac.heading)} unit="°"/>
          <Metric label="Signal"  value={ac.signalStrength}          unit="" cls={sigClass}/>
          <Metric label="Origin"   value={ac.origin}                  unit="" small/>
          {/* flightState/activeCommandType: the backend's real flight_state.py
              phase and most recent command (GET /plan/telemetry-extra) — null
              for engines that don't track a real phase (mock/MAVLink), so
              these stay "Unavailable" there rather than showing a fake value. */}
          <Metric label="Flight Phase" value={flightPhaseLabel(ac)} unit="" small/>
          <Metric label="Active Command" value={ac.activeCommandType} unit="" small/>
        </div>
      </TelemetrySection>}

      {activeTab === "flight" && <TelemetrySection title={datumMode === DATUM_DISPLAY_MODE.COMBINED ? "Altitude References" : "Altitude Reference"}>
        <div className="telemetry-panel__grid">
          {datumMode !== DATUM_DISPLAY_MODE.WGS84 && (
            <Metric label="MSL (EGM96)" value={formatTelemetryNumber(altitudeMslFt)} unit=" FT"/>
          )}
          <Metric label="AGL" value={altitudeAglFt == null ? "Terrain pending" : Math.round(altitudeAglFt).toLocaleString()} unit={altitudeAglFt == null ? "" : " FT"} small={altitudeAglFt == null}/>
          {datumMode !== DATUM_DISPLAY_MODE.EGM96 && (
            <Metric label="WGS84 Ellipsoid h" value={formatTelemetryNumber(altitudeEllipsoidFt)} unit=" FT"/>
          )}
          <Metric label="Baro Indicated" value={formatTelemetryNumber(baro?.indicatedAltitudeFt)} unit=" FT"/>
          <Metric label="Pressure Altitude" value={formatTelemetryNumber(baro?.pressureAltitudeFt)} unit=" FT"/>
          <Metric label="Altimeter" value={Number.isFinite(baro?.qnhHpa) ? baro.qnhHpa.toFixed(2) : null} unit={baro ? ` hPa / ${baro.mode === "STANDARD" ? "STD" : baro.mode === "MANUAL_QNH" ? "MAN" : "AUTO"}` : ""}/>
        </div>
      </TelemetrySection>}

      {activeTab === "systems" && <TelemetrySection title="Safety & Link" compact>
        <TelemetryMeter
          label="Risk Score"
          value={riskScore == null ? "Unavailable" : `${riskScore.toFixed(0)} - ${riskLevel.label}`}
          width={riskScore ?? 0}
          color={riskLevel?.color ?? "var(--c-muted)"}
        />
        <TelemetryMeter
          label="Signal (RSSI)"
          value={Number.isFinite(ac.signalStrength) ? ac.signalStrength : "Unavailable"}
          width={ac.signalStrength ?? 0}
          fillClass={sigClass}
        />
        {Number.isFinite(ac.signalStrength) && ac.signalStrength < LOW_SIGNAL_THRESHOLD && (
          <div className="link-warn"><Icon name="warning" size={12}/> Link Loss Risk</div>
        )}
        <div className={`unit-alert-line ${hasAlert ? "crit" : "ok"}`}>
          <Icon name={hasAlert ? "warning" : "check"} size={12}/>
          {hasAlert ? alertParts.join(" · ") : "No Alerts"}
        </div>
      </TelemetrySection>}

      {/* Position / route info */}
      {activeTab === "mission" && <TelemetrySection title="Position & Route" compact>
        <div className="telemetry-panel__grid">
          <Metric label="Current Position"
            value={`${ac.currentCoords[0].toFixed(4)}`}
            unit={`, ${ac.currentCoords[1].toFixed(4)}`}
            small/>
          {Array.isArray(activeWaypoint) ? (
            <>
              <Metric label="Active Waypoint"
                value={`${activeWaypoint[0].toFixed(4)}`}
                unit={`, ${activeWaypoint[1].toFixed(4)}`}
                small/>
              <Metric label="Distance to Waypoint" value={formatTelemetryNumber(distKm(ac.currentCoords, activeWaypoint), 1)} unit=" km"/>
              <Metric label="ETA to Waypoint"
                value={Number.isFinite(ac.speed) && ac.speed > 0
                  ? formatEta(distKm(ac.currentCoords, activeWaypoint) / ac.speed * 3600)
                  : null}
                unit=""/>
              <Metric label="Route Status" value={ac.navigation?.level} unit="" small/>
              <Metric label="Cross-track" value={Number.isFinite(crossTrack) ? Math.round(crossTrack) : null} unit=" m"/>
              <Metric label="Route Progress" value={Number.isFinite(routeProgress) ? Math.round(routeProgress * 100) : null} unit="%"/>
            </>
          ) : (
            <Metric label="Status" value="Holding position" unit="" small/>
          )}
        </div>
      </TelemetrySection>}

      {/* Flight status — safety, battery life left, distance to base */}
      {activeTab === "mission" && <TelemetrySection title="Flight Status">
        <div className="telemetry-panel__grid">
          <Metric label="Distance to Base"
            value={Array.isArray(ac.homeCoords) ? formatTelemetryNumber(distKm(ac.currentCoords, ac.homeCoords), 1) : null} unit=" km"/>
          <Metric label="Battery Life Left"
            value={ac.rtb
              ? "Returning"
              // batteryTimeRemainingSeconds: MAVLink BATTERY_STATUS.timeRemaining
              // (mock/real-MAVLink engines only — kinematik never sends it).
              // batteryMinutesRemaining: backend-computed (GET /plan/telemetry-
              // extra, see useBackendTelemetryEngine.js) for backend-driven
              // missions — without this fallback, every backend aircraft showed
              // "Unavailable" here regardless of its actual battery state.
              : Number.isFinite(ac.batteryTimeRemainingSeconds)
                ? formatEta(ac.batteryTimeRemainingSeconds)
                : Number.isFinite(ac.batteryMinutesRemaining)
                  ? formatEta(ac.batteryMinutesRemaining * 60)
                  : Number.isFinite(ac.battery) && ac.battery <= RTB_BATTERY_THRESHOLD
                    ? "At Threshold"
                    : null}
            unit=""
            cls={batClass}/>
          <Metric label="Logged Trail Points" value={ac.trail?.length ?? 0} unit=""/>
          <Metric label="Fleet No." value={ac.id} unit=""/>
        </div>
      </TelemetrySection>}

      {/* Wind */}
      {activeTab === "systems" && <TelemetrySection title="Wind">
        {windDeg != null ? (
          <div className="telemetry-panel__grid">
            <Metric label="Direction" value={`${Math.round(windDeg)}°`} unit={windDirLabel ? ` (${windDirLabel})` : ""} small/>
            <Metric label="Strength" value={wind.speed} unit=" km/h"/>
          </div>
        ) : (
          <div className="telemetry-empty">No wind data</div>
        )}
      </TelemetrySection>}

      {/* Marker/target distance — free-pick dropdown */}
      {activeTab === "mission" && distanceOptions.length > 0 && (
        <TelemetrySection title="Marker/Target Distance">
          <select
            value={distTargetKey}
            onChange={e => setDistTargetKey(e.target.value)}
            className="telemetry-select"
          >
            <option value="" style={{ background:"var(--c-bg)" }}>— Select —</option>
            {distanceOptions.map(o => (
              <option key={o.key} value={o.key} style={{ background:"var(--c-bg)" }}>{o.label}</option>
            ))}
          </select>
          {selectedDistTarget && (
            <div className="telemetry-distance-result">
              <Metric label="Distance" value={formatTelemetryNumber(distKm(ac.currentCoords, selectedDistTarget.coordinates), 1)} unit=" km"/>
            </div>
          )}
        </TelemetrySection>
      )}

      {/* Mission info */}
      {activeTab === "mission" && activeMission && (
        <TelemetrySection title="Assigned Mission">
          <div className="mission-item telemetry-mission">
            <div className="mission-item__header">
              <span className="mission-item__name">MISSION-{activeMission.id}</span>
              <span className="mission-item__count">{activeMission.aircraftCount} aircraft</span>
            </div>
            <div className="mission-item__progress-bar">
              <div className="mission-item__progress-fill" style={{ width:`${Math.round(activeMission.progress*100)}%` }}/>
            </div>
            <div className="mission-item__footer">
              <span>{Math.round(activeMission.progress * 100)}%</span>
            </div>
          </div>
        </TelemetrySection>
      )}

      <TelemetrySection title="Unit Actions">
        <div className="telemetry-actions">
          <button className="cmd-btn ghost" onClick={() => onCenterAircraft(ac.currentCoords)}>
            <Icon name="locate" size={13}/> Center
          </button>
          <button
            className={`cmd-btn ghost ${followAircraftId === ac.id ? "active" : ""}`}
            onClick={() => onToggleFollow(ac.id)}
            title="Keep the map locked onto this aircraft while it moves"
          >
            <Icon name="locate" size={13}/> {followAircraftId === ac.id ? "Following" : "Follow"}
          </button>
          {ac.swarmId != null && (
            <button className="cmd-btn ghost" onClick={() => onOpenSwapModal(ac.id)}>
              <Icon name="swap" size={13}/> Swap Swarm
            </button>
          )}
        </div>
      </TelemetrySection>
    </>
  );
}

// ── Multi selection ──────────────────────────────────────────
// A short swarm summary up top, a single full aircraft card below — the
// ◀/▶ controls and dropdown switch between selected aircraft at any time.
function MultiSummary({
  aircraft, missions, targets, markers, weatherRef, onCenterAircraft, onOpenSwapModal,
  followAircraftId = null, onToggleFollow = () => {}, viewer = null, barometer = {}, datumMode = DATUM_DISPLAY_MODE.COMBINED,
}) {
  const [idx, setIdx] = useState(0);
  const safeIdx  = aircraft.length > 0 ? idx % aircraft.length : 0;
  const current  = aircraft[safeIdx] ?? null;

  const goNext = () => setIdx(i => (i + 1) % aircraft.length);
  const goPrev = () => setIdx(i => (i - 1 + aircraft.length) % aircraft.length);

  const knownBatteries = aircraft.map(a => a.battery).filter(Number.isFinite);
  const knownSpeeds = aircraft.map(a => a.speed).filter(Number.isFinite);
  const avgBat = knownBatteries.length
    ? knownBatteries.reduce((sum, value) => sum + value, 0) / knownBatteries.length
    : null;
  const avgSpd = knownSpeeds.length
    ? knownSpeeds.reduce((sum, value) => sum + value, 0) / knownSpeeds.length
    : null;
  const moving  = aircraft.filter(a => a.moving).length;
  const alerts  = aircraft.filter(a => a.geofenceAlert || a.collisionAlert).length;

  return (
    <>
      <TelemetrySection title={`Swarm Summary (${aircraft.length} aircraft)`} compact>
        <div className="telemetry-panel__grid telemetry-panel__grid--summary">
          <Metric label="Units"     value={aircraft.length} unit=""/>
          <Metric label="En Route" value={moving}          unit=""/>
          <Metric label="Avg. Battery" value={formatTelemetryNumber(avgBat)} unit="%" cls={avgBat != null && avgBat < 20 ? "crit" : avgBat != null && avgBat < 30 ? "warn" : ""}/>
          <Metric label="Avg. Speed" value={formatTelemetryNumber(avgSpd)} unit=" km/h"/>
          {alerts > 0 && <Metric label="Alerts" value={alerts} unit="" cls="crit"/>}
        </div>
      </TelemetrySection>

      {/* If the selected aircraft belongs to a swarm, it's marked on the map in
          the SELECTION color (gold — see AircraftLayer.jsx's SELECTED_COLOR/
          iconCache.js's STATE_COLORS.selected, which override the swarm
          color), not its own swarm color; its actual swarm is shown here
          separately, in its own color. */}
      {current?.swarmId != null && (
        <div className="swarm-membership">
          <span className="color-swatch" style={{ background: getSwarmColor(current.swarmId) }}/>
          <span>In SWARM-{current.swarmId} - marked on the map in the selection color (gold)</span>
        </div>
      )}

      {/* Aircraft picker: previous/next controls and a dropdown jump list. */}
      <div className="telemetry-picker">
        <button className="telemetry-picker__nav" onClick={goPrev} title="Previous aircraft">&lt;</button>
        <select
          className="telemetry-picker__select"
          value={safeIdx}
          onChange={e => setIdx(Number(e.target.value))}
        >
          {aircraft.map((a, i) => (
            <option key={a.id} value={i} style={{ background:"var(--c-bg)" }}>
              {i === safeIdx ? "▶ " : "  "}{a.name}
              {a.rtb ? " — RTB" : a.collisionAlert || a.geofenceAlert ? " — ALARM" : ""}
            </option>
          ))}
        </select>
        <button className="telemetry-picker__nav" onClick={goNext} title="Next aircraft">&gt;</button>
        <span className="telemetry-picker__count">
          {safeIdx + 1}/{aircraft.length}
        </span>
      </div>

      {current && (
        <AircraftCard
          ac={current} missions={missions} targets={targets} markers={markers}
          weatherRef={weatherRef} onCenterAircraft={onCenterAircraft} onOpenSwapModal={onOpenSwapModal}
          followAircraftId={followAircraftId} onToggleFollow={onToggleFollow}
          viewer={viewer} barometer={barometer} datumMode={datumMode}
          title={null}
        />
      )}
    </>
  );
}

const TELEMETRY_TABS = [
  { id: "flight", label: "Flight" },
  { id: "mission", label: "Mission" },
  { id: "systems", label: "Systems" },
];

function TelemetryTabs({ activeTab, onTabChange }) {
  return (
    <div className="telemetry-tabs" role="tablist" aria-label="Aircraft telemetry views">
      {TELEMETRY_TABS.map(tab => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          className={`telemetry-tab ${activeTab === tab.id ? "active" : ""}`}
          aria-selected={activeTab === tab.id}
          onClick={() => onTabChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

function TelemetrySection({ title, children, compact = false }) {
  return (
    <DisclosureSection
      title={title}
      className={`telemetry-section ${compact ? "telemetry-section--compact" : ""}`}
      toggleClassName="telemetry-panel__title"
      contentClassName="telemetry-section__content"
    >
      {children}
    </DisclosureSection>
  );
}

function TelemetryMeter({ label, value, width, color = null, fillClass = "" }) {
  const safeWidth = Number.isFinite(width) ? Math.max(0, Math.min(100, width)) : 0;
  return (
    <div className="telemetry-meter">
      <div className="telemetry-meter__label">
        <span>{label}</span>
        <span className="telemetry-meter__value" style={color ? { color } : undefined}>{value}</span>
      </div>
      <div className="signal-bar">
        <div
          className={`signal-bar__fill ${fillClass}`}
          style={{ width:`${safeWidth}%`, ...(color ? { background: color } : {}) }}
        />
      </div>
    </div>
  );
}

// ── Metric box helper ──────────────────────────────────────────
function Metric({ label, value, unit, cls="", small=false }) {
  const available = value !== null && value !== undefined && value !== "";
  return (
    <div className="tel-metric">
      <span className="tel-metric__label">{label}</span>
      <span className={`tel-metric__val ${cls} ${small ? "small" : ""}`}>
        {available ? value : "Unavailable"}<span className="tel-metric__unit">{available ? unit : ""}</span>
      </span>
    </div>
  );
}
