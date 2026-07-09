// Deterministic alarm/fault evaluator (PRD Issue #30). Runs inside the
// simulation tick (see stepFleet in mockTelemetry.js) so alerts are always
// driven by actual simulated values (fuel level, telemetry freshness) —
// never randomly generated. Pure function, no React/Cesium dependency.
import { ALERT_TYPE, ALERT_SEVERITY } from "./constants.js";

const LOW_FUEL_WARNING_PCT = 15;
const LOW_FUEL_CRITICAL_PCT = 5;
const STALE_TELEMETRY_MS = 2000; // mirrors the PRD's own disconnect-detection precedent (SYS-008)

export function evaluateAlerts(ac, nowMs) {
  const alarms = [];
  const faults = [];

  if (ac.fuel.remainingPct <= 0) {
    faults.push({
      type: ALERT_TYPE.FAULT,
      severity: ALERT_SEVERITY.CRITICAL,
      code: "FUEL_EXHAUSTED",
      message: "Fuel exhausted",
    });
  } else if (ac.fuel.remainingPct < LOW_FUEL_CRITICAL_PCT) {
    alarms.push({
      type: ALERT_TYPE.ALARM,
      severity: ALERT_SEVERITY.CRITICAL,
      code: "LOW_FUEL",
      message: `Fuel critical: ${ac.fuel.remainingPct.toFixed(1)}%`,
    });
  } else if (ac.fuel.remainingPct < LOW_FUEL_WARNING_PCT) {
    alarms.push({
      type: ALERT_TYPE.ALARM,
      severity: ALERT_SEVERITY.WARNING,
      code: "LOW_FUEL",
      message: `Fuel low: ${ac.fuel.remainingPct.toFixed(1)}%`,
    });
  }

  if (nowMs - ac.lastUpdatedAt > STALE_TELEMETRY_MS) {
    faults.push({
      type: ALERT_TYPE.FAULT,
      severity: ALERT_SEVERITY.WARNING,
      code: "STALE_TELEMETRY",
      message: "Telemetry stale",
    });
  }

  return { alarms, faults };
}
