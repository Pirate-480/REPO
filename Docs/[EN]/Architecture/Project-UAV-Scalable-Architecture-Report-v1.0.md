# PROJECT-UAV: Scalable Real-Time Data, Persistence, and WebSocket Architecture
## Comprehensive Architecture Decision and Implementation Report

**Status:** Proposed target architecture / architecture decision record  \
**Prepared from:** Project-UAV PRD v1.0 and architecture discussions  \
**Document version:** 1.0  \
**Date:** 06 July 2026  \
**Document formats:** Markdown with Mermaid JS source; Word with rendered figures only; editable `.mmd` diagrams in the companion package  \

> **Scope boundary.** The current PRD is primarily a frontend delivery and explicitly defers persistent backend storage, multi-user operation, and deployment infrastructure. This report defines the recommended future architecture so that current frontend decisions remain compatible with a production-capable backend. It is a target-state design, not a demand to build every component during the six-week scope. [REF-01]

---


## Contents

> **Navigation:** Use the links below to jump to a main report section. In the Word version, use Ctrl+Click; in Markdown viewers, select a linked section title.

1. [Executive Summary](#1-executive-summary)
2. [Purpose, Scope, Assumptions, and Non-Goals](#2-purpose-scope-assumptions-and-non-goals)
3. [Operating Constraints and Capacity Envelope](#3-operating-constraints-and-capacity-envelope)
4. [Architecture Principles and Decision Rules](#4-architecture-principles-and-decision-rules)
5. [Proposed System Architecture](#5-proposed-system-architecture)
6. [Component Responsibilities and Interaction Boundaries](#6-component-responsibilities-and-interaction-boundaries)
7. [Data Ownership, Persistence, and Lifecycle](#7-data-ownership-persistence-and-lifecycle)
8. [Relational and Geospatial Mission Model](#8-relational-and-geospatial-mission-model)
9. [Real-Time Telemetry Architecture](#9-real-time-telemetry-architecture)
10. [Command and Control Reliability](#10-command-and-control-reliability)
11. [WebSocket Protocol Strategy and Architecture Decision](#11-websocket-protocol-strategy-and-architecture-decision)
12. [Connection Lifecycle and Recovery](#12-connection-lifecycle-and-recovery)
13. [Frontend Rendering and Performance Controls](#13-frontend-rendering-and-performance-controls)
14. [Backend Modules, APIs, and Runtime Boundaries](#14-backend-modules-apis-and-runtime-boundaries)
15. [Load Balancing, Proxies, and Scale-Out](#15-load-balancing-proxies-and-scale-out)
16. [Security, Identity, and Operational Safety](#16-security-identity-and-operational-safety)
17. [Observability, Service Objectives, and Runbooks](#17-observability-service-objectives-and-runbooks)
18. [Test, Validation, and Acceptance Strategy](#18-test-validation-and-acceptance-strategy)
19. [Delivery Roadmap and Implementation Sequence](#19-delivery-roadmap-and-implementation-sequence)
20. [Repository, Contract, and Release Structures](#20-repository-contract-and-release-structures)
21. [Final Architecture Decisions and Open Questions](#21-final-architecture-decisions-and-open-questions)
22. [Operational Risk Register](#22-operational-risk-register)
23. [Rollout Gates and Go/No-Go Criteria](#23-rollout-gates-and-gono-go-criteria)
24. [Appendix: Field, API, and Message Catalogues](#24-appendix-field-api-and-message-catalogues)
25. [Detailed Operational Sequence Diagrams and Scenario Walkthroughs](#25-detailed-operational-sequence-diagrams-and-scenario-walkthroughs)
26. [References](#26-references)

---

## 1. Executive Summary
Project-UAV is intended to run a map-first command-and-control interface with at least **250 active UAVs** and telemetry near **30 Hz per UAV**. At full stated load, that means roughly **7,500 UAV state records per second** before including camera, alerts, commands, or multiple clients. The central architectural problem is therefore not merely choosing a database; it is separating **durable mission truth**, **replaceable live state**, and **operator-facing realtime delivery**.

The recommended architecture is a behavior-based split:

| Concern | Recommended owner | Why it exists |
|---|---|---|
| Durable mission data | PostgreSQL + PostGIS | Transactional storage for UAV metadata, swarms, targets, routes, waypoints, zones, tasks, commands, and spatial validation. [REF-09] [REF-10] |
| Latest live telemetry | Redis / process memory | Rapid overwrite of the newest state, TTL handling, and shared state for gateway scale-out. Redis Pub/Sub should be treated as at-most-once delivery, so it cannot be the authoritative replay source. [REF-11] |
| Browser live delivery | Native secure WebSocket (`wss://`) | Persistent bidirectional browser/server channel for telemetry, command status, alerts, subscriptions, and reconnect snapshots. [REF-02] |
| Simulator mediation | Simulator adapter | Validates and normalizes telemetry; translates commands; correlates acknowledgements; protects the browser from simulator-specific protocol changes. |
| Historical telemetry / replay | Deliberate later module | Retain selected historical data through a sampled/event-driven design; do not blindly write every 30 Hz update into the operational database. |

> **Primary decision:** Keep the proposed Firestore-like hierarchy as a logical API and domain model (`mission → swarm / UAV / target / route / area`), but do not use individual per-UAV JSON files or document writes as the live 30 Hz telemetry mechanism. The system should persist planning and command state; it should cache and stream the newest telemetry state.





### 1.1 Target-state architecture in one view
The recommended target state is a **modular monolith first, service-ready by boundary**. The frontend calls HTTPS APIs for durable mission bootstrap and planning changes. It keeps one native secure WebSocket connection for live state, alerts, and command status. A backend service validates persistent mutations and command requests; a simulator adapter translates between the simulator and the internal canonical protocol; Redis holds only the newest reusable telemetry state; PostgreSQL/PostGIS remains the durable system of record.

### 1.2 Decisions made by this report
| Decision | Result |
|---|---|
| Frontend/backend separation | Accepted. It creates a stable boundary for simulator changes, authorization, persistence, audit, and multi-client fan-out. |
| Persistent data store | PostgreSQL + PostGIS for relational integrity and spatial queries. |
| Live-state store | Redis/process memory for the newest valid telemetry state, with bounded TTL and snapshot support. |
| Browser realtime transport | Native `wss://` WebSocket with an application protocol named `uav.c2.v1`. |
| Initial telemetry encoding | Compact batched JSON arrays with explicit version and field-index dictionary. |
| Command delivery model | Durable command-service transaction plus acknowledgement/status delivery, not a fire-and-forget UI event. |
| Scale strategy | Start with one deployable backend; split gateway/adapter only when measured load or reliability needs justify it. |

### 1.3 Why the data split matters
A target, route, planned task, and command record require history, constraints, and recovery after restart. A telemetry pose is normally valuable only while it remains the newest known pose. Treating both as equal database writes creates a slow, costly, and difficult-to-recover system. The architecture therefore separates *truth that must endure* from *state that can be reconstructed from the next valid simulator frame*.


## 2. Purpose, Scope, Assumptions, and Non-Goals
### 2.1 Purpose of this report
This report is the target-state architecture decision record for the Project-UAV command-and-control interface. It explains how to preserve the current browser performance model while adding a backend that can safely persist mission planning, expose a stable integration boundary to the simulator, support more than one operator client, and scale without turning live telemetry into a database bottleneck.

It is intentionally more detailed than the PRD. The PRD states product behaviours and acceptance targets; this report translates those needs into ownership boundaries, data classes, protocol rules, deployment concerns, and implementation gates. It should be used by the frontend team, backend team, simulator owner, infrastructure owner, and reviewer as a shared technical baseline.

### 2.2 In scope
- A web-based React + Vite + CesiumJS operational client, retaining direct Cesium entity updates for high-rate movement.
- A future backend with mission API, command service, realtime gateway, simulator adapter, PostgreSQL/PostGIS, and Redis latest-state distribution.
- Mission entities: UAV metadata, swarms, targets, markers, routes, waypoints, areas, tasks, commands, and status history.
- Browser-to-backend transport, message schema principles, snapshots, reconnects, event prioritisation, and command acknowledgement.
- Scale-out from a local/modular-monolith deployment to multiple gateway/API instances behind a reverse proxy/load balancer.
- Security, observability, test, recovery, and deployment design required before the architecture is used beyond a controlled demonstration.

### 2.3 Deliberate non-goals
- This report does not define flight-control algorithms, vehicle autopilot firmware, physics, payload/video codecs, detect-and-avoid logic, or airworthiness certification.
- It does not state that the current six-week frontend deliverable must implement every target-state component.
- It does not prescribe a cloud provider, Kubernetes, Kafka, NATS, or a microservice mesh at the beginning. Those are scale-stage choices, not starting requirements.
- It does not replace legal, aviation, cyber-security, safety-case, or operational approval work that may be required for a real deployment.

### 2.4 Explicit assumptions
| Assumption | Architectural consequence |
|---|---|
| The simulator is the initial live source of flight state. | A simulator adapter owns input validation, normalization, timestamp/sequence handling, and simulator-specific command translation. |
| The operator interface needs at least the PRD baseline of 250 active UAVs at approximately 30 Hz. | Telemetry must be batched and latest-state oriented; 250 × 30 is approximately 7,500 state records per second. |
| Routes, targets, areas, and command history must survive browser/session restart. | These entities belong in durable PostgreSQL/PostGIS storage, not browser memory or a cache. |
| Multiple browser clients are an eventual requirement. | The browser must not connect directly to the simulator, and a reconnect must be able to land on any healthy gateway. |
| Commands can be safety-relevant. | Command processing must be validated, idempotent, acknowledged, durable, and auditable. |

### 2.5 Design boundary: prototype versus target state
The current project can implement a local simulator connection and a frontend-side external telemetry store to satisfy a demonstration. The target state adds durable persistence and server mediation without changing the fundamental frontend rule: telemetry never causes a broad React re-render. This prevents a prototype decision from becoming a production obstacle later.


## 3. Operating Constraints and Capacity Envelope
### 2.1 PRD alignment
The architectural choices below preserve the PRD performance model: batched WebSocket telemetry, a React-external telemetry store, direct Cesium entity updates, ~5 Hz textual panel refresh, a visible WebSocket status, automatic reconnect, and clear command records. [REF-01]

| PRD target | Design implication |
|---|---|
| 250 simultaneously active UAVs | Do not issue per-UAV HTTP calls, per-UAV database writes, or broad React state changes. |
| ~30 Hz telemetry per UAV | Design for batched state frames and latest-state overwrite; at full load, approximately 7,500 state records/sec must be handled. |
| Map-first Cesium UI | Cesium owns high-frequency entity movement; React owns lower-frequency panels and interaction state. |
| Save/load routes, targets, markers, areas | Planning data needs durable identifiers, transactions, versioning, and spatial queries. |
| Command visibility < 500 ms | Commands must bypass telemetry queues, have independent reliability semantics, and expose acknowledgement state. |
| Disconnect surfaced within 2 seconds | Heartbeats, timeouts, reconnect state, a current-state snapshot, and resubscription rules are required. |

### 2.2 The data-frequency mismatch
A UAV tail number, vehicle type, mission assignment, swarm membership, route, and flight plan change relatively infrequently. Position, heading, altitude, speed, fuel, and warnings can change many times per second. Treating both categories as the same kind of storage update makes the durable database part of the critical rendering path, which introduces avoidable delay and creates contention under load.

### 2.3 Anti-patterns to avoid

| Anti-pattern | Why it fails | Replacement |
|---|---|---|
| `/uav/{id}/live.json` written on every update | High write churn, poor audit boundaries, file locking/concurrency risks, and no controlled fan-out. | Redis latest state + a batched telemetry event. |
| Updating one relational `uav` row at 30 Hz | WAL/index activity and database latency enter the live operational path. | Keep stable UAV metadata in PostgreSQL; put live pose in the cache. |
| Browser connects directly to simulator | No safe cross-client fan-out, no stable API, limited command validation/audit, and hard-to-manage reconnects. | Use a simulator adapter and gateway boundary. |
| Duplicating mutable swarm membership in both places | `swarm.memberIds[]` and `uav.swarmId` can diverge during join/leave/swap. | Make `uav.current_swarm_id` authoritative; derive/cache membership. |
| Letting telemetry and commands share an unbounded queue | Old telemetry can delay or hide critical command traffic. | Separate queues or priority lanes; coalesce telemetry only. |

### 2.4 Latency definition
“Zero latency” is physically impossible because packets, serialization, proxying, and display rendering all require time. The right target is **zero avoidable latency**: no database write in the map rendering path, no React render storm, no one-message-per-UAV design unless profiling proves it is harmless, and no unbounded outbound queue. The operator experience should be measured through end-to-end latency, input responsiveness, browser frame time, and command acknowledgement time rather than a vague “zero latency” label.



### 3.1 Capacity model and traffic reasoning
The PRD target should be translated into a capacity model before any claim of “zero latency” is accepted. At 250 vehicles and 30 telemetry updates per second per vehicle, the system receives about 7,500 vehicle-state records per second. The preferred transport unit is a **batch frame** that contains the current state of many subscribed UAVs, not 7,500 independent WebSocket messages.

| Capacity variable | Baseline implication | Engineering rule |
|---|---|---|
| Active UAVs | 250 simultaneously visible | Entity creation, map styling, and selection must remain bounded per UAV. |
| Source telemetry rate | Approximately 30 Hz per UAV | Normalize and coalesce at frame level; retain latest state by UAV ID. |
| Browser display cadence | Typically 60 FPS target, but source remains 30 Hz | Use `requestAnimationFrame` for Cesium consumption; interpolation is visual only. |
| Panel cadence | Approximately 5 Hz | Update only selected/visible text components around every 200 ms. |
| Command feedback | < 500 ms visibility target in PRD | Isolate control/status traffic from coalesced telemetry queues. |
| Multi-client factor | More than one operator can subscribe eventually | Separate source ingestion from subscriber fan-out; do not duplicate simulator connections per browser. |

### 3.2 Quality attributes and measurable success criteria
The architecture is judged by measurable qualities rather than the wording “high performance.” The essential qualities are responsiveness, integrity, availability, recoverability, auditability, security, and evolvability.

| Quality attribute | Target interpretation | Evidence to collect |
|---|---|---|
| Responsiveness | No visible map interaction degradation at the stated fleet load. | Browser main-thread traces, frame-time distribution, pan/zoom/select latency. |
| Integrity | A command is never silently duplicated, redirected, or applied without durable trace. | Command status history, idempotency tests, simulator ACK correlation. |
| Recoverability | Reconnect establishes current state without needing missed frame replay. | Forced disconnect test, snapshot timing, durable bootstrap refresh. |
| Isolation | Simulator schema changes do not require a browser release. | Adapter contract test and versioned canonical messages. |
| Auditability | Every consequential command is attributable and state-transitioned. | Queryable command/audit record. |
| Evolvability | A JSON-to-Protobuf move or service split does not rewrite the UI. | Shared protocol package and boundary tests. |

### 3.3 Performance budget discipline
No component should assume it owns the full latency budget. Allocate, measure, and revisit a practical budget across simulator emission, adapter validation, cache update, gateway fan-out, browser decoding, Cesium update, and UI paint. A component that needs a large budget must justify it with profiling. The first capacity decision is always to remove unnecessary work, such as database writes or React state fan-out, before adding infrastructure.


## 4. Architecture Principles and Decision Rules
- **Separate by behaviour, not technology hype.** Durable data, live latest state, browser delivery, and historical replay have different access patterns and reliability needs.
- **The database owns restart-surviving truth.** Mission configuration, planning geometry, command records, and audit history must remain available after gateway or cache failure.
- **The live cache owns the newest reconstructible state.** A fresh simulator frame can rebuild current UAV state; stale telemetry should not block the UI.
- **WebSocket delivers state; it is not the database.** A client reconnect must recover via a snapshot and durable bootstrap rather than trusting it received every past frame.
- **Commands are not telemetry.** Commands need validation, idempotency, acknowledgements, durable status transitions, and clear audit trails.
- **The browser renders in two clocks.** Direct Cesium position updates are high rate; React panels and text are throttled to a readable cadence.
- **Scale only after measurement.** Start as a modular monolith. Introduce independent services, NATS, Kafka, or Kubernetes only when load tests and operational needs justify them.



### 4.1 Decision hierarchy
When two requirements conflict, use the following hierarchy:
1. Prevent unsafe or incorrect command execution.
2. Preserve accurate operator context and visible connection state.
3. Keep the map interaction responsive under stated load.
4. Preserve durable planning and command history.
5. Prefer a simpler deployable implementation until data proves it is insufficient.

### 4.2 Non-negotiable implementation rules
- The browser must never use incoming high-frequency telemetry as a broad React state trigger.
- A cache miss or Redis restart must not destroy durable mission planning or command history.
- A command can be retried only through its idempotency identity, never by generating a second uncontrolled action.
- A gateway may drop obsolete telemetry but may not silently drop command status, alerts, or durable domain changes.
- A browser reconnect must produce a snapshot before it resumes live visual updates.
- A route, target, or area update becomes visible to other clients only after its durable transaction succeeds.


## 5. Proposed System Architecture
This replaces the earlier text/ASCII layout with a valid Mermaid JS flowchart. The browser uses HTTPS for durable mission bootstrap and planning CRUD; it uses WSS for subscriptions, live telemetry, alerts, and command status. The simulator adapter is the only service that should know simulator-specific framing or command semantics.

```mermaid
flowchart TB
  operator[Operator Browser\nReact + Vite + CesiumJS]
  proxy[Reverse Proxy / L7 Load Balancer\nTLS, WSS upgrade, health checks]

  subgraph backend[Backend Boundary]
    direction TB
    api[Mission API + Command Service\nCRUD, validation, audit]
    gateway[Realtime Gateway Pool\nSubscriptions, snapshots, fan-out]
    adapter[Simulator Adapter\nNormalization, sequencing, ACK correlation]
    redis[(Redis\nLatest state, Pub/Sub, TTL cache)]
    postgres[(PostgreSQL + PostGIS\nDurable mission and spatial data)]

    api --> postgres
    api <--> adapter
    adapter --> redis
    gateway <--> redis
  end

  simulator[Simulator / UAV Telemetry Source]

  operator -->|HTTPS: bootstrap, planning CRUD| proxy
  operator <--> |WSS: telemetry, status, alerts| proxy
  proxy --> api
  proxy --> gateway
  adapter <--> |Telemetry and commands| simulator
```


### 5.1 Full comprehensive architecture diagram
The following end-to-end diagram presents the complete target-state architecture in one view, showing the browser, edge, application, realtime, persistence, observability, and simulator boundaries together with their primary flows.

```mermaid
flowchart TB
  classDef client fill:#E8F1FB,stroke:#1F4E79,stroke-width:1.2px,color:#0F2D4A;
  classDef edge fill:#F7F9FC,stroke:#56738A,stroke-width:1px,color:#23384D;
  classDef svc fill:#EAF7F0,stroke:#2E8B57,stroke-width:1.2px,color:#184B30;
  classDef data fill:#FFF5E6,stroke:#C27B00,stroke-width:1.2px,color:#6B4B00;
  classDef ext fill:#FDEDED,stroke:#B22222,stroke-width:1.2px,color:#5C1010;
  classDef ops fill:#F2ECFF,stroke:#6A3FB0,stroke-width:1.2px,color:#35185E;

  op[Operator Browser
React + Vite + CesiumJS
Cesium entity updates + throttled React panels]:::client
  proxy[Reverse Proxy / L7 Load Balancer
TLS termination · WSS upgrade · health checks · connection draining]:::edge
  auth[Identity / Policy Layer
Authentication · authorization · role checks]:::svc

  subgraph app[Application and Realtime Platform]
    direction TB
    api[Mission API
Bootstrap · planning CRUD · version/conflict control]:::svc
    cmd[Command Service
Validation · idempotency · audit · status lifecycle]:::svc
    gw[Realtime Gateway Pool
Subscriptions · snapshots · scoped fan-out]:::svc
    adapter[Simulator Adapter
Normalization · sequencing · unit checks · ACK correlation]:::svc
    redis[(Redis
Latest live state · Pub/Sub · TTL cache)]:::data
    pg[(PostgreSQL + PostGIS
Durable mission truth · spatial queries · command history)]:::data
    hist[(Optional History / Replay Platform
Sampled telemetry · analytics · debrief)]:::data
    obs[Observability
Logs · metrics · traces · alerts]:::ops
  end

  sim[Simulator / UAV Telemetry Source]:::ext
  admin[Platform / Operations]:::ops

  op -->|HTTPS
bootstrap · CRUD · command requests| proxy
  op <-->|WSS
telemetry · snapshots · alerts · command status| proxy
  proxy --> auth
  auth --> api
  auth --> cmd
  auth --> gw
  api --> pg
  cmd --> pg
  cmd <--> adapter
  api -. publish durable changes .-> gw
  adapter --> redis
  adapter --> hist
  gw <--> redis
  gw -->|initial snapshot + live frames| op
  adapter <--> |telemetry + commands| sim
  obs -. monitors .-> api
  obs -. monitors .-> cmd
  obs -. monitors .-> gw
  obs -. monitors .-> adapter
  obs -. monitors .-> redis
  obs -. monitors .-> pg
  admin -. dashboards / runbooks .-> obs
```

### 5.2 Component responsibilities

| Component | Owns | Does not own |
|---|---|---|
| Operator browser | Map rendering, selected entity state, optimistic UI only where safe, interaction workflow, visual interpolation | Durable mission truth or simulator protocol definitions |
| Mission API + command service | Mission bootstrap, CRUD, input validation, authorization/policy hooks, idempotency, audit, command lifecycle | High-frequency Cesium rendering |
| Realtime gateway pool | WSS upgrades, subscriptions, snapshots, scoped fan-out, connection health | Persistent mission state or simulator translation |
| Simulator adapter | Normalize telemetry, validate sequence/unit constraints, translate outbound commands, correlate ACKs | Browser layout or planning CRUD |
| Redis | Latest-state cache, TTL, lightweight fan-out/distribution, temporary connection metadata | Durable source of truth or guaranteed replay by plain Pub/Sub |
| PostgreSQL + PostGIS | Referential integrity, durable planning, task/command history, geospatial geometry and query support | Unthrottled per-frame telemetry updates |



### 5.3 Primary request and data paths
The target architecture has four intentionally different paths.

| Path | Initiator | Destination | Semantics |
|---|---|---|---|
| Mission bootstrap | Browser | Mission API → PostgreSQL/PostGIS | Durable snapshot of planning objects, UAV metadata, tasks, command states, and versions. |
| Planning mutation | Browser | Mission API → PostgreSQL/PostGIS | Validated create/edit/delete transaction followed by durable-domain notification. |
| Live telemetry | Simulator | Adapter → Redis → WSS gateway → browser | Replaceable newest state; batch/coalesce permitted. |
| Command and status | Browser | Command service → adapter → simulator → command service → WSS gateway | Durable, ordered per command, acknowledged, idempotent, and auditable. |

### 5.4 Failure isolation
The browser should still display the last accepted state and an explicit degraded/disconnected indicator if realtime delivery fails. The planning API should remain independently diagnosable if telemetry ingestion is unavailable. A simulator adapter failure should not corrupt durable plans. Redis disruption should not modify command history. PostgreSQL unavailability should stop durable mutations and commands safely rather than allowing an untracked control action.

### 5.5 Why the simulator adapter is a first-class boundary
The adapter is not merely a socket relay. It owns external protocol risk: message formats, unit conversion, field completeness, sequence normalization, simulator error mapping, and outbound command translation. It lets the browser and core backend use a stable contract even if a simulator implementation changes. This also gives the integration team one place to validate malformed frames and record protocol diagnostics.


## 6. Component Responsibilities and Interaction Boundaries
### 6.1 Interaction-boundary summary
The system is deliberately partitioned so every component has a narrow and testable responsibility. The browser is responsible for rendering and operator interaction; the API/command service is responsible for durable change and policy; the gateway is responsible for connections and fan-out; the adapter is responsible for simulator translation; Redis owns current reconstructible state; PostgreSQL/PostGIS owns durable operational truth.

## 7. Data Ownership, Persistence, and Lifecycle
The system should keep the logical Firestore-style hierarchy because it makes operator workflows and API endpoints understandable. The physical storage should instead use relational tables with foreign keys and PostGIS geometry. This gives one authoritative ownership model while keeping each mission entity independently saveable, editable, auditable, and queryable.

```mermaid
flowchart LR
  subgraph durable[Durable: survives restart]
    pg[(PostgreSQL + PostGIS)]
    entities[Mission, UAV metadata, swarm, target, route, waypoint, area, task, command record]
    pg --- entities
  end

  subgraph live[Live: latest state only]
    redis[(Redis / in-memory state)]
    state[Position, altitude, heading, speed, fuel, warnings, connection metadata]
    redis --- state
  end

  subgraph delivery[Delivery: not storage]
    ws[Native WSS Gateway]
    clients[Subscribed browser clients]
    ws <--> clients
  end

  pg -->|bootstrap + durable deltas| ws
  redis -->|snapshot + telemetry frames| ws
```

### 7.1 Store selection matrix

| Data class | Examples | Store | Mutation rule |
|---|---|---|---|
| Stable identity/configuration | Tail number, vehicle type, capabilities, default runway, operational state | PostgreSQL | Change through validated API/service operations. |
| Mission and planning | Swarms, targets, markers, routes, waypoints, areas, no-fly zones, tasks | PostgreSQL + PostGIS | Use transactions and version increments where concurrent editing is possible. |
| Command lifecycle | Pending/sent/acknowledged/executing/completed/failed/cancelled | PostgreSQL | Append status transitions and retain audit information. |
| Latest telemetry | Lat/lon/alt, heading, speed, fuel, warnings, telemetry sequence | Redis / memory | Overwrite the newest valid value; expire when stale. |
| Temporary fan-out | Telemetry events and scoped notifications | Redis Pub/Sub or equivalent | Replaceable; not sufficient for replay because Pub/Sub is at-most-once. [REF-11] |
| Durable stream/replay later | Mission replay, debugging evidence, multi-consumer history | Redis Streams, NATS JetStream, Kafka, or time-series storage | Add only after retention/replay requirements are explicit. [REF-12] [REF-14] |

### 7.2 Recommended relational module
Use **PostgreSQL + PostGIS** as the persistent storage module. PostgreSQL supplies transactions, constraints, indexes, roles, and operational maturity; PostGIS adds spatial types and functions for mission geometry. [REF-09] [REF-10]

Important relational rules:
- `missions` is the root scope for all persistent operational entities.
- `uavs.current_swarm_id` is the authoritative mutable membership relationship.
- Store route and area geometry in PostGIS, but retain individual waypoints where editing/order/constraints are required.
- Store circle center and radius explicitly when circles must remain editable; derive a polygon only where spatial operations require it.
- Use a `version` field for planning objects and reject/merge conflicting updates rather than overwriting silently.
- Keep `parameters`, display style, capability details, and rule extensions in bounded JSONB columns only when schema flexibility is genuinely useful; keep relationships and important queryable fields as normal columns.



### 7.3 Data lifecycle from creation to archival
1. **Create:** a planner creates a target, route, area, or task through the mission API.
2. **Validate:** the backend validates identity, mission scope, geometry, version, and business rules.
3. **Commit:** PostgreSQL/PostGIS commits the durable record and increments its version.
4. **Notify:** subscribed clients receive a small domain-change message; they fetch a delta or apply a supplied durable object version.
5. **Operate:** a command references stable durable IDs such as `routeId`, `targetId`, or `areaId`; live telemetry remains separate.
6. **Retain:** command/audit history follows an approved retention policy; optional telemetry history is sampled or event-driven, not automatically every frame.
7. **Archive or delete:** policy controls mission closure, export, retention lock, and secure deletion. Deletion of an object referenced by an active task must be rejected or handled through an explicit replacement/cancel workflow.

### 7.4 Concurrency and optimistic locking
Planning objects can be edited by more than one client in the future. Every editable durable object should carry a monotonically increasing `version` or an ETag. The client submits the version it last read. If the stored version no longer matches, the API returns a conflict response containing enough current information for the UI to prompt the operator rather than silently overwriting another operator’s work.

### 7.5 History and replay policy
Latest telemetry is not history. A later replay/debrief feature should be designed explicitly with a retention policy, downsampling policy, storage cost model, and time synchronization scheme. Possible options include sampled position records, event-triggered records around commands/alerts, Redis Streams for bounded operational continuity, or a dedicated event/time-series platform. The current architecture intentionally leaves that choice deferred until replay or analytics requirements are concrete.

### 7.6 Data ownership checklist
| Question | Required answer |
|---|---|
| Can this record be recreated from the next simulator frame? | If yes, it belongs in live state/cache, not the durable mission table. |
| Does a command need to point to it later? | If yes, create a durable identifier and retain it according to policy. |
| Must it survive restart and be auditable? | If yes, PostgreSQL/PostGIS owns it. |
| Does it need geospatial containment/intersection/distance logic? | Use PostGIS geometry plus appropriate spatial indexes. |
| Is it an extension that varies by vehicle or mission? | Use bounded JSONB only after core queryable fields are modeled normally. |


## 8. Relational and Geospatial Mission Model
The following Mermaid ER diagram expresses the durable logical model. It intentionally excludes high-frequency telemetry because telemetry is not the same type of domain entity as a route, target, or command record.

```mermaid
erDiagram
  MISSION ||--o{ UAV : contains
  MISSION ||--o{ SWARM : contains
  MISSION ||--o{ TARGET : contains
  MISSION ||--o{ MARKER : contains
  MISSION ||--o{ ROUTE : contains
  ROUTE ||--o{ ROUTE_WAYPOINT : orders
  MISSION ||--o{ AREA : contains
  MISSION ||--o{ TASK : schedules
  MISSION ||--o{ COMMAND : records
  SWARM ||--o{ UAV : groups
  UAV ||--o{ COMMAND : receives
  SWARM ||--o{ COMMAND : receives

  MISSION {
    uuid id PK
    string name
    string status
  }
  UAV {
    uuid id PK
    uuid mission_id FK
    uuid current_swarm_id FK
    string tail_number
    jsonb capabilities
  }
  SWARM {
    uuid id PK
    uuid mission_id FK
    string name
    string formation
  }
  TARGET {
    uuid id PK
    uuid mission_id FK
    geometry location
    string priority
  }
  ROUTE {
    uuid id PK
    uuid mission_id FK
    geometry line
    int version
  }
  ROUTE_WAYPOINT {
    uuid id PK
    uuid route_id FK
    int sequence_no
    geometry location
  }
  AREA {
    uuid id PK
    uuid mission_id FK
    geometry boundary
    string area_type
  }
  TASK {
    uuid id PK
    uuid mission_id FK
    string status
  }
  COMMAND {
    uuid id PK
    uuid mission_id FK
    string command_type
    string status
    string idempotency_key
  }
```

### 8.1 Proposed core tables

| Table | Purpose | Important fields |
|---|---|---|
| `missions` | Root operational scope | `id`, `name`, `status`, `operational_area`, timestamps |
| `uavs` | Stable vehicle identity/configuration | `id`, `mission_id`, `tail_number`, `current_swarm_id`, `capabilities`, `status` |
| `swarms` | Group configuration | `id`, `mission_id`, `name`, `colour`, `formation`, `status` |
| `targets` | Commandable durable map points | `id`, `mission_id`, `name`, `priority`, `location`, `altitude_m` |
| `markers` | Reference points for map/operator distance context | `id`, `mission_id`, `name`, `location` |
| `routes` | Route identity and derived geometry | `id`, `mission_id`, `name`, `line`, `total_length_m`, `version` |
| `route_waypoints` | Ordered editable route points | `id`, `route_id`, `sequence_no`, `location`, `altitude_m`, `speed_constraint_mps`, `action` |
| `areas` | Generic spatial zone model | `id`, `mission_id`, `area_type`, `boundary`, altitude bounds, timing, rules |
| `tasks` | Planned and historical timeline rows | `id`, `mission_id`, entity scope, schedule/order, `status`, payload |
| `commands` | Durable control/audit lifecycle | `id`, `mission_id`, target, type, parameters, status, idempotency, timestamps |

### 8.2 Spatial queries enabled by PostGIS
- Does a candidate route intersect any active no-fly or restricted zone?
- Is a UAV currently inside an avoidance area or beyond the mission boundary?
- Which UAVs, targets, or markers are inside a map selection bounding box?
- What is the distance from a selected UAV to an assigned target, marker, runway, or emergency area?
- Which planning objects overlap or are within a defined radius of a proposed target?

### 8.3 Example durable schema fragment
```sql
CREATE TABLE uavs (
  id UUID PRIMARY KEY,
  mission_id UUID NOT NULL REFERENCES missions(id),
  current_swarm_id UUID NULL REFERENCES swarms(id),
  tail_number TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
  operational_status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (mission_id, tail_number)
);

CREATE TABLE route_waypoints (
  id UUID PRIMARY KEY,
  route_id UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  sequence_no INTEGER NOT NULL,
  location geometry(Point, 4326) NOT NULL,
  altitude_m DOUBLE PRECISION NULL,
  speed_constraint_mps REAL NULL,
  action TEXT NULL,
  UNIQUE (route_id, sequence_no)
);
```



### 8.4 Referential integrity and delete rules
The relational schema should protect operator planning from accidental orphan records. Foreign keys connect each entity to `missions`; `route_waypoints` use `ON DELETE CASCADE` only when deleting an entire route is explicitly allowed; command records should normally preserve their historical reference even if a target or route is retired. Prefer status/archival flags for records with audit significance instead of destructive deletion.

### 8.5 Coordinate, altitude, and geometry conventions
- Store latitude/longitude in WGS84 using SRID 4326 for interoperable geometry exchange.
- Store altitude in an explicit numeric column with a named datum such as EGM96, consistent with the PRD; do not hide datum semantics in a generic `altitude` label.
- Store a circle as center point plus radius when editability matters. Create a derived polygon only for spatial calculations or map display if necessary.
- Calculate distance/area using a method appropriate to the required precision and geometry type; document the method and units in the API contract.
- Validate geometry validity, mission ownership, and altitude bounds before a planning object is made operational.

### 8.6 Index and query design
| Query class | Suggested design |
|---|---|
| Mission bootstrap | Composite B-tree indexes beginning with `mission_id`; fetch only fields needed for initial map setup. |
| Route waypoint ordering | Unique `(route_id, sequence_no)` index. |
| Current swarm membership | Index `uavs(mission_id, current_swarm_id)`. |
| Map selection / spatial check | GiST spatial index on PostGIS geometry columns. |
| Command timeline | Index `(mission_id, issued_at DESC)` plus status/target indexes used by timeline filters. |
| Audit lookup | Index command ID, idempotency key, target, and correlation ID. |

### 8.7 Example spatial validation sequence
Before a route is marked ready for assignment, validate that its line belongs to the mission coordinate system, has an acceptable number of waypoints, contains no duplicate adjacent vertices, respects altitude constraints, and does not intersect active no-fly/restricted areas unless an approved override reason is present. Persist the validation result or validation version so an operator can distinguish a draft object from one that has passed operational checks.


## 9. Real-Time Telemetry Architecture
### 9.1 Canonical live-state rule
Every telemetry frame must be validated before it becomes current state. The adapter checks the message type/version, simulator identity, required fields, coordinate units, timestamps, and monotonic sequence. Only then does it overwrite the latest state keyed by mission and UAV ID. Invalid or stale frames are logged, counted, and discarded without changing the map state.

Suggested key shape:
```text
mission:{missionId}:uav:{uavId}:live

{
  "sequence": 884092,
  "capturedAt": "2026-07-04T08:14:23.420Z",
  "position": { "lat": 41.0182, "lon": 28.9643, "altM": 842.5 },
  "headingDeg": 123.4,
  "speedMps": 44.8,
  "fuelPct": 72.1,
  "warnings": []
}
```

### 9.2 Telemetry ingestion, fan-out, and rendering
```mermaid
flowchart TB
    simulator["Simulator telemetry source<br/>batched frames"]
    adapter["Simulator Adapter<br/>validate · normalize · sequence gate"]
    latest[("Latest-state cache<br/>per UAV · TTL")]
    pubsub["Pub/Sub<br/>replaceable current-state update"]
    gateway["Native WSS Gateway<br/>scope · coalesce · fan-out"]
    queue["Bounded telemetry queue<br/>keep newest frame only"]
    metrics["Metrics + logs<br/>malformed / stale counters"]

    subgraph browser["Browser rendering loop"]
        direction LR
        store["External telemetry store<br/>keyed by UAV ID"]
        raf["requestAnimationFrame<br/>consume newest state"]
        cesium["Direct Cesium updates<br/>position + orientation"]
        panel["Selected-UAV panel<br/>React refresh at 5 Hz"]
        store --> raf --> cesium
        store --> panel
    end

    simulator -->|"batched telemetry frame"| adapter
    adapter -->|"overwrite latest state"| latest
    adapter -->|"publish current update"| pubsub
    adapter -. "reject malformed or stale frame" .-> metrics
    latest -->|"snapshot after subscribe / reconnect"| gateway
    pubsub -->|"scoped current update"| gateway
    gateway -->|"coalesced newest telemetry frame"| queue
    queue --> store
```

### 9.3 Backpressure policy
Telemetry is a **state stream**, not an event log. When a browser or gateway cannot keep up, the system should prefer the newest valid state to a growing queue of old positions. The following policy avoids stale map motion:
- Keep at most a bounded number of outbound telemetry frames per subscription; replace queued older frames with the newest one.
- Preserve sequence numbers and timestamps so the browser can ignore stale messages even if they arrive late.
- Never coalesce safety alerts, command acknowledgements, or durable domain changes into the telemetry lane.
- Measure dropped/coalesced frames explicitly; silent degradation hides capacity problems.
- On reconnect, send a snapshot first; then resume live frames. Do not rely on ordinary Pub/Sub to fill an arbitrary gap because Redis Pub/Sub is at-most-once. [REF-11]



### 9.4 Ingestion validation and acceptance rules
Telemetry must be treated as untrusted input, even when it comes from a simulator. The adapter should reject a frame before it reaches browser clients when any required invariant fails.

| Validation class | Example rule | Outcome on failure |
|---|---|---|
| Envelope | Supported type/version and bounded frame size. | Reject frame; increment protocol error metric. |
| Identity | UAV ID exists in the mission scope or is allowed by controlled discovery policy. | Quarantine/log; do not create arbitrary browser entities. |
| Sequence | Sequence is newer than the last accepted sequence for the relevant source/UAV. | Drop as stale/duplicate; count it. |
| Time | Capture timestamp is within configured skew limits. | Mark degraded or reject according to source policy. |
| Units/ranges | Latitude/longitude/heading/speed/altitude are finite and in agreed bounds. | Reject malformed state; preserve prior valid state. |
| Mapping | Swarm ID and extended fields fit the canonical model. | Normalize, mark unknown optional values, or reject required mismatches. |

### 9.5 Cache keys, freshness, and TTL
A latest-state cache entry should be keyed by mission and UAV identity, for example `mission:{missionId}:uav:{uavId}:live`. Each entry includes source sequence, capture time, normalization time, and freshness metadata. A TTL does not mean the vehicle has disappeared; it means the cached state is no longer considered fresh. The browser must show a stale/degraded indication and should not fabricate movement from old data.

### 9.6 Fan-out and subscription scoping
A client should subscribe only to the mission/swarms/UAV details it is allowed to see. The gateway can send a coarse mission-level position stream while providing extended fields such as diagnostics, camera control metadata, or warning details only for selected scopes. Scope filtering reduces bandwidth and prevents accidental disclosure of data that a user does not need.

### 9.7 Telemetry state is not command-authoritative
Rendered interpolation can make a 30 Hz source stream look smooth on a 60 Hz display. That interpolation is a visual convenience only. It must never be used as an authoritative source for command parameters, predicted safety decisions, or audit values. Commands use the last accepted canonical state or server-side validation rules, not a potentially interpolated browser value.


## 10. Command and Control Reliability
Commands must have stronger guarantees than telemetry. A position update can be replaced by a newer position. A takeoff, route change, dive, swap, cancel, or return-to-runway instruction cannot be silently duplicated, reordered, or lost.

```mermaid
sequenceDiagram
  autonumber
  participant O as Operator Browser
  participant API as Command Service
  participant DB as PostgreSQL
  participant A as Simulator Adapter
  participant S as Simulator
  participant GW as WSS Gateway

  O->>API: command(commandId, idempotencyKey, target, params)
  API->>API: validate identity, policy, mission state, parameters
  API->>DB: write command status = pending
  API->>A: dispatch canonical command
  A->>S: translate and transmit
  S-->>A: acknowledgement / status
  A-->>API: correlated status
  API->>DB: append status transition + audit
  API-->>GW: publish command_status
  GW-->>O: command_status
  Note over O,S: Commands are durable, idempotent, acknowledged, and auditable.
```

### 10.1 Required command fields
```json
{
  "type": "command",
  "version": 1,
  "commandId": "uuid",
  "idempotencyKey": "uuid",
  "issuedAt": "2026-07-04T08:14:23.420Z",
  "missionId": "mission-alpha",
  "targetType": "uav",
  "targetId": "uav-101",
  "command": "go_to_target",
  "parameters": { "targetId": "target-17" }
}
```

### 10.2 Command state machine

| Status | Meaning | Permitted next statuses |
|---|---|---|
| `pending` | Accepted by command service but not yet dispatched | `sent`, `rejected`, `cancelled` |
| `sent` | Forwarded to simulator adapter / simulator | `acknowledged`, `failed`, `cancelled` |
| `acknowledged` | Simulator accepted responsibility | `executing`, `completed`, `failed`, `cancelled` |
| `executing` | Command has begun execution | `completed`, `failed`, `cancelled` |
| `completed` | Simulator confirmed completion | terminal |
| `failed` | Simulator or validation reported failure | terminal, with reason code |
| `cancelled` | Cancel request accepted under policy | terminal or a defined cancellation-pending state |

### 10.3 Command safeguards
- `commandId` identifies the command record and trace.
- `idempotencyKey` prevents accidental duplicate dispatch across retries or reconnects.
- The command service validates target existence, target scope, allowed mission state, parameter units, and safety/authorization policy before dispatch.
- The UI confirmation dialog is not the audit record; the durable command row and status transitions are.
- Command acknowledgements and errors have their own priority channel or bounded independent queue, never a telemetry coalescing queue.



### 10.4 Command processing transaction pattern
A command request should be processed as a short durable workflow:
1. Authenticate the caller and authorize the requested action against mission, swarm/UAV, and command policy.
2. Validate command schema, parameter units, target state, and safety preconditions.
3. Insert the command record as `pending` with `commandId`, `idempotencyKey`, issuer, target, and correlation metadata.
4. Dispatch a canonical command to the simulator adapter only after the durable write succeeds.
5. Persist every acknowledgement, rejection, execution transition, timeout, cancellation, or completion result.
6. Publish only the resulting status transition to subscribed browser clients.

This pattern creates a defensible audit trail and ensures that an API retry cannot issue a hidden second command.

### 10.5 Timeouts, retries, cancellation, and ambiguity
| Situation | Required behavior |
|---|---|
| Browser loses response after command submission | Browser queries or receives status by `commandId`; it does not generate a new action blindly. |
| Adapter has no simulator ACK by timeout | Command changes to a visible timeout/uncertain state; the retry policy is command-specific and auditable. |
| Operator submits same idempotency key | Service returns the original command result/status rather than dispatching again. |
| Cancellation requested | Persist cancellation request; adapter/simulator confirms whether the command was cancelled, completed already, or cannot be cancelled. |
| Simulator reports execution failure | Store a normalized reason code plus simulator detail safe for display/logging. |
| Bulk action | Create a parent bulk-operation record and child command records so partial outcomes are visible. |

### 10.6 Transactional outbox and status publishing
Where command status notifications are sent through a gateway after a database write, use an outbox-like pattern or an equivalent reliable publishing mechanism. The intent is simple: a committed command status must not disappear merely because the process crashes between database commit and realtime publication. The gateway can recover by reading durable state on reconnect, but an outbox improves prompt cross-client notification without relying on a fragile in-memory hand-off.

### 10.7 Human confirmation versus server enforcement
Confirmation dialogs reduce operator error, but they are not the safety boundary. The server must independently validate authorization, target scope, mission state, parameter constraints, and command policy. For consequential actions such as dive, bulk cancel, or swarm swap, persist the confirmation context and enforce the policy server-side. A malicious or modified browser must not bypass a safety rule.


## 11. WebSocket Protocol Strategy and Architecture Decision

> **Why this chapter was expanded.** The earlier draft compressed the protocol discussion into a narrow comparison table. This chapter now separates the architectural decision, the protocol layers, the candidate technologies, the initial message contract, and the evidence-based upgrade path.

### 9.1 Decision at a glance

**Decision in one sentence:** use native secure WebSocket (`wss://`) with the application subprotocol `uav.c2.v1`; start telemetry with compact batched JSON arrays; keep commands durable and acknowledged through the command service; adopt Protobuf binary telemetry only if measured bandwidth or decode pressure justifies the added tooling.

| Decision area | Project-UAV baseline |
|---|---|
| Browser transport | Native WSS behind the reverse proxy / load balancer. |
| Application subprotocol | `uav.c2.v1`, negotiated through `Sec-WebSocket-Protocol`. |
| Initial telemetry encoding | Compact batched JSON arrays with a published array-index dictionary. |
| Command submission | HTTPS command service request with idempotency; command status returns over WSS. |
| Control / telemetry separation | Separate logical lanes and bounded queues. Telemetry is coalescible; commands, acknowledgements, alerts, and durable deltas are not. |
| Upgrade path | Protobuf binary frames only after an evidence-based benchmark decision. |
| Simulator / vehicle boundary | Adapter-owned protocol; MQTT is optional only when that ecosystem is already MQTT-first. |

RFC 6455 defines WebSocket as a browser/server two-way message protocol with an opening handshake followed by framed data transfer. It supports text, binary, and control frames, as well as application subprotocol negotiation through `Sec-WebSocket-Protocol`. [REF-02]

### 9.2 Three layers that must not be confused

Choosing WebSocket solves only the transport choice. Project-UAV must also choose an encoding and an application contract.

| Layer | Question answered | Project-UAV choice |
|---|---|---|
| Transport | How does the browser keep a two-way realtime connection? | Native WSS through the HTTPS edge; RFC 6455 handshake, ping/pong, close behaviour, and proxy upgrade support. |
| Encoding | How are fields represented on the wire? | Compact JSON arrays first; Protobuf only when measurement shows it is necessary. |
| Application contract | What do messages mean, and what happens on retry or reconnect? | Versioned `uav.c2.v1` envelope, sequence numbers, snapshot recovery, idempotency, ACK/error taxonomy, and scoped subscriptions. |

### 9.3 The recommended baseline: native WSS + `uav.c2.v1`

Native WSS gives the browser a standards-based persistent two-way channel without additional framework packet formats. A named application subprotocol keeps the browser-to-gateway contract explicit and permits a future controlled version transition.

- Use WSS for browser subscriptions, telemetry snapshots, live telemetry frames, command status, alarms, and durable domain-change notifications.
- Use an HTTPS command endpoint initially for command creation because request/response semantics, validation failures, idempotency keys, and audit writes are easier to control and observe there.
- Publish command status to the browser over WSS so the timeline and map update without polling.
- Do not permit the browser to speak the simulator protocol directly. The simulator adapter owns normalization, schema validation, unit conversion, sequence checks, and ACK correlation.

### 9.4 Candidate options and the actual Project-UAV decision

#### A. Native WSS + compact batched JSON arrays — adopt now

This is the fastest integration path and fits the PRD’s array-serialised telemetry direction. A frame carries the newest state for the subscribed UAV scope; it must not emit one independent WebSocket message and one independent JSON object per UAV. The contract publishes a stable index map, units, sequence semantics, and version. This is the recommended initial telemetry format.

#### B. Native WSS + Protocol Buffers — conditional production upgrade

Protocol Buffers provides typed schemas, generated cross-language models, and controlled schema evolution. It is the preferred binary upgrade because simulator adapter, gateway, and TypeScript client can share a concrete contract. Adopt it only when load tests show meaningful bandwidth, allocation, or decode-time pressure with the compact JSON baseline. [REF-03]

#### C. MessagePack or FlatBuffers — do not make them the default

MessagePack is a viable flexible binary encoding when a schema-generation workflow is unwanted. FlatBuffers can reduce allocation and parsing work, but its complexity is not justified before measurement. Pick one binary approach if needed; do not carry multiple codecs without an interoperability reason. [REF-04] [REF-05]

#### D. Socket.IO — useful for some dashboards, not the primary C2 telemetry path

Socket.IO adds its own client/server protocol, rooms, fallback behaviour, acknowledgements, and reconnection helpers. Those conveniences can be useful for lower-rate collaboration or admin interfaces, but the main telemetry path benefits from direct control over batching, protocol size, sequence handling, and backpressure. A raw WebSocket client does not speak Socket.IO directly. [REF-07]

#### E. MQTT over WebSocket — use only at the simulator/device boundary when justified

MQTT is appropriate when the simulator, ground station, or vehicle ecosystem already exposes brokered MQTT topics. In that case, the adapter bridges MQTT internally to native browser WSS. Do not make MQTT the default browser C2 protocol merely because it is common in IoT; it adds a broker/topic contract where a focused browser application contract is clearer. [REF-06]

#### F. STOMP, WAMP, and WebTransport — defer

STOMP and WAMP are generic messaging/RPC models with more framework semantics than the focused Project-UAV realtime path requires. WebTransport is a promising future option for reliable streams and datagrams, but it should remain an R&D option until target browser, proxy, load-balancer, and operational support are validated in the actual deployment environment. [REF-08] [REF-15] [REF-16]

### 9.5 Telemetry and control have different delivery rules

The most important protocol decision is not JSON versus Protobuf. It is the distinction between a replaceable state update and a consequential command. The transport can carry both, but the gateway must maintain independent logical lanes and independent backpressure policies.

| Lane | Examples | Delivery and queue rule |
|---|---|---|
| Telemetry lane | Position, altitude, heading, speed, fuel, latest warnings. | Coalesce aggressively. Keep newest valid state only. Old positions may be dropped when a browser or gateway is behind. |
| Control lane | Command creation, ACK / rejection, execution status, bulk cancellation result. | Never coalesce. Persist state transition first, preserve order within a command, correlate by `commandId` and `idempotencyKey`. |
| Safety / alert lane | Fault alarms, connection loss, policy violation, simulator schema error. | Never hide behind telemetry traffic. Use priority delivery and explicit user-visible status. |
| Domain-change lane | Target / route / area / swarm membership edits. | Durable API mutation first; notify subscribed clients through WSS only after durable commit. |

### 9.6 Initial telemetry contract: compact but explicit

The first implementation should use one compact telemetry frame per simulator tick or subscription tick. The outer envelope identifies the type, version, sequence, capture time, and mission. The nested array contains the latest known state for each included UAV. The field index dictionary is part of the protocol contract and must be versioned.

```json
[
  "telemetry_frame",
  1,
  884092,
  "2026-07-04T08:14:23.420Z",
  "mission-alpha",
  [
    [101, 7, 41.0182, 28.9643, 842.5, 123.4, 44.8, 72.1],
    [102, 7, 41.0183, 28.9645, 844.1, 124.0, 44.2, 71.8]
  ]
]
```

Array index dictionary: `0=UAV_ID`, `1=Swarm_ID`, `2=latitude_deg`, `3=longitude_deg`, `4=altitude_m`, `5=heading_deg`, `6=speed_mps`, and `7=fuel_pct`. An extension must never silently shift a prior index. Add a new version or explicit extension container instead.

### 9.7 Subscription, snapshot, and stale-frame rules

A client cannot assume it received every prior live frame. On a new subscription or reconnect, the gateway sends a latest-state snapshot for the requested mission/swarms/UAVs. The snapshot establishes the rendering baseline. After it is applied, subsequent telemetry frames are accepted only when their sequence or capture timestamp is newer than the stored state for that UAV.

- The subscription request includes mission scope, optionally swarm/UAV scope, and requested data detail level.
- The gateway reads current state from Redis (or an equivalent shared cache) and emits `telemetry_snapshot` before streaming `telemetry_frame` messages.
- The browser stores the latest accepted state per UAV outside React, then consumes it in `requestAnimationFrame` for direct Cesium entity updates.
- When pressure is detected, the gateway replaces obsolete queued telemetry with a newer frame. It never performs this replacement for control or alert messages.
- Plain Redis Pub/Sub is at-most-once; use it for replaceable live distribution, not replay guarantees. Add Streams, NATS JetStream, Kafka, or history storage only when explicit replay/retention requirements exist. [REF-11] [REF-12] [REF-14]

### 9.8 Protocol versioning and compatibility rules

The integration contract needs a compatibility policy before independent simulator, backend, and frontend work begins.

| Rule | Required behaviour |
|---|---|
| Subprotocol | Browser requests `uav.c2.v1`. Gateway accepts only supported versions and rejects unsupported clients with a clear recovery path. |
| Envelope version | Every JSON or binary message carries a version. A consumer rejects unsupported major versions safely and counts the error. |
| Unknown data | Unknown optional fields may be ignored only when the schema explicitly allows it. Unknown required fields/types are protocol errors, not guesses. |
| Units | Publish and validate WGS84 latitude/longitude, EGM96 or clearly defined altitude reference, degrees, metres, metres/second, and timestamp basis. |
| Sequence / time | Every telemetry source frame has a monotonic sequence plus capture time. Browser and gateway discard stale state per UAV. |
| Command retry | A retry reuses `idempotencyKey`. A new operator action creates a new `commandId` and a new idempotency key. |

### 9.9 Benchmark gate: when to move from JSON to Protobuf

Do not upgrade because binary sounds faster. Upgrade when a benchmark identifies a real constraint and expected gains offset the cost of generated schemas, synchronized artifacts, binary debugging, and compatibility maintenance.

| Measure | Keep compact JSON when | Consider Protobuf when |
|---|---|---|
| Network bandwidth | Traffic remains comfortably below the operational network budget with realistic subscriptions and safety margin. | Frame size or aggregate traffic is a meaningful bottleneck under realistic multi-client load. |
| Browser decode time | Decode and transformation stay within the main-thread budget without dropped frames or interaction lag. | Profiling identifies decoding / allocation as a material contributor to missed frames or responsiveness loss. |
| Gateway CPU / memory | Coalescing and fan-out remain stable with headroom. | Serialization / parsing becomes an independent gateway bottleneck. |
| Operational tooling | Human-readable frames speed simulator integration and diagnosis. | Schema generation, replay tools, and observability support binary inspection sufficiently well. |

### 9.10 Protocol selection decision tree

```mermaid
flowchart TD
  start[Need browser realtime?] -->|Yes| native[Native WSS baseline]
  native --> needDebug{Need fastest simulator integration and human-readable frames?}
  needDebug -->|Yes| compact[Compact batched JSON arrays]
  needDebug -->|No / Later| perf{Benchmark shows JSON bandwidth or decode pressure?}
  perf -->|Yes| proto[Protobuf binary frames]
  perf -->|No| compact

  native --> broker{Vehicle/simulator ecosystem already MQTT-first?}
  broker -->|Yes| mqtt[MQTT within simulator/device boundary\nBridge to native browser WSS]
  broker -->|No| direct[Direct adapter to native WSS gateway]

  native --> rAndD{Need unreliable datagrams and validated HTTP/3 support?}
  rAndD -->|Future experiment| wt[WebTransport R&D]
  rAndD -->|No| keep[Keep WSS]

  compact --> control[Commands: idempotency + ACK + audit]
  proto --> control
```

### 9.11 Final protocol decisions

- **Accepted now:** native WSS, `uav.c2.v1`, compact batched JSON telemetry, snapshot-on-subscribe/reconnect, Redis latest state, and a separate durable command service.
- **Accepted conditionally:** Protobuf binary telemetry after evidence from a repeatable 250-UAV / 30 Hz benchmark.
- **Accepted only at an internal boundary when applicable:** MQTT, if the simulator/device environment is already MQTT-first.
- **Deferred:** Socket.IO as primary C2 telemetry, STOMP, WAMP, FlatBuffers, WebTransport production use, and a durable event platform until an explicit requirement justifies them.



### 11.12 Application message catalogue
The `uav.c2.v1` contract should identify every message category explicitly. A client must never infer message meaning only from the shape of a JSON array.

| Message type | Direction | Durability / delivery rule | Purpose |
|---|---|---|---|
| `subscribe` | Browser → gateway | Control lane; validated before subscription starts. | Requests a mission/scope/detail subscription. |
| `telemetry_snapshot` | Gateway → browser | Latest-state baseline; required after subscribe/reconnect. | Establishes current state for the subscribed scope. |
| `telemetry_frame` | Gateway → browser | Replaceable/coalescible. | Carries newest batched live state. |
| `command_status` | API/gateway → browser | Durable state transition; never coalesce. | Updates timeline/map confirmation/error state. |
| `alert` | Gateway → browser | Priority delivery; never hidden behind telemetry. | Signals fault, stale data, policy problem, or connection issue. |
| `domain_delta` | API/gateway → browser | Sent after durable transaction commit. | Announces target/route/area/swarm/task changes. |
| `system_status` | Gateway → browser | Current service/connectivity indicator. | Shows connected/reconnecting/degraded state. |
| `protocol_error` | Either direction | Explicit, bounded error response. | Communicates unsupported version, invalid payload, or scope denial. |

### 11.13 Heartbeats, close behavior, and connection health
WebSocket has protocol-level ping/pong control frames, but application-level health also needs a semantic status model. The gateway should detect a dead client or upstream source using a heartbeat interval and timeout compatible with proxy idle timeouts. A browser shows `connected`, `reconnecting`, `stale`, or `disconnected`; it should never silently display an old map as if it were current. NGINX documents that WebSocket proxying requires forwarding the upgrade headers and that idle connections need an appropriate timeout or periodic traffic. [REF-13]

### 11.14 Size limits, rate limits, and compression policy
The gateway should enforce a maximum inbound message size, maximum subscription count, maximum command rate, and bounded telemetry queue per client. Reject oversize or malformed messages safely. Disable WebSocket compression by default unless it is benchmarked and reviewed because compression can interact poorly with sensitive data and can create non-obvious memory/CPU pressure. OWASP recommends WSS, Origin validation, message validation, resource limits, and security logging for WebSocket applications. [REF-19]

### 11.15 Recommended protocol choices by deployment stage
| Stage | Browser transport | Encoding | Notes |
|---|---|---|---|
| Prototype/demo | Direct simulator WebSocket only if isolated and controlled | Existing simulator payload / compact JSON | Acceptable only within project scope; do not treat as production boundary. |
| Initial backend | Native WSS + `uav.c2.v1` | Compact batched JSON arrays | Lowest integration risk; easiest diagnosis. |
| Measured high-load stage | Native WSS + `uav.c2.v1` | Protobuf binary telemetry if benchmark gate passes | Preserve the same message semantics and browser API. |
| Device/broker ecosystem | MQTT internally + adapter bridge | MQTT payload as required internally; browser remains WSS | Avoid coupling browser UI to broker topology. |
| Advanced transport R&D | WebTransport experiment | Separate reliable and datagram design only after validation | Not the initial production baseline. |



### 11.16 Detailed serialization and wire-format strategy

#### 11.16.1 Decision in one sentence
Project-UAV shall **not** use text bit strings, hexadecimal/base16 strings, or base64 strings as the primary representation for high-rate telemetry. The system shall keep readable JSON objects for durable HTTP APIs, use compact batched JSON arrays as the initial WSS telemetry format, and move to **raw binary WebSocket payloads encoded with Protocol Buffers** only when a repeatable benchmark shows a real bandwidth or decode-cost problem. A manually designed fixed-width binary codec is a final, telemetry-only optimization—not the default architecture.

This distinction matters because “binary”, “hex”, “bit string”, “compression”, and “encryption” solve different problems. WebSocket provides a two-way message transport and permits both text and application-defined binary frames; the application must still define the bytes in each frame. [REF-02]

#### 11.16.2 Do not force one format across the whole system
A single representation everywhere looks tidy on a whiteboard but is not a good operational design. Planning entities, commands, live telemetry, database records, audit history, and simulator messages have different requirements for readability, field evolution, latency, and queryability.

| System path | Recommended representation | Why |
|---|---|---|
| Browser → Mission API | HTTPS JSON objects | Human-readable, simple validation errors, stable CRUD semantics, easy browser tooling. |
| Mission API → PostgreSQL/PostGIS | Normal relational columns, JSONB only for bounded extensions, PostGIS geometry | Queryable, constrained, transactional data—not opaque telemetry blobs. |
| Simulator → Adapter | Existing simulator protocol, translated at the adapter boundary | Keeps simulator-specific framing out of the browser and core domain. |
| Adapter → Gateway → Browser telemetry | Compact batched JSON arrays initially; Protobuf binary frames after benchmark | High-rate latest-state delivery needs batching, coalescing, and predictable decode cost. |
| Browser → Command service | HTTPS JSON request initially; typed binary only if later justified | Commands are low-rate but high-consequence; clear validation and auditability outweigh shaving bytes. |
| Command status / alerts → Browser | WSS typed envelope; JSON initially or Protobuf alongside binary telemetry | Must be independently reliable, visible, and never coalesced like telemetry. |
| Historical telemetry/replay | Intentional event/time-series schema | Replay is a retention product decision, not an accidental side effect of live encoding. |

**Rule:** one *logical* `uav.c2.v1` contract may have multiple safe encodings by lane, but it must preserve the same message meaning, version rules, units, and validation behavior.

#### 11.16.3 Binary bytes versus strings that describe bytes
The proposed `10110` idea is valid as a concept for a field inside a compact binary packet. It becomes inefficient when represented as text.

| Representation of 28 raw bytes | Example representation | Approximate payload before WebSocket/TLS overhead | Decision |
|---|---|---:|---|
| Raw binary bytes | `ArrayBuffer` / `Uint8Array` | 28 bytes | Best raw efficiency. |
| Hex/base16 text | `4F7A01...` | 56 ASCII bytes | Reject for live telemetry; each byte becomes two text characters. [REF-24] |
| Bit-string text | `010011110111...` | 224 ASCII bytes | Reject; each byte becomes eight text characters, plus parser work. |
| Base64 text | `T3oB...` | 40 ASCII bytes | Use only where a text-only channel is unavoidable; not the primary WSS telemetry lane. [REF-24] |
| JSON object | `{"uavId":101,...}` | Variable, commonly much larger | Appropriate for low-rate CRUD/debug, not per-UAV 30 Hz objects. |
| Compact JSON array | `[101,7,410182000,...]` | Variable, but no repeated field names | Recommended MVP telemetry representation. |

A hexadecimal string is useful in logs, packet captures, test vectors, and diagnostics. It is **not** a compression method. It represents the same byte with two readable characters. A bit string is even worse because it represents one byte with eight readable characters. RFC 4648 defines base encodings such as base16 and base64; these are textual representations of binary data, not replacements for a binary WebSocket payload. [REF-24]

#### 11.16.4 Encoding, compression, and encryption are independent
| Concern | Question answered | Project-UAV rule |
|---|---|---|
| Serialization / encoding | How is a value represented as bytes? | JSON array, Protobuf, or a fixed-width custom record. |
| Framing | How are messages separated and typed? | WebSocket frame plus `uav.c2.v1` envelope: message type, version, sequence, timestamp, scope. |
| Compression | Can repeated patterns reduce transmitted bytes? | Benchmark first. JSON may compress well; already-compact binary numeric records often compress less and cost CPU. RFC 7692 defines WebSocket compression extensions. [REF-27] |
| Encryption / integrity | Can an observer read or alter traffic? | Use HTTPS/WSS with TLS. Custom bit packing, Protobuf, hex, and base64 are **not** security controls. |
| Authentication / authorization | Who may subscribe or issue a command? | Server-side identity and policy checks; never infer trust from an encoding choice. |

#### 11.16.5 Candidate encodings and the actual decision

| Option | Advantages | Risks / costs | Project-UAV decision |
|---|---|---|---|
| Ordinary JSON objects | Extremely readable; browser-native; easiest first integration | Repeated property names, allocations, more parse work at high rate | Use for HTTP APIs, low-rate domain deltas, debug fixtures. Do not use one object per UAV per tick. |
| Compact batched JSON arrays | Easy to implement and inspect; avoids repeated property names; aligns with PRD | Positional schema must be rigorously documented | **Adopt now** for telemetry MVP. |
| JSON + WebSocket compression | Can shrink repetitive JSON | CPU, memory, latency, operational/security review; less benefit for random numeric payloads | Disabled by default for telemetry; enable only after benchmark and review. |
| MessagePack | Binary, JSON-like shapes, no `.proto` generation | Weaker compile-time contract than Protobuf; still another codec to own | Valid alternative, but do not introduce beside Protobuf without a clear reason. [REF-04] |
| CBOR | Standardized binary data model, supports typed binary values | Dynamic-map flexibility can dilute strict contract discipline | Optional interoperability format; not the preferred default telemetry contract. [REF-26] |
| Protocol Buffers | Typed schema, code generation, binary wire format, documented field evolution | Requires `.proto` ownership, generated artifacts, binary debugging workflow | **Preferred production binary upgrade**. [REF-03] [REF-25] |
| FlatBuffers | Potentially low allocation / direct access | More complexity than current stated capacity justifies | Defer unless measurement proves Protobuf is insufficient. [REF-05] |
| Custom fixed-width binary | Smallest predictable records; minimal decoder work | Highest specification/testing/evolution burden; easy to decode incorrectly | Conditional final optimization for telemetry only. |
| Arbitrary bit packing | Can shave individual bits | Non-byte alignment, complex signed ranges, fragile evolution, costly diagnostics | Avoid unless a measured byte budget makes it unavoidable. |
| Hex/base16/base64 strings | Easy to put in text logs | Larger than raw bytes; converts decode work into text parsing | Reject for primary telemetry transport. |

#### 11.16.6 Recommended adoption path

```mermaid
flowchart TB
  decision{Which data path is this?}
  api[Durable API / planning data
Readable JSON object]
  telemetry{High-rate replaceable telemetry?}
  control[Command / status / alerts
Typed JSON first; Protobuf when shared binary contract helps]
  debug{Need fastest implementation and inspection?}
  arrays[Compact batched JSON arrays
MVP baseline]
  benchmark{Benchmark shows bandwidth or decode pressure?}
  proto[Protobuf binary over WSS
Production upgrade]
  fixed{Protobuf still misses measured budget?}
  custom[Fixed-width custom binary codec
Telemetry lane only]
  nohex[Do not use bit strings, hex/base16, or base64
as the primary live telemetry representation]

  decision -->|Planning, bootstrap, CRUD| api
  decision -->|Command, ACK, alert, domain delta| control
  decision -->|Live telemetry snapshot or delta| telemetry
  telemetry --> debug
  debug -->|Yes| arrays
  debug -->|No or later| benchmark
  arrays --> benchmark
  benchmark -->|No| arrays
  benchmark -->|Yes| proto
  proto --> fixed
  fixed -->|No| proto
  fixed -->|Yes, proven by profiling| custom
  decision -. avoid .-> nohex
```

1. **Current integration baseline:** native WSS, `uav.c2.v1`, compact batched JSON arrays, explicit index dictionary, strict schema validation, and binary-ready message abstraction.
2. **Benchmark gate:** measure at least 250 active UAVs, approximately 30 Hz source telemetry, realistic browser subscriptions, command traffic, reconnects, and map interaction.
3. **Production binary upgrade:** switch telemetry snapshot and telemetry delta codecs to Protobuf binary if evidence shows meaningful bandwidth or decode pressure.
4. **Custom codec gate:** only design a fixed-width binary layout if Protobuf still misses an explicitly measured budget and the fleet data model is stable enough to carry the maintenance cost.
5. **Never change by guesswork:** retain a benchmark fixture, decoder tests, test vectors, and a clear rollback path for every format change.

#### 11.16.7 Data classification: what belongs in a live telemetry record
The most common mistake in compact protocols is to transmit every known field in every high-rate record. A packet should contain only values whose high-frequency change is operationally relevant.

| Put in high-rate telemetry record | Do **not** repeat in every telemetry record |
|---|---|
| UAV ID, swarm ID if dynamic, source sequence, capture timestamp | Tail number, vehicle type, display name, capabilities |
| Latitude, longitude, altitude, heading, ground speed, vertical speed | Route geometry, waypoint list, target metadata, zone polygons |
| Fuel/energy estimate, critical flags, current mode if it changes often | Mission task description, start/end planning window, command history |
| Freshness / health status, warning bitset or compact codes | Static policy, authorization, operator preferences, map styling |

`start`, `end`, route, target, waypoint, task, and area data are usually **durable mission or planning objects**. They should be sent through bootstrap, low-rate domain-change events, or command/task messages. They do not belong in every 30 Hz position record unless a specific real-time feature requires a compact reference such as `activeRouteId` or `activeTaskId`.

#### 11.16.8 Stable numeric representation and scale factors
Do not send telemetry coordinates as arbitrary text strings or rely blindly on floating-point formatting. For a compact wire format, define a canonical scaled integer representation.

| Field | Recommended wire type | Scale / unit | Notes |
|---|---|---|---|
| `uavId` | `uint32` | Stable numeric identifier | 5 bits supports only 0–31 IDs; use a realistic identifier range. |
| `swarmId` | `uint16` or `uint32` | Stable numeric identifier | `0` may mean unassigned only if the contract reserves it. |
| `latitudeE7` | `int32` | degrees × 10,000,000 | Exact 0.0000001° resolution; validate latitude range separately. |
| `longitudeE7` | `int32` | degrees × 10,000,000 | Exact 0.0000001° resolution; validate longitude range separately. |
| `altitudeCm` | `int32` | centimetres relative to named datum | Contract must state the vertical datum such as EGM96; never leave it implied. |
| `headingCdeg` | `uint16` | centi-degrees, 0–35999 | 36000 is invalid unless a specific sentinel is defined. |
| `groundSpeedCms` | `uint16` or `uint32` | centimetres per second | Choose width from genuine platform maximum, not habit. |
| `verticalSpeedCms` | `int16` or `int32` | centimetres per second | Signed; zero/negative/positive semantics documented. |
| `fuelPermille` | `uint16` | 0–1000 ‰ | Use an explicit unknown sentinel or presence bit; do not overload zero. |
| `flags` | `uint16` / `uint32` bitset | Named bits | Reserve unused bits and publish a per-bit dictionary. |

Scaled integers give deterministic units and simple bounds checks. They also make a custom fixed layout easier to decode than arbitrary float/string fields. Use an explicit sentinel or presence bitmap for an unknown value; do not silently use `0` when zero is a meaningful measurement.

#### 11.16.9 A byte-aligned fixed-width telemetry frame — only as an advanced option
The following is a candidate **telemetry-only** layout. It is not the baseline implementation and must not be adopted until its performance benefit is measured against Protobuf.

```mermaid
flowchart TB
  subgraph frame[TelemetryFrameV1 - raw binary WebSocket payload, big-endian]
    header[Frame header
magic:uint16 | version:uint8 | type:uint8 | flags:uint16
sourceSession:uint32 | sequence:uint64 | capturedAtMs:int64
recordCount:uint16 | recordSize:uint16]
    record[Repeated UavStateV1 record - 28 bytes
uavId:uint32 | swarmId:uint16 | latitudeE7:int32 | longitudeE7:int32
altitudeCm:int32 | headingCdeg:uint16 | groundSpeedCms:uint16
verticalSpeedCms:int16 | fuelPermille:uint16 | flags:uint16]
    extension[Optional extension section
Only when frame flags declare it; versioned and length-prefixed]
    header --> record --> extension
  end
  wire[WebSocket binary frame
ArrayBuffer in browser] --> header
  record --> decoder[Decoder checks: magic, version, record size, count, byte length, ranges, sequence]
  decoder --> cache[Latest-state store keyed by UAV ID]
  cache --> cesium[requestAnimationFrame direct Cesium updates]
```

```text
TelemetryFrameV1 - raw WebSocket binary payload
Byte order: big-endian (network byte order)

Offset  Size  Field
0       2     magic                 uint16   0x5531 ("U1")
2       1     version               uint8    1
3       1     messageType           uint8    0x02 = telemetry_delta
4       2     flags                 uint16   presence/feature flags
6       4     sourceSessionId       uint32   changes when simulator source resets
10      8     sequence              uint64   monotonically increasing within source session
18      8     capturedAtUnixMs      int64    source capture time in UTC milliseconds
26      2     recordCount           uint16
28      2     recordSize            uint16   28 for UavStateV1
30      ...   records               repeated fixed-size UavStateV1
```

```text
UavStateV1 - 28 bytes per UAV
Byte order: big-endian

Offset  Size  Field
0       4     uavId                 uint32
4       2     swarmId               uint16
6       4     latitudeE7            int32
10      4     longitudeE7           int32
14      4     altitudeCm            int32
18      2     headingCdeg           uint16
20      2     groundSpeedCms        uint16
22      2     verticalSpeedCms      int16
24      2     fuelPermille          uint16
26      2     flags                 uint16
```

At 28 bytes per record, a 250-UAV full-state frame is about **7,000 bytes plus a 30-byte header**, before WebSocket/TLS overhead. At 30 frames per second, that is roughly **211 KB/s per subscribed browser** before overhead. Hex text would roughly double the raw payload; an ASCII `0`/`1` bit string would grow it by about eight times. These numbers justify binary bytes only when they are needed—but they also show why raw binary is fundamentally different from a hexadecimal string.

#### 11.16.10 Why byte alignment is usually better than arbitrary bit packing
A bit-packed design might reserve exactly five bits for a small UAV ID, eleven bits for heading, or twelve bits for speed. That can save a few bytes, but it introduces costs:

- 5 bits support only 32 values. The moment the identifier range grows, the field layout changes.
- Bit offsets that cross byte boundaries are harder to implement and inspect in TypeScript, Go, Java, Rust, or Python.
- Signed numbers, sentinel values, optional fields, and schema evolution become fragile.
- Packet captures and test fixtures become harder to debug.
- A single shift in bit position can decode a valid-looking but wrong latitude, altitude, or flag.

Use a byte-aligned fixed layout first. Reserve optional extension flags and version fields. Only introduce non-byte-aligned bit packing when a benchmark shows that the byte savings are material and the field ranges are genuinely stable.

#### 11.16.11 Decoder behavior and hard validation rules
A binary decoder must reject invalid input *before* it changes Redis latest state or a browser entity. It must check:

1. `magic`, `version`, and `messageType` are supported.
2. The buffer has at least the minimum header length.
3. `recordSize` is known for the declared version and `recordCount × recordSize` matches the remaining bytes exactly.
4. Source session and sequence rules accept the update as newer than the last accepted record or source frame.
5. Every scaled coordinate, heading, speed, fuel, and flag value is within contract bounds.
6. The record belongs to an authorized/known mission scope; unknown IDs follow a controlled discovery policy or are rejected.
7. The decoder imposes maximum frame size and record-count limits before allocating arrays.

```ts
// Illustrative browser-side fixed-width decoder shape.
// Use only if the project adopts the custom binary option.
function decodeTelemetryFrame(buffer: ArrayBuffer): TelemetryFrame {
  const view = new DataView(buffer);
  const BIG_ENDIAN = false;

  assert(view.byteLength >= 30, 'frame too short');
  assert(view.getUint16(0, BIG_ENDIAN) === 0x5531, 'bad magic');
  assert(view.getUint8(2) === 1, 'unsupported version');
  assert(view.getUint8(3) === 0x02, 'unexpected message type');

  const recordCount = view.getUint16(26, BIG_ENDIAN);
  const recordSize = view.getUint16(28, BIG_ENDIAN);
  assert(recordSize === 28, 'unexpected record size');
  assert(30 + recordCount * recordSize === view.byteLength, 'length mismatch');

  // Read fields using fixed offsets, validate ranges, then overwrite
  // only the newest valid state for each UAV ID in the external store.
  // Never place the decoded full fleet in broad React state.
  return parseAndValidate(view, recordCount, BIG_ENDIAN);
}
```

The `DataView` endianness flag must be explicit in every numeric read. The code above uses `false` for big-endian. A future codec change must never silently change byte order, field width, or the meaning of an existing field ID.

#### 11.16.12 Schema evolution rules
**For compact JSON arrays:** never reorder an existing index. Add a new envelope version or an explicit extension array/object. Publish the index dictionary with units, bounds, and compatibility rules.

**For Protobuf:** never reuse a field number for a different meaning; reserve removed field numbers/names; add optional fields rather than rewriting existing semantics. The Protocol Buffers encoding documentation describes how field numbers and wire types form the binary representation. [REF-25]

**For fixed-width custom binary:** a new version gets a new `version` value and a separately documented record layout. Existing version layouts remain decodable during the supported migration window. New optional data must use a declared extension mechanism or a new record version; do not insert bytes into the middle of a previously released record.

Every version must provide:

- A human-readable field dictionary.
- Formal schema/codec source and generated types where applicable.
- Valid and invalid test vectors.
- Golden binary/hex diagnostic fixtures for cross-language tests.
- Clear source-session, sequence, timestamp, and unknown-field behavior.
- Rollout and rollback compatibility notes for simulator, adapter, gateway, and browser versions.

#### 11.16.13 Compact JSON baseline example

```json
[
  "telemetry_frame",
  1,
  942199,
  1720325663420,
  7,
  [
    [101, 7, 410182000, 289643000, 84250, 12340, 4480, -35, 721, 5],
    [102, 7, 410183000, 289645000, 84410, 12400, 4420, -28, 718, 1]
  ]
]
```

```text
Envelope indexes:
0=messageType, 1=version, 2=sequence, 3=capturedAtUnixMs, 4=missionNumericId, 5=records

Record indexes:
0=uavId, 1=swarmId, 2=latitudeE7, 3=longitudeE7, 4=altitudeCm,
5=headingCdeg, 6=groundSpeedCms, 7=verticalSpeedCms, 8=fuelPermille, 9=flags
```

This structure is the recommended initial implementation because it is easy to inspect in WebSocket tools and fixtures while avoiding repeated names such as `"latitude"`, `"longitude"`, and `"heading"` 250 times per frame. The contract must make the positional indexes as explicit as a binary layout.

#### 11.16.14 Protobuf binary upgrade example

```proto
syntax = "proto3";
package uav.c2.v1;

message TelemetryFrame {
  uint32 version = 1;
  uint64 source_session_id = 2;
  uint64 sequence = 3;
  int64 captured_at_unix_ms = 4;
  uint32 mission_numeric_id = 5;
  repeated UavState uavs = 6;
}

message UavState {
  uint32 uav_id = 1;
  uint32 swarm_id = 2;
  sint32 latitude_e7 = 3;
  sint32 longitude_e7 = 4;
  sint32 altitude_cm = 5;
  uint32 heading_cdeg = 6;
  uint32 ground_speed_cms = 7;
  sint32 vertical_speed_cms = 8;
  uint32 fuel_permille = 9;
  uint32 flags = 10;
}
```

Protobuf is not automatically “the smallest possible format” for every data distribution. It is a better default binary upgrade because it formalizes schema ownership, provides generated codecs, and supports compatible evolution better than an improvised array of bit positions. Benchmark it against compact JSON arrays using the actual fleet fixtures and browser runtime.

#### 11.16.15 Commands, alerts, and planning changes must not inherit telemetry shortcuts
Telemetry may keep only the newest state. Commands and alerts cannot. A command envelope needs at least `commandId`, `idempotencyKey`, issuer/context, target, command type, parameters, issue time, and response/status correlation. Its payload may vary by command type; this favors validated JSON or Protobuf/typed messages over one universal fixed-width telemetry record.

Planning mutations also need readable validation errors and optimistic-locking/version behavior. Keep them as HTTPS JSON objects initially. There is no material benefit in serializing a route polygon, a target name, a version conflict, and an HTTP validation error as a handcrafted bit string.

```mermaid
flowchart LR
  browser[Browser]
  api[Mission API]
  gateway[Realtime Gateway]
  adapter[Simulator Adapter]
  db[(PostgreSQL/PostGIS)]
  redis[(Redis latest state)]
  simulator[Simulator / UAV source]

  browser -->|HTTPS JSON objects
planning, routes, targets, bootstrap| api
  api -->|relational rows + geometry
not serialized telemetry blobs| db
  browser <-->|WSS compact JSON arrays initially
or Protobuf binary after benchmark| gateway
  gateway <-->|snapshot + current state| redis
  adapter -->|normalize + validate
canonical telemetry frame| redis
  adapter <-->|simulator-specific protocol| simulator
  browser -->|HTTPS JSON command request
or typed binary later if justified| api
  api -->|canonical command + ACK correlation| adapter
```

#### 11.16.16 Compression policy
WebSocket compression should not be enabled merely because payloads are JSON. RFC 7692 specifies compression extensions for WebSocket, but compression shifts cost from bandwidth to CPU/memory and can make tail latency and resource behavior harder to reason about. [REF-27]

- Benchmark **JSON with compression off**, **JSON with compression on**, and **Protobuf with compression off** under the same 250-UAV / 30 Hz workload.
- Measure p50/p95/p99 encode/decode time, bytes on wire, browser main-thread time, gateway CPU, memory, queue depth, and command-status latency.
- Do not allow a compression setting to make command or alert traffic wait behind a large telemetry compression job.
- Treat compression configuration as a deployable, observable feature flag with a rollback path.

#### 11.16.17 Benchmark and adoption gates
A format change is accepted only with reproducible evidence.

| Benchmark question | Measure | Upgrade decision |
|---|---|---|
| Is compact JSON array telemetry within browser budget? | Frame decode + validation + store update p95; requestAnimationFrame p95; React render count | Keep JSON if map remains responsive and telemetry processing is comfortably inside budget. |
| Is network delivery the actual bottleneck? | Serialized bytes/frame, egress per subscribed browser, queue/coalescing count | Consider Protobuf only if payload volume is a meaningful source of pressure. |
| Is binary decoding cheaper in the real browser? | Decode p95/p99, GC/allocation profile, CPU while panning/zooming/selecting | Adopt Protobuf only when the end-to-end profile improves—not merely message size. |
| Does a custom fixed codec beat Protobuf enough to justify ownership? | Payload size, decode cost, implementation complexity, test burden, rollout risk | Adopt only with clear material benefit and stable field model. |
| Does compression improve the system end-to-end? | Bytes saved versus CPU, latency, memory, operational predictability | Enable only with documented gain and no command/control regression. |

**Initial quantitative gates:** do not change format until the 250-UAV / 30 Hz test shows a material issue such as sustained browser frame degradation, p95 telemetry processing outside the project’s per-frame budget, persistent gateway queue growth, or egress limits that cannot be addressed by subscription scoping/coalescing. Before adopting a custom codec, prove that Protobuf does not meet the required budget under the same test conditions.

#### 11.16.18 Final serialization decision

```text
Use now:
- HTTPS JSON objects for durable mission API, planning CRUD, and initial commands.
- Native WSS + compact batched JSON arrays for live telemetry.
- Explicit `uav.c2.v1` envelope, numeric scales, field-index dictionary, version, session, sequence, timestamp, and validation rules.

Use after measured need:
- Protobuf binary payloads over WSS for telemetry snapshots and delta frames.

Use only after stronger measured need:
- A byte-aligned fixed-width custom telemetry codec, isolated behind the codec package.

Do not use as primary live telemetry:
- ASCII bit strings, hex/base16 strings, base64 strings, per-UAV JSON objects, or database-row writes at 30 Hz.
```

The architecture must optimize the **end-to-end operational path**, not only byte count. Batching, scoped subscriptions, newest-state coalescing, direct Cesium rendering, safe command lanes, and clear durable ownership usually produce more value than inventing a bit layout too early.


## 12. Connection Lifecycle and Recovery
A long-lived WebSocket is not a guarantee that every old telemetry frame will arrive after a network interruption. The recovery model must establish a fresh live-state baseline before the client resumes rendering updates.

```mermaid
sequenceDiagram
  participant UI as Browser
  participant LB as Proxy / Load Balancer
  participant GW as Any Healthy Gateway
  participant API as Mission API
  participant Redis as Redis

  UI->>LB: reconnect WSS
  LB->>GW: route upgrade request
  UI->>GW: subscribe(missionId, scopes, lastSequence?)
  GW->>Redis: read latest state for subscribed UAVs
  Redis-->>GW: current snapshot
  GW-->>UI: telemetry_snapshot
  UI->>API: refresh durable bootstrap if version changed
  API-->>UI: durable entities / deltas
  GW-->>UI: new telemetry_frame events
  Note over UI,GW: Do not assume missed frames can be replayed from Pub/Sub. Snapshot establishes the new baseline.
```

### Recovery rules
- Gateway and browser use heartbeat/ping-pong and an explicit visible connection status.
- Proxy idle timeouts must exceed the expected heartbeat cadence; NGINX requires explicit WebSocket upgrade header forwarding and exposes a default read timeout behavior that must be configured deliberately. [REF-13]
- A reconnect may land on any healthy gateway. Correctness must not depend on sticky routing because gateway instances are designed to share state through Redis and the durable store.
- After reconnect, the gateway sends a latest-state snapshot for subscribed scope. The frontend accepts it as its new baseline, then receives subsequent live frames.
- The browser refreshes durable mission data when a bootstrap/version indicator changes; this recovers planning edits and command states without replaying all telemetry.
- A command retry keeps the same idempotency key. A telemetry retry does not replay stale state; it lets the newer snapshot win.



### 12.1 Browser connection state machine
The UI should maintain an explicit connection state machine rather than a boolean socket flag:

| State | Meaning | Allowed next state |
|---|---|---|
| `connecting` | Handshake/subprotocol/authentication in progress. | `connected`, `reconnecting`, `failed` |
| `connected` | Subscription active; latest snapshot accepted; frames arriving within freshness window. | `stale`, `reconnecting`, `disconnected` |
| `stale` | Socket may be open, but source freshness threshold has been exceeded. | `connected`, `reconnecting`, `disconnected` |
| `reconnecting` | Connection dropped or timed out; exponential-backoff attempt is active. | `connecting`, `disconnected` |
| `disconnected` | No live channel; last data is visibly non-current. | `connecting` |
| `failed` | Unsupported protocol, authorization failure, or non-retryable setup error. | Manual remediation/new session |

### 12.2 Reconnect policy
Use bounded exponential backoff with jitter for transport failures, reset the backoff after a stable connection period, and prevent multiple independent reconnect loops from being created by the UI. The new connection always authenticates/authorizes again, subscribes again, receives a snapshot, and only then resumes rendering. A reconnect must never cause an automatic reissue of a command without its existing idempotency identity and a server-side status check.

### 12.3 Recovery under partial failure
A healthy browser can continue using durable planning data while live state is stale, but it must show a clear operational warning. A healthy telemetry stream cannot make up for a failed durable command service; commands should be disabled or visibly unavailable rather than being queued invisibly. When PostgreSQL is unavailable, the system should fail closed for planning mutations and commands. When Redis is unavailable, a gateway may need to rehydrate from the simulator adapter or explicitly mark realtime service unavailable; it should not fabricate state.


## 13. Frontend Rendering and Performance Controls
The backend architecture only helps if the browser preserves the PRD performance discipline. The browser must avoid placing every 30 Hz update in React state. Cesium should update entity position/orientation directly from an external latest-state store; React should update selected telemetry panels at a lower cadence.

| Control | Implementation direction |
|---|---|
| External telemetry state | `Map<UavId, LatestState>` or a single `useRef`-owned store; never a global `useState` update per packet. |
| Render cadence | Consume incoming frames, retain latest values, then perform Cesium entity updates inside `requestAnimationFrame`. |
| Panel cadence | Read only selected UAV/scope telemetry around every 200 ms; update isolated React components. |
| Interpolation | Visual interpolation between source samples may improve smoothness; it must not produce command-authoritative values. |
| Parsing pressure | Profile first. Add a Web Worker only when JSON/protobuf decode or transformation is measurably consuming the UI thread budget. |
| Selection scope | Subscribe to mission-level minimal data, then elevate detail only for selected UAVs/swarms where policy permits. |
| Stale state handling | Ignore state with older sequence/timestamp than currently held for that UAV. |



### 13.1 Frontend state partitions
Keep state in the smallest place that matches its change rate and ownership.

| State category | Suggested owner | Refresh behavior |
|---|---|---|
| Latest per-UAV telemetry | External `Map`/store or `useRef` | Written on every accepted frame; no broad React update. |
| Cesium entities | Cesium viewer/entity collection | Updated directly within animation/render path. |
| Selected UAV/scope | Local React state | Changes on operator selection only. |
| Panel telemetry view model | Small isolated React state | Read from external store at throttled cadence. |
| Planning objects | React/query cache + API data model | Update after durable bootstrap/delta, not every telemetry tick. |
| Tool interaction state | Local component/store state | Short-lived and user-driven. |
| Connection/system status | Small global UI state | Changes on lifecycle/status messages, not every telemetry frame. |

### 13.2 Cesium rendering discipline
Create entities once during mission bootstrap or controlled discovery. Update only mutable properties such as position, orientation, availability, and selected-state styling. Avoid destroying/recreating all entities per frame. Cluster distant markers, limit expensive label updates, and keep geometry recalculation for routes/areas on planning-object changes rather than telemetry ticks. Profile the exact Cesium primitive/entity strategy with the 250-UAV fixture before optimizing blindly.

### 13.3 Browser performance budget and workers
The browser should parse and validate small telemetry frames on the main thread only while it remains comfortably within the frame budget. If profiling shows payload decoding, schema transformation, or feature derivation consuming meaningful main-thread time, move that work into a Web Worker and pass compact transferable data to the rendering loop. Do not introduce a worker merely because it sounds scalable; workers add coordination complexity and can create copy/serialization overhead.

### 13.4 Operator-visible degradation behavior
- Mark stale telemetry and disconnected state visibly in the map, selected-UAV panel, and global status badge.
- Preserve last known position but distinguish it from a live current position.
- Do not draw a new predicted route solely because a recent telemetry frame is missing.
- Disable or gate actions that require fresh data when freshness policy requires it.
- Keep the operator’s selection and map context during reconnect so the snapshot can restore the same visible scope.


## 14. Backend Modules, APIs, and Runtime Boundaries
### 14.1 Initial modular-monolith composition
The first backend deployment may be one process/repository, but it should preserve internal modules for mission data, planning, commands, telemetry adapter, realtime gateway, validation, data access, and observability. Module boundaries make later scaling a deployment decision instead of a rewrite.

### 14.2 API boundary guidance
The mission API is responsible for bootstrap and durable CRUD; the command service owns command creation/lifecycle; the realtime gateway owns subscriptions and live notifications; the adapter owns simulator integration. Do not let a controller reach across these boundaries through shared global state. Use explicit interfaces and shared protocol types.

### 14.3 Suggested durable API catalogue
| Endpoint class | Example | Purpose |
|---|---|---|
| Bootstrap | `GET /missions/{missionId}/bootstrap` | Returns durable objects, versions, and permission-scoped startup data. |
| Planning CRUD | `POST /missions/{missionId}/targets`, `PATCH /routes/{routeId}` | Validated durable planning changes. |
| Command creation | `POST /commands` | Creates one idempotent command and returns canonical command record. |
| Command query | `GET /commands/{commandId}` | Resolves uncertain UI/retry state. |
| Query/filter | `GET /missions/{missionId}/commands?status=...` | Timeline and audit retrieval. |
| Health/diagnostics | `GET /healthz`, `GET /readyz` | Infrastructure health, not operator mission data. |

### 14.4 API versioning and error contract
Every public API and realtime envelope needs a declared version. Use stable resource IDs, structured validation errors, correlation IDs, and machine-readable reason codes. Return a conflict response for stale planning versions, a clear authorization response for scope denial, and an explicit retryable/non-retryable classification for operational errors.

## 15. Load Balancing, Proxies, and Scale-Out
Load balancers help distribute connection establishment and fail traffic away from unhealthy instances. They do not by themselves increase browser FPS. Map performance remains dominated by message size, decode time, Cesium work, and React containment.

```mermaid
flowchart TB
  users[Operator Browsers]
  edge[CDN / Static Hosting\nFrontend assets]
  lb[Reverse Proxy / L7 Load Balancer]

  subgraph app[Application Pool]
    api1[API / Command Instance A]
    api2[API / Command Instance B]
    gw1[WSS Gateway A]
    gw2[WSS Gateway B]
    adapter[Simulator Adapter Service]
  end

  redis[(Redis HA / managed service)]
  db[(PostgreSQL + PostGIS\nPrimary + backup/replica strategy)]
  sim[Simulator]

  users --> edge
  users --> lb
  lb --> api1
  lb --> api2
  lb --> gw1
  lb --> gw2
  api1 --> db
  api2 --> db
  gw1 <--> redis
  gw2 <--> redis
  adapter --> redis
  api1 <--> adapter
  api2 <--> adapter
  adapter <--> sim
```

### 15.1 Scale-out rules
- Gateways are horizontally scalable because domain truth is not held only in gateway memory.
- Each active TCP/WebSocket connection remains connected to the gateway chosen during upgrade; a reconnect may use a different healthy gateway.
- The shared live-state/distribution layer lets every gateway generate an initial snapshot and subscribe to mission-scoped events.
- L7 proxy configuration must explicitly handle HTTP Upgrade headers, long-lived connections, health checks, connection draining, and a heartbeat-compatible idle timeout. [REF-13]
- Keep API/command service and gateway separable internally from the beginning. They can initially run in one deployable modular monolith, then be independently scaled once measurements justify it.
- Redis Pub/Sub fits replaceable live fan-out, but its documented at-most-once semantics mean it is not a durable event log. Use Redis Streams, NATS JetStream, Kafka, or an intentional historical store only when replay/durable consumption is required. [REF-11] [REF-12] [REF-14]

### 15.2 Deployment maturity path

| Phase | Deployment shape | Trigger to move on |
|---|---|---|
| Phase 1: current scope | Frontend + simulator adapter integration; local/mock live store if backend phase is deferred | Need durable save/load beyond browser session. |
| Phase 2: modular monolith | One backend deployment containing API, command, adapter, gateway modules; PostgreSQL/PostGIS; Redis; NGINX/Envoy | Multiple concurrent operator clients or increasing telemetry producers. |
| Phase 3: split realtime | Separate WSS gateway pool and simulator adapter; shared Redis | Gateway connections or adapter CPU become independent bottlenecks. |
| Phase 4: resilient data/services | HA cache strategy, database backup/replication, monitoring, runbooks, controlled failover drills | Formal mission continuity/availability targets. |
| Phase 5: durable event/history platform | NATS JetStream, Kafka, Redis Streams, ClickHouse/Timescale-like history depending requirements | Replay, audit retention, analytics, multi-consumer pipelines, or sustained much larger fleet/event volume. |



### 15.3 Reverse-proxy and load-balancer requirements
A reverse proxy/load balancer must support HTTPS termination, WebSocket upgrade routing, health checks, connection draining, request size limits, and long-lived connection timeouts compatible with heartbeat cadence. NGINX documents the explicit Upgrade/Connection header forwarding required for WebSocket proxying; Envoy documents HTTP upgrade handling as well. [REF-13] [REF-20]

### 15.4 Stateless gateway model
Each WebSocket connection remains attached to the gateway that accepted the upgrade until it closes. That does not require sticky routing for correctness after reconnect: a new connection can land on any healthy gateway because latest state and subscription distribution are not held only in local process memory. Gateways should retain only connection-local context, whereas Redis/durable services provide shared data necessary to construct a new snapshot.

### 15.5 Database and cache resilience posture
| Dependency | Baseline posture | Failure behavior |
|---|---|---|
| PostgreSQL/PostGIS | Managed backup strategy, migration control, monitored primary; replicas/read paths only when justified. | Stop durable mutations and commands safely if unavailable. |
| Redis | Managed/HA strategy appropriate to uptime target; monitor freshness and memory. | Rehydrate/reconnect from adapter where supported or mark live state unavailable; never invent current state. |
| Gateway | Multiple instances when connection load or availability requires it. | Existing clients reconnect; new gateway emits snapshot. |
| Simulator adapter | One controlled active integration owner with explicit failover behavior. | Mark source unavailable/degraded; preserve last known state with freshness warning. |
| Proxy/load balancer | Health checks plus drain during deployment. | Route new connections away from unhealthy nodes; existing traffic follows graceful close/reconnect plan. |

### 15.6 Scale triggers rather than premature platform choices
Split the gateway when connection count or fan-out CPU becomes the bottleneck. Split the simulator adapter when protocol decoding/translation becomes independent work. Introduce a durable event platform when replay, multi-consumer processing, or retained streams are explicit requirements. Introduce Kubernetes only when deployment operations, scaling, and service count justify its additional complexity. The target architecture must be able to grow, but it must not pretend all future infrastructure is necessary today.


## 16. Security, Identity, and Operational Safety
The PRD currently defers authentication and role-based access control, but these become mandatory when the system moves beyond a controlled demo. The architecture should reserve clear boundaries now so security is additive rather than a rewrite.

| Area | Minimum target-state control |
|---|---|
| Transport confidentiality | `wss://` / HTTPS only; terminate TLS at a controlled edge proxy or gateway. |
| Browser origin control | Validate browser Origin header and use explicit allowed origins; WebSocket’s browser security model is origin-based. [REF-02] |
| Identity and authorization | Authenticate before subscriptions/commands; authorize per mission, swarm, UAV, and command type. |
| Command policy | Enforce confirmation/dual-control policy where required; server is the policy authority, not the browser. |
| Input validation | Validate every inbound payload against versioned schemas, size limits, units, and allowed ranges. |
| Audit | Persist issuer, timestamp, target, parameters, validation outcome, simulator ACK, and final status. |
| Secrets | Keep simulator credentials, database passwords, and signing keys outside browser bundles and repository source. |
| Network segmentation | Limit simulator-facing adapter connectivity to the necessary internal network boundary; do not expose simulator endpoints directly to browsers. |



### 16.1 Target-state roles and authorization model
The PRD currently defers authentication and role-based access control, but the backend boundary should reserve it from the start. A simple target-state role model can be refined later.

| Role | Read scope | Write scope | Command authority |
|---|---|---|---|
| Observer | Assigned missions and telemetry | None | None |
| Planner | Assigned missions and planning objects | Targets, routes, markers, areas, tasks | No direct flight command unless policy allows |
| Operator | Assigned mission/swarms/UAVs | Limited mission updates | Individual/scope-limited commands |
| Mission Commander | Mission-wide operational view | Authorized mission actions | Consequential/bulk commands under policy |
| Administrator | Configuration and access administration | System configuration | No implicit operational authority without explicit role grant |

### 16.2 Threat-to-control mapping
| Threat | Control direction |
|---|---|
| Unauthorized browser opens an authenticated WebSocket | WSS, explicit Origin allowlist, session/token validation, and authorization at subscribe time. |
| Valid user tries a command outside their mission scope | Check authorization for each command, not only when the connection opens. |
| Malformed or oversized payload | Versioned schema validation, size limits, safe decode, and rate limits. |
| Replay of a prior command | Idempotency key, issued time, nonce/correlation policy, durable status lookup. |
| Lost audit evidence | Durable command/audit rows, protected log pipeline, synchronized clock/source timestamps. |
| Telemetry flood causes memory exhaustion | Bounded queues, coalescing, per-connection/subscription limits, and backpressure metrics. |
| Browser compromise attempts direct simulator control | Network segmentation; browser never holds simulator credentials or direct simulator endpoint. |

### 16.3 WebSocket-specific safeguards
Use `wss://` in production, validate the browser Origin against an explicit allowlist, authenticate/authorize subscriptions and commands separately, enforce message length/rate limits, revalidate long-lived sessions, and log connection/auth/message validation events without writing secrets or full sensitive payloads. OWASP’s WebSocket guidance covers these areas and calls out Origin validation, message validation, resource controls, and security monitoring. [REF-19]

### 16.4 Safety policy hooks
Server-side policy hooks should be designed as an explicit module even when policy is simple initially. Examples include command confirmation requirements, mission phase constraints, target freshness constraints, no-fly/restricted-area checks, dual-approval rules, and emergency override workflows. The architecture does not decide each policy, but it prevents policy from being scattered across UI components and simulator-specific code.


## 17. Observability, Service Objectives, and Runbooks
No architecture should be declared “high performance” without repeatable evidence. The test plan must separately observe browser rendering, gateway behavior, cache distribution, database operations, and simulator acknowledgement timing.

### 17.1 Required metrics
- Telemetry frame rate, records/frame, bytes/frame, decode time, normalization time, and dropped/coalesced count.
- Browser main-thread time, Cesium render time, FPS, memory growth, external-store size, and React render count.
- Command creation-to-acknowledgement and command creation-to-status completion latency.
- Gateway connection count, reconnect count, subscription count, outbound queue depth, close-code distribution, and error rate.
- Redis cache latency, Pub/Sub rate, latest-state freshness, and snapshot generation time.
- PostgreSQL/PostGIS latency for bootstrap, save/load, spatial validation, and command audit writes—measured separately from telemetry.
- Simulator adapter malformed-frame count, unknown schema-version count, stale-sequence count, and ACK correlation failures.

### 17.2 Acceptance test matrix

| Test | Pass condition |
|---|---|
| 250-UAV baseline | 30 Hz source ingestion with responsive pan/zoom/select/draw and zero React re-renders caused by telemetry. |
| Message flood | Gateway/browser coalesces obsolete telemetry without growing an unbounded queue; command traffic remains responsive. |
| Disconnect/reconnect | UI identifies disconnect within the PRD target; reconnect arrives at any healthy gateway; snapshot restores latest state. |
| Bulk command action | All command records receive traceable state transitions; no duplicate execution on retry. |
| Planning persistence | Targets/routes/areas survive backend restart and retain all geometry/attributes. |
| Spatial validation | Route-zone intersection and UAV-in-area checks produce predictable, testable outcomes. |
| Simulator schema drift | Unknown/malformed frames are rejected safely and counted; version mismatch results in a controlled error. |



### 17.3 Service objectives and alert thresholds
Targets should be agreed as service objectives, not guessed from an average. The values below are initial architecture targets to validate against the PRD and environment; they are not a substitute for operational approval.

| Signal | Initial target | Alert/diagnostic condition |
|---|---|---|
| Telemetry freshness | Latest accepted frame within configured source freshness window. | Sustained stale state per source/mission; abrupt freshness degradation. |
| Browser frame health | Responsive pan/zoom/select at 250 UAV baseline. | Sustained frame-time spikes, increasing dropped/coalesced frame ratio, memory growth. |
| Command acknowledgement | Visible status within PRD target and explicit timeout state when absent. | Timeout rate, unknown command outcome, duplicate idempotency requests. |
| Gateway health | Healthy connection, bounded outbound queues, stable reconnect rate. | Queue depth growth, close-code spike, overload rejection. |
| Durable API | Planning/command transaction success and predictable conflict handling. | Error rate, DB latency, migration/constraint failures. |

### 17.4 Traces, metrics, and logs
Use correlated telemetry across browser, API, gateway, adapter, cache, and database. A command carries a correlation ID across its HTTP request, durable record, adapter dispatch, simulator acknowledgement, and WSS status event. OpenTelemetry is a vendor-neutral framework for traces, metrics, and logs; Prometheus-style metrics can expose rate, latency, saturation, and error counters. [REF-21] [REF-22]

### 17.5 Runbook minimum set
- **Source stale:** confirm simulator source health, adapter last-frame time, cache freshness, gateway status, and browser subscription.
- **Command uncertain:** query `commandId`, inspect durable status/history, adapter correlation record, and simulator acknowledgement. Do not resend with a new idempotency key automatically.
- **Gateway saturation:** inspect per-scope queues, coalescing count, active connections, bytes/frame, and client disconnect pattern; scale or reduce subscription detail deliberately.
- **Database degraded:** stop new durable mutations/commands safely, communicate operator impact, protect audit integrity, and follow recovery procedure.
- **Protocol mismatch:** surface version/type error, preserve the last safe state, and coordinate adapter/gateway/client contract rollout.


## 18. Test, Validation, and Acceptance Strategy
### 18.1 Test levels
| Test level | Purpose |
|---|---|
| Unit tests | Validate schemas, unit conversions, coordinate checks, policy rules, command state transitions, and codec edge cases. |
| Contract tests | Verify simulator adapter, protocol package, gateway, and frontend agree on fixtures/version rules. |
| Integration tests | Exercise PostgreSQL/PostGIS, Redis, API, adapter, gateway, and browser flows together. |
| Load tests | Reproduce 250 UAVs at 30 Hz plus realistic client subscriptions, commands, reconnects, and bulk actions. |
| Browser performance tests | Capture main-thread time, React render count, Cesium update cost, memory growth, and interaction response. |
| Resilience tests | Kill/restart gateway, cache, adapter, and database dependencies under controlled conditions; verify visible, safe behavior. |
| Security tests | Test origin/authz, scope escalation, oversized/malformed payloads, rate limits, replay/idempotency, and session expiry. |

### 18.2 Test fixtures and simulation scenarios
Maintain versioned fixtures for a 5-UAV demo swarm, a 250-UAV steady-state fleet, malformed/stale telemetry, missing extended fields, route/no-fly intersections, command ACK/rejection/timeout sequences, and reconnect snapshots. Fixtures become shared evidence that browser and backend work against the same contract.

### 18.3 Acceptance gates
A release candidate passes only when the team can demonstrate the PRD scenario, prove the telemetry/rendering performance profile, execute individual and bulk command workflows without duplicates, preserve planning objects across restart, recover from a forced disconnect using a snapshot, and show error/status visibility rather than silent failure.

## 19. Delivery Roadmap and Implementation Sequence

| Step | Decision / Deliverable | Outcome |
|---|---|---|
| 0. Contract first | Write `uav.c2.v1` field dictionary, units, message versioning, ACK/error taxonomy, sequence, reconnect, and idempotency rules. | Removes simulator integration ambiguity before implementation. |
| 1. Preserve frontend performance model | Keep direct Cesium updates and React-external telemetry. | Prevents premature backend work from degrading the current map experience. |
| 2. Add persistent module | PostgreSQL/PostGIS, bootstrap API, CRUD for targets/routes/areas, command/audit records. | Durable planning and controlled state ownership. |
| 3. Add live-state module | Redis latest-state, subscriptions, WSS snapshot + telemetry stream. | Multi-client realtime fan-out without database telemetry writes. |
| 4. Benchmark initial JSON | Measure 250 UAVs, 30 Hz, browser CPU/memory/network. | Evidence for retaining compact JSON or upgrading to Protobuf. |
| 5. Add scale-out controls | Proxy/LB, multiple gateways, health checks, draining, monitoring. | Horizontal connection capacity and recoverability. |
| 6. Add retention/replay only when needed | Choose Streams/NATS/Kafka/time-series architecture from explicit replay/analytics requirements. | Avoids premature platform complexity. |



### 19.1 Suggested implementation work packages
| Work package | Scope | Exit evidence |
|---|---|---|
| Contract foundation | `uav.c2.v1` type dictionary, units, version rules, fixtures, ACK/error taxonomy. | Simulator owner and frontend/backend reviewers sign off on sample frames. |
| Persistence foundation | PostgreSQL/PostGIS schema, migrations, bootstrap API, planning CRUD, version conflict behavior. | Routes/targets/areas save, reload, and spatially validate. |
| Realtime foundation | Adapter, Redis latest state, one WSS gateway, snapshot/subscription behavior. | 250-UAV fixture reaches browser and reconnect recovers correctly. |
| Command foundation | Command API, status state machine, idempotency, audit, adapter ACK correlation. | Retry/timeout/cancel paths are traceable and testable. |
| Scale/readiness | Proxy/LB, health endpoints, dashboards, load/resilience test suite, runbooks. | Repeatable performance and failure evidence. |
| Optional history platform | Event/replay/time-series design only if required. | Explicit retention/replay requirement and cost/operations decision. |

### 19.2 Definition of done for an architecture increment
An increment is not done when code compiles. It is done when the contract is documented, validation rules are tested, error cases are visible, metrics are emitted, runbook ownership is assigned, deployment configuration exists, and the related acceptance scenario has been demonstrated.


## 20. Repository, Contract, and Release Structures
### 20.1 Recommended monorepo
```text
project-uav/
├── apps/
│   ├── web/                         # React + Vite + CesiumJS browser client
│   ├── control-api/                 # mission bootstrap, planning CRUD, command endpoints
│   ├── realtime-gateway/            # native WSS subscriptions and scoped fan-out
│   ├── simulator-adapter/           # normalize telemetry; translate commands; correlate ACKs
│   └── worker/                      # optional history, reports, asynchronous jobs
├── packages/
│   ├── protocol/                    # uav.c2.v1 contracts and codecs
│   ├── domain/                      # mission, UAV, swarm, planning domain rules
│   ├── validation/                  # schema + unit + policy validation
│   ├── database/                    # migrations, repositories, PostGIS queries
│   └── observability/               # logs, metrics, trace helpers
├── infra/
│   ├── proxy/                       # NGINX / Envoy WSS and HTTPS routing
│   ├── docker/                      # local development stack
│   ├── terraform/                   # future infrastructure definition
│   └── monitoring/                  # dashboards, alerts, probes
├── docs/
│   ├── architecture/
│   │   └── diagrams/                # .mmd Mermaid JS source files
│   └── protocol/                    # integration contract and field dictionary
└── README.md
```

### 20.2 Protocol package
```text
packages/protocol/
├── README.md                         # protocol rules, versioning, compatibility
├── telemetry.proto                   # batched UAV state / snapshots
├── commands.proto                    # commands, ACKs, statuses, errors
├── domain-events.proto               # target, route, area, task, swarm deltas
├── envelope.ts                       # shared type/version/sequence/timestamp envelope
├── codecs/
│   ├── json-array.ts                 # compact initial telemetry codec
│   ├── protobuf.ts                   # binary production codec
│   └── validators.ts                 # frame size, units, schema/version checks
├── fixtures/
│   ├── telemetry-250-uav.json        # load-test input
│   └── command-statuses.json         # lifecycle contract tests
└── protocol-contract.md              # human-readable integration contract
```



### 20.3 Environment and configuration structure
Use explicit configuration for endpoint URLs, protocol version, heartbeat/freshness thresholds, message-size limits, cache TTL, feature flags, and map environment. Keep secrets out of browser bundles and source control. Provide a checked-in `.env.example` that documents names and safe local defaults without containing real credentials.

```text
config/
├── local.example.env              # safe developer defaults only
├── simulator.example.env          # simulator endpoint contract variables
├── gateway.example.env            # WSS, queue, heartbeat, payload limits
├── database.example.env           # non-secret connection variables
└── feature-flags.example.json     # controlled UI/backend feature switches
```

### 20.4 CI/CD and release controls
A minimum release pipeline should run linting, type checks, unit tests, contract tests, migration validation, build reproducibility, security/dependency checks, and the 250-UAV replay/load scenario where practical. Deploy with health checks and connection draining so a gateway is not terminated while it owns active operator clients. Migrations should be backward-compatible during rolling deployment or be coordinated with an explicit maintenance plan.

### 20.5 Documentation ownership
| Artifact | Owner | Review trigger |
|---|---|---|
| `protocol-contract.md` and `.proto`/codec definitions | Backend + simulator integration owners | Any field/version/ACK semantic change. |
| Data model and migrations | Backend/data owner | Any new durable entity, relationship, or retention rule. |
| Mermaid architecture diagrams | Architecture owner | Any boundary, dependency, or deployment change. |
| Runbooks and dashboards | Platform/operations owner | New alert, scaling change, or incident learning. |
| Frontend telemetry/rendering notes | Frontend owner | Any change to external store, Cesium path, or panel cadence. |


### 20.6 Mermaid source inventory
Store each diagram below as its own `.mmd` file.

#### 00-comprehensive-architecture.mmd — Full Comprehensive Architecture
```mermaid
flowchart TB
  classDef client fill:#E8F1FB,stroke:#1F4E79,stroke-width:1.2px,color:#0F2D4A;
  classDef edge fill:#F7F9FC,stroke:#56738A,stroke-width:1px,color:#23384D;
  classDef svc fill:#EAF7F0,stroke:#2E8B57,stroke-width:1.2px,color:#184B30;
  classDef data fill:#FFF5E6,stroke:#C27B00,stroke-width:1.2px,color:#6B4B00;
  classDef ext fill:#FDEDED,stroke:#B22222,stroke-width:1.2px,color:#5C1010;
  classDef ops fill:#F2ECFF,stroke:#6A3FB0,stroke-width:1.2px,color:#35185E;

  op[Operator Browser
React + Vite + CesiumJS
Cesium entity updates + throttled React panels]:::client
  proxy[Reverse Proxy / L7 Load Balancer
TLS termination · WSS upgrade · health checks · connection draining]:::edge
  auth[Identity / Policy Layer
Authentication · authorization · role checks]:::svc

  subgraph app[Application and Realtime Platform]
    direction TB
    api[Mission API
Bootstrap · planning CRUD · version/conflict control]:::svc
    cmd[Command Service
Validation · idempotency · audit · status lifecycle]:::svc
    gw[Realtime Gateway Pool
Subscriptions · snapshots · scoped fan-out]:::svc
    adapter[Simulator Adapter
Normalization · sequencing · unit checks · ACK correlation]:::svc
    redis[(Redis
Latest live state · Pub/Sub · TTL cache)]:::data
    pg[(PostgreSQL + PostGIS
Durable mission truth · spatial queries · command history)]:::data
    hist[(Optional History / Replay Platform
Sampled telemetry · analytics · debrief)]:::data
    obs[Observability
Logs · metrics · traces · alerts]:::ops
  end

  sim[Simulator / UAV Telemetry Source]:::ext
  admin[Platform / Operations]:::ops

  op -->|HTTPS
bootstrap · CRUD · command requests| proxy
  op <-->|WSS
telemetry · snapshots · alerts · command status| proxy
  proxy --> auth
  auth --> api
  auth --> cmd
  auth --> gw
  api --> pg
  cmd --> pg
  cmd <--> adapter
  api -. publish durable changes .-> gw
  adapter --> redis
  adapter --> hist
  gw <--> redis
  gw -->|initial snapshot + live frames| op
  adapter <--> |telemetry + commands| sim
  obs -. monitors .-> api
  obs -. monitors .-> cmd
  obs -. monitors .-> gw
  obs -. monitors .-> adapter
  obs -. monitors .-> redis
  obs -. monitors .-> pg
  admin -. dashboards / runbooks .-> obs
```
 Markdown renderers that support Mermaid render them directly; the companion Word report contains rendered previews only, while the `.mmd` package remains the editable source.

#### 01-system-architecture.mmd — Proposed System Architecture
```mermaid
flowchart TB
  operator[Operator Browser\nReact + Vite + CesiumJS]
  proxy[Reverse Proxy / L7 Load Balancer\nTLS, WSS upgrade, health checks]

  subgraph backend[Backend Boundary]
    direction TB
    api[Mission API + Command Service\nCRUD, validation, audit]
    gateway[Realtime Gateway Pool\nSubscriptions, snapshots, fan-out]
    adapter[Simulator Adapter\nNormalization, sequencing, ACK correlation]
    redis[(Redis\nLatest state, Pub/Sub, TTL cache)]
    postgres[(PostgreSQL + PostGIS\nDurable mission and spatial data)]

    api --> postgres
    api <--> adapter
    adapter --> redis
    gateway <--> redis
  end

  simulator[Simulator / UAV Telemetry Source]

  operator -->|HTTPS: bootstrap, planning CRUD| proxy
  operator <--> |WSS: telemetry, status, alerts| proxy
  proxy --> api
  proxy --> gateway
  adapter <--> |Telemetry and commands| simulator
```

#### 02-data-ownership.mmd — Data Ownership and Storage Boundaries
```mermaid
flowchart LR
  subgraph durable[Durable: survives restart]
    pg[(PostgreSQL + PostGIS)]
    entities[Mission, UAV metadata, swarm, target, route, waypoint, area, task, command record]
    pg --- entities
  end

  subgraph live[Live: latest state only]
    redis[(Redis / in-memory state)]
    state[Position, altitude, heading, speed, fuel, warnings, connection metadata]
    redis --- state
  end

  subgraph delivery[Delivery: not storage]
    ws[Native WSS Gateway]
    clients[Subscribed browser clients]
    ws <--> clients
  end

  pg -->|bootstrap + durable deltas| ws
  redis -->|snapshot + telemetry frames| ws
```

#### 03-domain-model.mmd — Durable Mission Domain Model
```mermaid
erDiagram
  MISSION ||--o{ UAV : contains
  MISSION ||--o{ SWARM : contains
  MISSION ||--o{ TARGET : contains
  MISSION ||--o{ MARKER : contains
  MISSION ||--o{ ROUTE : contains
  ROUTE ||--o{ ROUTE_WAYPOINT : orders
  MISSION ||--o{ AREA : contains
  MISSION ||--o{ TASK : schedules
  MISSION ||--o{ COMMAND : records
  SWARM ||--o{ UAV : groups
  UAV ||--o{ COMMAND : receives
  SWARM ||--o{ COMMAND : receives

  MISSION {
    uuid id PK
    string name
    string status
  }
  UAV {
    uuid id PK
    uuid mission_id FK
    uuid current_swarm_id FK
    string tail_number
    jsonb capabilities
  }
  SWARM {
    uuid id PK
    uuid mission_id FK
    string name
    string formation
  }
  TARGET {
    uuid id PK
    uuid mission_id FK
    geometry location
    string priority
  }
  ROUTE {
    uuid id PK
    uuid mission_id FK
    geometry line
    int version
  }
  ROUTE_WAYPOINT {
    uuid id PK
    uuid route_id FK
    int sequence_no
    geometry location
  }
  AREA {
    uuid id PK
    uuid mission_id FK
    geometry boundary
    string area_type
  }
  TASK {
    uuid id PK
    uuid mission_id FK
    string status
  }
  COMMAND {
    uuid id PK
    uuid mission_id FK
    string command_type
    string status
    string idempotency_key
  }
```

#### 04-telemetry-flow.mmd — Telemetry Ingestion and Browser Rendering
```mermaid
sequenceDiagram
  autonumber
  participant Sim as Simulator
  participant Adapter as Simulator Adapter
  participant Redis as Redis Latest-State / PubSub
  participant GW as WSS Gateway
  participant UI as Browser + Cesium

  Sim->>Adapter: batched telemetry frame(sequence, UAV states)
  Adapter->>Adapter: validate schema, units, sequence, timestamp
  Adapter->>Redis: overwrite latest state; publish telemetry event
  Redis-->>GW: scoped telemetry event
  GW-->>UI: coalesced telemetry frame
  UI->>UI: external telemetry store keyed by UAV ID
  UI->>UI: requestAnimationFrame: direct Cesium update
  UI->>UI: 5 Hz: selected-panel React refresh
  Note over UI,Sim: Telemetry is replaceable. Stale frames may be dropped.
```

#### 05-command-lifecycle.mmd — Command Lifecycle
```mermaid
sequenceDiagram
  autonumber
  participant O as Operator Browser
  participant API as Command Service
  participant DB as PostgreSQL
  participant A as Simulator Adapter
  participant S as Simulator
  participant GW as WSS Gateway

  O->>API: command(commandId, idempotencyKey, target, params)
  API->>API: validate identity, policy, mission state, parameters
  API->>DB: write command status = pending
  API->>A: dispatch canonical command
  A->>S: translate and transmit
  S-->>A: acknowledgement / status
  A-->>API: correlated status
  API->>DB: append status transition + audit
  API-->>GW: publish command_status
  GW-->>O: command_status
  Note over O,S: Commands are durable, idempotent, acknowledged, and auditable.
```

#### 06-reconnect-flow.mmd — Reconnect and Snapshot Recovery
```mermaid
sequenceDiagram
  participant UI as Browser
  participant LB as Proxy / Load Balancer
  participant GW as Any Healthy Gateway
  participant API as Mission API
  participant Redis as Redis

  UI->>LB: reconnect WSS
  LB->>GW: route upgrade request
  UI->>GW: subscribe(missionId, scopes, lastSequence?)
  GW->>Redis: read latest state for subscribed UAVs
  Redis-->>GW: current snapshot
  GW-->>UI: telemetry_snapshot
  UI->>API: refresh durable bootstrap if version changed
  API-->>UI: durable entities / deltas
  GW-->>UI: new telemetry_frame events
  Note over UI,GW: Do not assume missed frames can be replayed from Pub/Sub. Snapshot establishes the new baseline.
```

#### 07-deployment-scale.mmd — Scale-Out Deployment
```mermaid
flowchart TB
  users[Operator Browsers]
  edge[CDN / Static Hosting\nFrontend assets]
  lb[Reverse Proxy / L7 Load Balancer]

  subgraph app[Application Pool]
    api1[API / Command Instance A]
    api2[API / Command Instance B]
    gw1[WSS Gateway A]
    gw2[WSS Gateway B]
    adapter[Simulator Adapter Service]
  end

  redis[(Redis HA / managed service)]
  db[(PostgreSQL + PostGIS\nPrimary + backup/replica strategy)]
  sim[Simulator]

  users --> edge
  users --> lb
  lb --> api1
  lb --> api2
  lb --> gw1
  lb --> gw2
  api1 --> db
  api2 --> db
  gw1 <--> redis
  gw2 <--> redis
  adapter --> redis
  api1 <--> adapter
  api2 <--> adapter
  adapter <--> sim
```

#### 08-protocol-decision.mmd — Protocol Decision Tree
```mermaid
flowchart TD
  start[Need browser realtime?] -->|Yes| native[Native WSS baseline]
  native --> needDebug{Need fastest simulator integration and human-readable frames?}
  needDebug -->|Yes| compact[Compact batched JSON arrays]
  needDebug -->|No / Later| perf{Benchmark shows JSON bandwidth or decode pressure?}
  perf -->|Yes| proto[Protobuf binary frames]
  perf -->|No| compact

  native --> broker{Vehicle/simulator ecosystem already MQTT-first?}
  broker -->|Yes| mqtt[MQTT within simulator/device boundary\nBridge to native browser WSS]
  broker -->|No| direct[Direct adapter to native WSS gateway]

  native --> rAndD{Need unreliable datagrams and validated HTTP/3 support?}
  rAndD -->|Future experiment| wt[WebTransport R&D]
  rAndD -->|No| keep[Keep WSS]

  compact --> control[Commands: idempotency + ACK + audit]
  proto --> control
```


> **Diagram source package:** The matching editable Mermaid files are provided in `Project-UAV-Mermaid-Diagrams.zip`. The corrected telemetry flow is `04-telemetry-flow.mmd`.



#### 17-serialization-decision.mmd — Serialization Decision Path
```mermaid
flowchart TB
  decision{Which data path is this?}
  api[Durable API / planning data
Readable JSON object]
  telemetry{High-rate replaceable telemetry?}
  control[Command / status / alerts
Typed JSON first; Protobuf when shared binary contract helps]
  debug{Need fastest implementation and inspection?}
  arrays[Compact batched JSON arrays
MVP baseline]
  benchmark{Benchmark shows bandwidth or decode pressure?}
  proto[Protobuf binary over WSS
Production upgrade]
  fixed{Protobuf still misses measured budget?}
  custom[Fixed-width custom binary codec
Telemetry lane only]
  nohex[Do not use bit strings, hex/base16, or base64
as the primary live telemetry representation]

  decision -->|Planning, bootstrap, CRUD| api
  decision -->|Command, ACK, alert, domain delta| control
  decision -->|Live telemetry snapshot or delta| telemetry
  telemetry --> debug
  debug -->|Yes| arrays
  debug -->|No or later| benchmark
  arrays --> benchmark
  benchmark -->|No| arrays
  benchmark -->|Yes| proto
  proto --> fixed
  fixed -->|No| proto
  fixed -->|Yes, proven by profiling| custom
  decision -. avoid .-> nohex
```

#### 18-fixed-binary-frame-layout.mmd — Advanced Fixed-Width Telemetry Frame
```mermaid
flowchart TB
  subgraph frame[TelemetryFrameV1 - raw binary WebSocket payload, big-endian]
    header[Frame header
magic:uint16 | version:uint8 | type:uint8 | flags:uint16
sourceSession:uint32 | sequence:uint64 | capturedAtMs:int64
recordCount:uint16 | recordSize:uint16]
    record[Repeated UavStateV1 record - 28 bytes
uavId:uint32 | swarmId:uint16 | latitudeE7:int32 | longitudeE7:int32
altitudeCm:int32 | headingCdeg:uint16 | groundSpeedCms:uint16
verticalSpeedCms:int16 | fuelPermille:uint16 | flags:uint16]
    extension[Optional extension section
Only when frame flags declare it; versioned and length-prefixed]
    header --> record --> extension
  end
  wire[WebSocket binary frame
ArrayBuffer in browser] --> header
  record --> decoder[Decoder checks: magic, version, record size, count, byte length, ranges, sequence]
  decoder --> cache[Latest-state store keyed by UAV ID]
  cache --> cesium[requestAnimationFrame direct Cesium updates]
```

#### 19-encoding-by-data-path.mmd — Encoding Choices by System Lane
```mermaid
flowchart LR
  browser[Browser]
  api[Mission API]
  gateway[Realtime Gateway]
  adapter[Simulator Adapter]
  db[(PostgreSQL/PostGIS)]
  redis[(Redis latest state)]
  simulator[Simulator / UAV source]

  browser -->|HTTPS JSON objects
planning, routes, targets, bootstrap| api
  api -->|relational rows + geometry
not serialized telemetry blobs| db
  browser <-->|WSS compact JSON arrays initially
or Protobuf binary after benchmark| gateway
  gateway <-->|snapshot + current state| redis
  adapter -->|normalize + validate
canonical telemetry frame| redis
  adapter <-->|simulator-specific protocol| simulator
  browser -->|HTTPS JSON command request
or typed binary later if justified| api
  api -->|canonical command + ACK correlation| adapter
```

## 21. Final Architecture Decisions and Open Questions

| Decision | Status | Rationale |
|---|---|---|
| Separate frontend and backend | **Accepted** | Needed for simulator mediation, durable state, audit, validation, and multi-client scale. |
| Logical mission hierarchy | **Accepted** | Preserve `mission → swarm/UAV/target/route/area` for clean APIs and operator mental model. |
| Per-UAV JSON/document writes for live telemetry | **Rejected** | Wrong access pattern for 30 Hz replaceable state. |
| PostgreSQL + PostGIS persistent module | **Accepted** | Fits relational integrity, audit, and map/spatial operations. |
| Redis latest-state module | **Accepted** | Supports fast overwrite, shared cache, snapshots, and realtime fan-out. |
| Native WSS with `uav.c2.v1` | **Accepted** | Standards-based browser transport and full control of batching, sequencing, and application semantics. |
| Compact JSON arrays initially | **Accepted** | Fastest integration path; benchmark-driven upgrade path to Protobuf. |
| Protobuf as production upgrade | **Accepted conditionally** | Adopt when measured JSON bandwidth/decode pressure warrants tooling cost. |
| Socket.IO as primary telemetry | **Rejected** | Useful library but adds a different protocol and packet metadata; primary C2 path benefits from native control. |
| MQTT in browser by default | **Deferred** | Use only when the simulator/device ecosystem is already MQTT-first; bridge internally otherwise. |
| Kafka/NATS/Streams/microservices immediately | **Deferred** | Introduce only for explicit replay, analytics, independent scaling, or much larger producer/consumer needs. |

> **Final position:** Use relational spatial storage for the durable mission model. Use Redis and native WebSocket gateways for the live-state path. Preserve direct Cesium updates and React-external telemetry in the browser. Keep command traffic independently acknowledged and auditable. Add complex event infrastructure only when benchmarked demand or explicit replay requirements justify it.



### 21.1 Decision effects on implementation
The accepted decisions create a simple rule set for every new feature. A feature that represents durable operator intent gets a relational identity, API mutation path, validation, and audit behaviour. A feature that represents latest realtime state gets a bounded/cache/stream design. A feature that can affect vehicle or mission behavior becomes a command with idempotency, acknowledgement, and status. A feature that only improves presentation stays in the browser and must not pull durable/live concerns into the rendering loop.

### 21.2 Open questions requiring stakeholder sign-off
| Open question | Why it matters | Required owner |
|---|---|---|
| Exact simulator telemetry fields, units, data quality, and source sequence behavior | Determines adapter validation and protocol contract. | Simulator owner + backend lead |
| Command acknowledgement taxonomy and timeout/cancellation semantics | Determines what the operator can trust in the timeline. | Simulator owner + operations lead |
| Mission/user authorization roles and consequential-action policy | Determines API/gateway authorization and UI confirmations. | Product/security/operations owners |
| History/replay retention and export needs | Determines whether a durable event/time-series platform is required. | Product/operations/data owners |
| Camera/video transport and authorization model | Camera streams have different bandwidth/security needs from telemetry. | Product/video integration owner |
| Availability, disaster recovery, and deployment region requirements | Determines HA architecture and operating cost. | Platform/operations owner |

### 21.3 Architecture review checklist
- Is each new datum classified as durable, latest-state, event/history, or derived UI state?
- Does every new WebSocket message have a type, version, size limit, validation rule, and delivery lane?
- Does every new command have a durable status path, idempotency behavior, timeout behavior, and user-visible result?
- Does every planning edit have ownership, version/conflict handling, and spatial validation where relevant?
- Does a deployment change preserve health checks, graceful draining, telemetry freshness, and reconnect snapshot behavior?
- Has the change been measured against the 250-UAV / 30 Hz benchmark instead of assumed to be harmless?

## 22. Operational Risk Register
| ID | Risk | Likelihood | Impact | Mitigation / evidence |
|---|---|---|---|---|
| R-01 | Simulator contract changes after frontend integration. | Medium | High | Versioned adapter contract, fixtures, contract tests, explicit schema/version governance. |
| R-02 | Telemetry decode/render path causes UI lag at fleet load. | Medium | High | Batch frames, external store, direct Cesium updates, profiler trace, worker only if measured. |
| R-03 | Command retry causes duplicate action. | Low | Critical | Durable idempotency key, command status query, adapter correlation, no blind retry. |
| R-04 | Redis Pub/Sub is treated as durable replay. | Medium | High | Snapshot-on-reconnect; document at-most-once limitation; add Streams/JetStream only when required. |
| R-05 | Planning edits overwrite another client’s changes. | Medium | Medium | Optimistic versioning, conflict response, UI resolution workflow. |
| R-06 | Proxy closes idle WebSocket connections unexpectedly. | Medium | Medium | Upgrade headers, heartbeat, configured read timeout, forced-network test. |
| R-07 | A gateway holds irreplaceable local state. | Low | High | Shared latest-state, durable bootstrap, stateless reconnection design. |
| R-08 | Security controls are deferred until after multi-user rollout. | Medium | Critical | Reserve authz/policy hooks now; WSS/Origin/message validation from first backend deployment. |
| R-09 | Premature microservices/stream platform slows delivery. | Medium | Medium | Modular-monolith first; scale only from measurable trigger. |
| R-10 | Replay/history requirement appears late. | Medium | Medium | Record decision now; make adapter/gateway capable of emitting an event sink later. |

## 23. Rollout Gates and Go/No-Go Criteria
### 23.1 Gate A — contract readiness
**Go when:** the field dictionary, schema versioning policy, example telemetry frames, command lifecycle, ACK/error taxonomy, and reconnect/snapshot behavior are signed off by simulator, frontend, and backend owners.

### 23.2 Gate B — durable planning readiness
**Go when:** mission/bootstrap API, PostgreSQL/PostGIS migrations, planning CRUD, route/area validation, version-conflict behaviour, and save/reload tests are complete.

### 23.3 Gate C — live-operation readiness
**Go when:** 250-UAV replay reaches the browser at the desired source rate, map interaction remains responsive, telemetry produces zero broad React re-renders, stale/reconnect states are visible, and snapshot recovery works under forced network loss.

### 23.4 Gate D — command readiness
**Go when:** every command has an idempotency key, durable record, status transition, timeout behavior, ACK/rejection mapping, audit entry, and browser-visible outcome. Bulk commands must show per-target outcomes rather than a single ambiguous success indicator.

### 23.5 Gate E — scale/security readiness
**Go when:** reverse proxy upgrade/timeout configuration is tested, health/readiness checks work, security tests cover Origin/authz/oversized payloads/rate limits, dashboards/alerts exist, and graceful deployment/reconnect behavior has been exercised.

## 24. Appendix: Field, API, and Message Catalogues
### 24.1 Minimum canonical telemetry fields
| Field | Type | Unit / format | Validation note |
|---|---|---|---|
| `uavId` | stable identifier | integer or UUID by contract | Must belong to mission scope. |
| `swarmId` | stable identifier / nullable | integer or UUID | Must be consistent with accepted membership mapping or marked pending. |
| `latitudeDeg` | float | WGS84 degrees | Finite, valid latitude range. |
| `longitudeDeg` | float | WGS84 degrees | Finite, valid longitude range. |
| `altitudeM` | float | named vertical datum | Datum must be explicit in contract. |
| `headingDeg` | float | degrees | Normalize/validate range. |
| `speedMps` | float | metres per second | Non-negative or explicitly defined signed semantics. |
| `capturedAt` | timestamp | ISO-8601 or epoch ms | Paired with sequence; source-clock policy documented. |
| `sequence` | integer | monotonically increasing source sequence | Enables stale/duplicate rejection. |
| `warnings` | array/code set | versioned codes | Extended detail should be scoped/authorized. |

### 24.2 Durable entity identifiers and references
Use UUIDs or another stable opaque identifier for mission, target, route, area, task, command, and user-visible mapping. Human labels such as tail number, target name, or swarm display name may change and must not be used as the only machine reference. Commands should point to canonical IDs and may copy a human-readable label into the audit snapshot for operator clarity.

### 24.3 Example REST bootstrap response shape
```json
{
  "mission": { "id": "mission-alpha", "version": 42, "status": "active" },
  "uavs": [{ "id": "uav-101", "tailNumber": "UAV 101", "swarmId": "swarm-red" }],
  "swarms": [{ "id": "swarm-red", "name": "Red Swarm", "formation": "wedge" }],
  "targets": [],
  "routes": [],
  "areas": [],
  "tasks": [],
  "commandSummary": { "open": 0, "recent": [] }
}
```

### 24.4 Example subscription request
```json
{
  "type": "subscribe",
  "version": 1,
  "requestId": "uuid",
  "missionId": "mission-alpha",
  "scope": { "swarmIds": ["swarm-red"], "uavIds": [] },
  "detail": "operational"
}
```

### 24.5 Example command status event
```json
{
  "type": "command_status",
  "version": 1,
  "commandId": "uuid",
  "missionId": "mission-alpha",
  "status": "acknowledged",
  "occurredAt": "2026-07-06T10:30:00.000Z",
  "reasonCode": null,
  "correlationId": "uuid"
}
```

### 24.6 Configuration values to make explicit
| Setting | Example intent | Do not hard-code because |
|---|---|---|
| Heartbeat interval and timeout | Detect failed connection in time for PRD status requirement. | Proxy/network conditions differ by environment. |
| Telemetry freshness threshold | Mark state as stale when source has stopped. | Vehicle/simulator cadence may vary. |
| WSS payload size limit | Protect gateway against oversized input. | Contract and expected payload size evolve. |
| Per-client queue limit | Bound memory and enable coalescing. | Subscription detail and fleet size vary. |
| Command timeout / retry policy | Make uncertain status explicit. | Different command types have different simulator semantics. |
| Redis TTL | Expire old latest-state cache entries. | Must align with freshness policy. |
| Map entity/label clustering thresholds | Preserve readable performance. | Varies by hardware and UX acceptance. |




## 25. Detailed Operational Sequence Diagrams and Scenario Walkthroughs
This chapter converts the target architecture into operational message sequences. It covers successful paths, recovery paths, conflict handling, and data-quality failures that the implementation must make observable. These diagrams are deliberately more detailed than the high-level architecture figures: each shows which component owns validation, durable commit, cache update, fan-out, acknowledgement, or operator feedback.

### 25.1 Reading rules and scenario index
- **Solid requests and arrows** represent a logical request, event delivery, or service-to-service hand-off. Actual transport may be HTTPS, WSS, Redis Pub/Sub, a database transaction, or a simulator-specific protocol depending on the boundary.
- **The adapter validates external simulator input before it is treated as canonical state.**
- **Database commit precedes durable-domain broadcast.**
- **Telemetry can be coalesced; commands, alerts, and acknowledgements cannot be silently coalesced away.**
- **All recovery scenarios rebuild browser state from a fresh snapshot plus durable deltas rather than assuming every old realtime frame is replayable.**

| Scenario | Primary concern | Key invariant |
|---|---|---|
| 25.2 | Planning object creation and synchronization | No durable object is broadcast before commit. |
| 25.3 | High-rate telemetry ingestion and rendering | Latest valid state wins; Cesium updates bypass React. |
| 25.4 | Command dispatch and acknowledgement | Every consequential command is durable, idempotent, and status-tracked. |
| 25.5 | Bulk mission cancellation | Partial outcomes remain visible at child-command level. |
| 25.6 | Reconnect and snapshot recovery | Snapshot establishes a fresh live-state baseline. |
| 25.7 | Concurrent edit conflict | Version checks prevent silent overwrite. |
| 25.8 | Gateway failover | A reconnect to any healthy gateway recovers state safely. |
| 25.9 | Malformed/stale telemetry | Invalid input never changes map state; stale state becomes visible. |

### 25.2 Scenario 1 - Create a Target and Synchronize It to Other Operators

**Purpose.** This scenario governs a normal planning change that must survive restart and become visible to other operators without creating a phantom map object.

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontFamily":"Arial, sans-serif","fontSize":"16px"},"sequence":{"useMaxWidth":true,"actorMargin":92,"width":150,"height":68,"boxMargin":14,"boxTextMargin":8,"noteMargin":20,"messageMargin":74,"mirrorActors":false}}}%%
sequenceDiagram
  autonumber
  actor Planner
  participant UI as Browser UI
  participant API as Mission API
  participant DB as PostgreSQL/PostGIS
  participant GW as Realtime Gateway
  participant Other as Other Browser

  Planner->>UI: Enter target details
  UI->>API: POST target (requestId)
  API->>API: Authorize + validate
  API->>DB: Insert target + outbox
  DB-->>API: Commit target v1
  API-->>UI: 201 target (ID, version)
  API->>GW: Publish target_changed
  GW-->>Other: target_changed
  Other->>API: Fetch target delta
  API-->>Other: Canonical target
  Other->>Other: Render target entity
  Note over UI,Other: Commit first; notify after commit.
```

**Detailed execution logic.**
- The browser sends a durable mutation through the Mission API rather than placing a target directly into shared live telemetry state.
- The API validates authority, mission scope, geometry, altitude datum, and target attributes before the database transaction begins.
- PostgreSQL/PostGIS stores the canonical target, writes audit metadata, and assigns an initial version. The client receives the canonical response rather than assuming its locally typed values are final.
- Only after commit does the gateway publish a small durable-domain notification. Other clients fetch a delta or use a supplied object version, then update their durable Cesium layer.

**Consistency, safety, and failure rules.**
- A failed transaction returns an error and must not leave an operational target on any client map.
- A durable update notification must be emitted after commit, preferably through an outbox-equivalent mechanism.
- The target ID and version are the stable references used later by commands such as Go to Target.

**Acceptance evidence.** Demonstrate that two clients see the same committed target; force a database failure and confirm no second client receives a target_changed event.

### 25.3 Scenario 2 - High-Rate Telemetry Ingestion and Browser Rendering

**Purpose.** This is the primary high-frequency path. It keeps the newest valid position available to the browser while preventing stale telemetry from creating growing queues or React render storms.

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontFamily":"Arial, sans-serif","fontSize":"16px"},"sequence":{"useMaxWidth":true,"actorMargin":92,"width":150,"height":68,"boxMargin":14,"boxTextMargin":8,"noteMargin":20,"messageMargin":74,"mirrorActors":false}}}%%
sequenceDiagram
  autonumber
  participant Sim as Simulator
  participant Adapter as Simulator Adapter
  participant Redis as Redis Latest State
  participant Gateway as WSS Gateway
  participant Store as Browser Store
  participant UI as Cesium / Panel

  Sim->>Adapter: Send telemetry batch
  Adapter->>Adapter: Validate frame + sequence
  Adapter->>Redis: Set newest state + freshness
  Adapter->>Gateway: Publish scoped update
  Gateway->>Gateway: Coalesce old telemetry
  Gateway-->>Store: Send telemetry frame
  Store->>Store: Update latest-state map
  Store->>UI: RAF: update Cesium
  Store->>UI: 5 Hz: refresh selected panel
  Note over Sim,UI: Telemetry is replaceable; commands use a separate lane.
```

**Detailed execution logic.**
- The simulator sends a batched frame instead of one network message per UAV. The adapter treats every frame as untrusted input and validates protocol version, units, IDs, timestamps, and monotonic sequence values.
- Redis stores only the latest accepted state and freshness metadata. It is not the authority for mission planning or command history.
- The gateway filters by subscribed mission/scope and coalesces frames when an outbound client is slower than the source. For a position stream, the newest valid pose has more value than a queue of old poses.
- The browser writes to an external telemetry store, updates Cesium directly on requestAnimationFrame, and refreshes only selected text panels at roughly 5 Hz.

**Consistency, safety, and failure rules.**
- Never write every 30 Hz telemetry update into the operational relational tables.
- Never let telemetry coalescing drop command acknowledgements, safety alerts, or durable domain updates.
- The browser rejects any state whose sequence/timestamp is older than the one already retained for that UAV.

**Acceptance evidence.** Run a 250-UAV / 30 Hz replay while profiling browser main-thread time, Cesium frame time, gateway queue depth, dropped/coalesced frame count, and React re-render count.

### 25.4 Scenario 3 - Command Dispatch, Simulator Acknowledgement, and Timeline Status

**Purpose.** This is the control path for commands such as Go to Target, Follow Route, Takeoff, Dive, and Return to Runway. It is intentionally stronger than telemetry delivery.

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontFamily":"Arial, sans-serif","fontSize":"16px"},"sequence":{"useMaxWidth":true,"actorMargin":92,"width":150,"height":68,"boxMargin":14,"boxTextMargin":8,"noteMargin":20,"messageMargin":74,"mirrorActors":false}}}%%
sequenceDiagram
  autonumber
  actor Operator
  participant UI as Browser UI
  participant Service as Command Service
  participant DB as PostgreSQL
  participant Adapter as Simulator Adapter
  participant Sim as Simulator
  participant Gateway as WSS Gateway

  Operator->>UI: Confirm command
  UI->>Service: POST command + key
  Service->>Service: Authorize + validate
  Service->>DB: Save pending + outbox
  DB-->>Service: Command committed
  Service->>Adapter: Dispatch with correlation ID
  Adapter->>Sim: Translate + send
  Sim-->>Adapter: ACK / reject / status
  Adapter-->>Service: Normalized status
  Service->>DB: Append status transition
  Service->>Gateway: Publish command_status
  Gateway-->>UI: Update timeline + alert
  Note over Operator,Sim: Retry with the same key; never create a new command.
```

**Detailed execution logic.**
- The browser sends a stable command ID and idempotency key after UI confirmation. The server, not the UI, remains the authority for policy and safety validation.
- The command service writes the pending command and audit information before dispatching anything to the simulator adapter.
- The adapter translates from the canonical uav.c2.v1 command to the simulator-specific protocol and correlates simulator feedback back to the stored command.
- Every meaningful status transition is persisted and then pushed to the operator through the gateway, allowing the timeline to distinguish pending, sent, acknowledged, executing, completed, failed, and cancelled states.

**Consistency, safety, and failure rules.**
- A timeout or unknown acknowledgement is a visible state, not silent success.
- A retry reuses the idempotency key; the service returns or resumes the original command record rather than dispatching a duplicate.
- Commands must never wait behind an unbounded telemetry queue.

**Acceptance evidence.** Test success, rejection, ACK timeout, duplicate submit, and browser-disconnect-after-submit cases. Every outcome must be traceable by command ID.

### 25.5 Scenario 4 - Bulk Mission Cancellation with Partial Results

**Purpose.** Bulk cancellation is operationally consequential because some tasks may be cancellable, some already complete, and some in a simulator state that refuses cancellation.

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontFamily":"Arial, sans-serif","fontSize":"16px"},"sequence":{"useMaxWidth":true,"actorMargin":92,"width":150,"height":68,"boxMargin":14,"boxTextMargin":8,"noteMargin":20,"messageMargin":74,"mirrorActors":false}}}%%
sequenceDiagram
  autonumber
  actor Commander
  participant UI as Browser UI
  participant Service as Command Service
  participant DB as PostgreSQL
  participant Adapter as Simulator Adapter
  participant Sim as Simulator
  participant Gateway as WSS Gateway

  Commander->>UI: Confirm cancellation scope
  UI->>Service: POST bulk_cancel + key
  Service->>DB: Create parent + child records
  DB-->>Service: Pending command IDs
  Service->>Adapter: Dispatch cancel batch
  Adapter->>Sim: Send cancel request(s)
  Sim-->>Adapter: Per-command result
  Adapter-->>Service: Normalized results
  Service->>DB: Persist children + parent state
  Service->>Gateway: Publish progress + final state
  Gateway-->>UI: Show progress and summary
  Note over Commander,Sim: Partial outcomes are expected and remain auditable.
```

**Detailed execution logic.**
- The command service creates a parent bulk-operation record and a child record for each affected active command. This preserves a complete audit trail and avoids hiding partial results behind one vague status.
- The adapter may use a simulator batch primitive where available, but the backend still records outcomes per child command.
- The final parent status is derived from children: completed only when all intended cancellations complete; partial when mixed; failed when cancellation cannot be accepted under policy.
- The UI receives progressive updates so the operator can distinguish pending, cancelled, already complete, and failed-to-cancel items.

**Consistency, safety, and failure rules.**
- The confirmation dialog must state the exact scope, count, and affected swarm/UAV context.
- Never treat partial result as full success.
- The request uses an idempotency key so a double click or retry cannot duplicate the cancellation workflow.

**Acceptance evidence.** Execute bulk cancellation against mixed command states and verify child-level audit data, aggregate status, no UI freeze, and explicit partial-result messaging.

### 25.6 Scenario 5 - Browser Reconnect and Latest-State Snapshot Recovery

**Purpose.** This scenario ensures that a temporary network fault does not leave the operator with a stale or half-replayed map. Correctness comes from a current snapshot plus durable deltas, not from assuming every past telemetry frame can be recovered.

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontFamily":"Arial, sans-serif","fontSize":"16px"},"sequence":{"useMaxWidth":true,"actorMargin":92,"width":150,"height":68,"boxMargin":14,"boxTextMargin":8,"noteMargin":20,"messageMargin":74,"mirrorActors":false}}}%%
sequenceDiagram
  autonumber
  participant Browser
  participant LB as Load Balancer
  participant Gateway as Healthy Gateway
  participant Redis as Redis Latest State
  participant API as Mission API
  participant UI as Cesium / UI

  Browser->>Browser: Detect heartbeat timeout
  Browser->>LB: Reconnect with backoff
  LB->>Gateway: Route WSS upgrade
  Browser->>Gateway: Subscribe with known version
  Gateway->>Redis: Read subscribed state
  Redis-->>Gateway: Snapshot + freshness
  Gateway-->>Browser: telemetry_snapshot
  Browser->>API: Request durable delta
  API-->>Browser: Routes, tasks, commands
  Browser->>UI: Replace baseline + resume
  Note over Browser,Gateway: Snapshot wins; do not replay an arbitrary gap.
```

**Detailed execution logic.**
- The UI detects a heartbeat timeout within the PRD target and clearly exposes reconnecting or disconnected state.
- The load balancer may route the reconnect to any healthy gateway because gateways do not own irreplaceable mission state locally.
- The new gateway reads latest subscribed state from Redis and returns a snapshot. The browser replaces its live baseline rather than appending potentially stale queued data.
- The browser refreshes durable mission deltas when its known mission version is out of date, then resumes new WSS frames.

**Consistency, safety, and failure rules.**
- A reconnect must not automatically resend an uncertain command; command status is queried by command ID.
- Snapshot freshness metadata must be visible or usable so stale values are not mistaken for live telemetry.
- Ordinary Redis Pub/Sub is not a replay log; use a dedicated stream/history solution only when that requirement exists.

**Acceptance evidence.** Force a client network interruption, verify visible status within the target interval, reconnect through a different gateway, and confirm current state plus durable planning changes recover.

### 25.7 Scenario 6 - Concurrent Route/Target Edit and Optimistic-Locking Conflict

**Purpose.** This scenario protects shared planning data once more than one operator can edit targets, routes, areas, or tasks.

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontFamily":"Arial, sans-serif","fontSize":"16px"},"sequence":{"useMaxWidth":true,"actorMargin":92,"width":150,"height":68,"boxMargin":14,"boxTextMargin":8,"noteMargin":20,"messageMargin":74,"mirrorActors":false}}}%%
sequenceDiagram
  autonumber
  actor PlannerA as Planner A
  actor PlannerB as Planner B
  participant BrowserA as Browser A
  participant API as Mission API
  participant DB as PostgreSQL/PostGIS
  participant Gateway as Realtime Gateway

  PlannerA->>BrowserA: Edit route v7
  PlannerB->>API: Read route v7
  BrowserA->>API: PATCH route (v7)
  API->>DB: Validate + save route v8
  DB-->>API: Commit route v8
  API->>Gateway: Publish route_changed
  PlannerB->>API: PATCH route (v7)
  API->>DB: Compare expected v7 to v8
  DB-->>API: Conflict; no update
  API-->>PlannerB: 409 + current route v8
  PlannerB->>PlannerB: Reload, merge, or discard
  Note over PlannerA,PlannerB: Optimistic locking prevents silent overwrite.
```

**Detailed execution logic.**
- Each editable durable object carries a version or equivalent ETag. The browser submits the version it last read with its mutation.
- The first valid update commits and increments the stored version. A durable notification lets other clients know their local copy may be stale.
- A second mutation based on the old version receives a conflict response with canonical current data; the backend never silently overwrites the first planner’s work.
- The UI should offer an explicit review/merge/retry path appropriate to the object type. For route geometry, automatic merges should be conservative.

**Consistency, safety, and failure rules.**
- Conflict response must include enough context to make the discrepancy understandable.
- No conflict should cause a partial geometry update or broken route ordering.
- A planner must not be able to bypass version checks by issuing a raw unsupported endpoint call.

**Acceptance evidence.** Use two browser sessions to edit the same route. Verify one update succeeds, the other gets 409, the route remains geometrically valid, and both clients converge on the committed version.

### 25.8 Scenario 7 - Realtime Gateway Failure and Load-Balancer Failover

**Purpose.** This scenario demonstrates why the gateway pool must be horizontally replaceable. A client connection can be lost, but mission data, command records, and latest reusable state remain recoverable.

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontFamily":"Arial, sans-serif","fontSize":"16px"},"sequence":{"useMaxWidth":true,"actorMargin":92,"width":150,"height":68,"boxMargin":14,"boxTextMargin":8,"noteMargin":20,"messageMargin":74,"mirrorActors":false}}}%%
sequenceDiagram
  autonumber
  participant Browser
  participant LB as Load Balancer
  participant GatewayA as Gateway A
  participant Health as Health Check
  participant GatewayB as Gateway B
  participant State as Redis / Mission API

  GatewayA->>Health: Health check fails
  Health->>LB: Mark A unhealthy
  Browser->>Browser: Socket closes; show degraded
  Browser->>LB: Reconnect with backoff
  LB->>GatewayB: Route upgrade
  Browser->>GatewayB: Resubscribe scope
  GatewayB->>State: Read snapshot + versions
  State-->>GatewayB: Current state + deltas
  GatewayB-->>Browser: Snapshot then streams
  Browser->>Browser: Query in-flight command
  Note over Browser,GatewayB: Gateways are replaceable; shared state enables recovery.
```

**Detailed execution logic.**
- Health checks remove the failed gateway from new traffic. Existing clients detect the closed connection through the socket/heartbeat mechanism.
- The browser reconnects through the load balancer and can land on a different gateway instance without needing sticky routing for correctness.
- The new gateway rebuilds the client’s view from shared latest state and durable version data, then resumes scoped streams.
- Commands that may have been submitted shortly before the failure are queried by command ID rather than resent.

**Consistency, safety, and failure rules.**
- Gateways must not be the only holder of mission state, command state, or source-to-UAV mapping.
- Connection draining must be used for planned deployments so clients have time to reconnect cleanly.
- Gateway health checks, connection count, close codes, reconnect rate, and snapshot time must be monitored.

**Acceptance evidence.** Terminate an active gateway during a multi-client load test. Confirm reconnect lands on another gateway, state restores from snapshot, no command duplicates occur, and the UI shows the transition.

### 25.9 Scenario 8 - Malformed or Stale Telemetry and Operator Degradation Alert

**Purpose.** This scenario protects the operator from corrupt, duplicate, late, or missing telemetry. It makes data quality visible instead of silently drawing an inaccurate map.

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontFamily":"Arial, sans-serif","fontSize":"16px"},"sequence":{"useMaxWidth":true,"actorMargin":92,"width":150,"height":68,"boxMargin":14,"boxTextMargin":8,"noteMargin":20,"messageMargin":74,"mirrorActors":false}}}%%
sequenceDiagram
  autonumber
  participant Sim as Simulator
  participant Adapter as Simulator Adapter
  participant Metrics as Metrics / Logs
  participant Redis as Redis Latest State
  participant Gateway as WSS Gateway
  participant Browser

  Sim->>Adapter: Send bad or stale frame
  Adapter->>Adapter: Validate schema + freshness
  Adapter->>Metrics: Increment diagnostic counter
  Adapter->>Adapter: Reject; keep last valid state
  Note right of Adapter: Rejected data never reaches Redis.
  Redis-->>Gateway: Freshness becomes stale
  Gateway-->>Browser: Send degraded status
  Browser->>Browser: Show stale marker
  Sim->>Adapter: Send valid newer frame
  Adapter->>Redis: Save current state
  Gateway-->>Browser: Send fresh frame
  Note over Sim,Browser: Bad telemetry must not move a UAV or affect a command.
```

**Detailed execution logic.**
- The adapter validates every inbound frame before it affects cache or browser delivery. A malformed or stale frame increments diagnostics and leaves the last valid state untouched.
- If no valid update arrives within the configured freshness interval, the live state becomes stale. The gateway sends an explicit degraded state notification.
- The browser marks the UAV or scope as stale and avoids presenting visual interpolation as truth. It may display the last accepted position with timestamp/freshness context.
- A later valid newer frame clears the stale condition after normal validation and cache update.

**Consistency, safety, and failure rules.**
- No rejected frame may overwrite Redis latest state or move a Cesium entity.
- Stale status is an operational signal, not a reason to invent a predicted authoritative position.
- Metrics must distinguish malformed payloads, unknown schema versions, stale sequences, unknown UAV IDs, and freshness timeouts.

**Acceptance evidence.** Inject malformed, duplicate, out-of-order, and missing telemetry. Verify map position remains last-valid, error counters change, stale indication appears, and a valid newer frame restores normal status.


> **Diagram layout note.** Sequence diagrams use widened Mermaid actor/message spacing and intentionally short, wrapped message labels. The companion package is the editable source of truth and contains high-resolution PNG/JPG previews.

## 26. References
- **[REF-01]** Project-UAV Product Requirements Document (v1.0). Internal project document; this report aligns to the 250-UAV, ~30 Hz, direct-Cesium and reconnect targets.
- **[REF-02]** [RFC 6455: The WebSocket Protocol](https://www.rfc-editor.org/rfc/rfc6455)
- **[REF-03]** [Protocol Buffers Documentation: Overview](https://protobuf.dev/overview/)
- **[REF-04]** [MessagePack format specification](https://github.com/msgpack/msgpack/blob/master/spec.md)
- **[REF-05]** [FlatBuffers Documentation](https://flatbuffers.dev/)
- **[REF-06]** [MQTT Version 5.0 Specification](https://docs.oasis-open.org/mqtt/mqtt/v5.0/mqtt-v5.0.html)
- **[REF-07]** [Socket.IO Documentation](https://socket.io/docs/v4/)
- **[REF-08]** [WebTransport Specification](https://www.w3.org/TR/webtransport/)
- **[REF-09]** [PostgreSQL Documentation](https://www.postgresql.org/docs/current/index.html)
- **[REF-10]** [PostGIS Documentation](https://postgis.net/documentation/)
- **[REF-11]** [Redis Pub/Sub Documentation](https://redis.io/docs/latest/develop/pubsub/)
- **[REF-12]** [Redis Streams Documentation](https://redis.io/docs/latest/develop/data-types/streams/)
- **[REF-13]** [NGINX WebSocket Proxying](https://nginx.org/en/docs/http/websocket.html)
- **[REF-14]** [NATS Core Publish-Subscribe](https://docs.nats.io/nats-concepts/core-nats/pubsub)
- **[REF-15]** [STOMP 1.2 Protocol Specification](https://stomp.github.io/stomp-specification-1.2.html)
- **[REF-16]** [Web Application Messaging Protocol (WAMP)](https://wamp-proto.org/)
- **[REF-17]** [WebSockets Standard (WHATWG)](https://websockets.spec.whatwg.org/)
- **[REF-18]** [RFC 8441: Bootstrapping WebSockets with HTTP/2](https://www.rfc-editor.org/rfc/rfc8441)
- **[REF-19]** [OWASP WebSocket Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html)
- **[REF-20]** [Envoy HTTP upgrades documentation](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/http/upgrades)
- **[REF-21]** [OpenTelemetry: What is OpenTelemetry?](https://opentelemetry.io/docs/what-is-opentelemetry/)
- **[REF-22]** [Prometheus Overview](https://prometheus.io/docs/introduction/overview/)
- **[REF-23]** [NATS JetStream documentation](https://docs.nats.io/nats-concepts/jetstream)

---

*End of comprehensive report.*
