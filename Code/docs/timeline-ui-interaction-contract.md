# Timeline UI Interaction Contract

This document complements timeline-command-backend-spec.md. It records the interaction decisions used by the UI without changing or duplicating that backend specification.

## Authority and time base

The browser is never the source of command state. It renders the replay returned by GET /commands/timeline?after_event_id=... and, for a mission-specific history view, GET /missions/{mission_id}/timeline?after_event_id=.... The global replay exists because newly scheduled commands can legitimately have no mission ID yet.

The horizontal axis uses the backend simulation clock returned by GET /sim/time. Its time field advances only when the simulation advances. Pause freezes both vehicle simulation and scheduled command time; the configured scale changes both at the same rate. The UI only formats that number for display and never uses Date.now() to schedule, move, or infer command execution.

## Horizontal timeline

The command timeline is deliberately wider than the visible panel and is natively horizontally scrollable. It contains past and future simulation time in one continuous coordinate system. Right-clicking a lane calculates execute_at from the clicked horizontal coordinate and the current scroll offset. It opens a type picker with the ten CommandType values from the backend contract. The subsequent editor displays the selected lane and exact simulation time, then submits typed JSON parameters to POST /commands.

The parameter editor does not manufacture coordinates, airport IDs, runway IDs, route IDs, or swarm IDs. Its defaults expose the required shape of the relevant contract, and the backend Pydantic validation is the acceptance gate. This keeps an incomplete operator input from becoming a plausible-looking but unsafe client-side command.

## Rescheduling and optimistic interaction

Dragging an existing command shows a local, temporary position preview only. On drop the UI calls PATCH /commands/{command_id} with the calculated simulation execute_at and the latest backend state_version observed from the replay. The backend validates this under CommandService._lock; only ACCEPTED and SCHEDULED commands can move. A stale version or a command that has begun or reached a terminal state returns 409.

On a successful PATCH, the preview disappears and the UI reloads replay events. On a rejected PATCH, the preview is rolled back immediately and replay is requested again. Thus an optimistic interaction improves pointer responsiveness but can never overwrite the backend record. COMMAND_RESCHEDULED is preserved in event history, so a past reschedule remains observable after refresh.

## Aircraft and swarm target semantics

An individual lane submits aircraft_ids: [id]. A swarm lane submits one swarm_id and intentionally omits aircraft_ids. CommandService resolves that swarm from the backend SwarmRegistry while holding its command lock, validates its membership, and stores the resolved member list in the one CommandRecord. The record also retains swarm_id for audit and visual grouping.

This is intentionally one command record, not one frontend-generated command per member. It avoids race conditions where browser state is stale, avoids partial acceptance of a swarm command, preserves a single idempotency key and event history, and captures exactly which backend-recognized members the command targeted at acceptance time.

## Event replay and status

The UI builds visible command blocks from COMMAND_ACCEPTED and then applies later events such as COMMAND_SCHEDULED, COMMAND_RESCHEDULED, COMMAND_STARTED, COMMAND_COMPLETED, COMMAND_FAILED, and COMMAND_CANCELLED. The backend keeps the last 10,000 events and exposes monotonic event IDs, so reconnect and page reload use after_event_id rather than a browser-local synthetic timeline.

The current implementation completes the envelope, scheduling, replay, concurrency, and interaction layers. Physical command handlers remain owned by the backend mission and flight subsystems: existing route planning stays behind /plan until the FOLLOW_ROUTE, GO_TO_POINT, and GO_TO_TARGET handlers are wired to verified aircraft state. The timeline must therefore report backend command status, not claim that a future handler has already performed a maneuver.

## Endpoint summary

- POST /commands creates an idempotent typed command envelope and returns 202.
- PATCH /commands/{id} reschedules only an ACCEPTED or SCHEDULED command, under the command lock.
- POST /commands/{id}/cancel requests cancellation through the same backend authority.
- GET /commands/timeline?after_event_id= is the global replay for the command UI.
- GET /missions/{id}/timeline?after_event_id= remains the mission-focused replay surface.
- GET /sim/time is the sole timeline clock source.

