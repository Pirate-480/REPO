// services/TelemetryData.js
// Minimal naming/labeling helpers used by backendAdapter/telemetryReconciler.js
// to give a newly-seen backend aircraft a readable name/tail number before
// (or absent) any fleet-side configuration for it.
export const IDLE_TASK = "IDLE";

export function makeAircraftName(index) {
  const num = String(index + 1).padStart(3, "0");
  return `UNIT-${num}`;
}

export function makeTailNumber(index) {
  return `UAV-${String(index + 1).padStart(2, "0")}`;
}
