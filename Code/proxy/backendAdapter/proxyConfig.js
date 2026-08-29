// backendAdapter/proxyConfig.js
// Centralized tunables for Code/proxy — the client-side backend-adapter
// bridge (see package.json's own description: "Client-side bridge between
// the frontend and the kinematik backend"). This module deliberately has
// NO dependency on Code/frontend/src/config: Code/proxy ships its own
// package.json/vitest.config.js and is tested standalone (`npm test` from
// Code/proxy runs `vitest run` with environment:"node", no `@proxy` alias,
// no Vite build step at all) — see Code/frontend/src/config/index.js's
// `PROXY_CONFIG` export for how the frontend's centralized config
// re-exports (not duplicates) these exact same values under its own
// `proxy` section via the `@proxy/proxyConfig.js` alias path.
//
// `import.meta.env` resolves in BOTH contexts this file runs under:
//   - When Vite bundles this file into the frontend build (via the
//     `@proxy` alias in Code/frontend/vite.config.js), it substitutes the
//     frontend's own build-time env vars (VITE_BACKEND_API_URL etc. from
//     Code/frontend/.env*).
//   - When Code/proxy's own `vitest run` loads this file directly, vitest's
//     Vite-based transform still provides `import.meta.env` (just with no
//     VITE_* vars set, since there is no Code/proxy/.env file) — every
//     `import.meta.env.VITE_X` below is `undefined` in that context and
//     falls through to the hardcoded default, identical to today's
//     behavior before this module existed.

export const DEFAULT_API_BASE_URL = import.meta.env.VITE_BACKEND_API_URL || "http://127.0.0.1:8000";
export const DEFAULT_WS_BASE_URL = import.meta.env.VITE_BACKEND_WS_URL || "ws://127.0.0.1:8000";

// GPLN wire format (see backendMissionClient.js's decodeRoutePacket): a
// 7-byte header (magic + version + uint16 waypoint count) followed by up to
// 65,535 (the uint16 max) waypoints at 12 bytes each. This is a MATH-DERIVED
// constant tied to that wire format's waypoint-count field width — NOT a
// free tunable. Changing it without changing the wire format on both ends
// (here and kinematik/main.py#encode_route_packet) would either reject
// valid packets or accept corrupt ones. Left as an expression (not a bare
// literal) so the derivation stays visible at the definition site.
export const MAX_ROUTE_PACKET_BYTES = 7 + (65_535 * 12);

// bytes — safety valve rejecting oversized/corrupt incoming WS telemetry
// binary frames; independent of the route-packet cap above (no protocol
// coupling of its own).
export const MAX_MISSION_TELEMETRY_MESSAGE_BYTES = 4 * 1024 * 1024;

// ms — eviction threshold: drop an aircraft/drone record after this long
// unseen. Shared by DroneStateManager#_pruneStale and
// telemetryReconciler#mergeFrame (both independently apply this same
// threshold to their own, separate Maps — see telemetryTypes.js's header
// comment on why there are two Maps).
export const STALE_TIMEOUT_MS = 5000;

// meters — distance jump between consecutive fixes for the same aircraftId
// that signals a new/disconnected mission dispatch rather than continued
// flight; resets the per-aircraft trail ring instead of drawing a spurious
// line across the jump (see telemetryReconciler.js's TRAIL_RESET_JUMP_METERS
// usage for the full rationale).
export const TRAIL_RESET_JUMP_METERS = 3000;

// ms — waitForMissionReady's poll cadence while waiting for
// /plan/status/{id} to reach READY (per-call overridable default).
export const MISSION_PLAN_POLL_INTERVAL_MS = 1200;

// ms (~13Hz, within the intended 10-20Hz range) — TelemetryPublisher's
// trailing-edge publish-throttle default constructor value. Note: as of
// this centralization, TelemetryPublisher does not appear to be wired into
// any live call chain (see that file's own header comment) — kept here
// anyway since the class itself is exported, tested, and may be adopted later.
export const TELEMETRY_PUBLISHER_FLUSH_INTERVAL_MS = 75;
