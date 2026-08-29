// engine/telemetryConstants.js
// Trail sizing for backendAdapter/telemetryReconciler.js (the "backend"
// telemetry engine only — Code/frontend/src/services/telemetryReconciler.js
// is a separate reconciler for the real-MAVLink-gateway engine, with its own
// independent VITE_TRAIL_POINT_LIMIT-driven cap, not touched here). Battery/
// fuel/risk-score ETA and mission progress/ETA are computed entirely by the
// backend (kinematik SwarmEngine.get_derived_metrics) — these are the only
// constants the client side still owns.

// Per-aircraft "recent flight" trail: dense and short, expiring by real
// elapsed time OR real distance from the newest point — whichever comes
// first — NOT a fixed point count (the old TRAIL_MAX design: a slow
// aircraft kept a much "older-looking" trail than a fast one for the same
// point count, since points are pushed once per WS tick regardless of how
// far the aircraft actually moved). Deliberately smaller than
// TRAIL_RESET_JUMP_METERS (3000m, telemetryReconciler.js) — a normal
// continuous flight's recent trail should fade out well before it would
// ever look like the unrelated-redispatch jump that constant guards against.
export const TRAIL_MAX_AGE_MS = 20_000;
export const TRAIL_MAX_DISTANCE_M = 2_000;
// Physical ring capacity — must comfortably exceed the worst-case point
// count TRAIL_MAX_AGE_MS could ever need at the real WS push rate (20Hz,
// see kinematik/routes.py's TELEMETRY_TICK_S) so the age/distance trim below
// always has enough raw history available to trim from; 20s * 20Hz = 400
// points at most, capacity is set above that for jitter/burst headroom.
export const TRAIL_CAPACITY = 600;
