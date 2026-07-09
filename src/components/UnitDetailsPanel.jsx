// components/UnitDetailsPanel.jsx
// Right-side panel content — telemetry for the selected unit(s).
// Single selection: full metric card.
// Multi selection: swarm summary + a picker into one full card at a time.

import { useState } from "react";
import {
  RTB_BATTERY_THRESHOLD, LOW_SIGNAL_THRESHOLD, ATATURK_COORDS, ADANA_COORDS, RISK_LEVELS,
} from "../services/TelemetryData.js";
import { TICK_MS, BATTERY_DRAIN_PER_TICK, FUEL_DRAIN_PER_TICK } from "../engine/simulationEngine.js";
import { getSwarmColor } from "../engine/swarmColors.js";
import Icon from "./icons/Icon.jsx";

// targets/markers: drawingStore's type==="target"/"marker" drawings — feed the
// "Marker/Target Distance" dropdown.
// weatherRef: the wind ref returned by useSimulationEngine/useTelemetrySocket.
// onCenterAircraft([lat,lng]) / onOpenSwapModal(aircraftId): actions from MapWindow.
export default function UnitDetailsPanel({
  displayData, missions = [], targets = [], markers = [],
  weatherRef, onCenterAircraft = () => {}, onOpenSwapModal = () => {},
  followAircraftId = null, onToggleFollow = () => {},
}) {
  // Read ac.selected directly from displayData — avoids a Set-lookup lag.
  const selected = displayData.filter(a => a.selected);
  const count    = selected.length;
  if (count === 0) return null;

  const single = count === 1 ? selected[0] : null;
  const cardProps = {
    missions, targets, markers, weatherRef, onCenterAircraft, onOpenSwapModal,
    followAircraftId, onToggleFollow,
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
  const dl = a[0] - b[0], dn = a[1] - b[1];
  return Math.sqrt(dl * dl + dn * dn) * 111;
}

function originBaseCoords(origin) {
  return origin === "ADANA" ? ADANA_COORDS : ATATURK_COORDS;
}

// Estimated minutes remaining until the RTB threshold — derived from the real
// drain rate (BATTERY_DRAIN_PER_TICK).
function estimateBatteryMinutes(battery) {
  const remaining = battery - RTB_BATTERY_THRESHOLD;
  if (remaining <= 0) return 0;
  const ticksLeft = remaining / BATTERY_DRAIN_PER_TICK;
  return (ticksLeft * TICK_MS) / 1000 / 60;
}

// Estimated range (km) at current fuel + speed (assumed constant) — same
// pattern as estimateBatteryMinutes, just no threshold (fuel doesn't trigger
// RTB, see simulationEngine.js's FUEL_DRAIN_PER_TICK comment) — runs until fuel hits zero.
function estimateFuelRangeKm(fuel, speed) {
  if (fuel <= 0) return 0;
  const ticksLeft = fuel / FUEL_DRAIN_PER_TICK;
  const secondsLeft = (ticksLeft * TICK_MS) / 1000;
  return secondsLeft * (speed / 3600);
}

// Formats seconds as "Xm Ys" — same logic as DivePredictionLayer.jsx, kept
// local since it's not large enough to warrant sharing between the two files.
function formatEta(seconds) {
  const s = Math.round(seconds);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

// Same order as RouteOptimizer.js's WIND_DIRS (N=0°, clockwise in 45° steps)
const WIND_DIR_DEGREES = { K: 0, KD: 45, D: 90, GD: 135, G: 180, GB: 225, B: 270, KB: 315 };
const WIND_DIR_LABELS = { K: "N", KD: "NE", D: "E", GD: "SE", G: "S", GB: "SW", B: "W", KB: "NW" };

// ── Full telemetry card for one aircraft ──────────────────────
// Used both for a single selection and for each row of a multi-selection
// (same complete data either way) — every selected aircraft's data stays
// reachable, not flattened into a summary table.
function AircraftCard({
  ac, missions, targets, markers, weatherRef, onCenterAircraft, onOpenSwapModal,
  followAircraftId = null, onToggleFollow = () => {}, title = "Active Telemetry",
}) {
  const [distTargetKey, setDistTargetKey] = useState("");

  const batClass = ac.battery < RTB_BATTERY_THRESHOLD ? "crit" : ac.battery < 25 ? "warn" : "";
  const fuelClass = ac.fuel < 15 ? "crit" : ac.fuel < 30 ? "warn" : "";
  const sigClass = ac.signalStrength < LOW_SIGNAL_THRESHOLD ? "crit"
                 : ac.signalStrength < 50 ? "warn" : "good";
  const status   = ac.geofenceAlert  ? "GEOFENCE BREACH"
                 : ac.collisionAlert ? "COLLISION RISK"
                 : ac.rtb            ? "RETURNING TO BASE"
                 : ac.moving         ? "EN ROUTE"
                 :                     "IDLE";

  const activeMission = missions.find(m => m.status === "ACTIVE" && m.aircraftIds.includes(ac.id));

  const distanceOptions = [
    ...targets.map(t => ({ key: `target-${t.id}`, label: t.properties?.name || "Target", coordinates: t.coordinates })),
    ...markers.map(m => ({ key: `marker-${m.id}`, label: m.properties?.label || "Marker", coordinates: m.coordinates })),
  ];
  const selectedDistTarget = distanceOptions.find(o => o.key === distTargetKey) || null;

  const wind = weatherRef?.current;
  // wind.degree: precise degree from the real backend (WS mode) — absent in
  // SIM mode, falls back to the 8-point compass code (WIND_DIR_DEGREES).
  const windDeg = wind ? (wind.degree ?? (wind.dir != null ? WIND_DIR_DEGREES[wind.dir] : null)) : null;
  const windDirLabel = wind?.dir ? (WIND_DIR_LABELS[wind.dir] ?? wind.dir) : null;

  const riskScore = ac.riskScore ?? 0;
  const riskLevel = RISK_LEVELS[ac.riskLevel] ?? RISK_LEVELS.NONE;

  const hasAlert = ac.geofenceAlert || ac.collisionAlert;
  const alertParts = [];
  if (ac.geofenceAlert) alertParts.push("Geofence Breach");
  if (ac.collisionAlert) alertParts.push("Collision Risk");

  return (
    <>
      {title && <div className="telemetry-panel__title">{title}</div>}
      <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:2 }}>
        <div className="telemetry-panel__name">{ac.name}</div>
        <span className={`popup-badge ${ac.rtb?"rtb":ac.moving?"moving":"idle"}`}>
          {status}
        </span>
      </div>
      <div style={{ fontSize:10, color:"var(--c-muted)", fontFamily:"var(--font-mono)", marginBottom:8 }}>
        {ac.tailNumber}
      </div>

      <div className="telemetry-panel__grid">
        <Metric label="Speed"    value={ac.speed}                  unit=" km/h"/>
        <Metric label="Altitude" value={ac.altitude.toLocaleString()} unit=" FT"/>
        <Metric label="Battery" value={`${ac.battery.toFixed(0)}`} unit="%" cls={batClass}/>
        <Metric label="Fuel" value={`${ac.fuel.toFixed(0)}`} unit="%" cls={fuelClass}/>
        <Metric label="Range" value={estimateFuelRangeKm(ac.fuel, ac.speed).toFixed(0)} unit=" km"/>
        <Metric label="Heading" value={`${ac.heading}`}           unit="°"/>
        <Metric label="Signal"  value={ac.signalStrength}          unit="" cls={sigClass}/>
        <Metric label="Origin"   value={ac.origin}                  unit="" small/>
      </div>

      {/* Risk score — same scale as the backend's (kinematik/main.py#_compute_risk);
          SIM mode uses the client-side equivalent (computeFuelBatteryRisk). */}
      <div style={{marginTop:8}}>
        <div className="sparkline-label" style={{display:"flex",justifyContent:"space-between"}}>
          <span>RISK SCORE</span>
          <span style={{ fontFamily:"monospace", fontWeight:700, color: riskLevel.color }}>
            {riskScore.toFixed(0)} — {riskLevel.label}
          </span>
        </div>
        <div className="signal-bar">
          <div className="signal-bar__fill" style={{width:`${riskScore}%`, background: riskLevel.color}}/>
        </div>
      </div>

      {/* Signal bar */}
      <div style={{marginTop:6}}>
        <div className="sparkline-label" style={{display:"flex",justifyContent:"space-between"}}>
          <span>SIGNAL (RSSI)</span>
          <span style={{
            fontFamily:"monospace", fontWeight:700,
            color: sigClass==="crit"?"#ff3b55":sigClass==="warn"?"#f5a623":"#00e676"
          }}>{ac.signalStrength}</span>
        </div>
        <div className="signal-bar">
          <div className={`signal-bar__fill ${sigClass}`} style={{width:`${ac.signalStrength}%`}}/>
        </div>
        {ac.signalStrength < LOW_SIGNAL_THRESHOLD && (
          <div className="link-warn"><Icon name="warning" size={12}/> Link Loss Risk</div>
        )}
      </div>

      {/* Position / route info */}
      <div className="telemetry-panel__title" style={{marginTop:12}}>Position &amp; Route</div>
      <div className="telemetry-panel__grid">
        <Metric label="Current Position"
          value={`${ac.currentCoords[0].toFixed(4)}`}
          unit={`, ${ac.currentCoords[1].toFixed(4)}`}
          small/>
        {ac.moving ? (
          <>
            <Metric label="Target Position"
              value={`${ac.targetCoords[0].toFixed(4)}`}
              unit={`, ${ac.targetCoords[1].toFixed(4)}`}
              small/>
            <Metric label="Distance to Target" value={distKm(ac.currentCoords, ac.targetCoords).toFixed(1)} unit=" km"/>
            <Metric label="ETA to Target"
              value={formatEta(distKm(ac.currentCoords, ac.targetCoords) / Math.max(1, ac.speed) * 3600)}
              unit=""/>
          </>
        ) : (
          <Metric label="Status" value="Holding position" unit="" small/>
        )}
      </div>

      {/* Flight status — safety, battery life left, distance to base */}
      <div className="telemetry-panel__title" style={{marginTop:12}}>Flight Status</div>
      <div className="telemetry-panel__grid">
        <Metric label="Distance to Base"
          value={distKm(ac.currentCoords, originBaseCoords(ac.origin)).toFixed(1)} unit=" km"/>
        <Metric label="Battery Life Left"
          value={ac.rtb ? "Returning" : ac.battery <= RTB_BATTERY_THRESHOLD ? "At Threshold" : Math.round(estimateBatteryMinutes(ac.battery))}
          unit={ac.rtb || ac.battery <= RTB_BATTERY_THRESHOLD ? "" : " min"}
          cls={batClass}/>
        <Metric label="Logged Trail Points" value={ac.trail?.length ?? 0} unit=""/>
        <Metric label="Fleet No." value={ac.id} unit=""/>
      </div>

      {/* Alert/fault — one compact line instead of two detailed metric boxes.
          The "alert-strip" class name was deliberately NOT reused here — it
          would collide with AlertStrip.jsx's scrollable alert-log box. */}
      <div className={`unit-alert-line ${hasAlert ? "crit" : "ok"}`} style={{ display:"flex", alignItems:"center", gap:5 }}>
        <Icon name={hasAlert ? "warning" : "check"} size={12}/>
        {hasAlert ? alertParts.join(" · ") : "No Alerts"}
      </div>

      {/* Wind */}
      <div className="telemetry-panel__title" style={{marginTop:12}}>Wind</div>
      {windDeg != null ? (
        <div className="telemetry-panel__grid">
          <Metric label="Direction" value={`${Math.round(windDeg)}°`} unit={windDirLabel ? ` (${windDirLabel})` : ""} small/>
          <Metric label="Strength" value={wind.speed} unit=" km/h"/>
        </div>
      ) : (
        <div style={{ fontSize:11, color:"var(--c-muted)" }}>No wind data</div>
      )}

      {/* Marker/target distance — free-pick dropdown */}
      {distanceOptions.length > 0 && (
        <div style={{ marginTop:12 }}>
          <div className="telemetry-panel__title">Marker/Target Distance</div>
          <select
            value={distTargetKey}
            onChange={e => setDistTargetKey(e.target.value)}
            style={selectStyle}
          >
            <option value="" style={{ background:"#080b10" }}>— Select —</option>
            {distanceOptions.map(o => (
              <option key={o.key} value={o.key} style={{ background:"#080b10" }}>{o.label}</option>
            ))}
          </select>
          {selectedDistTarget && (
            <div style={{ marginTop:4 }}>
              <Metric label="Distance" value={distKm(ac.currentCoords, selectedDistTarget.coordinates).toFixed(1)} unit=" km"/>
            </div>
          )}
        </div>
      )}

      {/* Mission info */}
      {activeMission && (
        <div style={{ marginTop:10 }}>
          <div className="telemetry-panel__title">Assigned Mission</div>
          <div className="mission-item" style={{ marginBottom:0 }}>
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
        </div>
      )}

      {/* Actions */}
      <div style={{ display:"flex", gap:6, marginTop:12 }}>
        <button className="cmd-btn ghost" style={{ flex:1 }} onClick={() => onCenterAircraft(ac.currentCoords)}>
          <Icon name="locate" size={13}/> Center
        </button>
        <button
          className={`cmd-btn ghost ${followAircraftId === ac.id ? "active" : ""}`}
          style={{ flex:1 }}
          onClick={() => onToggleFollow(ac.id)}
          title="Keep the map locked onto this aircraft while it moves"
        >
          <Icon name="locate" size={13}/> {followAircraftId === ac.id ? "Following" : "Follow"}
        </button>
        {ac.swarmId != null && (
          <button className="cmd-btn ghost" style={{ flex:1 }} onClick={() => onOpenSwapModal(ac.id)}>
            <Icon name="swap" size={13}/> Swap Swarm
          </button>
        )}
      </div>
    </>
  );
}

// ── Multi selection ──────────────────────────────────────────
// A short swarm summary up top, a single full aircraft card below — the
// ◀/▶ controls and dropdown switch between selected aircraft at any time.
function MultiSummary({
  aircraft, missions, targets, markers, weatherRef, onCenterAircraft, onOpenSwapModal,
  followAircraftId = null, onToggleFollow = () => {},
}) {
  const [idx, setIdx] = useState(0);
  const safeIdx  = aircraft.length > 0 ? idx % aircraft.length : 0;
  const current  = aircraft[safeIdx] ?? null;

  const goNext = () => setIdx(i => (i + 1) % aircraft.length);
  const goPrev = () => setIdx(i => (i - 1 + aircraft.length) % aircraft.length);

  const avgBat  = (aircraft.reduce((s,a) => s + a.battery, 0)  / aircraft.length).toFixed(0);
  const avgSpd  = Math.round(aircraft.reduce((s,a) => s + a.speed, 0)   / aircraft.length);
  const moving  = aircraft.filter(a => a.moving).length;
  const alerts  = aircraft.filter(a => a.geofenceAlert || a.collisionAlert).length;

  return (
    <>
      <div className="telemetry-panel__title">Swarm Summary ({aircraft.length} aircraft)</div>
      <div className="telemetry-panel__grid">
        <Metric label="Units"     value={aircraft.length} unit=""/>
        <Metric label="En Route" value={moving}          unit=""/>
        <Metric label="Avg. Battery"  value={avgBat}          unit="%" cls={avgBat<20?"crit":avgBat<30?"warn":""}/>
        <Metric label="Avg. Speed"   value={avgSpd}          unit=" km/h"/>
        {alerts > 0 && <Metric label="Alerts" value={alerts} unit="" cls="crit"/>}
      </div>

      {/* If the selected aircraft belongs to a swarm, it's marked on the map in
          the SELECTION color (cyan — see AircraftLayer.jsx's SELECTED_COLOR
          priority, which overrides the swarm color), not its own swarm color;
          its actual swarm is shown here separately, in its own color. */}
      {current?.swarmId != null && (
        <div style={{ display:"flex", alignItems:"center", gap:6, margin:"6px 0 0", fontSize:10, color:"var(--c-muted)" }}>
          <span className="color-swatch" style={{ background: getSwarmColor(current.swarmId) }}/>
          <span>In SWARM-{current.swarmId} — marked on the map in the selection color (cyan)</span>
        </div>
      )}

      {/* ── Aircraft picker — ◀/▶ and a dropdown to jump to the one you want ── */}
      <div style={{ display:"flex", alignItems:"center", gap:6, margin:"10px 0 8px" }}>
        <button onClick={goPrev} style={navBtnStyle}>◀</button>
        <select
          value={safeIdx}
          onChange={e => setIdx(Number(e.target.value))}
          style={selectStyle}
        >
          {aircraft.map((a, i) => (
            <option key={a.id} value={i} style={{ background:"#080b10" }}>
              {i === safeIdx ? "▶ " : "  "}{a.name}
              {a.rtb ? " — RTB" : a.collisionAlert || a.geofenceAlert ? " — ALARM" : ""}
            </option>
          ))}
        </select>
        <button onClick={goNext} style={navBtnStyle}>▶</button>
        <span style={{ fontSize:9, color:"var(--c-muted)", fontFamily:"var(--font-mono)", whiteSpace:"nowrap" }}>
          {safeIdx + 1}/{aircraft.length}
        </span>
      </div>

      {current && (
        <AircraftCard
          ac={current} missions={missions} targets={targets} markers={markers}
          weatherRef={weatherRef} onCenterAircraft={onCenterAircraft} onOpenSwapModal={onOpenSwapModal}
          followAircraftId={followAircraftId} onToggleFollow={onToggleFollow}
          title={null}
        />
      )}
    </>
  );
}

const navBtnStyle = {
  width:22, height:22, flexShrink:0,
  display:"flex", alignItems:"center", justifyContent:"center",
  background:"rgba(0,15,40,0.8)", border:"1px solid var(--c-border)", borderRadius:3,
  color:"var(--c-accent)", fontSize:10, cursor:"pointer",
  fontFamily:"var(--font-mono)", padding:0,
};
const selectStyle = {
  flex:1, background:"rgba(0,15,40,0.8)", border:"1px solid var(--c-border)", borderRadius:4,
  color:"var(--c-accent)", fontSize:10, fontFamily:"var(--font-mono)", fontWeight:700,
  padding:"3px 6px", letterSpacing:"0.04em", cursor:"pointer", appearance:"none",
};

// ── Metric box helper ──────────────────────────────────────────
function Metric({ label, value, unit, cls="", small=false }) {
  return (
    <div className="tel-metric">
      <span className="tel-metric__label">{label}</span>
      <span className={`tel-metric__val ${cls}`} style={small?{fontSize:11}:{}}>
        {value}<span className="tel-metric__unit">{unit}</span>
      </span>
    </div>
  );
}
