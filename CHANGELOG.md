# Changelog

## Unreleased — Backend simulation and Columbus 2.5D map

### Backend-authoritative simulation and ground operations

- Added an authoritative backend command service with create, reschedule, query, timeline and cancellation flows; command state is retained and validated on the server.
- Added the simulation twin and ground-operations domain layer for staged aircraft, infrastructure, dispatch transitions and simulator-backed command execution.
- Added backend swarm-registry integration so browser state mirrors server-owned swarm membership and lifecycle records.
- Added REST clients and frontend integration for simulation state, ground aircraft/infrastructure, swarm records, command timelines and mission telemetry extras.
- Added mission-retention, simulation-twin, ground-operations, command-service and formation-slot test coverage.

### Digital-twin operational command flow

- Made TAXI, TAKEOFF and CLIMB execute from the backend-owned ground state machine. Taxi now exposes server-defined graph/hold-short options, validates a connected optional waypoint chain, and returns active/remaining waypoint progress.
- Made runway admission backend-authoritative: staging-link, hold-short phase, queue capacity and sequential separation are verified per UAV. Swarm takeoff keeps valid members queued and returns explicit per-UAV rejection reasons for unavailable members.
- Added a ground-to-twin handoff for FOLLOW_ROUTE, GO_TO_TARGET, GO_TO_POINT, DIVE, RETURN and LEAVE_SWARM. The twin is seeded from the latest backend loiter position, never from browser coordinates; rejected handoffs safely return to backend loiter.
- Connected selected FOLLOW_ROUTE geometry to the live backend pose, preserving one leader route for a swarm while followers move from backend formation-slot offsets. SAFE_REPLACE cancels the prior twin geometry before a new handoff. Direct target routes contain no injected loiter leg; completed routes return to a fixed-center backend loiter.
- Extended ground/twin snapshots, command audit events and Timeline rendering with active phase, runway/staging context, wait/error reasons, active/remaining waypoint references and per-UAV outcomes. Client command IDs retain server idempotency semantics.
- Added a backend taxi-options endpoint, backend-rendered loiter geometry and an active-waypoint map marker. The frontend polls and renders these snapshots only; it does not calculate route progress or aircraft motion.
- Added coverage for taxi-chain to hold-short/takeoff/loiter, ten-UAV sequential runway queues, backend-origin route attachment, leader-only swarm routes and repeated client-command IDs.

### Columbus View / 2.5D map

- Switched the Cesium viewer to Columbus View with Cesium's geographic projection.
- Added a dedicated Columbus camera adapter for initial framing, point centering, geometry fitting and keyboard tilt.
- Replaced all remaining globe-orbit camera paths (`lookAt`, Heading/Pitch/Range and BoundingSphere focus) with rectangle-based Columbus camera operations.
- Replaced custom spherical middle-drag rotation with Cesium's native Columbus translation, preserving a stable screen anchor while zoomed out.
- Removed obsolete 3D-only terrain exaggeration, terrain-depth, collision and 3D camera fallback settings while retaining LLA, datum, terrain-query and Cesium entity conversions required by 2.5D layers.

### History and camera feature removal

- Removed the Mission History/Replay navigation, panel, hook, IndexedDB persistence service and associated styling.
- Removed the camera-feed launcher, full-screen/PIP map behavior, component and styling.
- Removed the Fleet History tab and its history feed input from the sidebar.

### Memory lifecycle and retention

- Added mission cancellation (`POST /plan/{mission_id}/cancel`) and frontend redirect cleanup: a source mission with no remaining UI-owned aircraft now stops its telemetry loop and releases mission-scoped state instead of leaving an orbit running indefinitely.
- Made mission WebSockets close when a mission reaches any terminal state; cancelled missions are evicted immediately after their final stream disconnects, while completed missions retain the existing diagnostic retention window.
- Bounded backend command-record retention by both terminal-record age (one hour) and count (10,000); active, scheduled and executing commands remain protected from pruning.
- Capped simulation-twin formation events at 2,000 records.
- Capped frontend blackbox alerts at 2,000 records and reclaim disconnected, unowned aircraft telemetry/sample state after five minutes.

### Map performance and lifecycle

- Bounded imagery prewarm and terrain-sampling caches and clear them during viewer teardown/provider changes to prevent stale tile and sample accumulation.
- Kept camera zoom limits and zero inertia for predictable 2.5D wheel/pinch interaction.

### Verification

- Verified FastAPI/SkyPath backend startup on `127.0.0.1:8000` and frontend backend polling.
- Submitted a real planning request; mission `4b2fd8e0` reached `READY` and its route packet endpoint returned HTTP 200.
- Ran frontend lint successfully; the only remaining warning is the pre-existing unused `FLOATING_RAIL_SUBTOOLS` declaration.
- Verified command-record pruning and immediate cancelled-mission eviction with backend unit tests; verified the proxy cancellation client with Vitest.

## UI/UX Timeline + Sidebar

### Sidebar and contextual panels

- Reworked the left toolbar into a compact rail that expands to reveal English tool labels.
- Grouped Zones, GCS, Routes, Targets, Measurements, Markers and Missions beneath an expandable Assets section.
- Kept category panels contextual: their popups originate beside the selected toolbar/category row rather than from a fixed screen center.
- Removed the redundant direct-toolbar popup path and the small swarm-summary overlay.
- Updated the Assets icon so it is visually distinct from Layers.
- Preserved the HUD configuration control as a continuous part of the toolbar flow.

### Measurement reliability

- Hardened ruler completion handling so persisted measurements copy their coordinates before the drawing interaction resets.
- Enabled the Measurements layer automatically after a completed measurement, preventing saved measurements from appearing to disappear when that layer was hidden.
- Improved double-click completion handling for measurement modes.

### Timeline / Expander interaction

- Replaced the old Expander content with a task-oriented Timeline that supports swarm and individual-UAV rows.
- Added minute, hour and day timeline scales, searchable swarm/UAV rows, expandable swarm membership, contextual task creation and an adjustable timeline height.
- Added Timeline task types for Taxi, Takeoff, Climb, Route Follow, Join Swarm, Leave Swarm, Go to Target, Orbit / Loiter and Return.
- Added parameter collection for target, route, orbit radius and swarm-dependent commands.
- Added drag-and-drop task reassignment/re-scheduling primitives and right-click deletion for existing task blocks.
- Moved contextual command menus to a portal so they render at the pointer position rather than being offset by the Timeline panel's backdrop/filter containing block.
- Replaced browser-level right-click handling on Timeline rows with task-local contextual behavior.

### Simulator command foundation

- Added backend Timeline command scheduler endpoints for listing, creating, updating and cancelling scheduled commands.
- Added server-side validation for supported Timeline command types and authoritative command-status records.
- Connected Timeline Route Follow, Orbit and Return intents to the existing simulator dispatch surface when active UAV/swarm targets can be resolved.
- Restarted and verified the backend using the repository virtual environment; `GET /timeline/commands` returns the scheduler collection.

### Layout corrections

- Made the bottom operational status bar span the full viewport width.
- Added Timeline resize affordance and improved timeline row/popup styling for the dark operational UI.

### Verification

- Frontend production builds completed successfully after the UI and dispatch changes.
- Python syntax validation completed for the backend scheduler state and routes modules.

### Known follow-up work

- The simulator must expose concrete command adapters for Taxi, Takeoff, Climb, Join Swarm, Leave Swarm and Dive before those Timeline tasks can be dispatched as real simulator actions.
- Timeline task statuses still need to be fully reconciled from simulator ACK and mission-state events for end-to-end execution history.