// engine/telemetryConstants.js
// Trail-length cap for backendAdapter/telemetryReconciler.js. Battery/fuel/
// risk-score ETA and mission progress/ETA are computed entirely by the
// backend (kinematik SwarmEngine.get_derived_metrics) — this is the only
// constant the client side still owns.
export const TRAIL_MAX = 110;
