# UAV Project — Weekly Progress Log

**Period:** Monday, 29 June 2026 – Saturday, 4 July 2026  
**Working schedule:** Monday–Saturday (6 days)  
**Project:** UAV Mission Planning, Swarm Control, and Tactical Map Platform  

---

## Monday — 29 June

- Reviewed the current K2 demo setup and the expected workload for map rendering, vehicle tracking, and live mission updates.
- Identified that high-frequency position updates cannot be handled safely through normal React state updates for every aircraft and every incoming message.
- Flagged map rendering, marker updates, route overlays, and swarm-state updates as the main frontend performance-sensitive areas.
- Started separating the system into two traffic paths:
  - real-time telemetry and vehicle-state updates;
  - standard UI, mission, operator, and configuration requests.
- Raised the need for scalable deployment components such as load balancing, horizontal service scaling, and infrastructure-as-code planning rather than relying on a single application instance.

**Outcome:** Established the initial direction for a high-throughput, real-time UAV map platform.

---

## Tuesday — 30 June

- Investigated OpenSky API usage limits after encountering `HTTP 429` rate-limit behaviour.
- Reviewed the risks of depending on an external public flight-data API for high-frequency or operational UAV tracking.
- Confirmed that repeated REST polling is not suitable for fast-moving, large-volume position updates.
- Defined OpenSky as a limited source for reference, testing, demo data, or non-critical external air-traffic context only.
- Shifted the primary design direction toward an internal telemetry ingestion path that can accept UAV updates independently of third-party API quotas.
- Identified the need to control ingestion rate, buffering, retry behaviour, and client distribution inside the platform.

**Outcome:** Removed OpenSky from the expected core live-telemetry path and reduced the risk of quota-related service failure.

---

## Wednesday — 1 July

- Refined the expected contents of a live UAV update, including vehicle position, altitude, speed, heading, mission state, timestamp, and health/status information.
- Clarified that live position and status data should be treated differently from mission plans, user actions, geofences, and audit records.
- Defined the need for a low-latency real-time channel for current vehicle state and an independent persistent layer for operational history.
- Considered WebSocket-based delivery with compact, array-oriented serialization as a candidate for reducing payload overhead during high update rates.
- Kept fixed-width binary telemetry frames as an advanced optimization option only; the baseline must first be measured against a maintainable serialized protocol such as Protobuf.
- Highlighted the need to preserve ordering, timestamps, source/session identifiers, and sequence numbers so clients can detect delayed, duplicated, or out-of-order updates.

**Outcome:** Established a clearer separation between fast operational telemetry and durable mission/audit data.

---

## Thursday — 2 July

- Set a review-first workflow before continuing feature implementation.
- Defined that the PRD must be read fully and used as the source of truth for scope, architecture decisions, and acceptance checks.
- Required inspection of all existing repository branches before deciding what can be reused, merged, removed, or rewritten.
- Confirmed that no code or GitHub commits should be made during the initial planning and evaluation stage.
- Positioned the two prototype repositories as references for frontend ideas and feature discovery, not as approved architecture or production-ready code.
- Started structuring a comparison process between PRD requirements, existing implementation, and useful prototype capabilities.

**Outcome:** Prevented prototype-driven development and established a controlled PRD-based evaluation process.

---

## Friday — 3 July

- Prepared the Week 1 PRD-to-code review scope for the current implementation.
- Defined the review categories as:
  - requirements fully satisfied;
  - requirements partially satisfied;
  - requirements not implemented;
  - features implemented but not required by the PRD;
  - technical debt, performance risks, and maintainability issues.
- Required the review to cover the full codebase rather than only visible screens or selected components.
- Identified clean-code improvements and performance optimization as follow-up work after the compliance review, not as a substitute for it.
- Added real-time communication design to the technical review scope, including whether WebSocket transport and the selected serialization approach fit an asynchronous backend.
- Continued evaluating suitable backend patterns for a Vite + React platform that requires flexible, non-relational operational data and frequent telemetry updates.

**Outcome:** Created a clear baseline for measuring Week 1 delivery against the PRD before further changes are made.

---

## Saturday — 4 July

- Refined tactical-map requirements for both mission planning and swarm-control workflows.
- Defined the need to use real map layers rather than only placeholder or static map views.
- Added direct map interaction requirements:
  - create mission waypoints by clicking on the map;
  - build routes from ordered waypoints;
  - create target zones;
  - create no-fly zones;
  - define avoidance or restricted areas.
- Clarified that the system should support map-based cursor interaction and area selection as part of the planning workflow.
- Added a code-level map-style abstraction so the platform can switch among satellite, hybrid, dark, topographic, and future map styles.
- Kept the map-style selector out of the current UI/UX scope; style changes will be controlled through code/configuration until the frontend design is ready.
- Preserved the separate requirement for a 3D capability, while keeping the immediate focus on reliable 2D/2.5D planning and tactical map interactions.

**Outcome:** Defined the main map, routing, zone-management, and style-configuration requirements for the next implementation phase.

---

## Weekly Summary

- Identified third-party API quota limits as unsuitable for the core UAV telemetry path.
- Defined an initial real-time architecture direction for high-frequency multi-UAV updates.
- Separated current telemetry state from persistent missions, geofences, routes, and operational records.
- Set a PRD-first workflow for repository review and feature validation.
- Clarified the implementation scope for tactical maps, route planning, mission zones, and map-style configuration.

## Next Week Priorities

- Complete the Week 1 PRD-to-code gap analysis.
- Define and validate the telemetry message schema, update frequency, ordering rules, and WebSocket distribution strategy.
- Convert mission-planning and zone-management requirements into scoped implementation tasks.
- Design the map-provider and map-style configuration abstraction at code level.
- Benchmark the frontend and backend approach against realistic multi-UAV, high-frequency update loads.
