# UAV Routing, Mission Planning, Simulation, Command, Telemetry, and Ground-Control Platform — Architecture Research Study

**Study type:** Independent, from-scratch architecture research and technology evaluation

**Study date:** 2026-08-14

**Status:** Research and decision-making document — no implementation performed

**Scope note:** This is a standalone architecture study for a system being designed from first principles. No historical or legacy implementation is referenced anywhere in this document; every recommendation is derived directly from stated requirements and independent technical evaluation.

---

## 1. Executive Summary

### System purpose

This study defines the architecture for a new ground-control and mission-management platform for one or more uncrewed aerial vehicles (UAVs) — covering mission planning (manual and automated), multi-UAV coordination, real-time command and telemetry, geofencing, staging/takeoff/landing/recovery, simulation, and historical mission analysis, for both real and simulated aircraft treated as interchangeable participants (§3, §23).

### Architectural goals

Correctness, determinism, reliability, and security are treated as the system's highest-priority quality attributes throughout this study, because the platform commands physical aircraft and its failure modes have real-world safety consequences, not merely data-quality consequences (§6). Scalability, maintainability, and operational simplicity are pursued only to the degree each deployment's actual scale demands — this study repeatedly and explicitly declines to recommend distributed-systems complexity, specialized infrastructure, or premature abstraction before a measured, named threshold justifies it (§7, §61).

### Major requirements

Fleet size is assumed to range from single-digit test deployments to several hundred concurrent aircraft; the system must support multiple concurrent missions and operators; it must remain fully functional — including command authority, geofence enforcement, and telemetry capture — through a total, indefinite loss of connectivity to any central or cloud infrastructure at a UAV operation site (§3.4, §7, §34). Coordinate and altitude semantics must be unambiguous everywhere in the system, since this class of ambiguity is a documented real-world safety hazard (§13).

### Major architectural alternatives considered

Five architecture candidates were evaluated on their own merits — modular monolith, full microservices, modular core with selective services, event-driven distributed, and actor-oriented (§9) — against this system's actual requirements rather than against general popularity. Three complete, internally-consistent alternative architectures are provided (§45): a Pragmatic/Lean design for small initial deployments, a Production/Scalable design for large multi-site fleets, and a Research/High-Performance design for organizations investing in routing/coordination algorithm research as a product differentiator.

### Major technology alternatives considered

Every major technology category — languages, backend frameworks, communication protocols, message brokers, databases, routing/optimization engines, simulation platforms, mapping stacks, deployment orchestrators, and cloud providers — was evaluated against a consistent, weighted decision framework (§41) with explicit comparison tables (§9, §13, §15–19, §24, §33), current licensing/maintenance status verified for every fast-moving technology where it materially affected a decision (e.g., Mapbox GL JS's 2020 license change, MinIO Community Edition's 2025–2026 archival, Redis's 2025 return to an OSI-approved AGPLv3 option, HashiCorp Nomad's Business Source License and IBM acquisition, TimescaleDB's split Apache-2.0/Timescale-License feature boundary).

### Recommended architecture

A modular core (hosting the majority of bounded contexts as in-process modules) with Command Execution, Telemetry Ingestion, and Simulation deliberately split into independent services from the start — because these three have genuinely different latency, concurrency, and failure-isolation requirements than the rest of the system, not because splitting everything into services is inherently good practice. An actor-per-vehicle concurrency primitive serializes all commands to a given aircraft without global locking. The deployment model is edge-first: the local control plane at each UAV operation site is always fully authoritative for safety-relevant decisions, and any cloud tier is a strictly optional aggregation and analytics enhancement layer, never a dependency for active flight operations (§34, §43).

### Recommended technology stack

Python/FastAPI for the core application; Rust/Axum for the safety-critical Command Execution service; Go for the high-connection-count Telemetry Ingestion gateway; TypeScript/React for the operator console; PostgreSQL with the PostGIS and TimescaleDB extensions as the single durable data store; Redis for ephemeral, explicitly non-authoritative caching and coordination; NATS/JetStream as the internal event/telemetry backbone, introduced only once a genuine cross-process decoupling need exists; Google OR-Tools for strategic multi-UAV optimization, layered with simpler deterministic algorithms (A*, D* Lite) at the mission and tactical planning layers; ArduPilot/PX4 SITL and Gazebo for simulation, built behind a shared interface that makes real and simulated aircraft indistinguishable to the rest of the system; Cesium, MapLibre, and deck.gl for map visualization; OpenTelemetry with a self-hosted Prometheus/Grafana/Loki/Jaeger stack for observability; SPIFFE/SPIRE for internal service identity (§56).

### Most important trade-offs

The recommended architecture accepts polyglot-language complexity (four languages across the core services) in exchange for materially better safety and performance characteristics on the command-execution and telemetry-ingestion hot paths — mitigated by mandatory schema-defined, code-generated contracts between every service boundary (§15). It accepts the operational cost of splitting three services out from day one in exchange for fault isolation exactly where a fault has the most safety consequence (§9, §43). It defers Kubernetes, Kafka-class messaging, and full microservices decomposition — not because these are bad technologies, but because their operational cost is not justified until named, specific thresholds are crossed (§18, §33, §41).

### Major risks

The highest-severity risks identified are: distributed state inconsistency if the single-writer-per-aggregate discipline is not enforced structurally; race conditions in command dispatch if idempotency is not designed in from the first line of code rather than retrofitted; multi-UAV coordination failure at the high end of the fleet-size range, which remains genuinely unvalidated by any available benchmark and requires real load testing before the reservation-based deconfliction design can be trusted at scale; and premature adoption of distributed-systems complexity before it is actually earned, which this study's own explicit thresholds are designed to prevent (§48).

### Decisions that must be made early

The domain model and bounded-context boundaries, the state-ownership rules, the Vehicle interface abstraction unifying real and simulated aircraft, coordinate and altitude semantics, and command idempotency semantics must all be finalized before substantial implementation begins, because retrofitting any of them after the system has real data and real callers is expensive and risky (§53).

### Decisions that can be deferred

The exact message broker, the exact deployment orchestrator, the cloud provider, advanced optimization frameworks beyond OR-Tools, and the large-scale telemetry partitioning strategy can all remain open, provided the abstraction boundaries this study specifies are established from the start so that deferring them costs nothing later (§54).

### Recommended implementation strategy

A fifteen-phase build strategy (§47) begins with the domain model and core contracts — deliberately before any infrastructure technology is selected or deployed — proceeds through the vehicle/simulation abstraction, routing, mission management, command execution, telemetry, APIs, frontend, persistence, observability, and security, and only then considers distributed deployment and production hardening, each phase gated by explicit prerequisites and exit criteria rather than a fixed calendar.

---

## 2. Research Methodology

This study follows a structured methodology intended to keep architectural conclusions traceable to evidence rather than to preference.

**Requirement identification.** Requirements are derived from the operational nature of a multi-UAV ground-control platform: what an operator must be able to do, what a UAV (real or simulated) must be able to report and accept, what must remain true under failure, and what must be observable and auditable after the fact. Where a requirement cannot be pinned to a concrete operational need, it is treated as a design goal rather than a hard requirement, and is labeled accordingly.

**Candidate generation.** For each architectural decision point, candidates are drawn from technologies and patterns with a documented track record in one or more of: distributed systems, robotics/autonomous-vehicle control, real-time telemetry systems, geospatial computing, and general web/cloud backend engineering. Candidates are not filtered by popularity; a widely-used technology that is a poor fit for a specific requirement is excluded, and a less common technology that is a strong fit is retained.

**Comparison method.** Candidates are compared against the Quality Attribute Model (§6) using a consistent set of dimensions per category (performance, reliability, scalability, complexity, ecosystem maturity, and category-specific dimensions such as geospatial support or delivery semantics). Comparisons are presented as tables wherever more than two candidates are evaluated, so that the evaluation criteria are visible and auditable rather than embedded only in prose.

**Evidence gathering.** Claims about a technology's current capabilities, licensing, or maintenance status are treated as time-sensitive and are verified against current authoritative sources (official documentation, standards bodies, protocol specifications) where the claim materially affects a decision. Claims that are stable, well-established engineering knowledge (e.g., the general trade-off between optimistic and pessimistic concurrency control) are not re-derived from external sources but are still stated as engineering judgment, not as measured fact.

**Handling uncertainty.** Where a requirement's exact numeric value (fleet size, telemetry rate, mission duration, operator count) cannot be known in advance of real operational data, this study provides a plausible range and a sensitivity analysis of how the recommended architecture would change at the low and high ends of that range, rather than asserting a single invented number.

**Validation.** Recommendations are validated by asking, for each one: what failure mode does this prevent, what does it cost in complexity, and under what condition would the recommendation change. Where a recommendation cannot survive this test, it is marked as tentative rather than final.

**Fact / judgment / assumption / recommendation distinction.** Throughout this report:
- **Fact** — a claim verifiable against a specification, standard, or authoritative documentation.
- **Engineering judgment** — a conclusion drawn from established practice, not independently re-derived here, but not authoritatively "fact" either (e.g., "optimistic concurrency scales better than locking under low contention" is judgment grounded in decades of distributed-systems practice, not a citable single source).
- **Assumption** — a stated premise adopted for the purposes of this study because the true value is not yet known (e.g., assumed fleet-size ranges).
- **Recommendation** — a decision this study advocates, always accompanied by its rationale and its reversal condition.
- **Open question** — a matter this study could not resolve from available evidence and reasoning alone, flagged for future validation (prototyping, load testing, or operational data).

No performance or benchmark figure appears in this report without its source, workload, and environment identified, or an explicit statement that comparable data is not available.

---

---

## 3. System Definition

### 3.1 What the system is

The platform is a ground-control and mission-management system for one or more uncrewed aerial vehicles (UAVs), covering the full operational loop: mission planning (automated and manual), route generation, multi-UAV coordination, command dispatch, real-time telemetry ingestion and visualization, mission monitoring, and post-mission historical analysis. The platform must support both real aircraft and simulated aircraft as first-class, interchangeable participants from the system's point of view — a design requirement, not an implementation detail, because it directly shapes how the vehicle-communication layer is abstracted (§9, §23).

### 3.2 Capabilities in scope

Where appropriate to the deployment, the system is expected to support:

- Registration, configuration, and lifecycle management of one or more UAVs, each carrying declared capabilities (endurance, speed envelope, payload, communication method).
- Multiple concurrent missions, each potentially involving multiple aircraft.
- Multiple simultaneous human operators, with concurrent read access to shared state and controlled concurrent write access to commands and mission edits.
- Automated route/mission planning as well as manual mission construction and editing.
- Autonomous mission execution once a mission is dispatched, including staging, takeoff, transit, task execution, loiter, return-to-base, landing, and recovery phases.
- Both real aircraft (communicating over an appropriate vehicle protocol) and simulated aircraft (executing a physics or kinematic model), presented to the rest of the system through the same behavioral contract.
- Real-time telemetry ingestion, visualization, and monitoring, including health, position, and mission-progress data.
- Command issuance and acknowledgement, including individual and multi-aircraft (batch) commands.
- Route replanning in response to changing conditions, mission edits, or partial failures.
- Geofencing and no-fly-zone enforcement.
- Operation under degraded, intermittent, or temporarily absent network connectivity between components.
- Historical mission analysis and playback from persisted telemetry and event data.

### 3.3 System boundaries

The following are explicitly **outside** the platform and are treated as external dependencies or adjacent systems with a defined interface, not as components this study designs:

- **UAV autopilot and aircraft firmware.** The platform issues mission-level and tactical commands and receives telemetry; it does not implement flight control (attitude/rate control, control-surface actuation, low-level stabilization). This boundary is architecturally important — see §12's explicit separation of strategic/mission planning from trajectory generation and low-level flight control.
- **External airspace-authority services** (where applicable to a given deployment's regulatory environment) — treated as an external data provider the platform may consume, not as a component the platform implements.
- **Base map and imagery providers** — external data sources consumed by the geospatial/visualization layer (§24).
- **Weather data providers** — external data sources that may inform planning constraints, not a subsystem the platform builds.
- **Identity providers** — the platform is expected to integrate with, not necessarily implement, identity and credential issuance for its operators, unless a deployment specifically requires a self-contained identity store.
- **Underlying cloud or on-premises infrastructure** — compute, networking, and storage substrate is a deployment-time choice (§33–34), not part of the platform's own domain logic.
- **Operator workstations/devices** themselves — the platform provides a client application surface, but the operating environment (browser, OS, network) of the operator's device is outside its control.

### 3.4 Operating assumptions and ranges

Where exact figures are not knowable in advance of real deployments, this study adopts the following ranges for architectural sizing purposes. These are **assumptions**, not measured requirements, and the architecture is evaluated for how it behaves at both ends of each range (sensitivity analysis appears alongside the relevant technology sections, notably §19, §22, §41).

| Dimension | Low end | High end | Basis |
|---|---|---|---|
| Concurrent UAVs (single deployment) | 1–5 | 200–500 | Small test/demo deployment through a large operational fleet |
| Concurrent missions | 1 | 50+ | Proportional to fleet size and operator count |
| Concurrent operators | 1 | 20–50 | Small team through a multi-team operations center |
| Telemetry update rate per aircraft | 1 Hz (coarse/degraded link) | 20–50 Hz (high-rate position/attitude) | Typical range for consumer-to-professional-grade UAV telemetry links |
| Mission duration | Minutes | Many hours (endurance-class aircraft) | Depends heavily on aircraft class, not fixed by this study |
| Geographic operating area | A single site (kilometers) | Regional (hundreds of kilometers) | Determines whether a single coordinate/projection strategy suffices or regional partitioning is needed |
| Historical data retention | Weeks | Years (compliance/audit-driven deployments) | Deployment- and regulation-dependent; treated as a configurable policy, not a fixed architectural constant (§36) |
| Connectivity between control plane and aircraft/operators | Reliable, low-latency LAN | Intermittent, high-latency, or temporarily absent | Directly shapes §27, §28, §35 |

No single deployment is assumed to sit at the extreme of every dimension simultaneously; the architecture is required to degrade gracefully from a small, simple deployment toward a large, complex one rather than requiring the full-scale design to be built before the system is useful at small scale (§46–48).

---

---

## 4. Functional Requirements

Functional requirements are grouped by domain area. Each is written as a capability the system must provide, independent of the technology used to provide it — technology selection is addressed from §15 onward.

**UAV management.** Register a UAV with declared identity and capabilities; update UAV configuration; track UAV lifecycle state (§10); report UAV health and connectivity status; support both real and simulated UAVs under the same management interface; support decommissioning/removal of a UAV without corrupting historical records that reference it.

**Mission management.** Create, edit, and validate a mission before dispatch; assign one or more UAVs to a mission; support draft states that are not yet executable; support mission templates or reuse where useful; support mission cancellation and abort at any point in its lifecycle (§10); preserve a complete, immutable record of what was actually planned and what was actually executed, even when they diverge.

**Route and waypoint management.** Create and edit routes and waypoints, manually or via automated planning (§11–13); attach metadata to waypoints (task type, dwell time, altitude reference, speed); validate a route against constraints (airspace, no-fly zones, altitude limits, aircraft capability) before it is accepted; support route editing on an in-progress mission with defined replanning semantics (§11).

**Flight-phase operations.** Support the operational phases relevant to fixed-wing and/or rotary-wing UAV operation as applicable to a deployment's aircraft mix: staging, takeoff, climb, cruise/transit, task execution, loiter, descent, landing, and recovery, plus emergency/contingency procedures. These are represented explicitly in the UAV and mission state machines (§10), not as implicit, unstated behavior.

**Multi-UAV coordination.** Assign multiple UAVs to a single mission or a coordinated set of missions; detect and prevent route conflicts between simultaneously operating aircraft; sequence shared-resource operations (e.g., launch/landing at a shared site); support partial success/failure across a multi-UAV command or mission (§14, §21).

**Command execution.** Issue commands to one or more UAVs; validate a command against current UAV and mission state before dispatch; track command execution state through to acknowledgement or failure; support cancellation of an in-flight (in the command-lifecycle sense) command where safe to do so (§21, §32).

**Telemetry.** Ingest telemetry from real and simulated UAVs; make current telemetry available to operators in near-real-time; persist telemetry for historical analysis at an appropriate resolution (§22); surface derived/operational telemetry (health, battery, connectivity quality) distinctly from raw high-frequency data.

**Visualization and monitoring.** Present live aircraft position and status on a map; present mission state and progress; present alerts and anomalies; support multiple simultaneous operators viewing overlapping or distinct scopes of the fleet.

**Historical analysis.** Play back a completed mission from persisted telemetry and events; support querying historical mission and command records for audit and analysis purposes.

**Configuration and administration.** Manage system-level configuration (deployment-specific constraints, default parameters); manage operator accounts and roles where the deployment requires access control (§31); maintain an audit history of significant operator and system actions.

---

---

## 5. Non-Functional Requirements

**Performance.** The system must meet the latency budgets defined in §39 for interactive operations (UI response, command acknowledgement) and must sustain the telemetry throughput implied by the fleet-size and update-rate ranges in §3.4 without unbounded latency growth.

**Availability.** The system's control-plane availability requirement is deployment-dependent: a single-operator test deployment has materially different availability needs than a continuously-operating multi-team deployment. This study does not assert a single availability target (e.g., "99.99%") without deployment context — see §33–34 for how availability requirements should be elicited per deployment and mapped to an appropriate architecture tier.

**Reliability and correctness.** State transitions must be explicit and validated (§10); commands must have well-defined delivery and idempotency semantics (§21); the system must behave predictably — not merely "not crash" — under the failure conditions enumerated in §27.

**Determinism.** Route planning, simulation, and mission-state-transition logic must be reproducible given the same inputs, to the extent defined in §38 — this is required for debugging, audit, and trust in automated planning, not merely a nicety.

**Maintainability and testability.** The domain model must be testable independent of infrastructure (§37); architectural boundaries must allow a component to be replaced without requiring changes to unrelated components (§52).

**Observability.** Every operationally or safety-significant action must be traceable after the fact via logs, metrics, and/or traces (§30) — "we don't know why that happened" is treated as an architectural defect, not an acceptable outcome.

**Security.** Authentication, authorization, and command-authorization boundaries must exist wherever an action can affect a real physical aircraft or access another operator's data (§31–32).

**Portability and extensibility.** The domain model and core contracts must not be tightly coupled to a specific cloud provider, database, or message broker, so that infrastructure choices remain replaceable where replaceability has real value (§52) — without over-abstracting components that have no realistic need to be swapped.

**Deployability and operability.** The system must be operable by a small team without requiring a dedicated platform-engineering organization at small scale, while not architecturally precluding a larger operational deployment later (§33, §47–48).

---

### 5.1 Real-Time Requirements

Not every part of this system requires the same latency guarantee, and conflating them leads to unjustified architectural complexity (over-engineering the slow paths) or unsafe behavior (under-engineering the fast paths). This study defines explicit latency classes:

| Class | Examples | Typical target | Real-time category |
|---|---|---|---|
| Human UI interaction | Map pan/zoom, panel open, form input | Sub-100ms perceived response | Soft real-time (user-experience driven, not safety-driven) |
| Telemetry propagation (backend → operator UI) | Position/attitude update reaching the map | Sub-second, ideally 100–300ms | Near-real-time |
| Command submission → acknowledgement | Operator issues a command, sees it accepted/rejected | Sub-second for validation/acceptance; execution completion is separate and mission-dependent | Near-real-time for acknowledgement; not real-time for physical completion |
| Mission-state transitions | Mission moves from one lifecycle state to another | Should be reflected to observers within roughly one telemetry cycle | Near-real-time |
| Strategic/mission route calculation | Full mission route generated or regenerated | Seconds, potentially longer for complex multi-UAV optimization | Not real-time — explicitly a background/asynchronous operation (§11) |
| Tactical replanning | Local route adjustment in response to a changing condition | Should complete within a small number of seconds to remain operationally useful | Near-real-time, bounded but not hard real-time |
| Emergency/contingency actions | Operator-triggered emergency command | Must be prioritized ahead of routine traffic; still bounded by network/transport reality, not sub-millisecond | Prioritized near-real-time, not hard real-time |
| Simulation update tick | Simulated physics/kinematics step | Must sustain its configured tick rate under load, but is a controlled internal process | Soft real-time, deterministic (§38) rather than latency-critical |

**Explicit scoping statement:** this platform is not a hard-real-time flight-control system. Hard real-time guarantees (guaranteed worst-case execution time at the microsecond-to-millisecond scale, required for control-loop stability) belong to the aircraft's own flight controller/autopilot, which is outside this system's boundary (§3.3). The platform's own real-time obligations are properly classified as soft or near-real-time: they matter for operational usability, situational awareness, and safe command sequencing, but a missed deadline here degrades operator experience or delays a decision — it does not directly destabilize an aircraft's flight, provided the safety architecture in §32 correctly keeps unsafe or stale commands from reaching the vehicle. Treating this system as though it needed hard-real-time architecture throughout would materially and unjustifiably increase its complexity (language choice, framework choice, infrastructure choice) without a corresponding safety benefit.

---

### 5.2 Safety and Reliability Requirements

The following conditions must have explicitly defined system behavior — "undefined" or "whatever happens to happen" is not acceptable for any of these:

- **Stale state.** Any state (telemetry, mission status, UAV connectivity) that is older than a defined freshness threshold must be visibly marked as stale to operators and must not be silently treated as current by automated logic (e.g., a routing or command-validation decision must not be made against telemetry known to be stale without that staleness being accounted for).
- **Invalid state transitions.** Must be rejected at the point of attempted transition, not merely logged after the fact (§10).
- **Duplicate commands.** Must be detected and handled according to the command's idempotency classification (§21) — a duplicate must never silently execute twice when at-most-once semantics are required for that command type.
- **Conflicting commands.** Two commands that cannot both be honored (e.g., contradictory route assignments to the same aircraft in flight) must be resolved by an explicit conflict-resolution rule, not by last-write-wins accident of network timing.
- **Command timeout.** Every dispatched command must have a defined timeout and a defined resulting state if no acknowledgement arrives — commands must not be able to remain in an indefinite "pending" limbo that blocks other operations.
- **UAV disconnect.** Must transition the affected UAV and any mission depending on it into an explicit, visible state (§10, §27) — not simply stop updating and leave stale data displayed as if current.
- **Backend restart.** In-progress missions and commands must have a defined recovery behavior after a backend process restart (§27) — this must be decided deliberately, not left to accidental persistence behavior.
- **Network partition.** The system must have a defined behavior for both sides of a partition (e.g., a control plane that becomes unreachable from an aircraft, or an aircraft that becomes unreachable from the control plane) — see §27, §35.
- **Database or broker unavailability.** Must degrade the system to a defined, safe reduced-capability mode rather than an undefined failure state (§27).
- **Operator disconnect.** Must not affect an in-progress mission's execution — mission execution is a server/control-plane responsibility, not contingent on a specific operator's browser session remaining open (this is a direct consequence of §9's authoritative-state-ownership principle).
- **Simulator failure/crash.** Must be contained to the simulated UAVs it was driving and must not be able to corrupt or destabilize the control plane's handling of real UAVs (§23).
- **Partially completed missions.** Must be representable as a first-class state, not forced into a binary success/failure classification (§10, §14).
- **Multi-UAV partial failure.** A batch command or coordinated mission where some aircraft succeed and others fail must surface that outcome accurately per-aircraft, never collapse it into a single pass/fail result that hides which aircraft actually failed (§14, §21 — this requirement is treated as one of the most architecturally significant in the whole system, because collapsing partial failure into a false binary is a well-established source of dangerous operator confusion in fleet-command systems).
- **Inconsistent replicas.** Where any form of state replication exists (across services, across regions, or between an edge deployment and a cloud counterpart), the system must define its consistency model explicitly (§20, §35) rather than leaving replica convergence behavior implicit.

---

### 5.3 Scalability Requirements

Scalability is modeled per dimension rather than as a single "the system must scale" statement, because different dimensions stress different subsystems and the appropriate scaling strategy differs accordingly (full analysis in §41; requirements stated here):

- **UAV count** — must scale from a handful to the high end of the range in §3.4 without a redesign of the UAV-management domain model; the scaling *mechanism* (vertical vs. horizontal vs. partitioned) is a technology decision, not a functional requirement, and is addressed in §41.
- **Telemetry messages per second** — must scale with (UAV count × per-aircraft update rate); the ingestion path must be designed against the high end of this product, not the average.
- **Missions per second (creation/edit rate)** — expected to be orders of magnitude lower than telemetry volume; must not be architecturally coupled to the telemetry path such that mission-management load competes with telemetry ingestion for the same resources.
- **Route calculations per second** — bursty rather than steady-state (driven by mission creation/replanning events, not a continuous rate); the architecture must tolerate burstiness without either over-provisioning for the burst or blocking on it (§11, §21).
- **Simulation instances** — must scale independently of real-UAV count, since a deployment may run many more simulated aircraft than real ones during development/testing (§23).
- **Simultaneous operators** — must scale the read/subscription path (telemetry and state visibility) largely independently of the write path (commands, mission edits), since reads vastly outnumber writes in this domain.
- **Historical data volume** — grows continuously and must have an explicit retention/archival policy (§36) rather than being allowed to grow unbounded against live-query infrastructure.
- **Geographic regions** — a deployment may need to operate across multiple physically separated sites; this requirement feeds directly into §34–35's treatment of edge and multi-region deployment, and is not assumed to require a single global architecture from day one.

No claim in this report describes any dimension as scaling without bound; each scalability discussion in §41 names the specific limiting factor for that dimension.

---

---

## 6. Quality Attribute Model

| Quality Attribute | Target (qualitative, sized per deployment) | Measurement Method | Architectural Impact | Priority rationale |
|---|---|---|---|---|
| Correctness | Zero tolerance for invalid state transitions or silently-wrong command execution | Automated invariant tests, state-machine tests (§37) | High | The system commands physical aircraft; incorrect behavior has real-world safety consequences, not just data-quality consequences. |
| Determinism | Route planning and simulation reproducible given identical inputs | Repeated-execution regression tests, seeded simulation replay (§38) | High | Required for debugging, audit, and operator trust in automated decisions; without it, "why did the planner choose this route" is unanswerable. |
| Latency | Per §6's latency classes, not a single global number | Percentile-based benchmarking (p50/p95/p99), not average (§39) | High | Directly shapes protocol, framework, and infrastructure choices throughout §15–26. |
| Availability | Deployment-dependent; defined per deployment tier, not globally asserted | Chaos/failure-injection testing, uptime measurement | High | Availability requirements for a single-operator test rig and a 24/7 operations center are genuinely different; treating them identically over- or under-builds the architecture. |
| Recoverability | Every failure mode in §7/§27 has defined, tested recovery behavior | Fault-injection test suite (§37) | High | A system with good uptime but undefined failure recovery still fails operators at the worst possible moment. |
| Scalability | Per-dimension, per §8/§41 | Load testing against the ranges in §3.4 | High | Prevents both premature over-engineering and late-stage architectural rewrites. |
| Security | Least-privilege enforced at every trust boundary (§31) | Security testing, access-control audit | High | The system's write path affects physical aircraft; the blast radius of a compromised credential is a safety concern, not only a data-confidentiality concern. |
| Maintainability | Domain logic independently testable and modifiable without cascading changes | Code-structure/complexity review, module coupling analysis | Medium | Important for long-term velocity, but does not carry the same immediate safety weight as correctness/security. |
| Testability | Every architectural layer testable without requiring full infrastructure | Test-coverage and test-independence review (§37) | High | Testability is treated as high-impact here specifically because it is a *prerequisite* for validating the other high-priority attributes (correctness, determinism, recoverability) — without it, those cannot be credibly claimed. |
| Observability | Every operationally/safety-significant action traceable end-to-end | Presence and completeness of metrics/logs/traces (§30) | High | Directly enables recoverability and correctness validation in production, where controlled testing is no longer possible. |

**On priority weighting:** Correctness, determinism, recoverability, security, and observability are rated High uniformly because this system's failure modes have physical-world consequences (an aircraft behaving incorrectly) and forensic requirements (needing to reconstruct exactly what happened afterward). Maintainability is rated Medium not because it is unimportant, but because — unlike the High-rated attributes — a maintainability shortfall degrades development velocity over time rather than producing an immediate incorrect or unsafe outcome; it remains a real cost, tracked throughout the technology decision matrices (§43), but does not override the safety-relevant attributes when the two are in tension.

---

---

## 7. Architectural Principles

Each principle below is stated with the failure mode it prevents and the complexity cost it introduces, so that its application can be judged per-component rather than applied uniformly by default.

| Principle | Problem it solves | Failure mode prevented | Complexity cost | Apply where | Avoid where |
|---|---|---|---|---|---|
| Separation of concerns | Tangled responsibilities slow change and hide bugs | Cross-cutting changes breaking unrelated behavior | Low–Medium (mostly organizational discipline) | Everywhere, at the module/domain-context boundary (§9 domain model) | N/A — near-universally applicable, but must not be used to justify unnecessary process-level splitting |
| Explicit domain boundaries | Ambiguous ownership of business rules | Duplicated or contradictory validation logic across the system | Medium | Every bounded context (§9) | N/A |
| Single ownership of authoritative state | Multiple components believing they hold ground truth | Split-brain state, silently divergent views (§7's "inconsistent replicas") | Medium | Every piece of authoritative state must have exactly one owning component (§20) | N/A |
| Deterministic, explicit state machines | Implicit state encoded in flags/booleans | Invalid transitions slipping through, unrepresentable intermediate states | Low–Medium | UAV and mission lifecycle (§10), command lifecycle (§21) | Simple CRUD entities with no meaningful lifecycle |
| Strong interface contracts | Ambiguous or drifting data shapes between components | Silent field-meaning mismatches (e.g., ambiguous altitude semantics) | Medium (schema/versioning discipline) | Every cross-boundary contract (API, event, command) | N/A |
| Protocol/infrastructure abstraction at domain boundaries | Domain logic coupled to a specific transport or vendor | Expensive lock-in, hard-to-test domain logic | Medium | UAV communication abstraction (§9, §17), persistence abstraction (§19) | Internal implementation details with no realistic swap scenario — do not abstract for its own sake (§52) |
| Idempotent commands | Retries or duplicate delivery causing repeated physical effects | Duplicate takeoff/landing/route commands executing twice | Medium | All commands with physical effect (§21, §32) | Pure read operations, which are naturally idempotent already |
| Explicit acknowledgement | Silent, unconfirmed command delivery | Operator believing a command succeeded when it didn't (or vice versa) | Low–Medium | Every dispatched command (§21) | N/A |
| Fault isolation | One failing component taking down unrelated components | Cascading failure from a single bad actor (e.g., one misbehaving UAV connection) | Medium (process/thread isolation, circuit breaking) | Vehicle-connection handling, per-mission execution (§27) | Trivial, tightly-coupled internal calls with no realistic independent failure mode |
| Graceful degradation | Binary "fully up / fully down" system behavior | Total outage from a partial/non-critical component failure | Medium | Optional subsystems (analytics, non-critical telemetry categories) (§22, §27) | Core command/safety path, which must fail safely rather than degrade ambiguously |
| Eventual consistency where appropriate | Forcing strong consistency where it isn't needed, at a latency/availability cost | Unnecessary latency or availability loss on non-critical paths | Low (once justified) | Historical/analytics data, cross-region telemetry mirrors (§20, §35) | Command authorization and safety-relevant state, which require strong consistency (§20) |
| Strong consistency where necessary | Accepting stale/conflicting data where correctness actually matters | A command or mission-state decision made against wrong data | Medium–High (coordination cost) | UAV/mission authoritative state, command dispatch (§20, §21) | Anywhere the cost of staleness is genuinely low |
| Immutable event/audit records | Mutable history that can be altered or lost | Inability to reconstruct what actually happened (§7, §30) | Low–Medium (append-only storage discipline) | Command history, mission events, audit log (§30, §36) | High-churn derived/cache state, which has no audit value |
| Bounded memory and explicit retention | Unbounded in-memory growth over a long-running process | Gradual resource exhaustion under normal, expected operation | Low (if designed in from the start); high if retrofitted | Every long-lived in-memory collection (§40) | N/A — this applies universally; there is no valid exception |
| Backpressure | A fast producer overwhelming a slow consumer | Unbounded queue growth, cascading memory pressure, or silent data loss with no signal | Medium | Telemetry ingestion, WebSocket fan-out, message consumers (§17, §22) | N/A where any producer/consumer-rate mismatch is possible |
| Observability by design | Discovering the system is unobservable only during an incident | Untraceable failures, "we don't know what happened" | Low–Medium (if designed in from the start) | Everywhere with operational or safety significance (§30) | N/A |
| Simulation-first development | Domain and integration logic validated only against real hardware, which is scarce/expensive/risky | Slow iteration, unsafe testing against real aircraft | Medium (requires a genuine behavioral-contract simulator, §23) | Vehicle interaction, mission execution, coordination logic | N/A |
| Testability by construction | Logic entangled with infrastructure, untestable without it | Slow, brittle, infrastructure-dependent test suites | Medium (requires the domain/infrastructure separation above) | Domain and state-machine logic especially (§37) | N/A |
| Replaceable infrastructure, non-replaceable domain core | Treating every dependency as equally likely to change | Either expensive lock-in (under-abstraction) or wasted abstraction effort (over-abstraction) | Depends entirely on correct classification | Databases, brokers, cloud provider (§52) | The domain model itself, which should be stable and does not need a swap-out abstraction (§54) |
| Horizontal scalability where useful | Assuming every component needs to scale out | Unjustified distributed-systems complexity for components that will never need it | High if applied indiscriminately | Stateless request-handling and telemetry-ingestion paths at high fleet counts (§41) | Low-cardinality, low-throughput administrative operations |

---

---

## 8. System Context and Actors

### 8.1 Actors

```mermaid
flowchart TB
    subgraph Human["Human Actors"]
        direction TB
        OP["Operator\nplans missions, issues commands,\nmonitors live telemetry"]
        MP["Mission Planner role\nconstructs & validates\nmissions pre-dispatch"]
        SUP["Supervisor\ncross-mission oversight,\nescalated command authority (§32)"]
        ADM["Administrator\nfleet registration, RBAC,\nsystem configuration"]
    end

    subgraph Sys["UAV Ground-Control Platform"]
        direction TB
        API["API / Core Application\n(§43 Recommended Target Architecture)"]
        CE["Command Execution\nactor-per-vehicle (§21, §29)"]
        TG["Telemetry Ingestion Gateway\n(§22)"]
        RP["Route Planning\nOR-Tools + A*/D* Lite (§12)"]
        SIMSVC["Simulation Worker Pool\n(§23)"]
        API --> CE
        API --> RP
        TG --> API
        RP -.plans for.-> SIMSVC
    end

    subgraph Vehicles["Vehicle Actors — identical interface, §23"]
        direction TB
        UAVR["Real UAV\n(MAVLink-speaking autopilot)"]
        UAVS["Simulated UAV\nArduPilot/PX4 SITL + Gazebo"]
    end

    subgraph External["External Systems — read-only inputs"]
        direction TB
        MAP["Map / Imagery Provider\n(Cesium/MapLibre tile sources)"]
        WX["Weather Provider\n(cost/constraint input, §12)"]
        AIR["Airspace Data Provider\n(NOTAMs, restricted zones)"]
        IDP["Identity Provider\nOIDC/SSO (§31)"]
    end

    OP -->|plan, command, monitor| API
    MP -->|create, validate mission| API
    SUP -->|escalate, override| CE
    ADM -->|configure fleet, RBAC| API
    CE <-->|commands, ack| UAVR
    TG <-->|telemetry| UAVR
    CE <-->|commands, ack — identical contract| UAVS
    TG <-->|telemetry — identical contract| UAVS
    API -->|read-only| MAP
    RP -->|read-only, cost input| WX
    RP -->|read-only, constraint input| AIR
    API <-->|authenticate, authorize| IDP

    classDef human fill:#EEF2F8,stroke:#1F3B57,stroke-width:1px;
    classDef sys fill:#E3ECF7,stroke:#1F3B57,stroke-width:1.5px;
    classDef veh fill:#F3EEF5,stroke:#2E5A85,stroke-width:1px;
    class OP,MP,SUP,ADM human;
    class API,CE,TG,RP,SIMSVC sys;
    class UAVR,UAVS veh;
```


| Actor | Role | Primary interactions |
|---|---|---|
| Operator | Plans missions, issues commands, monitors execution | Mission/route editing, command dispatch, live telemetry viewing |
| Administrator | Manages UAV registration, configuration, access control | UAV/operator configuration, system administration |
| Mission planner (role, may overlap with Operator) | Constructs and validates missions before dispatch | Mission/route creation and validation |
| Supervisor | Oversees multiple operators/missions, may have elevated authorization for high-consequence commands | Cross-mission monitoring, escalated command authorization (§32) |
| Automated planner (system component, not a human actor, listed here because it acts within the same trust model) | Generates or proposes routes/missions | Interacts with the routing/planning subsystem (§11–13) under the same validation rules as a human-issued plan |
| UAV (real) | Executes missions, reports telemetry, accepts commands | Vehicle-protocol communication (§17) |
| UAV (simulated) | Behaviorally equivalent to a real UAV for the rest of the system (§23) | Same contract as a real UAV |
| Simulator (system component hosting simulated UAVs) | Hosts one or more simulated UAVs | Vehicle-protocol-equivalent interface toward the platform |
| External airspace/environment data provider | Supplies constraints (airspace, weather) relevant to planning, where applicable to a deployment | One-way data feed into planning/validation (§13) |
| Map/imagery provider | Supplies base map and terrain data for visualization and geospatial computation | One-way data feed into the geospatial layer (§24) |
| Identity provider | Authenticates operators/administrators | Authentication handshake (§31) |

### 8.2 Trust boundaries

The system context separates the following trust boundaries (elaborated fully in §31):

1. **Browser / operator client ↔ backend** — untrusted client, authenticated and authorized per request/session.
2. **Backend ↔ internal services** — trusted network segment, but still subject to service-identity verification where the deployment's threat model warrants it (§31).
3. **Backend ↔ UAV (real)** — a boundary with physical-world consequences; commands crossing this boundary require the dedicated safety/authorization treatment in §32, distinct from ordinary API authorization.
4. **Backend ↔ simulator** — behaviorally same contract as the real-UAV boundary, but without physical consequence; still isolated so that a simulator fault cannot destabilize handling of real UAVs (§7, §23).
5. **Backend ↔ external data providers** (map, weather, airspace) — one-way, read-only data ingestion; treated as untrusted input requiring validation before use in safety-relevant planning decisions.
6. **Backend ↔ identity provider** — an authentication boundary, isolated from the domain logic it authorizes.

### 8.3 Data and control flow summary

At the context level, three flow types cross these boundaries: **command flows** (operator/automated-planner → backend → UAV, carrying authorization and requiring acknowledgement, §21/§32), **telemetry flows** (UAV → backend → operators, one-directional and high-frequency, §22), and **mission/configuration flows** (operator/administrator → backend, lower-frequency CRUD-style interaction, §9). Keeping these three flow types architecturally distinct — rather than multiplexing them over one undifferentiated channel — is a direct consequence of the latency classification in §6 and the reliability requirements in §7, and is carried through into the communication-architecture decisions in §17.

---

## 9. Architectural Candidates

The required matrices specified in the source brief are provided in full within their originating sections rather than repeated verbatim here, to avoid the anti-pattern of restating identical evidence multiple times across a single report. This section indexes where each required matrix lives and adds the matrices not already produced elsewhere.

| Required matrix | Location |
|---|---|
| Architecture model | This section, below |
| Backend language | §15 |
| Routing language | §15 |
| Backend framework | §16 |
| Frontend framework | §25 |
| Mapping frontend | §24 |
| Routing algorithms | §12 |
| Optimization frameworks | §12 (OR-Tools evaluation) |
| API technology | §26 |
| Messaging | §17 |
| Message broker | §18 |
| Relational database | §19 |
| Time-series database | §19 |
| Cache | §19 (Redis) |
| Object storage | §19 |
| Simulation | §23 |
| Deployment | §33 |
| Cloud | §34 |
| Observability | §30 |
| Security | §31 |
| State management (frontend) | §25 |

**Architecture comparison** (the one matrix not yet produced by any cluster — synthesized here from the domain/state/command cluster's per-context "initial form" recommendations and the deployment cluster's scaling thresholds):

| Architecture | Performance | Reliability | Scaling | Complexity | Development Speed | Failure Isolation | Recommendation |
|---|---|---|---|---|---|---|---|
| Modular monolith (bounded contexts as in-process modules, single deployable) | High (no network hop between modules) | High if built with the state-machine/idempotency discipline in §10, §21 | Vertical, then horizontal via stateless replicas of the whole monolith | Low | Highest | Low — a fault in one module can affect the process, mitigated by internal isolation (actor-per-vehicle, bounded contexts) but not process-level | **Recommended starting architecture** for the initial team-size/fleet-size range in §3.4 |
| Microservices (every bounded context its own service) | Lower (network hop per cross-context call) | Lower unless each service independently re-implements the reliability patterns in §27 | Independent per service | High | Lowest initially | High — a fault is contained to one service | Not recommended at initial scale; specific contexts (Command Execution, Simulation) are recommended to be split out early per §9, short of full microservices |
| Modular core + selective services (this report's actual recommendation) | High for the core; network-hop cost isolated to the deliberately-split services | High — isolation exactly where isolation has the most safety value | Core scales as a unit; split services scale independently | Medium | High | Medium-High — isolated exactly where isolation matters (Command Execution, Simulation, Telemetry Ingestion once partitioned) | **Recommended target architecture**, detailed in the next section |
| Event-driven distributed system (every interaction as an event through a broker) | Lower (broker hop per interaction, even where unneeded) | High for genuinely async flows; adds failure surface for synchronous-shaped interactions forced into it | Scales with broker capacity | High | Low | High | Not recommended as the default shape — §17–18 explicitly scope brokers to where decoupling in time/cardinality is real, not universally |
| Actor-oriented architecture (every UAV/mission as an actor) | High for its specific fit (per-aircraft serialization) | High for the specific concurrency risks it addresses (§10) | Scales naturally per actor | Medium | Medium | High per-actor | **Recommended as an internal concurrency primitive** (actor-per-vehicle, per §10), not as the system's overall macro-architecture |

**Verdict:** none of the five "pure" candidates from the source brief's Candidate A–E framing is correct as stated in isolation. The recommended target architecture is a hybrid — Candidate C (Modular Core + Selective Services) as the macro-shape, with Candidate E's actor pattern as the concurrency primitive inside the core, deliberately avoiding full Candidate B (microservices) and full Candidate D (event-driven-everywhere) at this system's likely initial scale, while keeping both available as a scaling path (§47).

---

---

## 10. Domain-Driven Architecture

**Strategic classification.** Before assigning responsibilities, the contexts should be triaged by DDD's core/supporting/generic split **[J]**, because it drives where engineering investment goes and which contexts are safe to buy/borrow versus build carefully in-house.

| Class | Contexts | Rationale |
|---|---|---|
| Core (competitive differentiation, build carefully) | Mission Management, Route Planning, Mission Execution, Command Execution, State Management | These encode the actual multi-UAV orchestration logic; correctness and latency here define the product. |
| Supporting (necessary, domain-specific, but not differentiating) | UAV Management, Aircraft Capabilities, Telemetry Ingestion, Simulation, Geospatial/Airspace/Environment | Important and UAV-specific, but largely follow well-understood patterns (registries, ingest pipelines, spatial queries). |
| Generic (solved problems, prefer existing platforms) | Identity & Access, Persistence, Events, Notifications, Observability | Off-the-shelf identity providers, databases, brokers, and observability stacks are mature; building these bespoke is waste **[R]**. |

### Core and supporting contexts — contracts

| Context | Responsibility | Authoritative state owned | Primary commands (in) | Primary events (out) |
|---|---|---|---|---|
| UAV Management | Aircraft identity, registration, ownership, fleet roster, connectivity pointer | Aircraft registry record (ID, type ref, owner/operator, current link status, current mission ref) | RegisterAircraft, DecommissionAircraft, AssignOperator | AircraftRegistered, AircraftLinkStatusChanged, AircraftDecommissioned |
| Aircraft Capabilities | Static airframe/sensor/payload capability catalog | Capability profiles (endurance, speed envelope, payload, comms modality) per airframe type | DefineAirframeProfile, UpdateCapabilityProfile | CapabilityProfilePublished |
| Mission Management | Mission definition, scope, lifecycle, target aircraft set | Mission aggregate (objectives, constraints, assigned aircraft set, lifecycle state, version) | CreateMission, ValidateMission, ScheduleMission, ReassignAircraft, AbortMission | MissionCreated, MissionValidated, MissionScheduled, MissionAborted |
| Route Planning | Waypoint/path generation and validation against geofence + capability constraints | Route/plan artifacts versioned per mission | GenerateRoute, RecomputeRoute, ApproveRoute | RouteGenerated, RouteRejected, RouteApproved |
| Mission Execution | Runtime orchestration of an active mission against real/simulated aircraft | Execution cursor (current leg/waypoint, per-aircraft progress) | StartExecution, PauseExecution, ResumeExecution, SkipWaypoint | ExecutionStarted, WaypointReached, ExecutionPaused, ExecutionCompleted |
| Command Execution | Dispatch, ack, retry, and result-tracking of individual aircraft-bound commands | Command log (per command: target, payload, idempotency key, status, retries) | SubmitCommand, CancelCommand, SubmitBatchCommand | CommandDispatched, CommandAcked, CommandFailed, CommandTimedOut |
| Telemetry Ingestion | High-rate ingest, normalization, and fan-out of aircraft telemetry | None persisted long-term (pass-through/normalize); short buffer only | IngestTelemetryFrame | TelemetryNormalized |
| State Management | Authoritative "current known state" per aircraft, derived from telemetry + command results | Live-state projection (position, mode, battery, health, last-seen, sequence number) | — (derives from events, not commanded directly) | AircraftStateUpdated, AircraftStateStale |
| Simulation | Synthetic aircraft/telemetry generation, SITL session orchestration | Simulated-aircraft session state | CreateSimSession, InjectFault, TerminateSimSession | SimSessionStarted, SimTelemetryEmitted |
| Geospatial/Airspace/Environment | Geofences, no-fly zones, terrain, weather overlays | Geofence/airspace definitions, environment data cache | DefineGeofence, UpdateAirspaceRule | GeofenceUpdated, AirspaceViolationDetected |

### Core and supporting contexts — operational properties

| Context | Consistency requirement | Failure behavior | Scaling model | Transactional boundary | Initial form |
|---|---|---|---|---|---|
| UAV Management | Strong (single writer per aircraft record) | Read-available on write failure (registry read from cache) | Scales with fleet size, low write rate | One aircraft record per transaction | Library/module **[R]** — low volume, no reason to isolate |
| Aircraft Capabilities | Strong, but rarely written | Fully cacheable; failure = serve stale profile | Read-heavy, trivially cacheable | One profile per transaction | Library/module — near-static reference data |
| Mission Management | Strong within one mission aggregate; eventual across missions | Reject writes on version conflict rather than corrupt state | Scales with concurrent mission count, not fleet size | Mission aggregate = one transaction | Module inside core service initially; independent service once multi-team ownership emerges **[J]** |
| Route Planning | Eventual (planning is inherently async/iterative) | Recompute is safe to retry; never partially apply a route | Scales with planning job concurrency; CPU-bound, batchable | One route version per transaction | Worker — planning/optimization is latency-tolerant, batchable, and benefits from independent scaling of compute **[R]** |
| Mission Execution | Strong per mission (single authoritative execution cursor) | On crash, resume from last persisted cursor | Scales with concurrent active missions | One execution-step transition per transaction | Worker (long-running per-mission process/actor) **[R]** |
| Command Execution | Strong per command, strong per aircraft-link ordering | Never silently drop; timeout → explicit failed state | Scales with fleet size and command rate; needs per-aircraft ordering | One command lifecycle transition per transaction | Service from early on **[R]** — see Command Architecture; correctness-critical, has its own retry/ack lifecycle distinct from everything else |
| Telemetry Ingestion | Best-effort, latest-value oriented | Drop-and-continue on overload (never block the link) | Scales with fleet size × telemetry rate; horizontally partitionable by aircraft ID | No cross-frame transaction; per-frame processing | Worker, partitioned by aircraft ID **[R]** — this is the first thing that needs horizontal scale as fleet size grows into the hundreds |
| State Management | Eventual, monotonic per aircraft (sequence-ordered) | Mark state "stale" past a threshold rather than serve silently outdated data | Scales with fleet size; one projection stream per aircraft | Single-row upsert per update | Worker/module — a projection, not a source of truth |
| Simulation | Strong within a sim session, isolated from real fleet | Session-scoped failure; never leaks into real telemetry stream | Scales with number of concurrent simulated aircraft | One session per transaction | Worker, deployable as separate process from day one **[R]** — isolation prevents a sim bug from touching production aircraft state |
| Geospatial/Airspace/Environment | Strong for geofence definitions; eventual for weather/terrain caches | Fail closed for geofence checks (treat unknown as restricted) **[J]** | Read-heavy, cacheable; write-light | One geofence definition per transaction | Library/module initially, service once shared across multiple planning/execution consumers |

### Generic/supporting infrastructure contexts

| Context | Responsibility | Initial form | Reasoning |
|---|---|---|---|
| Identity & Access | AuthN/AuthZ, roles, operator-aircraft/mission permission scoping | Adopt an existing IdP (OIDC-compatible) rather than build **[R]** | Security-critical generic subdomain; bespoke auth is a long-tail liability with no domain differentiation |
| Persistence | Storage abstraction, schema/migration discipline per aggregate | Not a service — a shared library convention (one schema/store per bounded context, no cross-context joins) **[R]** | Persistence is an implementation detail of each context, not a context itself; a shared "persistence service" would recreate a distributed monolith |
| Events | Event bus / broker infrastructure | Start as an in-process event dispatcher (module) for a single-process deployment; promote to a broker (see Command Architecture) once contexts are split across processes **[R]** | Avoid premature distributed messaging for single-digit-to-low-tens fleets |
| Notifications | Operator-facing alerts (geofence breach, link loss, battery critical) | Module subscribing to domain events, fans out to email/push/UI | Purely reactive, no owned authoritative state of consequence |
| Observability | Metrics, logs, traces across all contexts | Cross-cutting infrastructure (not a bounded context in the DDD sense) — instrument every context, centralize collection | Observability is an aspect, not a domain; treating it as a "context" with commands/events would be a category error **[J]** |

---

---

## 11. State Machine Architecture

**Enforcement mechanism (applies to both machines).** Architecturally preventing invalid transitions requires more than "validate in code." Recommended layered enforcement **[R]**:

1. **Aggregate-level guard clauses** — the Mission/UAV aggregate root exposes only transition methods (e.g., `mission.schedule()`, never a raw `state = "scheduled"` setter); each method checks a guard before mutating.
2. **Explicit transition table** — a single declarative map of `(current_state, trigger) → (next_state, guard, side_effects)` owned by the aggregate, so "what's legal" is one reviewable artifact, not scattered `if` statements. This can be hand-rolled (a dictionary/table) or expressed via a dedicated FSM library appropriate to the implementation language (e.g., `python-statemachine`/`transitions` in Python, Spring Statemachine in Java/Kotlin, `Stateless` in .NET, XState in TypeScript front ends). The library is a convenience, not the mechanism — the mechanism is "transitions are only reachable through a table, never through direct field assignment."
3. **Database constraint as last line of defense** — a `CHECK` constraint on the state column (allowed values) plus an optimistic-concurrency version column (see Concurrency Model) so that even a bug bypassing (1)/(2) cannot silently write an impossible state or clobber a concurrent transition.
4. **Terminal-state immutability** — rows in terminal states (Decommissioned, Completed, Aborted, Failed-Archived) are write-protected at the persistence layer (trigger or application-level check) so post-mortem data can't be mutated by a stray retry.

| Enforcement layer alone | Prevents concurrent double-transition? | Prevents "impossible" state value? | Cost |
|---|---|---|---|
| Guard clauses only | No | No | Low |
| Guard clauses + transition table | No | No | Low–medium |
| + DB CHECK constraint | No | Yes | Low |
| + optimistic version column (full recommended stack) | Yes | Yes | Low–medium |

```mermaid
stateDiagram-v2
    [*] --> Registered
    Registered --> Connecting: link handshake initiated
    note right of Registered
        Trigger: RegisterAircraft
        Guard: capability profile exists
        Effect: create registry row
    end note
    Connecting --> ConnectedIdle: handshake success
    Connecting --> Registered: handshake timeout<br/>(emit ConnectionFailed)
    note right of Connecting
        Effect on entry: open telemetry subscription
        No timeout auto-retry — surfaced to operator
    end note
    ConnectedIdle --> Armed: ArmCommand acked
    ConnectedIdle --> Disconnected: heartbeat miss
    note right of ConnectedIdle
        Effect: start heartbeat monitor
        Heartbeat window is a per-deployment parameter
    end note
    Armed --> Airborne: takeoff detected/confirmed
    Armed --> ConnectedIdle: disarm
    Armed --> EmergencyFailsafe: preflight/arm-time fault
    note right of Armed
        Guard: preflight checks pass<br/>(geofence loaded, battery threshold, GPS lock)
        Effect: lock out conflicting commands<br/>(e.g. firmware update)
        Arm-ack timeout -> remain ConnectedIdle, surface error
    end note
    Airborne --> ExecutingMission: mission StartExecution accepted
    Airborne --> Landing: RTL/land trigger
    Airborne --> EmergencyFailsafe
    Airborne --> Disconnected: link/heartbeat loss
    note right of Airborne
        Effect on entry: begin flight-time accounting
    end note
    ExecutingMission --> Paused: PauseExecution
    ExecutingMission --> Landing
    ExecutingMission --> EmergencyFailsafe
    ExecutingMission --> Disconnected
    note right of ExecutingMission
        Guard: aircraft is in mission's assigned set
        Effect: bind execution cursor to aircraft
    end note
    Paused --> ExecutingMission: resume
    Paused --> Landing
    Paused --> EmergencyFailsafe
    note right of Paused
        Extended pause beyond policy threshold -><br/>operator alert, NOT auto-abort [J]
    end note
    Disconnected --> ConnectedIdle: link restored<br/>(reconciliation snapshot required)
    Disconnected --> EmergencyFailsafe: loss beyond threshold
    note right of Disconnected
        Effect: freeze last-known state, flag stale
        Loss beyond configurable window while airborne -><br/>assume EmergencyFailsafe path [A]
    end note
    Landing --> Disarmed: motors off confirmed
    Landing --> EmergencyFailsafe
    note right of Landing
        Effect: suspend new command acceptance<br/>except abort-landing
    end note
    EmergencyFailsafe --> Landing
    EmergencyFailsafe --> Disarmed
    EmergencyFailsafe --> MaintenanceFailed
    note right of EmergencyFailsafe
        Highest-priority alert to Notifications
        Mission auto-pauses
    end note
    Disarmed --> ConnectedIdle
    Disarmed --> MaintenanceFailed: fault detected
    Disarmed --> Decommissioned
    note right of Disarmed
        Effect: close out flight-time accounting
    end note
    MaintenanceFailed --> ConnectedIdle: human-cleared only
    MaintenanceFailed --> Decommissioned
    note right of MaintenanceFailed
        Guard: requires explicit human acknowledgment [R]
        No automatic self-clear; blocks Arm transition
    end note
    Decommissioned --> [*]
    note right of Decommissioned
        Guard on entry: not currently ExecutingMission
        Effect: write-protect record (terminal, immutable)
    end note
```

### UAV lifecycle state machine

Derived from the stated requirements (real + simulated aircraft, intermittent connectivity, arm/airborne/execution linkage, degraded states) **[J]**:

| State | Entered via (trigger) | Valid next states | Key guard | Side effects | Timeout behavior |
|---|---|---|---|---|---|
| Registered | RegisterAircraft | Connecting, Decommissioned | Capability profile exists | Create registry row | — |
| Connecting | Link handshake initiated | ConnectedIdle, Registered (handshake fail) | Link protocol handshake completes | Open telemetry subscription | Handshake timeout → back to Registered, emit ConnectionFailed |
| ConnectedIdle | Handshake success | Armed, Disconnected | Heartbeat received within window | Start heartbeat monitor | Heartbeat miss → Disconnected |
| Armed | ArmCommand acked | Airborne, ConnectedIdle (disarm), EmergencyFailsafe | Preflight checks pass (geofence loaded, battery threshold, GPS lock) | Lock out conflicting commands (e.g., firmware update) | Arm-ack timeout → remain ConnectedIdle, surface error |
| Airborne | Takeoff detected/confirmed | ExecutingMission, Landing, EmergencyFailsafe, Disconnected | — | Begin flight-time accounting | — |
| ExecutingMission | Mission StartExecution accepted | Paused, Landing, EmergencyFailsafe, Disconnected | Aircraft is in the mission's assigned set (see invariants) | Bind execution cursor to aircraft | — |
| Paused | PauseExecution / operator hold | ExecutingMission, Landing, EmergencyFailsafe | — | — | Extended pause beyond policy threshold → operator alert (Notifications), not auto-abort **[J]** |
| Disconnected | Heartbeat/link loss from any airborne or connected state | ConnectedIdle (link restored), EmergencyFailsafe (link loss + no autonomous failsafe confirmed) | — | Freeze last-known state, flag stale (see Reconnection section) | Loss beyond configurable window → assume EmergencyFailsafe path if airborne **[A]** — exact threshold is a per-deployment/regulatory parameter, not a fixed number |
| Landing | RTL/land trigger (manual or failsafe) | Disarmed, EmergencyFailsafe | — | Suspend new command acceptance except abort-landing | — |
| EmergencyFailsafe | Failsafe condition (geofence breach, link loss threshold, battery critical, explicit operator emergency) | Landing, Disarmed, Maintenance/Failed | — | Highest-priority alert to Notifications; mission auto-pauses | — |
| Disarmed | Landing confirmed / motors off | ConnectedIdle, Maintenance/Failed, Decommissioned | — | Close out flight-time accounting | — |
| Maintenance/Failed | Fault detected or human-flagged | ConnectedIdle (cleared by human), Decommissioned | Requires explicit human acknowledgment to clear **[R]** — no automatic self-clear | Block Arm transition | — |
| Decommissioned | DecommissionAircraft | (terminal) | Not currently ExecutingMission | Write-protect record | — |

Recovery behavior: every transition out of Disconnected or EmergencyFailsafe requires an explicit reconciliation step (state snapshot, not delta) before re-entering normal operation — detailed in the Reconnection section, not merely "resume where it left off."

```mermaid
stateDiagram-v2
    [*] --> Draft: CreateMission
    Draft --> Validated: ValidateMission
    note right of Draft
        No guard; may be deleted (non-lifecycle)
    end note
    Validated --> Draft: edit invalidates plan/aircraft set
    Validated --> Scheduled: ScheduleMission
    note right of Validated
        Guard: route approved, target aircraft set has<br/>required capabilities, geofence check passes
        Effect: freeze plan artifact reference
        NOT sticky across edits [J]
    end note
    Scheduled --> Active: StartExecution<br/>(armed + airborne + accepted)
    Scheduled --> Validated: unscheduled /<br/>start window passed (+ alert)
    note right of Scheduled
        Guard: scheduled aircraft not already<br/>exclusively assigned elsewhere
        Effect: reserve aircraft
    end note
    Active --> Paused: PauseExecution
    Active --> Replanning: RecomputeRoute triggered
    Active --> Completed: ExecutionCompleted
    Active --> Aborted: AbortMission
    Active --> Failed
    note right of Active
        Guard: all assigned aircraft reachable<br/>or explicitly excluded with operator ack
        Effect: bind Mission Execution cursor
    end note
    Paused --> Active: resume
    Paused --> Replanning
    Paused --> Aborted
    note right of Paused
        Effect: hold execution cursor
        Extended pause -> operator alert
    end note
    Replanning --> Active: new route approved<br/>(old route retained until then — no gap)
    Replanning --> Aborted: replan fails
    note right of Replanning
        Guard: new route re-validated against<br/>current aircraft state and geofences
        Replan timeout -> hold in Paused, alert<br/>operator, do NOT auto-abort [J]
    end note
    Completed --> Archived
    note right of Completed
        Guard: all assigned aircraft reached terminal<br/>execution step or explicitly excluded
        Effect: release aircraft reservation
    end note
    Aborted --> Archived
    note right of Aborted
        Effect: trigger RTL/Land on all assigned<br/>aircraft still airborne
    end note
    Failed --> Archived
    Archived --> [*]
```

### Mission lifecycle state machine

| State | Entered via | Valid next states | Key guard | Side effects | Timeout / recovery |
|---|---|---|---|---|---|
| Draft | CreateMission | Validated, (deleted, non-lifecycle) | — | — | — |
| Validated | ValidateMission | Scheduled, Draft (edit invalidates) | Route approved, target aircraft set has required capabilities, geofence check passes | Freeze plan artifact reference | Any edit to plan/aircraft set after validation reverts to Draft **[J]** — validation is not sticky across edits |
| Scheduled | ScheduleMission | Active, Validated (unscheduled) | Scheduled aircraft are not already exclusively assigned elsewhere (see invariants) | Reserve aircraft | If start window passes without activation → Validated + alert, not silent drop |
| Active | StartExecution (aircraft armed + airborne + accepted) | Paused, Replanning, Completed, Aborted, Failed | All assigned aircraft reachable or explicitly excluded with operator ack | Bind Mission Execution cursor | — |
| Paused | PauseExecution (operator or system) | Active, Replanning, Aborted | — | Hold execution cursor | Extended pause → operator alert |
| Replanning | RecomputeRoute triggered mid-mission | Active (new route approved), Aborted (replan fails) | New route re-validated against current aircraft state and geofences | Old route retained until new one is approved (no gap) | Replan timeout → hold in Paused, alert operator, do not auto-abort **[J]** |
| Completed | ExecutionCompleted | Archived | All assigned aircraft reached terminal execution step or explicitly excluded | Release aircraft reservation | — |
| Aborted | AbortMission (operator or failsafe cascade) | Archived | — | Trigger RTL/Land on all assigned aircraft still airborne | — |
| Failed | Unrecoverable execution error | Archived | — | Same as Aborted plus incident flag for historical analysis | — |
| Archived | (terminal, for historical analysis) | — | — | Write-protected | — |

**What would change these designs [OQ]:** regulatory requirements (e.g., mandatory human-in-the-loop confirmation before certain transitions) could insert additional gated states; a hard real-time safety certification target could push the guard-clause layer down into a formally verified component rather than application code.

---

---

## 12. Routing and Planning Problem Definition

### What problem is this, actually?

Before selecting algorithms, the underlying problem must be classified honestly. The requirements — real and simulated aircraft, single-digit to hundreds of concurrent UAVs, multiple concurrent missions, multiple operators, manual and automated planning, geofencing, staging/takeoff/landing/recovery, degraded connectivity, historical analysis — do not describe one problem.

| Problem type | Present in this system? | Reasoning |
|---|---|---|
| Shortest path | Yes, as a primitive | Needed inside almost every higher-level planner as a subroutine, but insufficient alone. |
| Least-cost path | Yes | Real cost is rarely pure distance — energy, risk exposure, terrain-following difficulty, and regulatory cost all matter. |
| Constrained path | Yes | No-fly zones, altitude ceilings/floors, corridors, and time-restricted airspace are explicit top-level requirements. |
| Time-dependent routing | Conditional | Only becomes distinct once cost/feasibility varies with time-of-day (wind fields, temporary restrictions); treat as later-phase, not day-one. |
| Multi-objective optimization | Yes | Time vs. energy vs. risk trade-offs are inherent to mission planning with real aircraft limits. |
| Vehicle routing (VRP) | Yes, conditionally | Only when a mission is really "N tasks/points, M aircraft" — not every mission is VRP-shaped. |
| Multi-UAV task allocation | Yes | Distinct from VRP: matching aircraft *capability* to task, not just visiting order under capacity. |
| Conflict-free path planning | Yes | Required once more than one aircraft can share airspace or a corridor. |
| Dynamic replanning | Yes | Degraded connectivity, staging/recovery, and geofence changes all demand in-flight replans. |
| Trajectory generation | Yes, but not centrally | Needed somewhere to turn waypoints into a flyable path — see layering argument below. |
| 4D routing (space+time) | Yes, at the deconfliction layer | Multi-aircraft separation guarantees are inherently space-time. |
| Energy-aware planning | Yes | Battery/fuel-limited aircraft make energy a hard constraint for RTL/RTB feasibility. |
| Weather-aware planning | Conditional | Valid as an input to cost/feasibility — folded into the existing cost/constraint model, not a new algorithm class, pending an actual weather-data source. |
| Airspace-aware planning | Yes | Core requirement — no-fly zones, restricted airspace, corridors are first-class constraints. |

**Established fact vs. judgment:** the presence of geofencing, staging, and multi-operator/multi-mission requirements is stated directly in the system brief. Whether time-dependent and weather-aware routing need dedicated algorithmic treatment (vs. folding into the existing cost/constraint model) is engineering judgment pending a concrete weather-data source.

### Five problems that must not be merged into one "routing engine"

| Layer | What it decides | Typical horizon / update frequency | Owner | Failure mode if it breaks |
|---|---|---|---|---|
| 1. Strategic planning | Fleet-to-task assignment, coverage/corridor selection, resource budgeting across missions | Minutes to hours, pre-flight or ahead-of-need | Mission/fleet planning service (backend, offline-tolerant) | Suboptimal plan — safe, just wasteful; operator can rerun |
| 2. Mission planning | Concrete ordered waypoint sequence + constraints for one aircraft's one mission | Once per mission, or per operator edit / replan trigger | Mission planning subsystem | Malformed/infeasible mission — caught by validation before upload |
| 3. Tactical replanning | In-flight reaction to geofence breach, new restriction, detected conflict, connectivity loss | Seconds | Edge/near-vehicle service, must function under degraded connectivity | Safety-critical — must always have a deterministic fallback (hold, RTL, climb) |
| 4. Trajectory generation | Converts approved waypoints/constraints into a smooth, dynamically-feasible, time-parameterized path | Continuous, ~1–10 Hz class | Autopilot / companion computer (mostly out of this platform's scope) | Control-adjacent — a bad trajectory can produce an unflyable command |
| 5. Low-level flight control | Attitude/rate control loop | 50–1000+ Hz | Flight controller firmware (PX4/ArduPilot) — entirely out of scope | Crash-class if wrong; must never be crossed by this system |

**Why conflating these is an architectural mistake, not just an aesthetic one:**
- **Ownership** — each layer requires different domain expertise; merging forces one component to own decisions at incompatible abstraction levels, violating separation of concerns.
- **Update frequency** — strategic recomputes in minutes; tactical must respond in low single-digit seconds; flight control runs in milliseconds. One component serving all three either wastes cycles or starves the tactical path of latency guarantees.
- **Failure domain** — a bug in a fleet-wide coverage optimizer must never stall or crash the component reacting to an imminent geofence breach seconds away. Separate processes/services contain blast radius.
- **Algorithm mismatch is itself evidence** — strategic problems are naturally MIP/CP/VRP-shaped (batch, offline-tolerant); tactical problems are naturally graph-search or rule-based (latency-over-optimality); trajectory generation is continuous optimization tightly coupled to airframe dynamics.

**Recommendation on trajectory generation and low-level control:** both PX4 and ArduPilot already perform on-board waypoint-to-trajectory shaping. This platform's job is to hand the autopilot a well-formed MAVLink mission plus optional corridor/speed hints — not to generate control-rate trajectories centrally. A lightweight feasibility check at mission-planning time is in scope; full trajectory optimization is not, unless the product later commits to offboard/companion-computer-directed flight (a distinct scope decision, its own vehicle-local subsystem).

---

---

## 13. Routing Engine Candidates

### Candidate survey

**Dijkstra's algorithm.** `O((V+E) log V)`, fully deterministic, provably optimal for a single scalar objective. No native multi-objective/time-window handling. First explicit case where a simple algorithm is architecturally superior: for a single aircraft's point-to-point least-cost path over a static, precomputed airspace graph, Dijkstra/A* is the *correct* choice — reaching for VRP/MIP machinery here is overengineering.

**A\* and variants (weighted A\*, D\* Lite, Lifelong Planning A\*, Theta\*).** Heuristic-guided Dijkstra; optimal and deterministic given an admissible, consistent heuristic; materially faster on large graphs. D* Lite/LPA* are incremental-replanning variants reusing prior search effort when only part of the graph changes — directly applicable to tactical replanning after a new no-fly zone appears. Theta*/any-angle variants avoid grid-aligned zig-zagging.

**Bidirectional search.** Roughly halves effective search space on large graphs; deterministic. Adds implementation complexity for a benefit that only materializes on very large graphs (>>10⁵ nodes) — likely unnecessary for a regional/corridor-scale airspace graph; defer until graph size demonstrates the need.

**Constrained shortest path (CSP).** Shortest path subject to a secondary budget (e.g., minimize distance subject to energy ≤ E). NP-hard in general but solved efficiently via label-setting/label-correcting algorithms for realistic constraint counts. Natural fit for energy-aware planning.

**Multi-criteria shortest path (MCSP).** Produces the Pareto-optimal path set across several objectives (time, risk, energy). Worst case exponential in Pareto-set size, but multi-label algorithms (e.g., NAMOA*) are tractable for 2–3 objectives. Well suited to operator decision support: present a small candidate frontier rather than collapsing to one scalar.

**General graph optimization (min-cost flow, bipartite matching).** When fleet-to-task assignment is homogeneous/additively decomposable, it's a matching/assignment problem solvable exactly in polynomial time (Hungarian algorithm) — second explicit "simple beats sophisticated" case; don't reach for VRP/MIP when the real structure is bipartite matching.

**Vehicle Routing Problem (VRP) family.** NP-hard; solved via metaheuristics (guided local search, tabu, large neighborhood search) for realistic sizes, or exact MIP/CP for small instances. Matches "multiple aircraft, multiple tasks/waypoints, capacity and time-window constraints."

**Mixed-integer programming (MIP).** Exact formulation, optimal with a provable bound, but cost grows sharply with variable count. Appropriate for strategic, offline-tolerant use; wrong for anything on a tactical clock.

**Constraint Programming (CP).** Models variables/domains/constraints with propagation; particularly strong for scheduling/sequencing (launch sequencing, resource-capacity constraints).

**Google OR-Tools, specifically.** *Verified via current documentation:* Apache License 2.0 (fully permissive), C++ core with Python/Java/.NET wrappers, actively maintained with roughly quarterly releases. Bundles a routing library purpose-built for VRP variants (CP-based local-search metaheuristics) and the CP-SAT solver, which has performed strongly in the MiniZinc Challenge. Strong, low-risk fit for strategic-layer VRP/assignment/scheduling. **Caveat:** OR-Tools' routing solver returns good-quality, time-bounded solutions via local search — not generally certified-optimal at scale — communicate that distinction to operators.

**Custom optimization.** Full control, easiest to make deterministic/testable, but re-implements infrastructure OR-Tools/CP-SAT already solve robustly. Recommended only for intentionally-simplified tactical-layer heuristics, not as a strategic-VRP substitute.

**Genetic/evolutionary algorithms.** No optimality guarantee, weak reproducibility/debuggability unless carefully seeded/logged. **Recommendation:** avoid for anything operator-facing or safety-relevant; OR-Tools' local-search metaheuristics already give comparable quality with a maintained, testable implementation.

**Other heuristic optimization (simulated annealing, tabu, LNS).** Already used internally by OR-Tools — no independent reason to hand-roll unless a specific unsupported constraint arises.

**Sampling-based motion planners (RRT, RRT\*, PRM family).** *Verified via current literature (2025–2026):* active research area — Informed-RRT\* variants, kinodynamic extensions (iDb-RRT), learning-guided hybrids (MPN-RRT\* for 3D urban UAV navigation). RRT\* gives asymptotic, not finite-time, optimality, and is non-deterministic unless seeded. One cited 2025 study reports 47.8% planning-time reduction and 19.8% shorter path for MPN-RRT\* vs conventional RRT\* on that paper's own benchmark — explicitly not a general/transferable performance claim. Purpose-built for local, obstacle-dense navigation, not large-scale strategic route selection. **Recommendation:** not a core GCS service; only relevant if the product commits to onboard/edge autonomy for cluttered low-altitude flight (a distinct, vehicle-local subsystem).

**Trajectory optimization (minimum-snap, direct collocation, MPC).** Layer-4 territory, tightly coupled to airframe dynamics — belongs with the autopilot/companion computer, not centralized in the ground platform.

**External/third-party routing engines vs. custom.** No mature, dependency-grade open "UAV airspace routing engine" analogous to road-network routers currently exists (engineering judgment, flagged as an open question to revisit as the ecosystem evolves). Generic road-routers are a poor fit (2D road networks, not 3D airspace with altitude bands/corridors/time constraints). **Recommendation:** build a domain-specific airspace graph/cost-model layer on top of a mature general-purpose OR library (OR-Tools), rather than adopting a black box or writing solver internals from scratch.

**Language choice for the routing core.** OR-Tools is C++-native with wrappers, favoring whatever host language the strategic layer uses (Python attractive for iteration speed). The tactical layer needs a compiled language; for a greenfield project, Rust is preferable to C++ for a small, dependency-light A*/D* Lite implementation on memory-safety grounds. **Recommendation:** hybrid — host-language orchestration calling OR-Tools bindings for strategic VRP/CP/scheduling, plus a small compiled (Rust preferred) module for the tactical/deconfliction hot path.

### Decision matrix

| Candidate | Complexity | Determinism | Optimality | Constraint flexibility | Multi-UAV support | Dynamic replanning | Extensibility | Debuggability/testability/reproducibility |
|---|---|---|---|---|---|---|---|---|
| Dijkstra | Low, `O((V+E)log V)` | Full | Optimal (single objective) | Low natively | No (single-agent) | Poor (full recompute) | Low | Excellent |
| A* / D* Lite / Theta* | Low–moderate | Full | Optimal w/ admissible heuristic | Low–moderate | No | Good (D* Lite reuses prior search) | Moderate | Excellent |
| Bidirectional search | Low–moderate | Full | Optimal | Low | No | Poor | Low | Good |
| Constrained shortest path (CSP) | Moderate | Full | Optimal for given constraints | High | No | Moderate | Moderate | Good |
| Multi-criteria shortest path | Moderate–high | Full | Pareto-optimal set | High | No | Poor | Moderate | Good |
| Min-cost flow / matching | Low, polynomial | Full | Optimal | Low–moderate | Yes (assignment only) | Poor | Low | Excellent |
| VRP family (via OR-Tools) | High (NP-hard) | Seeded-deterministic | Good, not certified optimal at scale | High | Yes | Poor–moderate | High | Good, with care |
| MIP (exact) | High | Full/bound-tracked | Optimal w/ bound | High | Yes | Poor (too slow for tactical) | High | Good |
| CP / CP-SAT | High | Full | Optimal or bound-tracked | Very high | Yes | Poor–moderate | High | Good |
| Genetic/evolutionary | High, tunable | Poor unless seeded | None | High | Yes | Poor | Moderate | Poor |
| Sampling-based (RRT/RRT*/PRM) | Moderate–high | Poor unless seeded | Asymptotic only | Moderate | No | Moderate | Moderate | Poor–moderate |
| Trajectory optimization | High, dynamics-coupled | Full (fixed model) | Locally optimal | High | No | Good (receding horizon) | Moderate | Moderate |

### Recommendation by layer

| Layer | Recommended approach | Rationale |
|---|---|---|
| Strategic (fleet-to-task assignment, coverage, Pareto trade-offs) | OR-Tools CP-SAT/routing library; MCSP for operator-facing Pareto frontiers; exact MIP/CP for small hard-precedence sub-problems | Batch, offline-tolerant, quality matters more than latency |
| Mission-level point-to-point path (static constraints) | A* (or Dijkstra) over a precomputed corridor/altitude-banded graph | Simple algorithm is correct here — VRP/MIP would be overengineering |
| Tactical replanning (seconds, degraded connectivity) | D* Lite/incremental A* for graph-representable replans; deterministic rule-based fallback (hold/RTL/climb) as always-available baseline | No optimizer may ever be a single point of failure for the safety fallback |
| Multi-aircraft deconfliction | Reservation-based space-time (4D) search at moderate scale; escalate to optimization-based batch deconfliction only if reservation heuristics prove insufficient | "Hundreds of aircraft" performance is unvalidated and must be load-tested, not assumed |
| Trajectory generation / local obstacle-dense navigation | Delegate to autopilot/companion computer; out of GCS scope by default | Tight real-time/dynamics coupling belongs with the airframe |
| Low-level flight control | Out of scope entirely | Owned by PX4/ArduPilot |

**What would change these recommendations:** confirmed sustained fleet sizes at the high end (200+ concurrent aircraft in shared airspace) would likely force reservation-based deconfliction toward a true optimization-based batch scheduler — needs a scale test, not a guess. Routine full Pareto-optimal multi-objective planning (not just bounded decision-support candidates) would push toward scalarized objectives or CP-SAT with ε-constraint methods. Time-dependent weather cost fields as a hard requirement would require true 4D graph time-expansion, materially increasing graph size.

---

### Routing Data Model

Ambiguity here is a direct safety hazard (mixing MSL and AGL is a well-known real-world source of controlled-flight-into-terrain risk). Every schema element below makes ambiguity structurally impossible.

### Coordinate reference system

**Established fact:** WGS84 (EPSG:4326) is the CRS used by GPS and MAVLink's global position messages. **Recommendation:** WGS84 canonical for stored/interchanged horizontal position, double-precision decimal degrees. For local planning math, project into a local tangent-plane frame (local ENU) rather than doing planar arithmetic directly on lat/lon. Every geometry payload crossing an API/storage boundary carries an explicit `crs` field — no implicit "the app always uses WGS84" assumption.

### Field-level schema

**Horizontal position:**
```
Position2D {
  latitude_deg: float64        // WGS84, [-90, 90]
  longitude_deg: float64       // WGS84, [-180, 180]
  crs: "EPSG:4326"
  horizontal_accuracy_m: float32 | null
}
```

**Altitude — no bare "altitude"/"height" field is permitted anywhere.** Every vertical value carries its reference frame:
```
Altitude {
  value_m: float64
  reference: enum { MSL, AGL, WGS84_ELLIPSOID, REL_HOME, REL_TAKEOFF }
  geoid_model: "EGM96" | "EGM2008" | null   // required when reference == MSL
  terrain_source_id: string | null          // required when reference == AGL
}
```
A schema linter/validator should reject any bare-number field named `altitude`/`height`.

**Terrain elevation:**
```
TerrainSample {
  position: Position2D
  elevation_m_msl: float64
  geoid_model: "EGM96" | "EGM2008"
  source_dataset_id: string     // versioned
  resolution_m: float32
  sampled_at: timestamp | null
}
```
Every computed AGL value or terrain-following route retains the `source_dataset_id` it was computed against.

**Heading, course, and bearing are three different quantities:**
```
Heading { value_deg: float32; reference: "TRUE" | "MAGNETIC" }
CourseOverGround { value_deg: float32; reference: "TRUE" }
```

**Speed** (groundspeed drives ETA; airspeed drives performance/stall margin — conflating under wind is a real hazard):
```
Speed { value_mps: float32; type: enum { GROUND_SPEED, AIRSPEED_INDICATED, AIRSPEED_TRUE } }
```

**Climb/descent rate:**
```
VerticalRate { value_mps: float32; reference: "MSL" | "AGL" }
```

**Time/duration** — always UTC internally:
```
Timestamp { value: ISO8601_UTC; source: enum { GCS_CLOCK, VEHICLE_CLOCK, GPS_TIME } }
Duration { value_s: float64 }
```

**Waypoint semantics:**
```
Waypoint {
  id: uuid; seq: int32; position: Position2D; altitude: Altitude
  waypoint_type: enum { NAV, TAKEOFF, LAND, LOITER_TIME, LOITER_TURNS, LOITER_UNLIMITED, RTL, SPLINE, DO_ACTION }
  acceptance_radius_m: float32; pass_through: bool; hold_time_s: float32 | null
  speed_override: Speed | null; heading_constraint: Heading | null; actions: [DoActionPayload]
}
```

**Route segment:**
```
RouteSegment {
  id: uuid; from_waypoint_id: uuid; to_waypoint_id: uuid
  path_type: enum { STRAIGHT, SPLINE, ARC }
  min_altitude: Altitude | null; max_altitude: Altitude | null; max_speed: Speed | null
  corridor_id: uuid | null
  estimated_duration_s: float64 | null    // computed, invalidated on any input change
  estimated_energy_wh: float64 | null     // computed, invalidated on any input change
}
```

**Constraints (general):**
```
Constraint {
  id: uuid
  type: enum { NO_FLY_ZONE, ALTITUDE_CEILING, ALTITUDE_FLOOR, CORRIDOR, TIME_WINDOW, SPEED_LIMIT, WEATHER_HOLD }
  geometry: Polygon | Circle | Corridor | null
  altitude_range: { min: Altitude, max: Altitude } | null
  time_window: { start: Timestamp, end: Timestamp } | null
  severity: enum { HARD, SOFT }
  source: enum { REGULATORY, OPERATOR_DEFINED, WEATHER, DYNAMIC_TRAFFIC }
  active: bool
}
```

**No-fly polygon:**
```
NoFlyZone extends Constraint (type = NO_FLY_ZONE) {
  polygon: [Position2D, ...]   // closed ring, explicit CCW winding, >=3 distinct vertices
  altitude_range: { min: Altitude, max: Altitude } | null   // null = full column
}
```
The schema must reject degenerate polygons (zero-area, self-intersecting, <3 distinct vertices) at ingestion — and the save-gate validation and routing-engine constraint-evaluation logic must apply the *identical* validity check, since a zone that "looks fine" in an editor but fails a stricter runtime check can silently fail to block a route with no error surfaced anywhere.

**Corridor:**
```
Corridor {
  id: uuid; centerline: [Position2D, ...]; width_m: float32
  altitude_range: { min: Altitude, max: Altitude }
  direction: enum { BIDIRECTIONAL, ONE_WAY }
  capacity: int32 | null
}
```

**Staging area, launch point, landing point:**
```
StagingArea { id: uuid; boundary: Polygon; capacity_aircraft: int32; capacity_operators: int32 | null }
LaunchPoint { id: uuid; position: Position2D; elevation: Altitude; usable_headings_deg: [float32, float32] | null }
LandingPoint { id: uuid; position: Position2D; elevation: Altitude; recovery_type: enum { VERTICAL, NET, PARACHUTE, RUNWAY }; approach_corridor_id: uuid | null }
```

---

---

## 14. Multi-UAV Coordination

Multi-UAV coordination is a distinct architecture problem from single-UAV routing. A router producing excellent single-aircraft paths says nothing about whether ten aircraft can execute their individually-good plans without colliding, overloading a staging area, or contending for a launch slot.

### Sub-problems in scope

Task allocation, fleet assignment, route deconfliction, resource constraints, launch sequencing/staging/takeoff batching, landing sequencing, shared airspace and collision avoidance (pre-flight and real-time), dependency graphs, mission synchronization. **Formation behavior** — no explicit requirement stated; treated as out of scope by default.

### Coordination architecture candidates

| Architecture | Description | Strengths | Weaknesses |
|---|---|---|---|
| Centralized | One authoritative coordinator computes all assignment/sequencing/deconfliction | Global optimality achievable; simple to reason about/test | Single point of failure; scaling bottleneck; needs explicit degraded-connectivity fallback |
| Distributed | Agents negotiate locally (consensus, decentralized conflict resolution) | Resilient to central failure; scales naturally | Hard to guarantee global constraints; hard to test/debug (emergent behavior) |
| Hybrid | Centralized strategic assignment + local/distributed tactical deconfliction | Global optimality where it matters, responsiveness where it matters | More moving parts; needs a clean contract between layers |
| Broker-based | Mediating service matches tasks to aircraft via bidding/contract-net | Good for multi-operator/federated scenarios without full central visibility | Not necessarily globally optimal; adds protocol complexity |
| Optimization-based | Whole coordination problem solved as one/decomposed MIP/CP/VRP instance | Best solution quality when feasible | Weakest real-time responsiveness |
| Reservation-based | Space-time divided into cells/slots; requests reserve cells; conflicts resolved by ordering/priority | Simple, deterministic, scales well | Can be suboptimal (FCFS); cell-size tuning sensitive |

**Recommendation:** a **hybrid** — centralized (or broker-based if explicitly multi-operator/federated) strategic task allocation via CP-SAT/VRP at mission-planning time, combined with **reservation-based** tactical deconfliction (4D space-time reservation) during execution, backed by a **deterministic distributed fallback** at the individual-aircraft level (independent peer-position awareness plus a pre-briefed avoidance maneuver below a separation threshold) that functions even when the centralized service is unreachable — the fleet-wide optimum is a centralized service's job; not colliding is never allowed to depend on that service being reachable.

Launch sequencing/staging/batching are naturally CP problems (precedence + resource-capacity constraints).

**Collision avoidance repeats the five-layer separation argument at the fleet level — the most safety-critical instance of "simple beats sophisticated" in this report.** Strategic deconfliction (pre-flight, generous time budget) must never be the same component as tactical/last-resort collision avoidance (onboard, real-time, must not depend on the ground link). The latter must be a simple, local, always-available rule, independent of any optimizer's sophistication.

**Dependency graphs:**
```
MissionDependency { predecessor_mission_id: uuid; successor_mission_id: uuid; dependency_type: enum { SEQUENCE, GATE, RESOURCE } }
```

**Mission synchronization:** simultaneous multi-aircraft actions modeled as rendezvous/time-window constraints attached to specific waypoints, solved as an additional constraint in the strategic CP/VRP formulation. Whenever any aircraft in a synchronized group replans, the shared time window's feasibility is re-checked for every aircraft in the group and all notified if infeasible.

### Partial failure as a first-class design concern

A fleet-level command ("launch these 10 aircraft") must never be a single boolean. "7 of 10 accepted, 3 rejected" is a coherent, expected state.

```
BatchCommandResult {
  batch_id: uuid; command_type: string; issued_at: Timestamp
  results: [ { aircraft_id: string; status: enum { ACCEPTED, REJECTED, TIMED_OUT, PENDING }; reason_code: string | null; reason_detail: string | null; responded_at: Timestamp | null }, ... ]
  summary: { total: int32; accepted: int32; rejected: int32; timed_out: int32; pending: int32 }
  batch_status: enum { FULL_SUCCESS, PARTIAL_SUCCESS, FULL_FAILURE, IN_PROGRESS }
}
```

Design reasoning:
- `batch_status` is a **derived enum**, not a boolean; all four values must be distinctly rendered in the UI.
- Every per-aircraft result carries a **structured** `reason_code` (e.g., `GEOFENCE_VIOLATION`, `LOW_BATTERY`, `LINK_LOST`, `PREARM_CHECK_FAILED`), not just free text, so automation can act on it.
- The dependency-graph/synchronization subsystem must **consume** `batch_status`: if a rendezvous/launch sequence required all N aircraft and only 7 accepted, the 7 accepted aircraft's plans must be re-evaluated for now-infeasible dependencies, not silently allowed to proceed.
- **Retry semantics must be explicit and bounded** — no silent auto-retry for `REJECTED` (usually a genuine precondition failure needing human judgment); bounded auto-retry with a hard cap and backoff acceptable for `TIMED_OUT` (transient connectivity), consistent with the general pattern that unbounded accumulators/retries are a recurring bug class in systems like this.
- Every `BatchCommandResult` must be durably logged to support historical-mission-analysis.

**What would change this recommendation:** a genuinely federated multi-operator model (separate organizations contributing aircraft to shared airspace without full mutual visibility) would shift the strategic layer from purely centralized toward broker-based, since no single party can be assumed to have complete authoritative state.

---

Sources consulted for the fast-moving technical facts cited above:
- OR-Tools (Wikipedia); Vehicle Routing Problem | OR-Tools | Google for Developers; Constraint Optimization | OR-Tools | Google for Developers
- MAVLink Versions | MAVLink Guide; Mission (Plan) Protocol | MAVLink Guide
- MPN-RRT*: A New Method in 3D Urban Path Planning for UAV Integrating Deep Learning and Sampling Optimization (MDPI Sensors)
- A Survey on the Key Technologies of UAV Motion Planning (MDPI Drones)

---

## 15. Programming Language Architecture

**Requirement.** The platform spans workloads with fundamentally different constraints: microsecond-sensitive command/geofence evaluation, sustained multi-hundred-connection telemetry ingestion, numerically heavy route optimization, a browser-facing operator console, historical batch analytics, and cloud/edge infrastructure automation. No single language optimizes all of these simultaneously, so language choice must be evaluated per subsystem rather than as one global decision.

**Candidates and evaluation.**

- **Python** — Interpreted, GIL-constrained for CPU-bound threading (concurrent I/O is well served by `asyncio`; true parallel CPU work needs multiprocessing or a compiled extension). It has by far the deepest UAV/robotics ecosystem (`pymavlink`, MAVSDK-Python, ArduPilot/PX4 SITL tooling, `shapely`/`pyproj`/`geopandas` for geospatial work) and the deepest numerical/scientific stack (NumPy, SciPy, pandas, OR-Tools bindings). Developer availability and testing tooling (`pytest`) are excellent. *Open question:* CPython's free-threaded (no-GIL) build exists experimentally in recent releases, but production maturity for this kind of latency-sensitive workload is not something this report can currently verify with confidence — treat GIL removal as a future possibility, not a present-day planning assumption.
- **C++** — Highest raw performance, manual/RAII memory management (not memory-safe by construction). It is the implementation language of the reference flight-stack ecosystems (PX4/ArduPilot SITL, MAVSDK core, JSBSim, Gazebo), making it the natural choice when integrating tightly with those tools. Steep learning curve, smaller senior talent pool, heavier build/dependency tooling (CMake/Conan/vcpkg), and higher long-term maintenance risk from undefined-behavior classes of bugs.
- **Rust** — Near-C++ performance with compile-time memory and data-race safety via ownership/borrowing — a materially better safety profile for anything that evaluates geofences or issues vehicle commands, where a memory-safety bug has real-world consequences. Async ecosystem (`tokio`) is mature; UAV-specific bindings (`mavlink`/`rust-mavlink` crates) exist but are younger and thinner than Python's or C++'s. Smaller but fast-growing developer pool; steeper learning curve and longer compile times are real costs.
- **Go** — Compiled, garbage-collected with low-latency GC, and has the best concurrency ergonomics for this system's connection-heavy workloads (goroutines/channels handle thousands of simultaneous vehicle/browser connections cheaply). Its own ecosystem (Kubernetes, Prometheus, NATS, Docker) makes it a natural fit for infrastructure tooling. Numerical/scientific libraries (Gonum) are far behind Python's; UAV-specific tooling (`gomavlib`) is thin. Excellent test tooling built into the toolchain, trivial static-binary deployment.
- **TypeScript/Node.js** — Event-loop concurrency, ideal for I/O-bound orchestration and essential for the browser operator console. Weak fit for CPU-bound optimization or numerical simulation. Its main architectural value is sharing one type system between a Node/NestJS backend-for-frontend and the browser client.
- **Java/Kotlin** — Mature JVM GC, the most mature enterprise framework ecosystem (Spring), strong observability tooling, largest enterprise developer pool. Heavier memory footprint and slower cold start count against it for edge-deployed or lean services; minimal presence in the UAV/robotics ecosystem specifically.

**Per-subsystem recommendation.**

| Subsystem | Recommended | Why |
|---|---|---|
| Routing/optimization core | Rust (new build) or C++ (if reusing OR-Tools/Eigen-heavy C++ libraries); Python (OR-Tools/NetworkX) for prototyping and small fleets | Compute-bound, correctness-critical, benefits from compile-time safety |
| Telemetry processing (ingestion/fan-out) | Go or Rust; Python (`pymavlink`) acceptable at small scale | High connection concurrency, low per-connection overhead |
| Command execution (arm/geofence/pre-arm) | Rust preferred; C++ if bound tightly to MAVSDK C++ | Safety-critical correctness, memory-safety guarantees matter |
| API services | Python (FastAPI) as default; Go where extreme connection counts dominate | Developer velocity, validation ecosystem, typing |
| Simulation | C++ for physics/SITL orchestration internals; Python for scripting/orchestration layer | Matches existing SITL/JSBSim/Gazebo implementation language |
| Data processing / analytics | Python (pandas/PyArrow/DuckDB) | Ecosystem depth for batch/historical analysis |
| Infrastructure tooling | Go (Kubernetes-native tooling) or Python (scripting) | Matches cloud-native operator/CLI ecosystem |

**Required comparison table.**

| Language | Performance | Safety | Concurrency | Ecosystem | UAV/Robotics | Numerical Computing | Recommendation |
|---|---|---|---|---|---|---|---|
| Python | Low-Moderate | Moderate (GC, GIL limits parallelism) | asyncio (I/O), weak CPU parallelism | Very broad | Deepest (pymavlink, MAVSDK-Python, SITL tooling) | Excellent (NumPy/SciPy/pandas) | API services, data processing, simulation orchestration |
| C++ | Highest | Low (manual memory, UB risk) | Threads/manual | Broad, systems-focused | Deepest at firmware/SITL level | Strong (Eigen, OR-Tools) | Simulation internals, perf-critical core where reusing flight-stack C++ |
| Rust | Very High | Highest (compile-time safety) | tokio async, safe parallelism | Growing fast | Emerging | Growing (nalgebra, growing OR bindings) | Command execution, optimization core, telemetry hot path |
| Go | High | Moderate-High (GC, race detector) | Best-in-class (goroutines) | Strong for infra/networking | Thin | Weak | Telemetry fan-out gateway, infra tooling |
| TypeScript/Node.js | Moderate | Moderate (managed runtime) | Event loop (I/O-bound) | Very broad (web) | Minimal | Weak | Browser-facing BFF, operator console |
| Java/Kotlin | High | Moderate-High (GC, strong typing) | Threads + reactive (WebFlux) | Very broad (enterprise) | Minimal | Moderate | Optional enterprise/admin backend if JVM investment exists |

**Polyglot justification.** Yes — a polyglot architecture is justified here (assumption/recommendation, not established fact): the per-subsystem trade-offs above are large enough (roughly an order of magnitude in raw performance between Python and Rust/C++/Go; qualitatively different concurrency needs between a connection-fan-out gateway and a compute-bound optimizer) that forcing one language onto every subsystem would materially hurt either safety, velocity, or throughput somewhere. The risk this introduces is contract drift between services in different languages, which must be closed with **schema-defined, code-generated contracts, never ad hoc JSON**:

- **Internal service-to-service:** Protocol Buffers + gRPC, `.proto` files as the single source of truth in a shared schema repository, with generated stubs for Python, Go, Rust, and TypeScript, and CI-enforced breaking-change detection (e.g., `buf breaking`) gating merges.
- **Browser/external-facing:** OpenAPI 3.x for REST, generated into TypeScript client types for the console and into server-side validation models (Pydantic/FastAPI already generates OpenAPI natively).
- **Event payloads:** JSON Schema or Avro with a schema registry, versioned additively (see API Architecture's schema-evolution discussion).
- **Vehicle link:** MAVLink's own XML dialect definitions (`common.xml`, vendor dialects) are already this system's model for a schema-defined contract — the internal architecture should mirror that discipline, not reuse MAVLink itself as the internal bus (see Communication Architecture).

**What would change this recommendation:** if the team is small (fewer than ~5 engineers) and fleet scale stays in the single digits, collapsing to Python-plus-TypeScript-only (dropping Rust/Go/C++) is defensible engineering judgment to reduce operational surface area, accepting lower ceiling performance in exchange for velocity.

---

---

## 16. Backend Framework Candidates

**Requirement.** The backend needs: an async-native execution model (long-lived WebSocket/telemetry connections dominate), strong request validation/typing (mission/geofence data is safety-relevant), first-class observability, and clean integration with gRPC/NATS/MQTT.

**Evaluation.**

- **FastAPI** (Python/ASGI, on Starlette) — async-native by design; verified as the current default choice for new async Python HTTP services, with production users reported at meaningful scale. Native WebSocket support, best-in-class request validation via Pydantic v2, excellent typing, mature testing (`TestClient`/`httpx`+`pytest`), broad broker/protocol integration libraries (`grpcio`, `nats-py`, `paho-mqtt`).
- **Django** — WSGI-rooted; async support (Django Channels, async views) exists but is layered on rather than native, and the ORM's async story is behind FastAPI's async-first design. Its real strength — the built-in admin UI — is a good fit for an internal audit/back-office app, not the primary real-time API layer.
- **Go (net/http + Gin/Echo)** — Goroutine-per-request concurrency handles very high connection counts cheaply; excellent raw HTTP/WebSocket performance; request validation and typed serialization are less batteries-included than FastAPI/NestJS and require more manual wiring; `go test` and Go modules are simple and mature; natural fit since NATS and gRPC-Go are first-class in this ecosystem.
- **Rust (Axum/Actix)** — Axum (tower/hyper-based) is the current ergonomic default for new Rust services; Actix-web's actor model has historically led raw HTTP benchmarks. Both give compile-time-enforced typing and very cheap long-lived async connections. Ecosystem is younger (fewer "batteries included" conveniences than Spring/FastAPI), and team ramp-up cost is real.
- **Spring Boot (Java/Kotlin)** — Very mature, dual execution model (blocking MVC vs. reactive WebFlux) that must be chosen deliberately; best-in-class enterprise integration and observability (Micrometer); heavier deployment footprint (mitigated by GraalVM native-image, not eliminated); primarily attractive if the organization already has a JVM investment or needs deep enterprise system integration.
- **Node.js/TypeScript (Express/Fastify/NestJS)** — Event-loop async native; Fastify is meaningfully faster than Express via schema-based serialization; CPU-bound work blocks the event loop and must be offloaded (worker threads or an external queue); NestJS's structured DI/module system is the closest TS analog to FastAPI/Spring ergonomics, and it shares a type system with the browser console — its natural role is as a backend-for-frontend layer, not the system's core services.

**Required comparison table.**

| Framework | Async | WebSockets | Performance | Testing | Ecosystem | Complexity | Recommendation |
|---|---|---|---|---|---|---|---|
| FastAPI (Python) | Native (ASGI) | Native | High for Python; near-Starlette | Excellent | Very broad | Low-Moderate | Primary API/mission-CRUD/glue-to-broker layer |
| Django | Bolted-on (Channels) | Via Channels | Moderate | Excellent | Very broad | Moderate | Internal admin/audit back-office only |
| Go (Gin/Echo/net-http) | Native (goroutines) | Native, cheap at scale | Very High | Excellent (built-in) | Strong (infra-leaning) | Moderate | High-concurrency telemetry/WebSocket fan-out gateway |
| Rust (Axum/Actix) | Native (tokio) | Native, cheapest at scale | Highest | Good, younger | Growing | Moderate-High | Latency/correctness-critical command-execution service |
| Spring Boot (Java/Kotlin) | Optional (WebFlux) or blocking | Mature | High (JVM warm) | Excellent | Very broad (enterprise) | High | Situational — only with existing JVM investment |
| NestJS/Fastify (Node/TS) | Native (event loop) | Native | High (Fastify) / Moderate (Express) | Excellent | Very broad (web) | Low-Moderate | Browser-facing BFF, shares types with console |

**Recommendation and risk.** Default to **FastAPI** for mission/config CRUD and the primary API surface (fastest path to a validated, typed, well-tested service), **Go** for the telemetry/WebSocket fan-out gateway where connection count dominates, **Rust/Axum** for the command-execution service where a bug has physical-world consequences, and **NestJS** as the console's BFF to share types with the frontend. Risk: four frameworks across three languages raises onboarding and operational surface area — mitigate with the shared-schema-contract discipline from the Language section and a single shared observability stack (OpenTelemetry, which has SDKs for all of these). **What would change this:** a small team or a fleet capped at single digits justifies collapsing to FastAPI-only plus the NestJS console BFF, dropping Go and Rust services until connection counts or safety requirements demand them.

---

---

## 17. Communication Architecture

**Requirement.** Different interactions in this system have genuinely different shapes: request/response admin actions, high-frequency one-to-many browser updates, typed internal RPC, constrained-network device pub/sub, lightweight internal eventing, raw low-latency transport, and the vehicle link itself. Each is evaluated on its own merits below, mapped to the specific use case it fits.

**REST** — CRUD/admin/config/mission resources (mission definitions, geofences, user/operator management). Reliable via standard HTTP semantics; requires client-supplied idempotency keys for state-changing calls to be safe under retry. No ordering guarantee across calls. Universal browser support, trivial horizontal scaling, lowest operational complexity, mature security tooling (OAuth2/OIDC, mTLS). Not suited to streaming or sub-second update cadences.

**WebSockets** — Browser real-time telemetry visualization, mission event streams, operator notifications. Low latency once connected; TCP gives in-connection ordering but no cross-reconnect replay, so the app layer needs sequence numbers and a REST snapshot endpoint for resync after a drop. Backpressure must be handled explicitly (coalesce/drop stale high-frequency telemetry rather than buffering unboundedly for a lagging browser tab). Universal in modern browsers. Scaling requires either sticky sessions or a shared internal fan-out layer behind multiple gateway instances — this is precisely where NATS complements WebSockets rather than replacing them.

**gRPC** — Internal service-to-service: API service ↔ optimization core, API service ↔ telemetry-processing, batch mission upload, streaming replication between internal services. Low latency, binary protobuf, HTTP/2 multiplexing, native deadlines/cancellation, per-stream ordering, native flow control. No built-in durability — pair with a broker where replay is needed. Browser access requires gRPC-Web plus a translating proxy (Envoy is the reference implementation); verified as of early 2026, true bidirectional streaming is not available in any stable browser, so gRPC-Web should be limited to unary/server-streaming calls from the browser and never used as the primary bidirectional telemetry channel — WebSockets remain correct for that.

**MQTT** — Constrained-network device/edge pub/sub: a bridge between an edge/ground-station-local broker aggregating derived telemetry and the cloud tier, or lightweight companion-computer sensor feeds separate from the primary MAVLink link — not a replacement for MAVLink to the flight controller itself. Lightweight framing, three QoS levels (0/1/2), broker-mediated session persistence for reconnecting clients (a genuine fit for degraded-connectivity field operators), mature ACL-based topic authorization (Mosquitto, EMQX). No reason to add MQTT-over-WebSockets to the browser since WebSockets already serve that role directly.

**NATS** — Lightweight internal messaging: request/reply between internal microservices as a simpler alternative to gRPC for ephemeral calls, and fan-out of internal domain events (mission-state-changed, geofence-breach-detected) to multiple internal subscribers that don't need durable replay. Sub-millisecond core latency, at-most-once by default (JetStream adds persistence), subscriber-side backpressure with slow-consumer protection, TLS + NKey/JWT auth well suited to a multi-tenant/multi-operator system, leaf-node/gateway topology natively bridges edge sites to a cloud core. Treat as internal-only; do not expose NATS directly to browsers even though a WebSocket NATS client exists — route browser traffic through the system's own gateway for a clean security boundary.

**UDP** — The transport underneath MAVLink itself (SITL-to-GCS and most network-connected vehicle links run MAVLink over UDP), and potentially for LAN-local, loss-tolerant high-frequency state broadcast in a simulation cluster where staleness beats late delivery. No ordering, no reliability, no backpressure, no built-in security — raw UDP vehicle links crossing untrusted networks need to be tunneled (VPN/DTLS) rather than exposed directly, since MAVLink signing authenticates but does not encrypt. Not reachable from browser JavaScript at all.

**MAVLink** — Scoped strictly as the vehicle communication protocol, never the system's internal architecture. Verified current state: MAVLink 2 is the deployed standard, using a 24-bit message-ID space (versus 256 in v1), ~12 bytes of overhead, packet signing for authentication, and message extensions for backward-compatible schema evolution — itself a schema-defined protocol (XML dialects such as `common.xml`) code-generated into every needed language binding, which is exactly the discipline this system's own internal contracts should imitate. It carries telemetry and commands between a ground-control system and real or simulated vehicles, over serial, UDP, or TCP. Reliability and ordering beyond the transport layer are handled by MAVLink's own application-level patterns (e.g., `COMMAND_ACK` retry). A dedicated vehicle-link/telemetry-ingestion service should be the only place MAVLink structures exist — they must be translated into this system's own internal event/API schema at that boundary and never passed deeper into the system.

| Use case | Protocol |
|---|---|
| Mission/config/admin CRUD | REST |
| Browser telemetry & event stream | WebSocket |
| Internal service RPC | gRPC |
| Edge/constrained device pub-sub | MQTT |
| Internal lightweight eventing & request/reply | NATS |
| Vehicle link transport | UDP (carrying MAVLink) |
| Vehicle telemetry/commands | MAVLink |

---

---

## 18. Message Broker Evaluation

**Requirement.** Telemetry, commands, and domain events have different needs — telemetry is high-frequency and tolerant of loss but benefits from short-window replay for reconnect catch-up; commands need targeted, low-fanout, at-least-once delivery with strict ordering to one vehicle; domain events need durable, replayable fan-out to multiple internal (and sometimes external) consumers. "Messaging" is not one undifferentiated need, and a broker should only be introduced where genuine decoupling in time or cardinality exists.

**Evaluation.**

- **Kafka** — Partitioned log, strong per-partition ordering, replay via offset reset, mature consumer-group model, largest ecosystem (Streams/ksqlDB/Connect). KRaft has removed the ZooKeeper dependency, but it remains a JVM cluster requiring real tuning and monitoring; managed options (Confluent Cloud, AWS MSK) offset this. Best fit for large sustained throughput with many independent long-term consumer teams — likely over-engineered below the high end of this system's fleet-scale range.
- **Redpanda** — Kafka-protocol-compatible, single C++ binary, no JVM/ZooKeeper. Vendor/blog-reported figures suggest flatter tail latency than Kafka at comparable throughput; treat those numbers as directional, not independently verified benchmarks. Existing Kafka client libraries work unchanged. A strong middle ground when Kafka-class durability/ordering/replay is genuinely needed but the team wants to avoid JVM operational overhead — licensing terms for enterprise features should be confirmed against budget before commitment (open question, not verified here).
- **NATS/JetStream** — Core NATS is unpersisted pub/sub/request-reply; JetStream layers persistence, at-least-once/exactly-once (dedup), per-subject ordering, and replay by sequence or time, with a lightweight durable/ephemeral consumer model. Reported throughput/latency figures (blog-sourced) show it below Kafka/Redpanda's peak numbers but with far simpler operations — a single small binary, easy local dev, and native edge-to-cloud leaf-node bridging that also speaks MQTT. This is the best default for this system's internal domain events and telemetry fan-out across the full dev-laptop-to-cloud deployment range.
- **RabbitMQ** — Mature AMQP broker with flexible routing (direct/topic/fanout exchanges) and strong work-queue semantics (acks, dead-lettering, TTL, retry). Ordering is only guaranteed within a single queue; replay is not a core feature. Erlang clustering has known operational sharp edges at larger scale. Good specific fit for command-dispatch queues (one command, one worker, retry-with-backoff, DLQ on failure) rather than high-volume telemetry.
- **Redis Streams** — In-memory, so durability depends on Redis persistence configuration (RDB/AOF) rather than a purpose-built log; consumer groups and replay-by-ID are supported; lowest latency of the durable options; throughput is memory-bound. If Redis is already deployed for caching/session state, this is the lowest-incremental-cost option for short-retention telemetry buffering (e.g., last-N-seconds catch-up on reconnect), not for long-term event history.
- **Managed cloud (AWS SQS/SNS/EventBridge, GCP Pub/Sub)** — Zero operational burden, pay-per-use. SQS gives durable point-to-point queues (FIFO variant adds ordering/dedup at lower throughput); SNS/EventBridge give pub/sub and schema-aware event routing, useful for external/SaaS integration. GCP Pub/Sub gives global at-least-once pub/sub with ordering keys. All of these break the requirement that the system also run fully offline on a single dev laptop and at the edge — appropriate only for the cloud tier's integration with external systems, not as the core internal broker.

**Required comparison table.**

| Technology | Latency | Persistence | Ordering | Replay | Throughput | Complexity | Recommendation |
|---|---|---|---|---|---|---|---|
| Kafka | Low-moderate (single-digit ms p99 typical) | Durable log | Strong per-partition | Yes, offset-based | Very high | High (JVM cluster, tuning) | Only if scale/consumer-count outgrows JetStream |
| Redpanda | Low, flatter tail than Kafka (vendor-reported) | Durable log | Strong per-partition | Yes, Kafka-compatible | Very high | Moderate (single binary) | Kafka-class needs without JVM/ZK ops burden |
| NATS/JetStream | Very low (sub-ms core; low single-digit ms JetStream) | Durable (opt-in per stream) | Per-subject | Yes, sequence/time-based | Moderate-high | Low | Default internal broker for events + telemetry fan-out |
| RabbitMQ | Low | Durable (per queue) | Per-queue only | Limited (streams plugin) | Moderate | Moderate (Erlang clustering) | Command-dispatch work queues with DLQ/retry |
| Redis Streams | Lowest (in-memory) | Weaker (RDB/AOF-dependent) | Per-stream | Yes, ID-based | Moderate (memory-bound) | Low (if Redis already deployed) | Short-window telemetry reconnect-catch-up |
| Managed cloud (SQS/SNS/EventBridge, GCP Pub/Sub) | Low-moderate | Durable (provider-managed) | Limited (FIFO variants only) | Limited | High | Lowest (fully managed) | External/cloud-tier integration only, not core broker |

**When no broker is justified.** A broker should be skipped entirely for: (1) targeted vehicle commands — one operator action addressed to one vehicle-link service instance is a request/response shape best served by direct gRPC or NATS request/reply with an application-level ack/retry, not a durable log; (2) synchronous CRUD and validation reads, which are plain REST against the database; (3) small fleets (single-digit to low tens of aircraft) with one ground-control instance and no distributed fan-out requirement, where an in-process event bus or a single non-JetStream NATS core instance is sufficient — standing up Kafka/Redpanda for a dev-laptop deployment directly contradicts the requirement to run on a single laptop; (4) any interaction where the caller needs an immediate synchronous result to proceed (route-calculation requests, validation checks), where broker-mediated async messaging only adds a round trip. A broker earns its place specifically when producer and consumer are decoupled in time (a reconnecting operator console needs to catch up on missed events) or cardinality (many independent internal/external consumers of the same event).

**Scale sensitivity (engineering judgment, not a sourced benchmark):** aggregate telemetry volume even at several hundred aircraft, each publishing at a few to some tens of Hz, is on the order of low thousands of messages/second — comfortably within NATS/JetStream's operating envelope. The trigger for migrating to Redpanda/Kafka is organizational (many independent long-retention analytics consumer teams needing Kafka-ecosystem tooling), not raw throughput.

---

---

## 19. Database Architecture

### Data categories requiring storage

UAV metadata, configuration, missions, routes/waypoints, geospatial objects (geofences, no-fly zones, airspace), current operational state, live telemetry, historical telemetry, mission events, audit events, application/infrastructure logs, simulation artifacts, generated reports, large recorded datasets (dataflash logs, video).

### Candidate evaluation

**PostgreSQL** — Full ACID/MVCC transactions; mature general-purpose indexing (B-tree, GIN, GiST, BRIN); rich SQL; scales vertically plus read replicas, horizontal sharding requires manual work or extensions (e.g., Citus); mature backup/recovery (WAL archiving, PITR via pgBackRest/Barman); very high ecosystem maturity. No native geospatial/time-series specialization on its own.

**PostgreSQL + PostGIS** — Adds full geospatial types/functions: GiST/SP-GiST spatial indexes, `ST_Contains`/`ST_DWithin`/`ST_Intersects`, 2D/3D geometries, raster support. Current stable release is PostGIS 3.6.2 (Feb 2026), compatible with PostgreSQL 18, with 3.7 in beta targeting PostgreSQL 19 (**established fact, verified via postgis.net**). Same Postgres cluster with an extension loaded — no separate system to run.

**TimescaleDB** — A PostgreSQL extension providing hypertables (automatic time-based partitioning), `time_bucket` functions, continuous aggregates, native compression, retention policies. Licensing is currently split: core hypertable/time-partitioning functionality is Apache 2.0, while some advanced features ship under the Timescale License (TSL), a source-available (non-OSI) license with usage restrictions (**established fact — the exact feature split should be re-verified against the specific pinned version at implementation time**, since it has shifted before). Runs in the *same* PostgreSQL cluster as PostGIS.

**Redis** — In-memory data structure store. Transactions limited (`MULTI`/`EXEC` with optimistic locking via `WATCH`, no rollback-on-error). Basic geospatial commands (`GEOADD`/`GEORADIUS`) far weaker than PostGIS. Time-series requires RedisTimeSeries module or Streams. Scaling horizontal via Redis Cluster; bounded by memory. Licensing: as of Redis 8, tri-licensed under RSALv2, SSPLv1, or AGPLv3 — the AGPLv3 option (added 2025 after the 2024 SSPL-only backlash) is OSI-approved, restoring a genuine open-source path, but AGPL's copyleft terms warrant legal review for SaaS distribution (**established fact, verified**). Very mature ecosystem.

**MongoDB** — Document store with multi-document ACID transactions since 4.0 (distributed since 4.2). Solid geospatial via `2dsphere`/`2d` indexes. Time-series collections (5.0+) auto-partition by time, but geospatial querying *against* time-series collections is notably restricted — only `$geoNear` aggregation stage is supported, `$near`/`$nearSphere` are not usable there (**established fact, verified against current MongoDB docs**). Native horizontal sharding; operational complexity rises with shard-key design. Mature but narrower ecosystem than Postgres's SQL tooling.

**Specialized time-series databases (InfluxDB, QuestDB)** — Purpose-built for time-series, no general relational capability. InfluxDB has gone through several architecture generations (v1 MIT, v2 more restrictive license, v3 rebuilt on Arrow/Parquet); QuestDB is Apache 2.0, columnar, SQL-queryable, open Parquet storage. Vendor-published benchmarks claim high single-node ingest for QuestDB vs InfluxDB (**vendor-reported, workload/hardware-specific — not independently verified, not a load-bearing capacity figure without a project-specific benchmark**). Both require running a second database system alongside the relational store.

**Object storage (S3-compatible)** — No multi-object transactions (modern providers offer strong read-after-write consistency and conditional writes), no native query beyond key/prefix lookup, effectively unlimited/provider-managed scaling, low operational complexity when managed (S3, GCS, Azure Blob, Cloudflare R2, Backblaze B2). Self-hosting carries elevated and *currently worsening* risk: MinIO's community/open-source edition had its admin console pulled from the AGPL build mid-2025, placed in maintenance mode Dec 2025, formally archived April 2026 after a licensing dispute; a community fork exists but isn't yet established long-term (**established fact, verified — directly relevant since MinIO is the default reach for self-hosted S3-compatible storage on edge/air-gapped deployments**). Evaluate Garage, SeaweedFS, Ceph RGW, or the MinIO fork on maintenance status at implementation time rather than defaulting to MinIO CE.

### Required comparison table

| Database | Transactions | Geospatial | Time-Series | Scaling | Operational Complexity | Recommendation |
|---|---|---|---|---|---|---|
| PostgreSQL | Full ACID/MVCC | Basic (no spatial index without PostGIS) | Manual partitioning only | Vertical + read replicas; horizontal sharding manual/extension-based | Low–Moderate | Core relational store: UAV metadata, configuration |
| PostgreSQL + PostGIS | Full ACID (inherits Postgres) | Full (GiST/SP-GiST, ST_* functions, raster) | Manual partitioning only | Same as Postgres | Moderate | Required for missions, routes, waypoints, geofences, airspace |
| TimescaleDB | Full ACID (inherits Postgres) | Inherits PostGIS if co-installed | Native (hypertables, continuous aggregates, compression, retention) | Vertical scales far on single node; multi-node available commercially | Moderate | Recommended for historical telemetry, same PostgreSQL cluster |
| Redis | Limited (MULTI/EXEC, no rollback) | Basic (GEOADD/GEORADIUS) | Basic via Streams or RedisTimeSeries module | Horizontal via Cluster; bounded by memory | Low as cache; higher with persistence/HA | Ephemeral current-state cache, pub/sub, coordination — never system of record |
| MongoDB | ACID since 4.0/4.2 (multi-doc) | Good (2dsphere/2d indexes) | Time-series collections (5.0+); geospatial on them limited to $geoNear | Native horizontal sharding | Moderate–High at scale | Not recommended as default; situational for deeply nested/polymorphic documents |
| InfluxDB / QuestDB | Minimal/none | Minimal/none | Purpose-built, best-in-class ingest/downsampling | Horizontal (clustered editions); QuestDB scales vertically well | Moderate (separate engine, separate backup/HA) | Not justified by default; revisit only at very high-rate, large-fleet retention TimescaleDB can't sustain |
| Object storage (S3-compatible) | None (object-level; conditional writes on modern providers) | None natively (layerable via GeoParquet) | N/A — cold archive only | Effectively unlimited, provider-managed | Low if managed cloud; elevated if self-hosted | Blobs, cold telemetry archive, reports, simulation artifacts |

### Verdict on polyglot persistence

Polyglot persistence **is justified, but narrowly** — not "a different database per category," but three components: (1) **one PostgreSQL cluster running PostGIS and TimescaleDB as extensions together**, owning UAV metadata, configuration, missions, routes, waypoints, geofences/airspace, current-operational-state durable projections, historical telemetry, mission events, and audit events — one operational surface, not two databases; (2) **Redis**, owning only ephemeral, high-churn, low-latency data (live-state caches, WebSocket session/presence, rate limiting, short-lived command-in-flight tracking, pub/sub fan-out) — never the durable system of record; (3) **object storage**, owning unstructured/large binaries (dataflash/video, simulation outputs, generated reports, aged-out telemetry).

MongoDB and a dedicated TSDB are **not recommended as default components**. What would change this: MongoDB becomes worthwhile if mission/scenario definitions become deeply nested and genuinely polymorphic in a way relational modeling fights; a dedicated TSDB becomes worthwhile if per-vehicle raw telemetry must be retained at full sample rate, hot/queryable, for the entire fleet at the high end of the stated range (hundreds of aircraft) and load testing shows TimescaleDB-on-tuned-hardware can't sustain that ingest rate.

---

---

## 20. State Storage Architecture

### Categories of state

**Authoritative state** (the single source of truth for a fact), **cached state** (fast-read copy, briefly stale), **derived state** (computed, always reproducible by recomputation), **telemetry** (a time-ordered observation stream — distinct from "state"), **historical records** (append-only, immutable), **event logs** (ordered domain-event sequence, used both as record and to rebuild derived/cached state).

### Mechanisms evaluated

*In-memory state* (e.g., a gateway holding a live vehicle link) is fastest but volatile — re-derivable on restart, never assumed valid after a crash. *Durable database state* (PostgreSQL) for anything that must survive restarts/be queried historically. *Replicated state* differs by tier: Postgres streaming replication for durability/read-scaling of authoritative data; Redis replication for cache availability, where lag is tolerable because the cache isn't authoritative. *Event-sourced state* recommended narrowly — mission execution state and command lifecycle specifically, where a sequence of transitions is the natural domain shape and gives auditability for free — not the whole system; UAV metadata/configuration are naturally CRUD. *CQRS* recommended structurally: read models (Redis projections, TimescaleDB continuous aggregates) explicitly separate from the write side, with a defined maximum staleness bound (e.g., sub-second for cache projections) rather than an implicit assumption. *Actor-owned state* is the concrete mechanism for live vehicle connections.

### Preventing multiple components from believing they own the same state

**Single-writer-per-aggregate**, enforced structurally, per state category:
- **UAV connection state**: owned exclusively by whichever gateway/session process holds the live transport link. Enforcement: a registry keyed by vehicle ID using a leased, compare-and-swap ownership claim (e.g., a Redis-based lease with TTL and atomic acquire) — only one process can hold a vehicle's lease at a time; a crashed owner's lease expires and hands off automatically.
- **Mission execution state**: owned exclusively by the mission-execution service, expressed as its append-only event log. No other service gets write access — enforced both at the API boundary and defensively at the database layer (row-level/role-based permissions restrict `UPDATE` to the mission service's DB role).
- **Command state**: owned by the component that issued it, correlated by a unique command ID; every other consumer is read-only.
- **Telemetry snapshots ("current state")**: explicitly documented as non-authoritative cache with bounded staleness and an attributable source.
- **Configuration**: owned by a configuration service/table with versioning; consumers fetch the effective version rather than caching and mutating their own copy.

---

---

## 21. Command Architecture

```mermaid
sequenceDiagram
    autonumber
    actor Op as Operator (Browser)
    participant API as Core API<br/>(command endpoint)
    participant AUTHZ as Authorization<br/>service/module
    participant STORE as Command Store<br/>(write-ahead, relational)
    participant CE as Command Execution<br/>(actor per vehicle)
    participant V as Vehicle<br/>(real or simulated, §23)
    participant NOTIF as Notifications /<br/>WebSocket hub

    Op->>API: Issue command<br/>(idempotency key, based-on version)
    activate API
    API->>API: Validate schema + staleness bound
    API->>AUTHZ: Authorize (fast-fail check #1)
    AUTHZ-->>API: Allow / Deny
    alt Denied at creation
        API-->>Op: 403 rejected, no side effects
    else Allowed
        API->>STORE: Persist command row (status=Pending)<br/>*before* any dispatch
        STORE-->>API: Row committed
        API->>CE: Dispatch (gRPC, idempotency key attached)
        deactivate API
        activate CE
        CE->>AUTHZ: Re-check authorization at dispatch time<br/>(permissions/geofence may have changed)
        AUTHZ-->>CE: Allow / Deny
        alt Denied at dispatch
            CE->>STORE: Mark Rejected (post-creation denial)
            CE-->>NOTIF: CommandRejected event
        else Allowed
            CE->>STORE: Mark Dispatched
            CE->>V: Transport command<br/>(sequence #, idempotency key,<br/>MAVLink confirmation field)
            activate V
            V-->>CE: COMMAND_ACK (or timeout)
            deactivate V
            alt Acked
                CE->>STORE: Mark Succeeded/Failed<br/>per vehicle response
            else Timeout
                loop bounded retry count
                    CE->>V: Retransmit (incremented confirmation)
                    V-->>CE: COMMAND_ACK (or timeout)
                end
                CE->>STORE: Mark TimedOut (retry-exhausted)
            end
            CE-->>NOTIF: CommandAcked / CommandFailed /<br/>TimedOut event
        end
        deactivate CE
    end
    NOTIF-->>Op: WebSocket push<br/>(per-target result, never a single boolean)
    Note over Op,NOTIF: Batch commands roll up as<br/>PartiallySucceeded(succeeded, failed, timed_out) — §21 lifecycle table
```

### Requirement → candidate architectures

**Requirement:** commands must be created, authorized, dispatched to one or more aircraft, acknowledged or timed out, retried or cancelled, deduplicated, and resolved to a final per-target result — with partial-failure visibility for batches and rejection of commands issued against stale client state, across a fleet ranging from single digits to hundreds of aircraft and connectivity ranging from stable to intermittent.

| Candidate | Description | Fits small fleet / dev laptop | Fits hundreds of aircraft | Partial-failure handling | Offline/reconnect handling | Complexity |
|---|---|---|---|---|---|---|
| Direct execution (RPC call straight to link handler) | Command handler talks to the aircraft link synchronously | Yes | Poor — no buffering, no backpressure | Ad hoc, easy to get wrong | Poor — no durable record if the process dies mid-call | Low |
| Command queue (durable queue, workers pull and dispatch) | Commands persisted before dispatch, worker pool consumes | Yes | Yes | Natural — one queue entry per target | Good — queue survives process restart | Medium |
| Dedicated command service | Command queue pattern, but as an independently deployable/scalable service with its own API/store | Overkill at single-digit scale | Yes | Natural | Good | Medium–high |
| Event-driven command architecture (commands as events through a broker, handlers react) | Fully async, decoupled producers/consumers via broker topics | Overkill | Yes, and needed once multiple independent services issue commands | Natural if each target's result is its own event | Good, broker retains history | High |
| Actor-based UAV control (one actor/session per aircraft owns its command mailbox) | Per-aircraft serialization primitive, can sit inside a queue-based or event-driven system | Yes | Yes | Natural — actor tracks its own targets' results | Good — actor persists/restores its own state | Medium |

**Evaluation [J]:** Direct execution fails the durability and partial-failure requirements outright and should be excluded regardless of fleet size. A dedicated standalone *service* and full event-driven mesh are premature for a single-laptop dev deployment or a small test fleet — they add operational surface (a broker, service discovery, network hops) without a requirement that demands it yet **[R, per ground rule 6]**. Actor-based control is not a replacement for a queue — it is the concurrency primitive that sits *inside* the Command Execution context to guarantee per-aircraft command ordering (see Concurrency Model).

**Recommendation:** durable command queue + actor-per-aircraft session, implemented as a module/worker inside the main backend process initially, with the queue backed by the same relational store used for the Mission/Command aggregates (transactional outbox pattern) rather than a separate broker **[R]**. Promote to a dedicated Command Execution *service* fronted by a real broker once any of: (a) fleet size or command rate exceeds what a single process's actor pool can serialize with acceptable latency, (b) multiple independently deployed services need to issue commands, or (c) multi-region/edge deployment requires commands to be dispatched from a location other than where they're authored. **[OQ: the exact numeric threshold for (a) is undetermined without load testing on the target hardware — treat single-digit-to-low-tens fleets as clearly module territory and hundreds as clearly service territory, with the crossover requiring measurement, not assumption.]**

### Command lifecycle

| Stage | Behavior |
|---|---|
| Creation | Command constructed with a client-supplied idempotency key (e.g., UUID) and the client's *observed* aircraft/mission state version it was formed against. |
| Validation | Schema + domain validation (parameter ranges, capability compatibility) before persistence. |
| Authorization | Checked twice: at creation (fast-fail for the UI) **and** re-checked at dispatch time immediately before sending — permissions or geofence rules may have changed between creation and dispatch, so an authorization decision has a freshness requirement, not just a one-time gate **[R]**. |
| Staleness check | Command's stated "based-on" state version is compared to the current authoritative version of the target aggregate at admission time. Mismatch → reject with a conflict result (not silently applied, not silently dropped) so the operator UI can reconcile (see Reconnection section). |
| Persistence (write-ahead) | Command row written to durable storage in `Pending` status *before* any network dispatch is attempted — this is what makes retries and crash recovery safe. |
| Dispatch | Actor/session owning the target aircraft's link sends the command, tagging it with the idempotency key and, for MAVLink-based links, the protocol's own confirmation/instance field so retransmissions are distinguishable from new commands **[F]** — MAVLink's Command Protocol expects a matching `COMMAND_ACK`, and the sender is expected to resend with an incremented `confirmation` value if no ack arrives within a bounded timeout, up to a capped retry count. |
| Acknowledgement | Per-target ack updates that target's status only — never a whole-batch flag. |
| Timeout | Bounded wait per target; on expiry, retry up to a capped count, then mark `TimedOut` (terminal-for-now, distinct from `Failed`) and surface it. |
| Retry | Retries reuse the same idempotency key; the receiving side (aircraft firmware or a simulated equivalent) is expected to treat re-delivery of the same key as a no-op if already applied. |
| Cancellation | A `Cancel` is itself a command against the pending command's target; it can only prevent dispatch of not-yet-sent attempts, not undo an already-acted-upon one — this must be surfaced to the operator, not implied. |
| Duplicate detection | Idempotency key uniqueness enforced at the persistence layer (unique constraint), so a resubmitted UI request (e.g., double-click, retried HTTP call) cannot create a second command. |
| Execution state | Per-target state machine: `Pending → Dispatched → Acked → {Succeeded, Failed, TimedOut, Cancelled}`. |
| Final result | A batch command's overall result is a *rollup*, computed, never stored as an independent boolean — e.g., `PartiallySucceeded(succeeded=[...], failed=[...], timed_out=[...])`. |

### Delivery semantics

- **At-most-once:** command sent, no retry on ambiguous failure. Simple but unsafe for anything safety-relevant (a lost Arm command must not silently vanish).
- **At-least-once:** command retried until acked or retry-exhausted; risk is duplicate *application* if the receiver isn't idempotent.
- **Effectively-once (the practical target here) [R]:** at-least-once delivery **plus** an idempotent receiver (dedup by idempotency key / MAVLink confirmation semantics), so duplicate delivery is harmless even though duplicate *transmission* still happens.
- **Why "exactly-once" claims need care [F/J]:** exactly-once, in the strict sense of "the network guarantees single delivery," is not achievable across an unreliable radio/telemetry link and an independent aircraft flight controller — the network can always duplicate or drop. What systems like NATS JetStream market as "exactly-once" is actually at-least-once delivery combined with publisher-side deduplication and consumer acking within a time window — the same effectively-once pattern, implemented at the broker layer rather than the application layer. The distinction matters operationally: if the dedup window is shorter than a plausible reconnection gap, "exactly-once" silently degrades to at-least-once, so the application-level idempotency key is still required as the real guarantee, not the broker feature.

### Partial-failure and stale-state handling (explicit requirements)

- **Batch commands:** modeled as one aggregate with N independent per-target sub-results; UI and API must never collapse this to a single success/fail flag. A batch is "done" when every target reaches a terminal per-target state; "success" is a property computed over the set, displayed as counts (e.g., "7/10 succeeded, 2 timed out, 1 rejected — stale geofence"), not inferred.
- **Idempotent execution:** guaranteed via the idempotency key at the Command Execution context boundary *and*, where the underlying protocol supports it (MAVLink confirmation field), at the link-protocol boundary — defense in depth.
- **Stale client state:** any command whose declared "based-on version" doesn't match the current authoritative aggregate version is rejected with a structured conflict response identifying what changed, rather than either (a) blindly applying it against newer reality or (b) silently dropping it. The client is responsible for re-fetching and either re-issuing or abandoning — the server never guesses intent.

---

---

## 22. Telemetry Architecture

```mermaid
flowchart LR
    subgraph Sources["Telemetry Sources — up to 50Hz+"]
        direction TB
        UAVR["Real UAV\nMAVLink v2 stream"]
        SIMW["Simulation worker (§23)\nidentical wire contract"]
    end

    subgraph Ingest["Telemetry Ingestion Gateway (Go)"]
        direction TB
        DECODE["Protocol decode\n(MAVLink framing + CRC)"]
        VAL["Validate:\nschema, staleness, sequence tagging"]
        CLASS["Classify by category:\nhigh-freq / operational / safety-relevant"]
        DECODE --> VAL --> CLASS
    end

    subgraph Bus["Message Bus — NATS"]
        direction TB
        NATSCORE["NATS Core\nhigh-frequency subject (position/attitude/velocity)"]
        NATSJS["NATS JetStream\ndurable subject (operational + safety-relevant)"]
    end

    subgraph StateTier["State Management"]
        REDIS[("Redis\nlive-state cache, bounded TTL,\nexplicitly non-authoritative")]
    end

    subgraph HistTier["Historical Pipeline"]
        direction TB
        TSCONSUMER["TimescaleDB consumer service"]
        TSDB[("TimescaleDB\nhypertable + continuous\naggregates / rollups")]
        ARCH[("Object storage\nParquet cold archive,\npost hot-retention window")]
        TSCONSUMER --> TSDB --> ARCH
    end

    subgraph UITier["UI Delivery"]
        direction TB
        THROTTLE["Throttle / downsample\n(continuous fields only)"]
        PRIO["High-priority guaranteed-delivery\nchannel — structurally separate,\nnever coalesced"]
        WSHUB["WebSocket fan-out hub"]
        THROTTLE --> WSHUB
        PRIO --> WSHUB
    end

    UAVR --> DECODE
    SIMW --> DECODE
    CLASS -- "high-frequency" --> NATSCORE
    CLASS -- "operational" --> NATSJS
    CLASS -. "safety-relevant\n(geofence, failsafe, mode change)" .-> PRIO
    NATSCORE --> REDIS
    NATSCORE --> THROTTLE
    NATSJS --> TSCONSUMER
    NATSJS --> REDIS
    WSHUB --> BROWSER["Operator Browser\n(§25 Frontend)"]

    classDef bus fill:#EEF2F8,stroke:#1F3B57,stroke-width:1px;
    classDef store fill:#F3EEF5,stroke:#2E5A85,stroke-width:1px;
    classDef risk fill:#FBE9E7,stroke:#B23A2E,stroke-width:1.5px;
    class NATSCORE,NATSJS bus;
    class REDIS,TSDB,ARCH store;
    class PRIO risk;
```

### Categories and requirements

High-frequency telemetry (position/attitude/velocity/raw sensor, up to 50Hz+), operational telemetry (health/battery/mission-state/connectivity, typically <5Hz), historical telemetry (long-term, progressively downsampled), UI telemetry (a small, throttled subset), analytics telemetry (offline analysis/model training/post-flight review).

### Delivery mechanism comparison

**Direct WebSocket streaming** has no built-in persistence/replay/durability; backpressure entirely application-responsibility — right only as the last-mile transport to the browser. **MQTT** offers QoS 0/1/2 mapping naturally onto "which fields need guaranteed delivery" and retained-message "last known good" semantics, well suited to constrained/lossy links (vehicle-to-gateway), weaker for high-throughput fan-out with replay. **NATS** (Core for low-latency internal fan-out; JetStream for persistence/at-least-once/replay) gives a lighter footprint than Kafka. **Kafka** provides durable, ordered, replayable, highly scalable multi-consumer logs but is operationally heavier even in KRaft mode — justified once many independent downstream consumers need long-lived replay at sustained high throughput, most plausible at the top of the fleet-size range or once analytics pipelines become a first-class product surface. **Stream-processing pipelines** should start lightweight/in-process, escalating only if logic outgrows a single service. **Time-series databases** are a storage destination, not a delivery mechanism.

### Recommended mapping

- **High-frequency telemetry**: gateway-to-backend fan-out over NATS Core (JetStream for any safety-relevant subset needing durability); backend-to-browser over WebSocket carrying a filtered/downsampled subset, never the raw full-rate stream.
- **Operational telemetry**: NATS JetStream or MQTT QoS 1; persisted as durable operational history in PostgreSQL/TimescaleDB.
- **Historical telemetry**: written into TimescaleDB hypertables by a dedicated consuming service; rolled up via continuous aggregates/compression as it ages; exported to object storage as Parquet once past the hot-retention window.
- **UI telemetry**: throttled to a perceptually useful rate for continuous fields; discrete state-change events (mode change, alarm, geofence breach) pushed immediately, uncoalesced.
- **Analytics telemetry**: retained in TimescaleDB (if SQL access needed) or archived to object storage as Parquet; Kafka attractive if multiple independent analytics consumers need independent replay of the identical raw stream.

### Sampling, filtering, backpressure, prioritization

Sampling/filtering is per-consumer, not per-source: archival/analytics can subscribe full-rate while UI subscribes throttled. Safety-relevant fields (geofence breach, battery-critical, loss-of-link, mode/failsafe transitions) travel on a distinct high-priority channel with guaranteed-delivery semantics, structurally separate from bulk position telemetry so a congested bulk channel can never delay a safety event. Backpressure policy is explicit and differs by channel: bounded, drop-oldest queues for continuous high-frequency fields, versus never-drop-but-apply-backpressure-upstream for the safety-priority channel. Dropped-message behavior must be observable — a per-stream dropped-sample counter.

### What must be lossless vs. lossy-tolerant

- **Raw 50Hz position/attitude for general/UI use is lossy-tolerant** — a UI can't usefully render more than a few updates/sec; downsampled views suffice for most consumers.
- **Raw full-rate telemetry for archival/post-flight analysis is lossless only if the platform explicitly commits to flight-log-grade analysis** — better achieved by capturing full-rate to the vehicle's onboard log and uploading post-flight than mandating full-rate live streaming over a potentially degraded link.
- **Discrete safety-relevant events are lossless-required**: low volume, high consequence, cheap to guarantee.
- **Command history is lossless-required** for accountability.
- **Battery/health metrics are lossless at their (already low) sampling rate** — trend analysis depends on continuity of the downsampled series, not full-rate capture.
- **Bulk raw sensor telemetry with no identified near-term use is lossy-tolerant / not persisted by default**, enabled per-mission only when a specific downstream need exists.

---

---

## 23. Simulation Architecture

**Requirement.** The platform must support development, integration testing, training, and demonstration without physical aircraft, while guaranteeing that anything validated in simulation transfers to real flight with high confidence. This rules out a simulator that is a separate code path bolted onto the "real" system — the two must share contracts.

### SITL vs. HITL vs. deterministic/physics simulation

- **Software-in-the-loop (SITL)** runs the actual autopilot flight-control code (or a behaviorally equivalent stand-in) on a workstation, with a physics/aerodynamics model replacing real sensors and actuators. This is the workhorse for scale testing (dozens–hundreds of virtual aircraft), CI, and operator training, because it needs no hardware and can run faster or slower than real time.
- **Hardware-in-the-loop (HITL)** runs on the actual flight-controller board with simulated sensor injection over its real I/O (serial/CAN/I2C), and a host PC providing the physics model. HITL is essential for validating firmware/timing-sensitive behavior (autopilot state machines, watchdog behavior, sensor-fusion edge cases) but is per-unit, slow to scale, and not useful for testing hundreds of concurrent vehicles.
- **Deterministic simulation** (fixed time-step, seeded RNG, no wall-clock dependency) is the mode needed for regression testing and reproducing field incidents: identical inputs must produce bit-identical (or at least behaviorally identical) outcomes across runs.
- **Physics simulation** (rigid-body dynamics, aerodynamic models, environmental forces such as wind/turbulence) ranges from lightweight kinematic approximations (good enough for fleet-scale command/telemetry/geofence testing) to full 6-DOF dynamics with sensor-noise models (needed for control-loop and computer-vision validation). **Recommendation:** support both — a cheap kinematic model as the default for scale/integration tests, and an optional high-fidelity physics backend (Gazebo or equivalent) for control and perception validation. Running full physics for a 500-aircraft fleet test is neither necessary nor affordable in CI time.
- **Distributed simulation**: once vehicle counts exceed what one simulation host can update in real time, individual SITL/physics instances must be horizontally distributed across worker processes/machines, each publishing telemetry through the same message transport a real vehicle adapter would use, so the ground-control backend cannot tell whether an aircraft is local-in-process or remote-in-a-simulation-farm.

### Build vs. integrate

**Recommendation: integrate, don't build from scratch.** Building a credible flight-dynamics model, sensor-noise model, and autopilot behavior model from zero is a multi-year undertaking that duplicates work already solved by mature open ecosystems. Real, current options as of 2026:

- **ArduPilot SITL** — runs ArduPilot's actual firmware natively on the host, MAVLink out, supports multi-vehicle instances distinguished by UDP port and MAVLink system ID (up to 255 per network, per MAVLink's `MAV_SYS_ID` field — a real ceiling worth designing around, not incidental trivia). Multi-agent extensions built on `ardupilot_gz` add proper Gazebo-based multi-vehicle support with per-vehicle sensor configuration.
- **PX4 SITL** with **Gazebo** (Classic or the newer Gazebo Harmonic/Sim) — PX4's `gazebo_sitl_multiple_run.sh` and DDS/RTPS-based multi-vehicle tooling support many concurrent simulated airframes with ROS 2 namespacing.
- **Gazebo** itself (now under Open Robotics/OSRF, actively developed as "Gazebo Sim") is the de facto open physics/sensor simulation environment for both ecosystems and is where fault-injection and sensor modeling investment should go.
- **Cosys-AirSim** — a maintained, actively developed fork of the now-archived Microsoft AirSim, targeting Unreal Engine, with ROS 2 support and expanded sensor modalities (GPU lidar, echo sensors). Useful when photorealistic perception simulation is a requirement; heavier-weight than Gazebo for pure fleet/telemetry-scale testing.
- **MAVSDK** as the client-side abstraction over MAVLink for both simulated and real vehicles, when the autopilot family is ArduPilot/PX4-based.

Do not attempt to write a new autopilot behavior model. Do treat the *rest of the platform* (mission planning, fleet orchestration, telemetry ingestion, geofencing, UI) as autopilot-agnostic by talking to vehicles only through the platform's own command/telemetry contract, with an adapter layer translating to/from MAVLink (or whichever protocol a given vehicle speaks) at the edge.

### Contract parity: simulation must be indistinguishable from production

This is the central architectural requirement, not a footnote. Concretely:

1. Define a **Vehicle interface** at the platform boundary — a set of commands (arm, takeoff, goto-waypoint, RTL, set-geofence, abort) and a telemetry stream (position, attitude, battery, GPS fix, link status) that is the *only* contract the rest of the system depends on.
2. A **real-vehicle adapter** implements this interface by translating to/from MAVLink (or DJI/ONVIF-style SDKs, etc.) against physical hardware.
3. A **simulated-vehicle adapter** implements the *same interface*, backed by SITL/Gazebo underneath. From the perspective of mission orchestration, fleet state, geofence evaluation, and the UI, a simulated aircraft is a Vehicle like any other — it is issued commands and emits telemetry through the identical code path, the identical message bus topics, and the identical schema/versioning.
4. Simulation-specific concerns (fault injection, accelerated clock, deterministic seeding) live **behind** that adapter, never above it. Mission logic, geofence evaluation, and command validation must never branch on "is this simulated." If they need to, that is a signal the contract has leaked and needs tightening. The only place "is this simulated" is a legitimate concept is in fleet/vehicle registration metadata (for UI labeling and to prevent a simulated aircraft from ever being dispatched a real-world destructive command) — never in business logic.
5. To prevent coupling, own the interface definition independently of any one simulator or vehicle SDK (e.g., a versioned schema/IDL), and run **contract tests**: the same test suite exercised against both the real-vehicle adapter (or a hardware-in-the-loop rig) and the simulated adapter, asserting both satisfy identical pre/post-conditions for each command.

### Clock, determinism, reproducibility, accelerated time

- **Simulated clock**: each simulation instance owns a logical clock decoupled from wall time. Time source is injectable — real-time (1:1), accelerated (N:1, bounded by how fast the physics/control loop can be stepped without diverging from its model's valid integration step), or externally driven (stepped by a test harness for fully deterministic replay).
- **Deterministic seeding**: all stochastic elements (sensor noise, wind gusts, network jitter/loss injection, GPS multipath) must derive from an explicit seed recorded with the run. Same seed + same inputs + same fixed time-step ⇒ same trajectory and same telemetry sequence. This is what makes a field incident reproducible in CI.
- **Reproducibility guarantee** is necessarily "behaviorally deterministic given identical seed and fixed-step integration," not floating-point-bit-identical across different machines/compilers — state that limitation explicitly rather than promising more than physics engines can deliver.
- **Accelerated time** is valuable for regression suites (fly a 40-minute mission in 40 seconds) but must be disabled/clamped for any test validating latency-sensitive behavior (link-loss failsafe timers, geofence response time), since those are specified in wall-clock terms.

### Fault injection, virtual network modeling

A simulator that never breaks anything only proves the happy path. Fault injection must be a first-class, controllable feature of the simulated-vehicle adapter and the virtual network layer between it and the backend:

- Command/telemetry channel: inject packet loss, added latency, jitter, bandwidth caps, and full link-loss windows of configurable duration — modeling a degraded C2 link, not just an on/off switch.
- Vehicle-level faults: GPS-denied windows, sensor dropout/bias, battery drain acceleration, simulated motor/actuator failure, compass interference — anything the failsafe and geofence logic is supposed to react to.
- Injection must be **scriptable and seedable** (part of the deterministic-seeding story above) so a fault scenario is a reproducible test fixture, not a manual action.
- Virtual network modeling should sit at the transport layer the real system already uses (e.g., a shim in front of the MAVLink/telemetry socket), not inside vehicle logic, so the same fault-injection harness works regardless of which vehicle type is simulated.

### Simulated UAV lifecycle, sensor/command/telemetry simulation

- **Lifecycle**: spawn → pre-arm checks → arm → takeoff → mission execution → RTL/land → disarm → despawn, mirroring the real operational lifecycle state machine exactly (same states, same transition guards) so mission-planning and staging logic is exercised identically to production.
- **Sensor simulation**: GPS (with configurable fix quality/HDOP and outage windows), IMU (with bias/noise models), battery/voltage curve, barometer/altitude, and optionally camera/perception feeds (Gazebo or Cosys-AirSim for image-level fidelity when perception is in scope).
- **Command simulation**: the simulated adapter must honor the same command validation, acknowledgment, and rejection semantics (including realistic latency for ack) as the real link, so operator-facing UX (e.g., "command pending" states) is tested against real timing characteristics rather than instantaneous stub responses.
- **Telemetry simulation**: emitted at the same rate/schema/versioning as production telemetry, through the same ingestion path, so downstream consumers (live map, historical store, geofence evaluator) cannot distinguish a simulated stream from a real one except via explicit vehicle metadata.

---

---

## 24. Geospatial Architecture

**Requirement.** Render hundreds of continuously moving aircraft in 2D and 3D, at interactive frame rates, in-browser, across dev-laptop-to-cloud deployments; compute geofences, route legs, and polygon intersections server-side with correctness guarantees maps engines don't provide; and persist/transmit positions without silently assuming the map's coordinate system is the same one used for math or storage.

### Frontend mapping technology evaluation

| Technology | 2D | 3D | Large Data | Terrain | Browser Performance | Recommendation |
|---|---|---|---|---|---|---|
| **CesiumJS** | Yes | Yes (native globe, 3D Tiles) | Good via 3D Tiles streaming/tiling; entity API degrades past tens of thousands without clustering | Native quantized-mesh terrain, best-in-class | Strong for 3D/terrain; point-primitive/billboard rendering is fast (thousands+) if entities are batched into primitive collections rather than the high-level Entity API | **Primary 3D/globe engine** — use for the 3D operational view and terrain-aware flight visualization |
| **MapLibre GL JS** | Yes (native) | Limited (tilt/pitch 2.5D, not a true globe/terrain engine like Cesium) | Excellent via vector tiles | Basic hillshade/DEM-based terrain, not full 3D globe fidelity | Excellent, GPU vector-tile rendering, low memory | **Primary 2D map engine** — free (BSD-3), fork of pre-license-change Mapbox GL JS, no vendor lock-in |
| **Mapbox GL JS (v2+)** | Yes | 2.5D (buildings/terrain) | Excellent | Good | Excellent | Not recommended as default — proprietary license since Dec 2020, requires paid Mapbox subscription/token; avoid unless a specific Mapbox-only feature is required |
| **OpenLayers** | Yes (very mature) | No (2D only) | Good | No | Good, more CPU-bound than GL-based engines | Viable 2D fallback / GIS-heavy tooling, but no 3D story — not needed alongside MapLibre+Cesium |
| **Leaflet** | Yes (lightweight) | No | Poor at scale (DOM/Canvas markers don't scale to hundreds of live-updating entities without plugins) | No | Fine for light use, weak for hundreds of moving markers | Not recommended for the live fleet view; acceptable only for lightweight embedded/read-only widgets |
| **Google Maps Platform (JS API + 3D Tiles)** | Yes | Yes (Photorealistic 3D Tiles) | Good | Good (photorealistic, not flight-relevant bare-earth terrain) | Good | Not recommended as core engine — pay-as-you-go pricing with usage-based Enterprise SKU billing, and ToS **prohibits caching/pre-fetching Content** beyond narrow exceptions, which conflicts with an offline/degraded-connectivity requirement |
| **deck.gl** | Yes (as overlay) | Yes (as overlay, incl. on top of Cesium/MapLibre) | Excellent — purpose-built WebGL2 layers (ScatterplotLayer, IconLayer) for tens/hundreds of thousands of instanced points | N/A (not a terrain engine, composes with one) | Excellent for large instanced-point workloads; GPU-instanced rendering is the right tool specifically for "hundreds of continuously-updating entities" | **Recommended as the fleet-icon rendering layer**, composed on top of MapLibre (2D) and/or Cesium (3D) rather than replacing either |

**Reasoning behind the combination:** no single engine covers 2D, 3D/terrain, and hundreds-of-live-entities rendering optimally. Cesium is the only option here with a real globe/terrain pipeline; MapLibre is free and best-in-class for 2D vector rendering; deck.gl is purpose-built (GPU-instanced layers) for exactly the "hundreds of continuously-updating aircraft" rendering problem and is designed to compose with both. Licensing materially changed this space (Mapbox going proprietary in Dec 2020) — this is why MapLibre, not Mapbox GL JS, is the 2D default; Google Maps Platform's ToS no-caching clause is a genuine, current constraint, not an assumption, and it conflicts directly with the degraded-connectivity requirement, which is why it's excluded as the core engine despite strong photorealistic 3D Tiles support. All three (Cesium, MapLibre, deck.gl) are actively maintained open-source projects — Cesium (Apache 2.0, open-core with Cesium ion as the optional paid cloud service), MapLibre (BSD-3), and deck.gl (governed under the OpenJS Foundation's Open Visualization/vis.gl umbrella) — none require a per-seat or per-load commercial license for the client library itself. **What would change this:** if photorealistic building-level 3D context becomes a hard requirement and offline operation is dropped from scope, Google's 3D Tiles becomes worth reconsidering; if WebGPU-based rendering matures in deck.gl (currently work-in-progress, not production-ready as of 2026) it may eventually reduce the need to hand-tune WebGL primitive batching for very large fleets.

### Backend geospatial technology

| Concern | Library | Role |
|---|---|---|
| Spatial database + indexing | **PostGIS** (on PostgreSQL) | Authoritative store for geofences, mission routes, historical tracks; R-tree-based (GiST) spatial indexing for "which geofences does this point fall in," polygon intersection, nearest-neighbor queries at query-planner level |
| Geometry algorithms | **GEOS** | Underlies PostGIS's polygon operations (intersection, union, buffer, containment); also usable standalone in backend services for geofence math without a DB round-trip |
| Geodesy (ellipsoidal, not planar) | **GeographicLib** | High-precision geodesic distance/bearing/area on the WGS84 ellipsoid — required wherever "flat-earth" polygon math would introduce meaningful error (large geofences, long routes, high latitudes) |
| Coordinate reference system transforms | **PROJ** | Converting between WGS84, projected CRSs used by local mapping data, and any UTM zone needed for locally-planar computation |
| Raster/format I/O | **GDAL** | Reading/writing terrain, imagery, and geospatial file formats (GeoTIFF, DEM sources) feeding both the terrain pipeline and offline mission-planning imagery |
| Lightweight client-side geometry | **Turf.js** | In-browser convenience geometry (point-in-polygon preview, simple buffering) for *UI feedback only* — never authoritative; the backend recomputes and is the source of truth for any geofence/routing decision that gates a command |

**Recommendation:** PostGIS/GEOS/GeographicLib/PROJ form the authoritative backend geospatial stack; Turf.js is UI-convenience only, explicitly not trusted for enforcement, because client and server can disagree (different library, different precision, stale data) and only the server's decision may gate vehicle commands.

### Four distinct coordinate representations — do not conflate them

This system has four places coordinates live, and they are not interchangeable without an explicit, tested transform at each boundary:

1. **Storage representation** — what persists in PostGIS: WGS84 (lon/lat, EPSG:4326) geometry/geography columns for anything requiring geodesic correctness (geofences, routes), chosen deliberately over a planar projection because the fleet operates over ranges/latitudes where flat-earth assumptions break down.
2. **Computational (routing/geofencing) representation** — what GEOS/GeographicLib actually operate on. Polygon intersection and buffering in GEOS is planar by default; done naively on raw lon/lat it produces meaningfully wrong areas away from the equator. The computational layer must either use PostGIS's `geography` type (which does spherical/geodesic-aware math) or explicitly project into a locally-appropriate planar CRS (e.g., a UTM zone) via PROJ before running GEOS operations, then project back. This choice must be made deliberately per-operation, not assumed.
3. **Protocol representation** — what's transmitted over the wire between backend and frontend (and between vehicle adapters and the backend): a compact, versioned schema (e.g., WGS84 decimal degrees + altitude reference frame, explicitly tagged — MSL vs. AGL vs. ellipsoidal height is a recurring, easy-to-get-wrong distinction) with defined units and precision. This is not automatically identical to the storage schema (protocol favors compactness/update-rate efficiency; storage favors indexability and full geometry fidelity).
4. **Visualization coordinates** — what the renderer actually consumes: Cesium works natively in a 3D Cartesian ECEF-derived scene graph internally (converting from lon/lat/height at the API boundary); MapLibre/deck.gl work in Web Mercator-projected screen space. Neither is what routing math should be done in — Web Mercator distorts area and distance increasingly at higher latitudes, and using it for geofence containment logic would produce visibly wrong results near the poles or at scale.

**Principle:** every boundary between these four (DB ↔ compute, compute ↔ wire protocol, wire protocol ↔ renderer) is an explicit, tested conversion with defined units, CRS/datum, and altitude reference — never an implicit assumption that "it's all just lat/lon" or "it's all just XYZ."

---

---

## 25. Frontend Architecture

**Requirement.** Render a live map with hundreds of continuously-updating aircraft, driven by a WebSocket/event stream at potentially high update rates, with map-synchronized selection state, while remaining usable (in a clearly-marked stale/degraded mode) when connectivity drops — and while never treating what's in the browser as ground truth.

### Framework comparison

| Concern | React | Vue | Angular | Svelte |
|---|---|---|---|---|
| Real-time state at scale | Mature ecosystem for external-store patterns (Zustand/Redux) that bypass component-tree re-render cost — critical for high-frequency updates | Reactive primitives (refs) are naturally fine-grained but ecosystem for large-map/geospatial UIs is thinner | Zone.js change detection historically expensive at high update rates; signals (Angular 16+) close this gap but tooling/library maturity for this domain lags React | Compiles to fine-grained DOM updates with no virtual-DOM diff overhead — theoretically excellent for high-frequency small updates, but far fewer geospatial/mapping component libraries exist |
| Map/3D integration | Cesium and MapLibre are framework-agnostic imperative APIs; React's model (wrap an imperative library, avoid re-rendering the map itself, push updates into it via refs/effects) is the best-documented, most battle-tested pattern in the ecosystem | Workable, integration examples exist but are less common | Workable via directives/ElementRef, less common in this domain | Workable but least ecosystem precedent specifically for Cesium/deck.gl/MapLibre integration |
| List/entity virtualization | Rich, mature library support (react-window, TanStack Virtual) | Good (vue-virtual-scroller) | Good (CDK virtual scroll) | Adequate, smaller ecosystem |
| WebSocket subscription handling | Straightforward via hooks + external store subscription, decoupled from render | Straightforward via composables | Straightforward via RxJS (native fit, Angular's own idiom) | Straightforward via stores |
| Testing story | Very mature (Testing Library, broad community precedent) | Mature | Mature, most opinionated/batteries-included | Adequate, smaller ecosystem |
| Long-term maintainability | Largest talent pool, largest ecosystem of map/geo integrations, most prior art for exactly this domain (ops dashboards, real-time fleets) | Solid but smaller pool for this specific niche | Steepest learning curve, heaviest framework; defensible for large regulated orgs but heavier than needed here | Smallest talent pool; higher hiring risk for a long-lived ops-critical platform |

**Recommendation: React.** Not chosen for popularity in the abstract, but because the two hardest technical constraints here — (a) integrating imperative WebGL map engines (Cesium/MapLibre/deck.gl) without fighting a reactive rendering model, and (b) sourcing engineers and prior art for real-time, high-entity-count operational dashboards — are best served by React's ecosystem specifically. Svelte's compiled fine-grained reactivity is a legitimate technical argument for the pure "many small updates" problem, but the geospatial-integration ecosystem gap is a bigger risk than the render-cost delta, especially once virtualization and store-external-to-React patterns (below) already remove React's re-render cost from the hot path.

### State-management strategy — evaluated against the actual requirement, not popularity

The requirement is specific: state arriving from a WebSocket at potentially high frequency, for potentially hundreds of live entities, where map viewport/selection must stay synchronized, and where the framework's own re-render mechanism must not become the bottleneck.

- **Local component state (`useState`)**: fine for UI-only concerns (panel open/closed, form inputs). Wrong tool for fleet-wide telemetry — every update would need to funnel through component trees not designed for 10s-of-updates-per-second broadcast.
- **Redux (classic, action/reducer/single store)**: gives strong auditability and time-travel debugging, but the ceremony (action creators, normalized reducers) and its historical coupling to React's render cycle add friction for a high-frequency stream unless paired with selector-based subscription (Reselect) to avoid over-rendering. Usable, but heavier than needed here.
- **Zustand**: a minimal external store with selector-based subscriptions — components subscribe only to the slice of fleet state they render (e.g., one aircraft's position), so a telemetry update for vehicle #217 doesn't re-render the other 499 entities' components or the surrounding UI chrome. This directly matches the "hundreds of live entities, map-synchronized selection" requirement: cheap, granular, external to React's tree, easy to update from a WebSocket handler outside the component lifecycle. **Recommended as the default for live fleet/telemetry state.**
- **MobX**: similarly fine-grained (observable-based), a reasonable alternative to Zustand for the same reasons; the choice between the two is a lower-stakes implementation detail once the *architectural* decision (external, selector/observable-granular store, not context-based prop drilling or Redux-style full-tree dispatch) is made.
- **XState**: this system has explicit domain state machines (vehicle lifecycle: pre-arm → armed → airborne → RTL → landed; mission lifecycle; connectivity/link status). **XState is specifically justified here**, not as a general default but because those state machines already exist as a domain concept on the backend, and mirroring the *same states and transition names* client-side (as a read/UI-driving projection, not as the authority — see below) makes illegal UI states unrepresentable (e.g., showing a "land" button for a vehicle the backend has not reported as airborne) and gives the operator UI a direct, traceable mapping to backend-defined lifecycle rather than an ad hoc pile of booleans. Use it for per-vehicle/per-mission lifecycle UI state specifically, not as a wholesale replacement for the fleet-wide telemetry store.
- **Event-driven client state** (state built up by folding an event stream, à la a client-side event log): valuable when the backend already emits state *transitions* (not just snapshots) over the WebSocket, since it lets the client stay honest about *why* state changed and detect gaps (sequence-number discontinuities) rather than only ever seeing the latest value.
- **Server-state/data-fetching libraries (TanStack Query family)**: the right tool specifically for request/response, cache-with-invalidation data — mission history queries, fleet roster, past-flight analysis, configuration data. **Not** the right tool for the live WebSocket telemetry stream itself (that's push-based, high-frequency, and doesn't fit a request/cache/invalidate model), but essential alongside the live store for everything that *is* fetched on demand (historical analysis, non-real-time REST endpoints), so the two are complementary, not competing: TanStack Query owns "data I asked for and might need refreshed," Zustand/XState own "data pushed to me that represents current live/lifecycle state."

**Net recommendation:** Zustand (or MobX) as the external, selector-granular store for live fleet/telemetry state; XState for per-vehicle/per-mission lifecycle state specifically because the domain already has explicit state machines worth mirroring; TanStack Query for on-demand/historical server data. Redux is not excluded for cause, but nothing here needs its ceremony badly enough to prefer it over Zustand's lighter selector model given the update-frequency constraint.

### Frontend state is a projection, never the source of truth

This must be an explicit, enforced architectural principle, not an implicit assumption:

- The backend (mission/fleet orchestration service) is the sole authority on vehicle state, mission state, geofence status, and command outcomes. The frontend's copy of that state is a **read-optimized, possibly-stale projection** — built for fast rendering and interaction, not for correctness enforcement.
- **Mechanism that keeps it honest:**
  1. **Server-driven reconciliation** — the client never locally derives authoritative state transitions (e.g., "vehicle is now airborne") from its own guesses; it only reflects state the backend explicitly asserts, via the telemetry/event stream.
  2. **Versioned snapshots / sequence numbers** — every push carries a monotonic version or sequence number per entity, so the client can detect gaps or out-of-order delivery (relevant under degraded connectivity) and request a resync rather than silently rendering stale or inconsistent state.
  3. **One-way data flow with backend confirmation before optimistic UI is trusted** — when an operator issues a command (e.g., "reroute vehicle"), the UI may show an optimistic pending state immediately for responsiveness, but that state is visually distinct ("pending") until the backend acknowledges the command and/or the next telemetry update confirms the vehicle actually complied; the optimistic state is never promoted to "confirmed" by client-side logic alone.
  4. **Explicit staleness signaling** — under degraded connectivity, the UI must positively indicate "last known state as of Ts, link degraded," rather than silently continuing to render the last snapshot as if it were current. This is a UX requirement that falls directly out of the architectural principle: since frontend state can be stale, the UI is obligated to say so.
- **Why this matters concretely for this system:** any command that would be unsafe if issued against wrong assumptions (arm, geofence override, RTL) must be gated by a *fresh* server round-trip/confirmation, never by client-cached state alone — the frontend can suggest and preview, but enforcement of "is this action currently valid" is a backend decision, checked at execution time, not trusted from whatever the client last rendered.

---

## 26. API Architecture

**Requirement.** Different API consumers (browser console, internal services, external integrators, auditors) need different interaction shapes across UAV configuration, mission CRUD, route calculation, validation, simulation control, commands, telemetry, administration, and audit — each mapped below rather than forced onto one style.

**Mapping and reasoning.**

| Concern | Style | Why |
|---|---|---|
| UAV configuration, mission CRUD, admin, audit queries | REST | Clear resource lifecycle, cacheable, universally tooled |
| Rich composite console views (mission + route + vehicle + geofence in one call) | GraphQL (optional, console-BFF only) | Avoids REST over/under-fetching for a nested read-heavy UI; not adopted system-wide |
| Route calculation | REST job pattern (`202 Accepted` + job resource), gRPC internally | Often multi-second for large fleets — must not hold an HTTP connection open; GraphQL's query-shaping strength doesn't help a compute job |
| Validation (geofence/mission checks) | REST, synchronous | Fast enough to be request/response; often embedded in the mission-save call |
| Simulation control | REST for start/stop/pause actions; WebSocket for status/log streaming | Discrete state transitions plus a live stream, not one shape |
| Commands (arm/disarm/takeoff/land/RTL) | REST to issue (idempotent), WebSocket/SSE for ack/status stream, gRPC internally to the vehicle-link service | Issuing is a state-changing action; the result is a stream |
| Telemetry | WebSocket (browser), gRPC streaming or NATS internally | Polling over REST is wasteful; GraphQL subscriptions add resolver overhead per message that raw WebSocket avoids at high frequency |
| Domain events (mission-state-changed, geofence-breach) | Event-driven (AsyncAPI-described, NATS/JetStream-backed) | Multiple internal/external consumers reacting asynchronously, not a direct user-facing surface |

GraphQL is deliberately **not** recommended as a system-wide API style: it adds a resolver/N+1 risk layer, is less CDN/cache-friendly than REST, and its subscription model is a worse fit than raw WebSocket for high-frequency telemetry. Its legitimate use is narrow and targeted — the console's read-heavy composite views and possibly ad hoc audit-log querying — as an optional addition at the BFF layer, not a requirement.

**Versioning strategy.** Three approaches compared:

- **URI versioning** (`/v1/missions`) — simplest, most cache/proxy-friendly, most visible in logs and browser devtools, but couples clients to a hard cutover and risks route sprawl if overused.
- **Header versioning** (`Accept: application/vnd.system.v2+json`) — "purer" REST, keeps URIs stable across versions, but is harder to debug casually (invisible to a quick `curl`/browser inspection) and less proxy/CDN-aware by default.
- **Schema evolution with backward compatibility** — additive-only changes (new optional fields, no field renumbering/removal), enforced by CI breaking-change checks — the native model for protobuf/gRPC contracts and event payloads, where no version bump is needed for compatible changes.

**Recommendation:** a hybrid — major-only URI versioning (`/v1`) for externally/browser-consumed REST resources (operational simplicity, universal tooling support), schema-evolution-with-backward-compatibility as the day-to-day mechanism within a major version and as the default for all internal gRPC and event contracts (mirroring MAVLink's own additive-extension model), and header versioning available as an opt-in for integrators who want finer control but not mandated system-wide. **What would change this:** an API consumed primarily by sophisticated external integrators (rather than the in-house browser console) would tip the balance toward header versioning as primary, since those clients are more likely to automate content negotiation.

**Idempotency, error semantics, pagination, subscriptions, auth.**

- **Idempotency:** state-changing calls with real-world effect (issuing a vehicle command, creating a mission) must accept a client-supplied idempotency key, with the server storing and replaying the original result on retry — this is a safety requirement, not just a data-consistency nicety, because degraded connectivity will cause client-side retries and a double-issued arm/takeoff command is a genuine hazard.
- **Error semantics:** REST uses structured, machine-readable error bodies (RFC 7807 problem-details style) rather than relying on HTTP status alone; gRPC uses standard gRPC status codes plus `google.rpc.Status`/error-details rather than encoding errors in the payload; WebSocket/event-driven channels need explicit typed error/nack messages since there is no HTTP status to lean on. A single shared error-code catalog should span all three so the console renders one consistent error experience regardless of backend path.
- **Pagination:** cursor-based (opaque continuation token) for mission lists, telemetry history, and audit logs — these are append-heavy, time-ordered datasets where offset pagination degrades and produces inconsistent pages under concurrent writes; a GraphQL console-BFF should use the Relay-style cursor connection pattern for consistency with the REST cursor approach.
- **Subscriptions:** WebSocket is the system's one general-purpose live-update mechanism for the browser; if a GraphQL BFF layer is added, its subscriptions should be a thin wrapper over the same underlying stream rather than a second independent delivery pipeline.
- **Authentication threading:** REST/GraphQL use OAuth2/OIDC-issued bearer tokens in the `Authorization` header. WebSockets cannot set arbitrary headers on the browser's native upgrade request, so the recommended pattern is connect-then-authenticate: open the connection, immediately send an auth frame with the bearer token, and have the server reject further messages until validated — this avoids leaking tokens into logged URLs/query strings. gRPC uses metadata-carried bearer tokens or mTLS for service-to-service calls. NATS uses NKey/JWT-based auth at the connection level, scoped per-subject, and is authenticated only by internal services acting as themselves — never directly by a browser user.

---

## 27. Reliability and Failure Architecture

**Table A — Detection, containment, recovery, user-visible behavior**

| Failure mode | Detection | Containment | Recovery procedure | User-visible behavior |
|---|---|---|---|---|
| UAV disconnect | Heartbeat/telemetry timeout per UAV (bounded staleness window) | Freeze last-known state; block new non-emergency commands | Auto-reconnect on link return; state reconciliation pass before re-enabling commands | UAV marked "link lost" with time-since-last-contact; commanding disabled except RTL/abort |
| Intermittent connectivity | Elevated jitter/loss rate or flap count over a rolling window | Switch UAV to degraded-link mode (reduced command types, increased ack timeouts) | Hysteresis-based exit from degraded mode after sustained stability | "Unstable link" indicator distinct from "disconnected" |
| Backend restart | Process supervisor/orchestrator liveness signal | In-flight commands persisted before ack, not only in memory | Reload persisted in-flight command/mission state on boot; resume tracking, don't re-issue blindly | Brief "reconnecting" banner; no duplicate commands sent |
| Database outage | Connection pool errors/health-check failures | Backend enters read-only-if-possible degraded mode; reject writes that can't be durably recorded | Reconnect with backoff; replay any write-ahead buffer | Write actions blocked with explicit error, not silently queued |
| Broker outage | Publish/consume failures, consumer lag alarms | Producers buffer bounded and fail loudly past capacity | Reconnect; resume consumer offsets; reconcile any gap | Telemetry feed shows "delayed" state, not a false "current" reading |
| Network partition | Cross-segment heartbeat failure | Single authoritative command path per UAV | No dual-command authority on reunification; reconcile command history before resuming | Isolated side sees explicit "no command authority," not a false-normal UI |
| Delayed messages | Message age exceeds threshold | Age-stamped messages past threshold treated as stale, not applied blindly | Discard or re-request depending on message class | Telemetry/ack shown with explicit lag, or withheld if stale |
| Duplicated messages | Idempotency key/message ID already seen | De-duplicate at consumer before side effects apply | No-op on duplicate; ack the duplicate without re-executing | No visible change; duplicate commands never double-fire |
| Reordered messages | Monotonic per-UAV sequence number | Apply-in-order buffer with bounded reorder window | Reorder buffer resequences within window; otherwise treated as gap | Telemetry timeline stays causally consistent |
| Stale telemetry | Per-field/per-packet staleness bound vs current time | Non-emergency commands requiring fresh state blocked while stale | Cleared once fresh telemetry resumes | Values greyed out/flagged "stale," never shown as live |
| Operator disconnect | WebSocket/session heartbeat timeout | Mission and any accepted commands continue; no orphaned in-flight command | Session resume on reconnect; state resynced, not replayed | Other operators see "operator X disconnected," mission continues |
| Service restart (non-backend) | Orchestrator liveness/readiness probes | Requests to restarting service fail fast with a defined error | Reintroduced to load balancing only after readiness probe passes | Caller shows "service unavailable, retrying" |
| Partial multi-UAV command execution | Per-UAV ack tracking against the fleet command's UAV set | Each UAV's outcome tracked independently — never one pass/fail | Retry only the failed subset, respecting per-UAV idempotency | Fleet command result shown per-UAV (4/5 succeeded, UAV-3 failed: reason) |
| Failed command | Explicit rejection or ack timeout | No automatic blind retry of state-changing commands | Present operator with failure reason and next-step options | Clear failure surfaced immediately, not silently retried |
| Failed route calculation | Routing service error or timeout | Mission remains in prior valid state; no partial/garbage route accepted | Operator can retry with same or adjusted inputs | Explicit "route calculation failed," never a silently empty/degenerate path |
| Simulator crash | Process supervisor liveness | Missions on that simulator instance marked degraded, not silently frozen as if live | Restart simulator; resume from last checkpoint if supported, else mark mission invalid | Clear "simulation lost" state, distinguished from a real-vehicle disconnect |

**Table B — State reconciliation, audit, retry policy**

| Failure mode | State-reconciliation approach | Audit record requirement | Retry policy |
|---|---|---|---|
| UAV disconnect | On reconnect, treat vehicle-reported state as ground truth; diff against last-known state before resuming command eligibility | Disconnect/reconnect timestamps, duration, state diff | No automatic command retry across a disconnect boundary — in-flight commands resolve to "unknown outcome," never silently resent |
| Intermittent connectivity | Track flap history; require stability window before trusting state fully | Every mode transition logged with trigger | Backoff-based reconnect only; command retries follow idempotency rules |
| Backend restart | Reload durable command/mission ledger; reconcile against freshly-fetched UAV state | Restart event, recovery duration, count of in-flight items reconciled | Idempotent commands only may be safely replayed; non-idempotent ones need explicit re-authorization |
| Database outage | Reconcile any buffered writes on recovery against actual DB state | Outage window, data-loss risk assessment logged | Bounded exponential backoff; writes never silently dropped without an error surfaced |
| Broker outage | Reconcile consumer offset gaps; explicitly mark any un-replayable gap | Outage window and estimated message-gap size | Backoff reconnect; producers must not silently drop past buffer capacity |
| Network partition | Command-authority handoff protocol on reunification | Partition start/end, which side retained authority, conflict resolution | No blind retry across a partition; every command re-validated post-reunification |
| Delayed messages | Age-aware application logic; delayed commands past a safety threshold rejected | Delay magnitude logged per message class | Retry only for idempotent read/telemetry classes; never for state-changing commands beyond validity window |
| Duplicated messages | Dedup ledger keyed by idempotency key | Duplicate detection logged | Retries reuse the same idempotency key — core enabling mechanism for safe retries |
| Reordered messages | Sequence-number gap detection triggers explicit resync | Reorder/gap events logged with sequence numbers | Gap-triggered resync request, not blind retransmission |
| Stale telemetry | Staleness bound enforced before downstream logic trusts a value | Staleness threshold breaches logged per UAV/field | N/A (telemetry is push, not retried) |
| Operator disconnect | Mission-side state authoritative; operator's local UI state discarded/rehydrated on reconnect | Session start/end, mission actions before disconnect | N/A — full state pull, not delta replay |
| Service restart | Idempotent request handling so retried calls are safe | Restart event and readiness-probe timing | Caller-side retry with backoff |
| Partial multi-UAV command execution | Fleet command reconciled to per-UAV terminal states before "closed" | Full per-UAV outcome ledger under one fleet-command ID | Only failed subset retried, each with its own idempotency key |
| Failed command | Marked terminal-failed in the ledger, never left ambiguous | Failure reason, state at time of failure | No automatic retry for state-changing commands; operator-initiated retry re-runs full validation |
| Failed route calculation | No mission state change occurs on route failure | Failure logged with input snapshot | Operator-triggered retry only; automatic retry only for transient causes, bounded attempts |
| Simulator crash | Mission state marked "simulation interrupted," not silently continued | Crash time, last checkpoint, mission ID affected | Restart is not a "retry" — mission must be explicitly resumed or aborted |

**Safety-relevant deep dives**

*UAV disconnect* is the highest-consequence failure mode because the ground segment losing contact does not mean the aircraft stops flying. **[Engineering judgment]** the correct stance is that loss-of-link behavior must be primarily a vehicle-side autopilot failsafe (RTL/hold, pre-configured), not something the GCS can promise to fix by "detecting" faster — detection only controls what the ground segment does, not the aircraft. Designing as if faster GCS-side detection solves link loss is a documented anti-pattern worth flagging.

*Partial multi-UAV command execution* cannot be an atomic transaction, because the "resource" is physical aircraft that cannot be rolled back once a command executes. Model fleet commands as a saga: one fleet-command ID fanning into N independently-tracked per-UAV commands, each idempotent and independently retryable.

*Duplicated and reordered messages* are expected, not exceptional, given UAV link connectivity profiles and at-least-once delivery brokers. The enabling mechanism: every state-changing command carries a caller-supplied idempotency key and per-UAV monotonic sequence number, and the receiver is a pure function of (current state, idempotency key). **[Recommendation]** this is why "don't assume every command can be safely retried blindly" is architecturally load-bearing — retries are safe only because idempotency is designed in from the start.

*Network partition* is the mode most likely to produce a genuinely dangerous outcome if mishandled: two ground-segment instances both believing they hold command authority over the same UAV. The containment control is a single authoritative command path per UAV at all times, with explicit handoff/reconciliation on reunification rather than "last write wins."

---

## 28. Reconnection and State Reconciliation

Reconnection is treated as "which state is authoritative right now, and what changed while we were apart" — a reconciliation problem, not a "resume the socket" problem **[R]**.

### UAV reconnect

- On link re-establishment, the owning actor/session does **not** assume continuity. It requests a fresh state snapshot (current mode, position, armed state, active mission binding) rather than trusting its pre-disconnect cache.
- Any commands that were `Pending`/`Dispatched` at disconnect time are re-validated against the fresh snapshot before being resent — a command formed against pre-disconnect state (e.g., "proceed to waypoint 4") may be nonsensical if the aircraft failsafed to RTL while offline. Stale ones are discarded with an operator-visible reason, not blindly replayed.
- The UAV's own sequence numbers resume from whatever the aircraft reports; a gap in sequence numbers across the disconnect window is expected and is not itself an error — it's a signal that intervening telemetry was lost, which should be reflected in the UI (e.g., a "data gap" marker on the trail) rather than silently smoothed over.

### Operator/browser client reconnect

- The client is explicitly never ground truth **[R, core requirement]**. On reconnect, the client sends the last sequence/version it holds per subscribed aggregate (mission version, aircraft state sequence).
- Server decides the resync strategy: replay events since that sequence if within the retention/replay window; otherwise issue a full snapshot and discard the client's assumption of continuity.
- Any client-local optimistic edit that hasn't been acked (e.g., a dragged waypoint not yet confirmed) is held as `pending-local` and reconciled against the server's authoritative version on reconnect: if the server version advanced compatibly, the pending edit can be replayed against the new base; if it advanced incompatibly (someone else edited the same waypoint), the client must show an explicit conflict rather than silently overwriting or silently discarding — this is the concrete mechanism that guarantees the client can't treat its cache as truth.

### Backend service reconnect

- A Command Execution worker/service restarting recovers in-flight command state entirely from the durable command log (this is why write-ahead persistence before dispatch, established in Command Architecture, is load-bearing here) — nothing is held only in memory that matters for correctness.
- Broker/queue consumer offsets (or the equivalent durable cursor if using the DB-backed queue pattern) are resumed from the last committed position; idempotent handling (Command Architecture's idempotency keys) makes redelivery on resume safe rather than requiring exactly-once infra guarantees.

### Broker reconnect

- Durable consumer groups/offsets (the pattern used by both Kafka-style and NATS JetStream-style brokers) ensure a reconnecting consumer resumes from its last acked position rather than from "now," so events during the outage aren't silently skipped.
- Because true exactly-once delivery isn't achievable end-to-end (see Command Architecture), every consumer on the broker must already be idempotent — broker reconnect then becomes a non-event operationally: redelivered messages are simply deduplicated the same way a retried command would be.

### Conflict resolution policy

Default is **server-wins with explicit surfacing**, never silent client-wins: if a client's cached/pending view disagrees with the server's authoritative state at reconciliation time, the server's state is applied and the disagreement is presented to the operator as a conflict to resolve (e.g., "your waypoint edit was based on an older mission version — reapply / discard / review changes"), never merged automatically and never dropped without notice. **[OQ]** For a small number of clearly-additive cases (e.g., non-overlapping edits to independent mission fields) an auto-merge could be safe and would reduce operator friction — this is a candidate refinement once real usage data shows how often conflicts actually occur, not a day-one requirement.

---

### Sources consulted (per this cluster's own verification pass)
- Command Protocol | MAVLink Guide (mavlink.io) — COMMAND_ACK/confirmation-field retry semantics
- NATS JetStream docs — at-least-once + dedup-based "exactly-once" model
- PostgreSQL 18 documentation §13.2 Transaction Isolation — serializable snapshot isolation
- HashiCorp/Nomad BSL 1.1 licensing and IBM acquisition status

---

## 29. Concurrency Model

### Decision matrix — mechanism per risk

| Risk | Best-fit mechanism | Why |
|---|---|---|
| Two operators command the same aircraft simultaneously | Actor isolation (per-aircraft mailbox serializes all commands to one link) | Guarantees ordering without lock contention; a lock would still need something like a mailbox underneath it, so use the primitive directly. |
| Multiple systems modify the same mission (operator edit vs. auto-replanner) | Optimistic concurrency (version/CAS) | Conflicts are rare relative to reads; pessimistic locking a mission aggregate for the duration of an edit session would block legitimate concurrent read/telemetry-driven UI updates. |
| Simultaneous route updates | Optimistic concurrency + regenerate-and-replace (never partial-merge two route computations) | Route generation is a pure recompute; merging two partial routes is unsafe, so CAS-reject-and-retry is simpler and safer than merge logic. |
| Parallel operations across different UAVs | No explicit mechanism needed — actor-per-aircraft gives natural, lock-free parallelism | Aggregates are disjoint by aircraft ID; enforcing isolation at the partition key removes the need for a global lock. |
| Concurrent telemetry updates for one aircraft | Single-writer partition (partition ingestion by aircraft ID) + monotonic sequence number, last-value-wins | Telemetry is high-frequency and superseded by definition; locking would add latency with no correctness benefit — ordering via sequence number is sufficient. |
| Background routing job vs. manual plan edit | Pessimistic short-lived "planning lock" with an enforced expiry | A replanning job can run for seconds; an operator editing waypoints underneath it mid-computation produces a nonsensical result. A time-boxed lock (not indefinite) prevents both the conflict and the classic "orphaned lock" failure mode. |
| Mission execution races (e.g., WaypointReached event vs. manual SkipWaypoint racing) | Transactional update: read-check-write of the mission aggregate inside one DB transaction, guarded by the version column | Both triggers attempt the same state transition; whichever transaction commits first wins, the other gets a version conflict and re-evaluates against the new state rather than blindly reapplying. |
| Duplicate task execution (retried job/message re-running a side effect) | Idempotency key + dedup constraint, prefer natural idempotency (upserts) over relying on "exactly-once" infrastructure | Consistent with the Command Architecture semantics — infrastructure-level exactly-once claims are not sufficient on their own. |

### Mechanism comparison

| Mechanism | Contention behavior | Failure mode if misused | Complexity | Best domain fit here |
|---|---|---|---|---|
| Pessimistic lock (DB row lock / distributed lock) | Blocks concurrent writers until released | Deadlock or orphaned lock if not time-boxed | Medium | Short, well-bounded exclusive operations (replanning) |
| Optimistic concurrency (version/CAS) | No blocking; conflicting writer retries or surfaces conflict | Livelock under very high contention (rare here — mission/route edits are human-paced) | Low–medium | Aggregate updates with low write contention (missions, routes) |
| Actor isolation | Serializes by construction within a partition; no contention across partitions | A slow/stuck actor blocks only its own aircraft, not the fleet, if implemented correctly | Medium | Per-aircraft command and link-session state |
| Transactional update (single DB transaction, no extra primitive) | DB engine's native isolation handles it | Requires the right isolation level (e.g., PostgreSQL's serializable snapshot isolation) or subtle anomalies slip through | Low | State-transition application inside a single aggregate |

### Invariants that must never be violated

1. A mission's target aircraft set is immutable once the mission is Active, except through an explicit, audited `ReassignAircraft` command that produces a new mission version — it is never mutated in place.
2. A given mission-lifecycle or UAV-lifecycle transition is applied at most once per transition attempt (idempotency key + version check), even under retry or duplicate event delivery.
3. At most one command may be "in flight" (dispatched, awaiting ack) to a given aircraft on its primary command channel at a time, unless the link protocol explicitly supports pipelining — this is what the actor mailbox enforces.
4. A mission aggregate has exactly one authoritative lifecycle state at any instant — never represented as two rows or two conflicting cached values that both claim authority.
5. Telemetry sequence numbers are monotonic per aircraft per session; a lower or duplicate sequence number is dropped, never merged into current state.
6. An aircraft is the execution target of at most one Active mission at a time.
7. A command's authorization is evaluated at dispatch time, not solely at creation time, so a permission or geofence change between creation and dispatch cannot let a now-invalid command through.

---

---

## 30. Observability Architecture

**Tool evaluation**

| Tool | Role | Current status (2026) | Fit for this domain |
|---|---|---|---|
| OpenTelemetry | Instrumentation/collection standard | Graduated CNCF project (May 2026); all three signals stable in spec, stable across major SDKs early 2026 though maturity varies by language (logs stable in Java/.NET/C++/PHP, still Beta/Development in Go/Rust/Python/JS mid-2026) | Recommended as the instrumentation standard — vendor-neutral. Verify per-language log-signal maturity before depending on it. |
| Prometheus | Metrics storage/query | Mature, CNCF-graduated, pull-based | Strong fit for core gauges/counters (active UAVs, queue depth, telemetry rate) |
| Grafana | Dashboards/visualization/alerting | Mature, de facto standard alongside Prometheus | Recommended for operator-facing and engineering dashboards |
| Loki | Log aggregation | Mature, label-indexed, Grafana-native | Good fit for high-volume operational logs where cost matters more than rich search |
| Elasticsearch/OpenSearch | Log/search store | Elasticsearch relicensed away from open source in 2021 (OpenSearch fork, Apache-2.0); both actively maintained 2026 under different licenses | Better fit than Loki for the **audit trail specifically** — full-text/structured search across command history is a compliance requirement |
| Jaeger | Distributed tracing backend | Jaeger v2 (Nov 2024) built as an OpenTelemetry Collector distribution, accepts OTLP natively; Jaeger v1 EOL Dec 31, 2025 | Recommended tracing backend; build on v2 given v1 is EOL |
| Managed platforms (Grafana Cloud, Datadog, Honeycomb, New Relic) | Hosted observability | Actively maintained | Useful for cross-site fleet-wide aggregation, but should not be the only path for local operational visibility during degraded/disconnected connectivity |

**Recommendation:** self-hosted OpenTelemetry-instrumented stack (Prometheus + Grafana + Loki + Jaeger v2) as the primary, always-available observability path co-located with the backend; OpenSearch/Elasticsearch for the audit-log store specifically; optional forwarding to a managed platform for multi-site fleet rollups when connectivity allows. **What would change this**: a single-site, always-connected cloud-only deployment (no field/edge operation) would make a managed platform far more attractive.

**Domain-specific metrics**: `command_dispatch_latency_seconds` (p50/p95/p99), `command_ack_latency_seconds`, `telemetry_ingest_rate` and `telemetry_staleness_seconds` (per UAV), `route_calculation_duration_seconds`, `active_uav_count`, `active_mission_count`, `state_transition_failure_total` (labeled by from-state/to-state/reason), `command_queue_depth` (per UAV and per broker topic), `geofence_violation_total`, `emergency_command_total` (should sit near zero; spikes are an alert signal), `websocket_connected_operators`.

**Structured log fields and justification**

| Field | Justification |
|---|---|
| correlation_id | Ties one operator action through API → mission service → routing → dispatch → ack → telemetry across async/broker boundaries |
| uav_id | Every command/telemetry event is physically scoped to one aircraft |
| mission_id | Required to reconstruct "what was this aircraft doing" during an incident |
| command_id | Distinct from correlation_id — one action can fan out to N per-UAV commands; each needs independent ack/audit tracking and is the idempotency key |
| event_id | Deduplicate logs when at-least-once pipelines reprocess the same event |
| timestamp (high-res, UTC) | Causal ordering and timeline reconstruction — reordering is an explicit expected failure mode |
| component/service | Localizes the fault in a multi-service architecture |
| severity | Drives alert routing and distinguishes expected vs. safety-relevant conditions |

**End-to-end tracing** spans: operator UI action → API request → mission operation → routing calculation → command dispatch → transport to UAV → acknowledgement → telemetry propagation back. Trace context (W3C `traceparent`) propagated through message headers across the broker boundary; across the actual vehicle-link boundary, correlation is achieved by embedding `command_id` in the wire protocol and re-joining the trace on the ack/telemetry return path. **[Assumption]** this assumes the vehicle-link protocol has a spare field for a correlation token; if not, correlation must be inferred from timing + sequence number.

**Audit records** are distinct from logs/traces — not sampled, not rotated on the same schedule, ideally tamper-evident (hash-chained records or append-only/WORM storage). Required audit events: authentication events, every authorization decision on a command (including which path — normal or emergency-bypass — authorized it), every command issued with full context, mission create/modify/delete, geofence/no-fly-zone changes, RBAC/permission changes, account/credential changes. Logs answer "what happened technically"; audit records answer "who was allowed to do what, and is that provable later."

---

## 31. Security Architecture

```mermaid
flowchart TB
    subgraph B1["Boundary 1 — untrusted client"]
        Browser["Operator Browser\nassumed compromisable"]
    end
    subgraph B6["Boundary 6 — identity"]
        IDP["Identity Provider\nOIDC/SSO"]
        MFA["MFA / step-up auth\n(privileged commands, §32)"]
        IDP --- MFA
    end
    subgraph B2["Boundary 2 — mutually-trusted mesh, mTLS via SPIFFE/SPIRE\nper-service short-lived identities"]
        direction TB
        Core["Core API"]
        CE["Command Execution\n(actor per vehicle)"]
        TG["Telemetry Ingestion Gateway"]
        RP["Route Planning workers"]
        AUDIT["Audit / Logging sink\n(append-only, tamper-evident)"]
        Core <-->|mTLS| CE
        Core <-->|mTLS| TG
        Core <-->|mTLS| RP
        Core -.append-only.-> AUDIT
        CE -.append-only.-> AUDIT
    end
    subgraph B3["Boundary 3 — distinctly-scoped peer"]
        Sim["Simulator\nseparate non-production CA —\ncan never authenticate as a real UAV"]
    end
    subgraph B4["Boundary 4 — highest consequence"]
        UAVR["Real UAV\nprotocol-native command signing,\nper-vehicle keys"]
    end
    subgraph B5["Boundary 5 — outbound-only, egress-filtered"]
        MAP["Map / Imagery provider"]
        WX["Weather provider"]
        AIR["Airspace data provider"]
    end

    Browser -->|TLS 1.3, bearer token,\nCSRF protection| Core
    Core <-->|authenticate| IDP
    CE <-->|scoped, non-prod identity| Sim
    CE -->|signed commands,\nidempotency key| UAVR
    UAVR -->|telemetry| TG
    Core -->|read-only, never authoritative| MAP
    RP -->|read-only, cost input| WX
    RP -->|read-only, constraint input| AIR

    classDef untrusted fill:#FBE9E7,stroke:#B23A2E,stroke-width:1.5px;
    classDef mesh fill:#EEF2F8,stroke:#1F3B57,stroke-width:1px;
    classDef highconseq fill:#FBE9E7,stroke:#B23A2E,stroke-width:2px;
    classDef scoped fill:#F3EEF5,stroke:#2E5A85,stroke-width:1px;
    class Browser untrusted;
    class Core,CE,TG,RP,AUDIT mesh;
    class UAVR highconseq;
    class Sim scoped;
```

**Trust-boundary model** (six boundaries):

1. **Browser ↔ Backend** — untrusted client, TLS 1.3, bearer/session token auth, CSRF protection, strict input validation; browser assumed compromisable.
2. **Backend ↔ Internal services** — mutually-trusted internal mesh, not implicitly trusted with each other's full privilege; mTLS using per-service short-lived identities.
3. **Backend/Command-dispatch ↔ Simulator** — the simulator speaks the same UAV-facing protocol as a real vehicle but is a distinctly-scoped peer: simulated UAV identities issued from a clearly separate, non-production CA so a simulated aircraft can never be authenticated as or mistaken for a real one.
4. **Command-dispatch ↔ UAV** — the highest-consequence boundary; authenticated/encrypted at the protocol level appropriate to the link (full mTLS may not be feasible over constrained/low-bandwidth radio, so protocol-native command signing with per-vehicle keys is the realistic mechanism — **[assumption]**, dependent on the specific link/radio technology chosen).
5. **Backend ↔ External providers** (maps, weather, ADS-B/airspace, NOTAMs) — outbound-only, egress-filtered; never granted a path back into the command path.
6. **Operator identity provider ↔ Backend** — OIDC/SSO trust boundary for authentication, separate from authorization decisions inside the backend.

**Core controls**

- **AuthN**: OIDC/SSO; short-lived access tokens with refresh; MFA required for any role capable of issuing commands.
- **RBAC**: scoped per-mission and per-UAV, not global — a Pilot role granted on Mission A must not implicitly carry command rights on UAVs in Mission B.
- **Service identity**: SPIFFE/SPIRE-issued short-lived X.509-SVIDs for every internal service. **[Fact, verified]** SPIFFE/SPIRE has substantial real-world 2026 adoption (Istio uses SPIFFE for service identity; SPIRE integrations ship in AWS App Mesh; commercial support via Tetrate/HPE), enabling internal mTLS without static shared secrets or manual rotation.
- **TLS/mTLS**: TLS 1.3 browser↔backend; mTLS via SPIFFE identities internally; protocol-native authenticated/encrypted channel for the UAV link.
- **Secrets management**: centralized secrets manager (Vault or equivalent cloud KMS-backed store) issuing dynamic, short-lived credentials for DB/broker access; no secrets in config files or images.
- **Key management**: per-UAV command-signing keys, rotated on schedule and immediately on suspected compromise; root key material held in an HSM/cloud KMS, never touching the browser or operator client.
- **Network isolation**: segmented networks (operator-facing, backend/service-mesh, UAV-link) with default-deny between segments and egress-only rules for external calls.
- **Rate limiting**: command-issuing endpoints get their own, tighter rate limits than generic API rate limiting, plus server-enforced per-UAV command cooldowns.
- **API security**: schema validation at every service boundary, output encoding, CSRF protection.
- **UAV identity & certificate management**: every UAV (real or simulated) enrolled with a unique cryptographic identity at provisioning; certificates rotated/renewed and checked against a revocation list before any command is dispatched.
- **Command authorization** is its own control layer distinct from RBAC — a role check is necessary but not sufficient; the specific command against the specific UAV/mission context must be separately authorized (full treatment in Safety section).

**Compromised operator account — blast radius, explicitly**

Bounded, in order of effectiveness: (1) **RBAC scoping** — attacker inherits only that operator's mission/UAV scope, not the whole fleet; (2) **Command cooldowns and rate limits** — bound burst damage; (3) **Step-up confirmation on high-consequence actions** (arm, takeoff, payload release, geofence override) — a stolen bearer token alone is insufficient; for the most consequential, a second approver (two-person rule); (4) **Full audit attribution** — every command bound to the issuing operator identity, making compromise detectable and forensically attributable; (5) **Session revocation** — short-lived tokens plus an explicit kill-switch to invalidate all active sessions.

What does **not** bound it: if the compromised account holds Admin or Safety-Officer privileges, blast radius is materially larger, since that role can change RBAC policy or approve its own escalations. **[Recommendation]** never let one role be both "can command aircraft" and "can change who can command aircraft"; use just-in-time elevation for admin actions rather than standing admin grants — the single highest-leverage control against the worst-case compromise scenario.

---

## 32. Safety and Command Authorization

Command handling is five distinct architectural stages — collapsing them into one "send command" step is exactly the failure this section exists to prevent.

| Stage | Responsibility | Distinct failure modes | Primary controls |
|---|---|---|---|
| **Transport** | Move command bytes from backend to UAV | Loss, corruption, duplication, reordering | Sequence numbers, signing/checksums, idempotency keys, dedup on retransmit |
| **Authorization** | Decide whether this operator/session is allowed to issue *this* command against *this* UAV/mission | Stale permissions, privilege escalation, missing per-mission/per-UAV scoping | RBAC with fine-grained scoping, step-up auth for high-consequence commands, two-person rule for the most critical |
| **Validation** | Decide whether the command is physically/logically executable given current known state | Validating against stale state, race between concurrent commands, an impossible command reaching the vehicle | Freshness-bounded telemetry check, mission-state-machine legality check, geofence/no-fly check, command-conflict detection |
| **Execution** | The autopilot actually carries out the command | Partial execution, autopilot-side rejection, environmental interference | Vehicle-side safety checks as the true last line of defense, server-enforced cooldowns |
| **Acknowledgement** | Close the loop so operator and system know what happened | Loss of the ack itself, ack/telemetry mismatch | Ack timeout plus independent telemetry cross-check; "no ack" modeled as its own **unknown outcome** state, never coerced into success or failure |

**Pre-command/mission-state/UAV-state validation**: before authorization even happens, the mission must be in a state where the command is meaningful, and UAV state used for the check must be no older than an explicit staleness bound tied to `telemetry_staleness_seconds`. Past that bound, only RTL/emergency-class commands remain eligible.

**Safety constraints** (geofence, altitude ceiling, no-fly zones, inter-UAV separation, fuel/battery reserve) enforced **twice, redundantly**: server-side before dispatch, and independently on the vehicle autopilot itself. **[Recommendation]** deliberate defense-in-depth — a compromised or buggy GCS component must not be a single point of failure for physical safety limits.

**Command cooldowns** are server-authoritative, per-UAV, per-command-class minimum intervals — not client-enforced-only.

**Emergency-command handling**: **[Recommendation]** emergency-class commands (abort, RTL, terminate) get a dedicated high-priority transport lane and bypass *latency-relevant* soft checks (queue position, throttling, non-essential step-up friction). They must **not** bypass: (a) identity/authority checks — still must come from an operator who holds authority over that UAV, or the fast path is an unauthenticated backdoor; (b) physically-informed safety checks that would make the emergency action itself dangerous — validation still runs, on a tighter time budget with a narrower rule set tuned for the emergency case. The line: skip friction, never skip authority or physics.

**Operator confirmation for high-consequence actions**: explicit two-step confirmation showing the concrete consequence for arm, takeoff, payload actions, geofence override, mission deletion during active flight; step-up re-authentication for the most consequential subset.

**Impossible-command rejection**: commands physically/logically impossible given current state rejected before ever reaching the vehicle — waypoint outside geofence, "land" while already landed, an illegal mode transition, an altitude below terrain, airspeed beyond the airframe's commandable envelope. **[Recommendation]** this validation must reference the *same* versioned state-machine definition that drives which actions the UI even offers, so UI and backend cannot silently drift apart.

**Command conflict handling**: two contradictory in-flight commands resolved via a per-UAV in-flight-command lock — only one unacknowledged command per control axis at a time; a later command may supersede an earlier unacknowledged one only when the supersession is itself safe by a fixed precedence rule (e.g., RTL/abort always outranks resume-mission), and every resolution is written to the audit trail.

---

## 33. Deployment Architecture (Online vs. Offline Options)

```mermaid
flowchart TB
    subgraph EdgeA["Edge Site A (Docker Compose or K3s) — ALWAYS AUTHORITATIVE for safety-relevant function"]
        direction TB
        OpA["Operator workstation(s)\nlocal-network only"]
        LocalCoreA["Local control plane:\ncommand execution, geofencing,\ntelemetry ingestion, mission execution"]
        LocalDBA[("Local PostgreSQL/PostGIS/\nTimescaleDB")]
        LocalBufferA["Store-and-forward outbox\n(bounded, prioritized —\nsafety events first)"]
        FleetA["Local UAV fleet\n(real + SITL)"]
        OpA --> LocalCoreA
        LocalCoreA --- LocalDBA
        LocalCoreA <--> FleetA
        LocalCoreA --> LocalBufferA
    end

    subgraph EdgeB["Edge Site B — identical stack, independently authoritative"]
        direction TB
        LocalCoreB["Local control plane\n(same image/version)"]
        LocalDBB[("Local PostgreSQL/PostGIS/\nTimescaleDB")]
        LocalBufferB["Store-and-forward outbox"]
        LocalCoreB --- LocalDBB
        LocalCoreB --> LocalBufferB
    end

    subgraph Cloud["Cloud Tier (managed platform) — OPTIONAL ENHANCEMENT ONLY, never a dependency for local ops"]
        direction TB
        Agg["Cross-site fleet\ndashboards / aggregation"]
        Analytics["Historical analytics\n(Parquet cold archive, §35)"]
        Collab["Multi-team mission planning\ncollaboration"]
        CfgSvc["Central config / plan\ndistribution service"]
    end

    LocalBufferA -. "opportunistic sync over\nWAN/cellular/satellite,\nnever blocking local ops" .-> Cloud
    LocalBufferB -. "opportunistic sync,\nsame contract" .-> Cloud
    Cloud -. "config/plan updates for\nNEXT mission only — never\nmutates an in-progress mission" .-> LocalCoreA
    Cloud -. "config/plan updates for\nNEXT mission only" .-> LocalCoreB
    CfgSvc -.-> Agg
    Agg --> Analytics
    Agg --> Collab

    NoteBox["Invariant: a total, indefinite loss of the\nedge-to-cloud link never affects command\nauthority, geofencing, or telemetry capture\nat any site — each edge site is independently\nauthoritative for its own aircraft."]

    classDef edge fill:#EEF2F8,stroke:#1F3B57,stroke-width:1.5px;
    classDef cloud fill:#F3EEF5,stroke:#2E5A85,stroke-width:1px;
    classDef note fill:#FBE9E7,stroke:#B23A2E,stroke-width:1px;
    class LocalCoreA,LocalCoreB,LocalDBA,LocalDBB,LocalBufferA,LocalBufferB,FleetA,OpA edge;
    class Agg,Analytics,Collab,CfgSvc cloud;
    class NoteBox note;
```

### Requirement framing

The platform must run in at least three distinct postures that place different demands on the same codebase: **(a)** a single developer's laptop with no network dependency, **(b)** a staged production environment with multiple operators and possibly multiple aircraft, and **(c)** a physical UAV operation site where connectivity back to any central infrastructure is unreliable or absent and where a network blip must not compromise command authority over an airborne aircraft. A fleet-deployment requirement — the same software stack rolled out to many physical sites, not just "the cloud" — is also explicit in scope. This rules out any design that treats "production" as synonymous with "cloud-connected."

**Assumption:** initial team size is small (single-digit engineers) and aircraft count at launch is low (single digits to low tens), with the stated possibility of growing to hundreds of aircraft and multi-region operation. The deployment architecture recommendation below is conditioned on this assumption and is explicitly revisited under "what would change it."

### Candidates evaluated

- **Docker Compose** — single-host container orchestration via a declarative file, no scheduler or cluster state.
- **Kubernetes (full, managed)** — EKS/GKE/AKS-class control planes; the de facto standard for multi-node container orchestration.
- **Kubernetes (lightweight/edge)** — distributions such as K3s (Rancher/SUSE), packaged as a single binary under 100MB, designed explicitly for constrained and disconnected sites, remaining upstream-API-compatible with full Kubernetes. **(Fact, current as of 2026.)**
- **Nomad** — HashiCorp's single-binary scheduler, simpler operational model than Kubernetes, supports containers, raw binaries, and VMs in one scheduler. **Fact:** HashiCorp (and Nomad) moved to the Business Source License 1.1 in August 2023, and IBM completed its acquisition of HashiCorp in February 2025, with operations folded into IBM effective September 2025. This means Nomad is no longer a pure open-source project going forward, and the community fork precedent (OpenTofu, forked from Terraform under the same BSL move) signals real licensing risk for teams standardizing on HashiCorp tooling long-term.
- **Bare metal / systemd services** — no container runtime at all, processes managed directly by the OS.
- **Managed container platforms** (AWS Fargate/ECS, Google Cloud Run, Azure Container Apps) — serverless or near-serverless compute, no cluster to operate, but requires persistent cloud connectivity and is a poor fit for the edge/disconnected requirement by construction.
- **Hybrid** — different platforms for different postures (e.g., Compose for dev, K3s at edge sites, managed Kubernetes or a managed container platform in the cloud aggregation layer).

### Evaluation

**Local development ergonomics:** Docker Compose wins decisively — single command, fast iteration, no cluster bootstrap. Kubernetes (even K3s) adds real friction here (manifests, a local cluster tool like kind/minikube, YAML sprawl) for no benefit at this stage. Nomad is closer to Compose in simplicity but has a smaller ecosystem of examples and less community tooling for this specific domain.

**Staging/production:** For a small operator team, Compose on a small number of hosts (with a reverse proxy and basic health checks) is viable well past what many teams assume. Kubernetes becomes worthwhile once the team is running enough independent services, enough replicas, or enough environments that manual placement, restart, and rollout logic becomes the actual bottleneck — not before.

**Edge / disconnected sites:** This is the dimension most candidates fail outright. Managed cloud platforms (Fargate, Cloud Run, Container Apps) require an active connection to a cloud control plane to schedule or even restart a container — unsuitable as the *primary* runtime at a UAV operation site with unreliable connectivity, though acceptable as a cloud-side aggregation tier. Docker Compose and K3s both run fully self-contained on a single ruggedized laptop or small edge box with zero external dependency once images are pre-pulled. K3s additionally gives a migration path if a site later needs multiple redundant edge nodes, without changing the packaging format (containers) used elsewhere in the stack.

**Fleet deployment (many physical sites):** This is where bare Compose starts to strain — each site becomes a hand-maintained snowflake unless paired with strong configuration management (e.g., versioned Compose files + a simple pull/restart script driven by CI, or Ansible). K3s's built-in declarative reconciliation and upstream-compatible manifests make many-site fleet management more tractable *once there are enough sites that drift between them becomes a real risk* — a handful of sites do not justify this yet.

**High availability:** Compose has no native multi-node failover. Nomad and Kubernetes both provide scheduler-driven rescheduling across nodes. At a single edge site, however, "HA" is frequently better achieved by a warm-standby second box with fast manual or scripted failover than by a multi-node cluster, because the failure domain (one site, one network segment, one power circuit) often defeats cluster-level HA anyway.

**Upgrade / rollback strategy:** Compose relies on image-tag bump + `docker compose up -d`, rollback is re-deploying the previous tag — simple, auditable, scriptable, and safe for a small number of hosts. Kubernetes/Nomad offer native rolling updates and automated rollback on failed health checks, valuable once deployments are frequent and multi-service, but this capability is not free — it requires investment in health-check design and manifest discipline that a two-person team building a greenfield system may not yet have earned.

**Observability integration:** All candidates integrate with standard tooling (Prometheus/Grafana, OpenTelemetry, Loki/ELK) since the workloads are still containers or processes emitting the same signals; Kubernetes has the richest ecosystem of pre-built exporters, but nothing here is exclusive to it.

**Cost:** Bare metal/Compose has the lowest infrastructure cost and no orchestration licensing concern. Managed Kubernetes has direct control-plane cost (typically a per-cluster hourly fee from the cloud provider, e.g., EKS/GKE/AKS) plus the larger, often-underestimated cost of the operational staffing required to run it well. **Data not available:** no authoritative, current per-team dollar figure is asserted here — total cost of ownership for a self-managed Kubernetes control plane is dominated by staff time, which is highly team-specific and should be estimated locally rather than taken from a generic industry figure.

**Operational burden:** This is the crux of the Kubernetes decision. Kubernetes correctly earns its keep once an organization is running enough independently-deployed services, enough environments, and enough replica/placement complexity that manual operations become the bottleneck — commonly discussed thresholds in current practice cluster around dozens of services and/or dedicated platform-engineering headcount to absorb the operational tax, with teams below roughly fifteen engineers and a few services frequently reporting that Kubernetes costs more in operational time than it saves. **Recommendation (with explicit threshold):** for this platform, Kubernetes' overhead is *not* justified at initial scale (single-digit team, low tens of aircraft, one or a few operation sites). It becomes justified once at least two of the following hold simultaneously: (1) more than ~10-15 independently deployable services, (2) a dedicated platform/DevOps role exists to absorb cluster operations, (3) production spans multiple regions or many fleet sites needing centrally-managed, drift-free reconciliation, or (4) aircraft count grows into the hundreds with a correspondingly large telemetry/compute fan-out that genuinely needs horizontal, scheduler-driven placement. Below that line, Nomad or plain Docker Compose (backed by CI-driven deploy scripts) deliver equivalent reliability with materially less cognitive and staffing overhead — with the caveat that Nomad's post-BSL licensing trajectory under IBM is a real, if modest, adoption risk to weigh against its simplicity.

### Online vs Offline as first-class deployment modes

**Online (cloud-connected) mode** — mission control components (planning, historical analytics, fleet-wide dashboards) run in a cloud or central data center reachable over the internet. *Pros:* centralized upgrades, easy multi-site aggregation, elastic capacity for compute-heavy work (route optimization, simulation fan-out), simpler backup/DR. *Cons:* every command and telemetry path is hostage to network quality; unsuitable as the sole control path for an aircraft physically at a remote site.

**Offline (fully disconnected/local-only) mode** — the same deployable unit (containers, or a K3s manifest set) runs entirely on hardware physically present at the operation site, with no external dependency for core safety-relevant functions (command execution, geofencing, telemetry ingestion, staging/takeoff/landing/recovery). *Pros:* command authority and geofence enforcement never depend on a link that can drop; site keeps functioning through a total internet outage. *Cons:* no live cross-site visibility, upgrades must be pushed out-of-band (USB, sneakernet, or opportunistic sync when connectivity briefly returns), and local hardware becomes a single point of failure that must be sized and (ideally) made redundant on-site rather than in the cloud.

**Recommendation:** treat these as two deployment targets of one codebase, not two products — package the mission-critical control path (see Cloud and Edge Architecture, below) so it can run standalone via Compose or K3s at a site with zero connectivity, and treat cloud connectivity everywhere as an enhancement (sync, aggregation, remote visibility), never a dependency for safety-relevant control.

### Required comparison table

| Platform | Local Dev | Production | Scaling | Edge | Complexity | Recommendation |
|---|---|---|---|---|---|---|
| Docker Compose | Excellent — single command, fast iteration | Good for small/medium single- or few-host deployments | Manual, vertical + limited multi-host via scripting | Excellent — runs standalone on a single box, zero external deps | Low | Default for dev everywhere; primary choice for production and edge until team/service count crosses the K8s threshold |
| Kubernetes (managed: EKS/GKE/AKS) | Poor without extra tooling (kind/minikube) | Excellent at scale — rolling updates, self-healing, autoscaling | Strong horizontal scaling, multi-tenant | Poor — assumes reliable control-plane connectivity; not offline-capable | High | Adopt only once thresholds in the evaluation above are met (many services, dedicated platform team, many regions/sites, or hundreds of aircraft) |
| Kubernetes (lightweight: K3s) | Fair — heavier than Compose, lighter than full K8s | Good for small clusters, single or few nodes | Horizontal within a site; fleet reconciliation across sites | Excellent — purpose-built for edge/disconnected, single binary, offline-capable | Medium | Best fit once fleet deployment (many physical sites) needs centrally-managed, drift-free config, while still needing offline operation |
| Nomad | Good — single binary, simpler than K8s | Good — scheduler-driven placement, HA | Horizontal, mixed workload types (containers/binaries/VMs) | Good — lightweight agent, can run disconnected | Medium | Viable alternative to K8s at medium scale; weigh BSL/IBM licensing trajectory against its lower operational cost |
| Bare metal / systemd | Fair — no container abstraction, environment drift risk | Workable for very small, static deployments | Poor — manual, does not scale operationally | Fair — simple but no reconciliation, drift risk across sites | Low (per-host), High (per-fleet) | Avoid beyond a single dev or throwaway environment; use Compose instead for the same simplicity with far less drift risk |
| Managed cloud container platform (Fargate/Cloud Run/Container Apps) | Poor — requires cloud account, slow iteration | Excellent for stateless cloud-side services (APIs, dashboards, analytics) | Strong, provider-managed autoscaling | None — hard-requires connectivity to the provider's control plane | Low (to operate), Medium (vendor coupling) | Good fit for the cloud aggregation/analytics tier only; never as the sole runtime for safety-relevant control functions |
| Hybrid (Compose/K3s at edge + managed platform/K8s in cloud) | Matches local candidate used per component | Matches each component's profile | Scales each tier independently | Excellent by design — edge tier is offline-capable by construction | Medium (two tool-chains to maintain) | **Overall recommendation** — split the deployable by function: edge control path on Compose/K3s, cloud aggregation/analytics on a managed platform, promoted to full K8s only when thresholds are crossed |

**What would change this recommendation:** a firm requirement for >100 aircraft concurrently, a dedicated platform-engineering hire, or a mandate to operate in more than a handful of regions simultaneously would each independently justify moving the cloud tier to full managed Kubernetes earlier than the thresholds above suggest.

---

---

## 34. Cloud and Edge Architecture

### Provider and self-hosted comparison

**Fact (current as of 2026):** all three major public clouds offer broadly equivalent service categories relevant here — managed Kubernetes (EKS, GKE, AKS), serverless containers (Fargate, Cloud Run, Container Apps), managed relational/time-series-capable databases (RDS/Aurora + Timestream, Cloud SQL/AlloyDB + Bigtable, Azure Database + Azure Data Explorer), managed message brokers (SQS/SNS/MSK, Pub/Sub, Service Bus/Event Hubs), object storage (S3, GCS, Azure Blob), observability (CloudWatch, Cloud Monitoring/Logging, Azure Monitor — all also interoperate with OSS Prometheus/Grafana/OpenTelemetry), identity (IAM/Cognito, Cloud IAM/Identity Platform, Entra ID), and on-premises/edge extensions (AWS Outposts, Azure Local [formerly Azure Stack HCI] + Azure Arc, Google Distributed Cloud — the last of which explicitly ships connected, edge, and **air-gapped** variants).

| Category | AWS | Google Cloud | Azure | Self-hosted / OSS equivalent |
|---|---|---|---|---|
| Managed Kubernetes | EKS | GKE | AKS | K3s / kubeadm |
| Serverless containers | Fargate / App Runner | Cloud Run | Container Apps | Nomad / Compose |
| Relational DB | RDS / Aurora | Cloud SQL / AlloyDB | Azure SQL / Postgres | PostgreSQL (self-managed or via an operator) |
| Time-series / telemetry store | Timestream | Bigtable / BigQuery | Azure Data Explorer | TimescaleDB, InfluxDB |
| Messaging / streaming | SQS/SNS, MSK (Kafka) | Pub/Sub | Service Bus, Event Hubs | NATS, RabbitMQ, Kafka |
| Object storage | S3 | GCS | Blob Storage | MinIO |
| Observability | CloudWatch | Cloud Monitoring/Logging | Azure Monitor | Prometheus + Grafana + Loki, OpenTelemetry |
| Identity | IAM, Cognito | Cloud IAM, Identity Platform | Entra ID | Keycloak |
| Edge / on-prem extension | Outposts | Distributed Cloud (edge + air-gapped) | Azure Local + Arc | Self-managed K3s fleet |

**Vendor lock-in flag:** any recommendation to use a provider-specific managed service (Timestream, DynamoDB, Cognito, provider-specific edge appliances such as Outposts/Azure Local) should be treated as a deliberate, revisitable trade — these buy operational simplicity in the cloud tier at the cost of a migration tax later. **Recommendation:** keep the safety-critical edge/control-plane layer on portable, self-hostable primitives (Postgres, a standard message broker, plain containers) regardless of provider, and confine any provider-specific managed service to the optional cloud aggregation/analytics tier where switching cost is lower and the consequence of lock-in is inconvenience, not an operational or safety failure.

### Edge/disconnected operation as its own architecture problem

**Requirement:** the system must retain full command authority, geofence enforcement, and telemetry capture at a UAV operation site through a total, indefinite loss of connectivity to any central/cloud infrastructure, because losing that authority mid-mission is a physical safety hazard, not a degraded-feature-set inconvenience.

**Local vs. cloud control-plane split (recommendation):** partition the system into two tiers with an explicit authority boundary:
- **Local (site) control plane** — mission execution, command/telemetry relay to aircraft, geofence enforcement, staging/takeoff/landing/recovery workflows, and local historical logging. This tier must be *fully authoritative and independently operable* with zero external dependency, deployed per the offline-capable options above (Compose/K3s on site hardware).
- **Cloud (central) control plane** — cross-site fleet visibility, mission planning collaboration across teams, long-horizon historical analytics, and aggregation/reporting. This tier is an *enhancement layer*, never a dependency for active flight operations.

**Explicit answer to the safety question:** yes, mission control must remain fully functional during a temporary cloud/network outage, and the architecture requires the following to guarantee it: (1) the local control plane holds the complete, current mission plan, geofence definitions, and command authority locally — never fetched just-in-time from the cloud at execution time; (2) all safety-relevant decisions (geofence breach, lost-link behavior, RTL/failsafe triggers) are evaluated locally, with the cloud tier having no vote; (3) telemetry and command logs are written locally first and synced to the cloud opportunistically, never the reverse; (4) the local tier detects loss of upstream connectivity and continues operating in a defined **offline operation mode** rather than degrading or blocking on the cloud link.

**Synchronization strategy:** local-first writes, cloud as a downstream replica. On reconnect, the site pushes buffered telemetry, logs, and mission-outcome records to the cloud; the cloud pushes down plan/config updates for the *next* mission, never interrupting one in progress. **Recommendation:** use an outbox/store-and-forward pattern (append-only local log, background sync worker) rather than a two-way live-sync database, since two-way sync introduces conflict-resolution complexity that has no safety payoff here — the site is the source of truth for what actually happened, the cloud is the source of truth for cross-site configuration and planning inputs the site chooses to pull down.

**Eventual consistency — where it is acceptable:** cross-site fleet dashboards, historical analytics, and reporting can be eventually consistent (minutes to hours of staleness after an outage) with no operational harm. It is **not** acceptable for the data a local operator needs to execute the current mission safely (current geofence, current plan, current aircraft state) — that data must be locally durable before a mission begins, independent of the sync state.

**Data buffering during disconnection:** the local tier must buffer telemetry and event logs for the full expected duration of a plausible outage (an explicit sizing input the team must set — e.g., days, not minutes) using local disk, with a capped, monitored buffer and an explicit backpressure/retention policy so an extended outage degrades gracefully (oldest low-priority data aged out first) rather than filling disk and failing silently. **Open question:** the acceptable buffer retention window and disk sizing depends on operational profile (mission frequency, telemetry rate) that isn't yet defined — this should be pinned down with operators before hardware is sized for the first site.

**Reconnect/resync behavior:** on reconnect, sync should be resumable and idempotent (safe to interrupt and retry), prioritized (safety/audit logs before bulk telemetry, bulk telemetry before nice-to-have analytics), and non-blocking with respect to ongoing or new local operations — a resync in progress must never throttle or delay local command execution.

**Recommendation summary:** mission control physically runs **on-premises at the edge site** as the authoritative tier for anything safety-relevant; cloud is a genuinely optional aggregation and collaboration layer layered on top. This is a stronger requirement than a typical "hybrid cloud" pattern — it is closer to edge-first with cloud-as-cache-of-record for history, which is the only architecture that satisfies the stated safety requirement outright rather than as a best-effort.

---

---

## 35. Data Lifecycle Architecture

Applied per category (creation → validation → ingestion → processing → storage → replication → aggregation → retention → archival → deletion):

**Telemetry**: created onboard, validated at ingestion (schema + bounds/plausibility, tagged with vehicle/mission ID and both vehicle-reported and ingest timestamps to detect clock skew), fanned out to concurrent consumers, stored hot in TimescaleDB with rollups as it ages, replicated via Postgres replication, retained in tiers — hot uncompressed (7–30 days, sized from measured query patterns), compressed warm (6–24 months), cold object-storage archive per organizational policy (**open question**: exact multi-year retention depends on the deploying organization's regulatory context) — then archived to Parquet and pruned from the hot store.

**Missions**: authored draft, validated (schema, geofence containment, reachability/altitude limits, airspace conflicts) before leaving draft, stored as versioned rows (edits create new versions, preserving planned-vs-flown history), retained indefinitely given low volume/high reference value, only soft-deleted absent an explicit regulatory/data-subject deletion request.

**Commands**: validated for authorization/safety preconditions before dispatch, written to an append-only log at issuance and updated only by appending new status entries (never overwritten), retained indefinitely as an accountability record, never deleted short of a legal/regulatory purge requirement.

**Events and audit events**: same immutability rule as commands — once written, never updated or deleted; corrections are new compensating events. **Recommendation**: enforce via database role permissions granting no `UPDATE`/`DELETE` to application roles on these tables, with optional hash-chaining for stronger tamper-evidence in deployments where the threat model warrants it.

**Logs**: distinct from audit events — operational/debugging data, shipped to a dedicated log aggregation store, kept out of the primary Postgres cluster; retained short-to-medium term (weeks to a few months) unless promoted into the durable operational-event category; deleted on routine expiry.

**Simulation data and artifacts**: blobs go to object storage with checksum validation; PostgreSQL holds only metadata (owner, mission/scenario reference, checksum, size, retention class, expiry). Retention varies by purpose; deletion garbage-collected by a scheduled job driven by retention-class metadata.

**Immutability summary**: audit events, command history, mission definitions-as-issued (versioned, never overwritten), and safety-relevant mission events must remain immutable or append-only. Bulk continuous telemetry, logs, simulation scratch artifacts, and cache-derived data can be pruned, downsampled, or expired on a tiered schedule.

---

---

## 36. Testing Architecture

| Layer | Scope | Domain-specific target example | Tooling approach |
|---|---|---|---|
| Unit | Pure functions, no I/O | Geofence polygon math, state-machine transition table | Standard unit-test frameworks per language |
| Integration | Service + real dependency | Command service against a real (ephemeral) DB/broker | Ephemeral containerized dependencies (Testcontainers-style) |
| Contract | Cross-service API/schema compatibility | Mission service ↔ command-dispatch message schema | Consumer-driven contract tests against a shared JSON Schema/protobuf definition |
| API | Black-box surface tests | Full HTTP/gRPC command-issuing flow | Automated API test suite against a running backend instance |
| Property-based | Invariants over generated inputs | "No sequence of legal mission-state transitions ever reaches an illegal state"; "no calculated route crosses a geofence" | Hypothesis (Python)/fast-check (JS)/QuickCheck-style generators |
| State-machine | Exhaustive/model-based | Every (state, event) pair in mission/command state machines has a defined, tested outcome | Explicit transition-table-driven test generation |
| Routing correctness | Known-input, known-output | Golden-file comparison against expected paths/costs | Snapshot/golden-file testing |
| Routing determinism | Same input twice → same output | Re-run identical (seed, snapshot) pair, assert identical result | Automated re-run-and-diff in CI |
| Simulation | Full mission against a simulated vehicle | Faster-than-real-time simulated flight runs | Simulator harness driven by the same command/telemetry protocol as production |
| End-to-end | Full stack, browser-driven | Operator action through to simulated UAV telemetry return | Browser automation against a full stack with simulated UAVs |
| Multi-UAV | Concurrent fleet scenarios | Partial-fleet command failure, command-conflict scenarios | Orchestrated multi-simulator test harness |
| Load | Sustained expected concurrency | Many UAVs streaming telemetry + many concurrent operators | k6/Locust/Gatling-class load generation |
| Stress | Beyond expected limits | Confirm graceful degradation, not crash, past capacity | Load tooling driven past target concurrency with explicit degradation-behavior pass criteria |
| Soak | Extended duration | Memory growth, unbounded accumulator growth, connection-pool exhaustion over hours | Long-running load runs with memory/resource trend assertions |
| Fault-injection | Kill dependencies mid-operation | DB/broker killed mid-command-dispatch | Process/container kill orchestration in a test environment |
| Network-failure | Latency, loss, duplication, reordering, partition | Simulate the UAV radio link's lossy/high-latency/asymmetric characteristics | Toxiproxy-style proxy injection for service links; Linux `tc`/`netem` for kernel-level link shaping; Chaos Mesh/LitmusChaos for Kubernetes-level pod-kill/partition chaos |
| Recovery | Post-fault correctness | Assert the system reaches the *specific* correct state, not merely "didn't crash" | Fault-injection tests paired with explicit state assertions |
| Security | AuthZ/authN boundaries, command-authorization bypass attempts | Attempt to reach Admin endpoints as Observer role; craft payloads bypassing command validation | Dedicated authz-boundary test suite |

**Deterministic-clock testing**: any service making time-based decisions (cooldowns, staleness checks, timeouts) reads time through an injectable clock abstraction, so tests can simulate elapsed time without real sleeps and fault-injection scenarios are exactly reproducible rather than racy.

---

## 37. Determinism and Reproducibility

- **Random seed management**: every stochastic process must accept and log an explicit seed. **[Recommendation]** "no seed supplied" is not a valid production path — a seed is always generated and recorded even when the caller doesn't supply one.
- **Input snapshotting**: a routing/planning result is a function of (map/terrain data version, geofence-set version, weather/wind input, airframe performance model, algorithm version, seed, mission parameters); the full input bundle (or content-hash references) is persisted alongside the result.
- **Versioned configuration**: geofence definitions, no-fly-zone data, airframe performance models, and routing parameters are versioned artifacts, never mutable global config.
- **Model/algorithm versioning**: the routing/planning engine carries an explicit semantic version recorded with every calculation; behavior changes are always a new version, never in-place.
- **Deterministic timestamp handling**: business logic reads time only through the same injected clock abstraction used in testing.
- **Reproducible test scenarios**: fault-injection and mission test scenarios encoded as versioned, checked-in definitions (seed + input snapshot + fault schedule).

**Reconstructing a past mission or routing calculation**: pull the persisted input snapshot referenced by the mission's audit trail, pull the exact algorithm/build version that ran (ideally a pinned container-image digest), re-execute against the same pinned environment, compare output to the recorded result — only possible because versioning/snapshotting/seed capture were enforced at write time.

**[Open question]** bit-for-bit determinism across different CPU architectures/compiler/runtime versions for floating-point-heavy routing math is difficult to guarantee absolutely. **[Recommendation]** define reproducibility as "deterministic given a pinned build and execution environment" rather than promising cross-platform floating-point identity as a hard guarantee.

---

## 38. Performance Engineering

**[Note]** the following are engineering-judgment target budgets — no implementation exists yet to measure against, so these are not claimed as measured benchmarks. Treat as starting SLO proposals to validate once a system exists to measure.

| Dimension | p50 target | p95 target | p99 target | Note |
|---|---|---|---|---|
| API request latency (backend, excl. vehicle link) | < 100 ms | < 400 ms | < 1 s | Throughput target scales with concurrent operator count |
| Command dispatch latency (backend-side, to transport handoff) | < 200 ms | < 750 ms | < 2 s | Excludes actual radio-link transit time, budgeted separately per link technology |
| Telemetry ingest-to-display latency | < 250 ms | < 1 s | < 3 s | Paired with the staleness-bound check from Safety — "fast" and still flagged stale if the link is the bottleneck |
| Route calculation latency | < 1 s (simple) | < 5 s | < 15 s | Depends heavily on mission complexity/area size; budget should scale with scenario size |
| Simulation speed | ≥ real-time factor 1.0 | — | — | Faster-than-real-time preferred for test-suite throughput |
| Database query latency (hot path) | < 20 ms | < 100 ms | < 300 ms | Command/telemetry write paths specifically, not reporting/analytics queries |
| UI rendering latency (map/telemetry frame) | < 16 ms (60fps budget) | < 33 ms | < 100 ms | Degrades gracefully (reduced update rate), never by silently dropping to a frozen/stale-looking view |
| Startup time (backend ready-to-serve) | < 5 s | < 15 s | < 30 s | |
| Reconnection time (operator session, post-disconnect) | < 1 s | < 3 s | < 10 s | Must resync full state on reconnect, not resume a stale delta |

**Why p50/p95/p99 and throughput, not average**: an average blends the common case with the tail, and operators do not experience averages — they experience individual events. A system with an excellent 50ms average but a fat p99 of 5 seconds is not "occasionally slow" — for an operator issuing dozens of commands or watching continuous telemetry, that 1% tail is routinely encountered and is precisely the failure operators describe as "laggy" or "broken" even while average-based dashboards show the system healthy. **[Recommendation]** every latency SLO must be defined and alerted on at p95/p99, with average retained only as a secondary trend indicator; throughput must be reported alongside latency, since a system can hit latency targets only by shedding load, which a latency-only view would miss entirely.

---

## 39. Memory and Resource Management

**Governing principle**: any collection whose size can grow with session duration, connection count, fleet size, or mission duration must have its bound and eviction policy specified at the time it is introduced, and code review must treat an unbounded accumulator as a correctness defect, not a style preference.

Concrete mechanisms, matched to use case:

- **Per-vehicle in-process telemetry buffers**: fixed-size ring buffers, sized in samples from the actual interpolation window needed, independent of session duration or vehicle count.
- **WebSocket connection state**: bounded outbound queue per connection, drop-oldest for continuous fields, never-drop-but-alert for discrete safety events; explicit concurrent-operator limit with rejection/backpressure once exceeded.
- **Caches**: TTL-based eviction for freshness-sensitive projections; LRU for bounded working-set caches; FIFO/fixed-size ring buffers for fixed-horizon histories where only a bounded recent window is ever needed regardless of session length.
- **Task/command/simulation queues**: bounded depth with explicit overflow policy — reject-with-backpressure-signal rather than unbounded growth.
- **Simulation instances**: explicit cap on concurrently running instances per host/cluster, bounded queue for excess requests, timeout-based teardown of idle/completed instances, per-instance CPU/memory limits.
- **Route/trail history and rendering state**: bounded per-vehicle trail buffers enforced on *both* backend and frontend — a frontend that trusts an unbounded backend feed still accumulates unbounded state of its own.
- **Browser/frontend rendering state generally**: pagination/windowing for anything scrolled, virtualization for long lists, explicit state cleanup when an entity goes out of scope.
- **Garbage collection behavior**: peak-retained-object counts bounded by the policies above rather than relying on GC to "eventually" catch up.
- **Backpressure as a system-wide rule**: any producer that can outrun its consumer must have a defined overload behavior — a bounded buffer with an explicit drop/coalesce policy, never unbounded buffering that defers an OOM failure.
- **Batching, streaming, chunking, pagination**: bulk historical-telemetry queries and report generation use server-side cursor-based pagination and streaming responses; large file operations chunked, not buffered whole.

This section is meant to be operational: every bounded-collection decision should be a line item in the design/PR description before the corresponding code merges, and its absence is a defect to flag in review.

---

### Sources consulted for time-sensitive facts
- timescaledb/LICENSE and Timescale License (TSL) — tigerdata.com/legal/licenses
- Redis Licenses; "Redis is now available under AGPLv3"; Understanding Redis Licensing (2026)
- PostGIS — Latest Released Version; PostGIS Release Notes
- Comparing InfluxDB, TimescaleDB, and QuestDB Time-Series Databases; TimescaleDB vs QuestDB 2026 Benchmark Results
- Amazon Timestream for InfluxDB; AWS Timestream 2026 Product Reality
- MongoDB Time Series Collection Limitations; MongoDB Geospatial Queries
- MinIO users complain after admin UI removed from Community Edition; MinIO's community edition archived — what still runs in 2026

---

## 40. Scalability Model

Each dimension below is scaled independently; the platform should not assume one scaling story fits all of them, and every claim names its limiting factor rather than asserting unbounded growth.

| Dimension | Scaling axis | Reasoning | Limiting factor |
|---|---|---|---|
| UAV count (per site) | Vertical, then horizontal by site | A single site's local control plane handles a bounded number of concurrent command/telemetry streams on one or a few machines; more aircraft than one site's hardware and RF/link capacity can serve requires a second site, not a bigger single node | Local compute + local link bandwidth to aircraft, and physical airspace/operational capacity at the site |
| UAV count (fleet-wide) | By fleet / by site (partitioned) | Total fleet size scales by adding independent sites, each with its own bounded local control plane; the cloud tier aggregates read-only summaries, not live control | Number of independently operated sites and the cloud aggregation tier's ingest rate, not any single control loop |
| Mission count | Horizontal, by tenant/site | Concurrent missions are largely independent units of work (separate aircraft, separate plans) that parallelize naturally across worker processes/nodes | Aircraft and operator availability in practice bound concurrent missions well before compute does; compute scaling is horizontal but not the binding constraint |
| Telemetry volume | Horizontal, by partition (stream sharding) and by workload type (hot vs. cold path) | High-frequency telemetry is a stream-processing/time-series problem: shard by aircraft/site, write hot data to a time-series store sized for ingest rate, and move older data to cheaper storage on a schedule | Ingest throughput of the time-series store and network bandwidth from aircraft to the local ingestion point; the *cloud* copy is further bounded by upstream link bandwidth during sync |
| Operator count | Horizontal (stateless app tier), bounded by mission/UAV count in practice | The application/API tier serving operator UIs scales horizontally like any web workload; the real ceiling isn't infrastructure but the operator-to-aircraft/mission ratio a person can safely supervise | Human span-of-control for safe supervision, not compute — flagged explicitly so this isn't mistaken for a purely technical scaling problem |
| Geographic region | By region (federated deployment, not a single global cluster) | Each region/site is architecturally independent per the edge-first design above; "scaling to more regions" means deploying more independent local control planes and aggregating centrally, not stretching one control plane across geography | Latency and regulatory/data-residency boundaries make a single global control plane undesirable regardless of raw capacity; scaling is bounded by how many independent deployments the team can operate and keep in config-sync |
| Routing computational complexity | Vertical first, then horizontal via job parallelism | Route/mission planning (geofence-aware pathing, deconfliction) is CPU-bound per computation; scale by parallelizing independent planning jobs across workers, and by vertical CPU/memory sizing per job for larger or more constrained problem instances | Algorithmic complexity of the planner itself (this grows non-linearly with obstacle/geofence density and aircraft-to-deconflict count) — more hardware does not fix a poorly-scaling algorithm, so algorithm choice is the real limiting factor here, not infrastructure |
| Simulation instance count | Horizontal, by workload type (batch/ephemeral compute pool) | Simulated aircraft are stateless, disposable compute jobs well suited to a horizontally-scaled worker pool (containers spun up/down per simulation run), decoupled from the real-aircraft control path entirely | Compute budget (cores/memory available to the simulation pool) and, if run in the cloud, cost — this is the one dimension where cloud elasticity is a genuine natural fit since simulations have no safety dependency on any physical site |
| Historical data storage volume | Horizontal, by partition + tiered storage | Mission history/telemetry archives grow monotonically; partition by time and by site/mission, and tier older data to cheaper object storage (local NAS/MinIO on-prem, or S3/GCS/Blob-class storage in the cloud) with a retention policy | Storage cost and retrieval-time expectations for old data, not a hard technical ceiling — this is the one dimension that is closest to "scales a long way," but it still requires an explicit retention/archival policy rather than being left to grow unbounded |

**Cross-cutting note:** no dimension above is claimed to scale without limit. The dimensions that look most "cloud-elastic" (simulation, cold historical storage) are exactly the ones with no safety coupling to a physical site — which is not a coincidence: it is the same edge-first/cloud-as-enhancement boundary drawn in the Cloud and Edge Architecture section, applied consistently to the scaling story.

---

## 41. Technology Decision Framework

Every technology decision in this report is scored against a consistent set of dimensions, weighted by how directly each dimension bears on this system's stated requirements (§4–8): correctness, performance, latency, reliability, determinism, scalability, maturity, ecosystem, security, operational complexity, developer productivity, testability, maintainability, interoperability, cloud portability, vendor lock-in, and long-term viability.

**Weighting rationale.** Because this system commands physical aircraft, correctness, reliability, determinism, and security are weighted highest across every decision — a technology that scores well on developer productivity or performance but poorly on these carries a structural penalty that cannot be offset by convenience. Operational complexity is weighted according to team-size assumptions (§3.4): a technology whose complexity is justified only at hundreds-of-aircraft scale is penalized for small-deployment decisions and only credited once the relevant scale threshold (named explicitly per decision, not asserted vaguely) is actually reached. Vendor lock-in is weighted moderately everywhere except the safety-relevant control path (§34–35), where it is weighted heavily, because a lock-in cost paid in the cloud-analytics tier is an inconvenience, while the same cost paid in the local command/telemetry path is a resilience risk. These weights are not manipulated to force a predetermined answer — where a widely-popular technology (Kubernetes, MongoDB, GraphQL, Kafka) scores well on ecosystem/maturity but poorly against this system's actual requirements at its likely initial scale, this report says so explicitly and recommends against default adoption, per §61's explicit prohibition on recommending distributed/complex infrastructure "because it's available."

---

---

## 42. Technology Decision Matrices (Index)

The complete decision matrix for every required category is embedded within its own subsystem section above (Programming Language §15, Backend Framework §16, Communication §17, Message Broker §18, Database §19, Routing Engine §13, Mapping §24, Deployment §33, and the Architecture-style matrix in §9), rather than repeated here, per the anti-repetition standard applied throughout this report. Each matrix follows the exact column structure specified for its category.

---

## 43. Recommended Target Architecture

```mermaid
flowchart TB
    subgraph Client["Browser Console"]
        direction TB
        UI["React UI\nZustand/XState + TanStack Query"]
        MAPUI["Cesium/MapLibre\ngeospatial view"]
        BFF["NestJS BFF\n(auth session, request shaping)"]
        UI --> BFF
        MAPUI --> BFF
    end

    subgraph IdP["Identity"]
        IDP["OIDC/SSO Provider"]
    end

    subgraph Core["Core Application (Python/FastAPI)"]
        direction TB
        MM["Mission Management\n(aggregate root)"]
        UM["UAV Management\n(aggregate root)"]
        GEO["Geospatial / Airspace\n(geofence, NOTAM ingestion)"]
        AUTHZ["Authorization module\n(dual-check: create + dispatch)"]
        MM --- UM
        MM --- GEO
        MM --- AUTHZ
    end

    subgraph Split["Deliberately Split Services — independent failure/scaling domains"]
        direction TB
        CE["Command Execution\n(Rust/Axum)\nactor-per-vehicle mailbox"]
        TG["Telemetry Ingestion Gateway\n(Go)"]
        SIM["Simulation Worker Pool\n(C++/Python: ArduPilot/PX4 SITL,\nGazebo physics)"]
    end

    subgraph Workers["Async Worker Pool"]
        RT["OR-Tools Routing/Optimization\nWorkers (process pool)"]
    end

    subgraph Bus["NATS / JetStream — internal eventing + telemetry fan-out"]
        direction LR
        BUSCORE["NATS Core\n(high-frequency)"]
        BUSJS["JetStream\n(durable, safety-relevant)"]
    end

    subgraph Data["Data Tier"]
        direction TB
        PG[("PostgreSQL + PostGIS +\nTimescaleDB — single durable\ncluster, mission/command/telemetry\nledger")]
        RD[("Redis\nephemeral live-state cache only,\nnever authoritative")]
        OBJ[("Object Storage\nParquet cold archive")]
    end

    subgraph Vehicles["Vehicle Layer — identical contract, §23"]
        direction TB
        RealUAV["Real UAV fleet\nMAVLink v2"]
        SimUAV["Simulated UAV\n(via SIM pool)"]
    end

    subgraph External["External Providers — read-only"]
        MAP["Map/Imagery"]
        WX["Weather"]
        AIR["Airspace data"]
    end

    BFF <-->|authenticate| IDP
    BFF <-->|REST, WebSocket| Core
    BFF <-->|WebSocket, throttled subset| TG
    Core -->|gRPC, write-ahead persisted| CE
    Core -->|async job submit| RT
    Core --> BUSJS
    CE --> BUSJS
    CE --> BUSCORE
    TG --> BUSCORE
    TG --> BUSJS
    CE <-->|Vehicle interface, §23| SIM
    SIM <-->|identical wire contract| SimUAV
    CE -->|signed commands| RealUAV
    TG <-->|MAVLink/UDP| RealUAV
    BUSCORE --> RD
    BUSJS --> PG
    Core --> PG
    RT --> PG
    TG -->|post hot-retention| OBJ
    Core -->|read-only| MAP
    RT -->|read-only, cost input| WX
    RT -->|read-only, constraint input| AIR

    classDef client fill:#EEF2F8,stroke:#1F3B57,stroke-width:1px;
    classDef core fill:#E3ECF7,stroke:#1F3B57,stroke-width:1.5px;
    classDef split fill:#F3EEF5,stroke:#2E5A85,stroke-width:1.5px;
    classDef data fill:#FDF6E3,stroke:#8A6D1F,stroke-width:1px;
    classDef risk fill:#FBE9E7,stroke:#B23A2E,stroke-width:1.5px;
    class UI,MAPUI,BFF client;
    class MM,UM,GEO,AUTHZ core;
    class CE,TG,SIM,RT split;
    class PG,RD,OBJ data;
    class RealUAV risk;
```

### Required diagram index

Per §58, this study provides rendered diagrams for the highest-value cases and diagram-ready textual descriptions (hop-by-hop flows, explicit tables) for the remainder, so that every required topic is covered without redundant restatement of material already presented in full elsewhere:

| # | Required diagram | Where covered |
|---|---|---|
| 1 | System context | §8.1 (rendered) |
| 2 | High-level architecture | §43, above (rendered) |
| 3 | Domain boundaries | §10's context-contract table (diagram-ready: each row is one bounded context, its owned state, and its commands/events — the same information a C4 container diagram would show) |
| 4 | Deployment architecture | §33 (rendered) |
| 5 | Mission lifecycle | §11 (rendered) |
| 6 | UAV lifecycle | §11 (rendered) |
| 7 | Command lifecycle | §21 (rendered) |
| 8 | Telemetry pipeline | §22 (rendered) |
| 9 | Routing pipeline | §12's five-layer table (diagram-ready: a strict pipeline from strategic → mission → tactical → trajectory → flight-control, each with a named owner) |
| 10 | Multi-UAV coordination | §14's `BatchCommandResult` flow and the hybrid centralized-strategic/reservation-based-tactical/deterministic-fallback description |
| 11 | Simulation integration | §23's Vehicle-interface diagram description (real and simulated adapters as two implementations of one interface, both reached through the identical Command Execution dispatch path shown in §21's diagram) |
| 12 | State ownership | §20's single-writer-per-aggregate table (diagram-ready: one row per state category, one owning component each) |
| 13 | Data architecture | §19's polyglot-persistence verdict (one PostgreSQL cluster + Redis + object storage, with category-to-store mapping) |
| 14 | Failure/recovery flows | §27's two-part failure-mode table (diagram-ready: detection → containment → recovery → reconciliation, per failure mode) |
| 15 | Security/trust boundaries | §31 (rendered) |

### Logical architecture

The system is organized into the bounded contexts defined in §9, classified as core, supporting, or generic. Core contexts (Mission Management, Route Planning, Mission Execution, Command Execution, State Management) contain the domain logic that differentiates this platform; supporting contexts (UAV Management, Aircraft Capabilities, Telemetry Ingestion, Simulation, Geospatial/Airspace/Environment) provide necessary but non-differentiating domain services; generic contexts (Identity & Access, Persistence, Events, Notifications, Observability) are satisfied by mature existing technology rather than built.

### Physical / process architecture

At initial scale, the system runs as a small number of deployable units, not one deployable per bounded context:

1. **Core application process** (Python/FastAPI) — hosts Mission Management, Route Planning orchestration (calling into the routing core), UAV Management, Aircraft Capabilities, Geospatial/Airspace, Notifications, and the REST/GraphQL-BFF-facing API surface, as in-process modules communicating through direct function calls and an in-process event dispatcher (§9).
2. **Command Execution service** (Rust/Axum) — split out from day one (§9, §21) because it owns the actor-per-vehicle command-dispatch primitive (§29) and has a materially different safety/latency profile than the rest of the core.
3. **Telemetry ingestion/fan-out gateway** (Go) — split out from day one (§9, §22) because its connection-concurrency profile is qualitatively different from request/response API traffic, and it is the first subsystem expected to need independent horizontal scaling as fleet size grows (§41).
4. **Simulation worker pool** (C++ SITL/Gazebo processes orchestrated by a thin Python service) — isolated as its own process family from day one (§9, §23) so a simulation fault cannot touch real-vehicle state, and because simulation workloads are the one dimension explicitly suited to elastic, disposable compute (§41).
5. **Routing/optimization worker(s)** — OR-Tools-backed strategic planning jobs, run as a bounded worker pool (Python, calling OR-Tools' C++ core) invoked asynchronously by the core application (§12, §21's command-queue pattern generalized to route calculation jobs).
6. **Browser console** (React + TypeScript, NestJS BFF) — the operator-facing client, communicating via REST/WebSocket to the core application and Telemetry gateway (§17, §25, §26).
7. **PostgreSQL cluster** (PostGIS + TimescaleDB extensions) — the single relational/geospatial/time-series store (§19).
8. **Redis** — ephemeral cache, connection-lease registry, pub/sub (§19–20).
9. **NATS/JetStream** — internal eventing and telemetry fan-out backbone (§17–18, §22).
10. **Object storage** (S3-compatible, provider-managed where cloud-connected, a maintained self-hosted alternative to MinIO CE where air-gapped — §19) — blobs, cold archive, simulation artifacts.

This is 5–6 independently deployable process families (not 10+ microservices), matching the "modular core + selective services" verdict above and staying below the Kubernetes-justification threshold identified in §33.

### Deployment architecture

Per §33–35: the entire stack above (minus optional cloud-tier aggregation) is packaged to run via Docker Compose for local development and small production deployments, and via K3s once a deployment needs fleet-wide multi-site reconciliation or edge redundancy — with the **local/edge instance always fully authoritative** for command execution, geofencing, and telemetry ingestion, and any cloud instance strictly an optional aggregation/analytics layer (§34's edge-first, cloud-as-enhancement model).

### Data architecture

Per §19–20: one PostgreSQL cluster (PostGIS + TimescaleDB) is the durable system of record for all authoritative and historical state; Redis holds only ephemeral, non-authoritative projections; object storage holds unstructured artifacts. State ownership per category is fixed by the single-writer-per-aggregate mechanism in §20 (leased ownership registry for live vehicle connections, API-boundary + DB-role enforcement for mission/command state).

### Communication architecture

Per §17: REST for CRUD/admin, WebSocket for browser real-time, gRPC for internal typed RPC, NATS for internal eventing and telemetry fan-out, MQTT at the edge/constrained-device boundary where applicable, MAVLink strictly as the vehicle protocol, translated to the system's internal schema at a single ingestion boundary and never passed deeper into the system.

### State architecture

Per §20: authoritative/cached/derived/telemetry/historical/event-log state are explicitly distinct categories; CQRS separates read projections from the write-side event log for Mission Execution and Command Execution specifically; every other category follows standard CRUD-with-versioning.

### Security architecture

Per §31–32: six explicit trust boundaries, OIDC/SSO authentication, per-mission/per-UAV-scoped RBAC (never global), SPIFFE/SPIRE service identity for internal mTLS, protocol-native command signing for the vehicle link, and the five-stage command pipeline (transport/authorization/validation/execution/acknowledgement) as a structural, non-collapsible separation.

### Observability architecture

Per §30: OpenTelemetry instrumentation throughout, Prometheus/Grafana/Loki/Jaeger v2 self-hosted as the always-available local observability path (critical given the edge/disconnected requirement), OpenSearch for the tamper-evident audit-log store specifically, with optional cloud-platform forwarding for multi-site rollups.

---

---

## 44. End-to-End Data Flows

**Mission Creation:** Operator (browser) → NestJS BFF → Core API (FastAPI) → Mission Management module → validation (schema, capability, geofence) → PostgreSQL write (new mission version) → in-process event dispatched → Notifications module (if applicable) → WebSocket push of MissionCreated to subscribed operator UIs.

**Route Planning:** Mission Management → Route Planning module → async job submitted to the OR-Tools-backed routing worker pool (§12) with a full input snapshot (map/geofence/weather/airframe-model versions + seed, per §38) → worker computes → route persisted (PostGIS geometry + versioned metadata) → RouteGenerated event → Mission state re-validated against the new route → operator UI updated via WebSocket.

**Command Execution:** Operator action → NestJS BFF → Core API → Command Execution service (gRPC internal call) → authorization check (RBAC + freshness-bounded re-check per §21) → validation against current UAV/mission state → write-ahead command persistence (PostgreSQL, `Pending`) → actor-per-vehicle dispatch (§29) → transport to UAV (real: MAVLink over the vehicle link; simulated: identical interface into the simulation worker, per §23's contract-parity requirement) → `COMMAND_ACK` (or simulated equivalent) → command state updated (`Acked`/`Succeeded`/`Failed`/`TimedOut`) → CommandAcked/CommandFailed event → WebSocket push to operator UI, with batch commands rolled up per §14/§21's `BatchCommandResult` structure, never collapsed to one boolean.

**Telemetry:** UAV (real, via MAVLink/UDP) or Simulation worker (via the identical Vehicle interface, §23) → Telemetry ingestion gateway (Go) → schema validation, staleness/sequence tagging (§22) → NATS publish (high-frequency subject) → three parallel consumers: (a) State Management module updates the live-state cache (Redis, TTL-bounded) and republishes AircraftStateUpdated; (b) TimescaleDB-writing consumer persists the historical/downsampled series (§19, §22); (c) WebSocket fan-out to subscribed browser sessions, throttled per §22's UI-telemetry sampling policy, with safety-relevant discrete events (geofence breach, failsafe, mode change) pushed uncoalesced on a distinct high-priority path.

**Reconnection:** UAV or operator client reconnects → the owning session/actor requests a fresh state snapshot rather than trusting pre-disconnect cache (§28) → any commands left `Pending`/`Dispatched` at disconnect are re-validated against the fresh snapshot, stale ones discarded with an operator-visible reason (§28, §21) → for an operator client specifically, last-held sequence/version per subscribed aggregate is compared against the server; within the replay window, missed events are replayed, otherwise a full snapshot is issued and any un-acked local optimistic edit is surfaced as an explicit conflict, never silently applied or silently dropped (§28's server-wins-with-explicit-surfacing policy).

**Multi-UAV Mission:** Mission Management assigns N aircraft (task allocation via the OR-Tools strategic layer, §12/§14) → Mission Execution binds an execution cursor per mission → StartExecution fans out to N independent Command Execution actor-dispatches (Model B pattern generalized from the fan-out finding, §21) → each aircraft's command lifecycle tracked independently → the fleet-level result is a `BatchCommandResult` rollup (§14) consumed by the dependency-graph/synchronization subsystem, so a partial failure correctly invalidates only the dependent aircraft's now-infeasible plans rather than being silently ignored → mission-level state reflects the true partial-success condition, never coerced into a binary.

---

---

## 45. Alternative Complete Architectures

### Architecture A — Pragmatic / Lean

**Optimizes for:** small team (single-digit engineers), fast development, low operational complexity, straightforward debugging.

**Stack:** Python/FastAPI monolith hosting every bounded context as an in-process module (including Command Execution and Telemetry Ingestion, not yet split out); PostgreSQL + PostGIS + TimescaleDB as the sole datastore; Redis for caching; in-process event dispatch instead of NATS; Docker Compose deployment (single host); React console talking directly to the FastAPI backend (no separate BFF); OR-Tools called in-process for route planning (small enough mission sizes that a synchronous or lightly-threaded call is acceptable); simulation via ArduPilot/PX4 SITL run as local Docker containers.

**Strengths:** fastest path to a working system; lowest operational burden; entire team can hold the whole system in their heads; matches the single-digit-to-low-tens fleet size in §3.4's low end.

**Weaknesses:** Command Execution and Telemetry Ingestion sharing a process with everything else means a slow request elsewhere in the monolith can add latency to the safety-relevant command path; no independent scaling of the telemetry-ingestion hot path; a bug in an unrelated module can affect the whole process.

**When it becomes insufficient:** fleet size or command/telemetry rate approaches the point where the shared process's resource contention becomes measurable in command-dispatch latency (§39's SLOs) — this must be measured, not assumed, per §21's explicit deferral of the exact crossover threshold to load testing; or once more than one team needs to deploy/scale components independently.

### Architecture B — Production / Scalable

**Optimizes for:** large UAV fleets (hundreds), high telemetry volume, high availability, horizontal scaling, distributed deployment across sites.

**Stack:** the full "Recommended Target Architecture" above — modular core plus Command Execution (Rust), Telemetry Gateway (Go), and Simulation worker pool split into independent services; NATS/JetStream as the real internal event/telemetry backbone; K3s at each edge site for offline-capable local orchestration, with an optional managed-Kubernetes cloud tier for cross-site aggregation and analytics (§33–34); PostgreSQL with read replicas per site plus the local-first/cloud-as-downstream-replica sync pattern (§34); full OpenTelemetry/Prometheus/Grafana/Loki/Jaeger observability stack; SPIFFE/SPIRE service identity.

**Strengths:** genuine horizontal scalability on the dimensions that need it (§41); fault isolation exactly where isolation has safety value; supports the multi-site, degraded-connectivity, fleet-deployment requirements in full.

**Weaknesses:** materially higher operational complexity (multiple languages, multiple deployables, a real message broker, a service mesh identity layer); requires either a dedicated platform-engineering function or a mature, disciplined small team; not justified below the thresholds named in §33.

**Ideal use case:** the high end of the fleet-size range in §3.4, multi-site operation, or any deployment where the degraded-connectivity/edge-authority requirement (§7, §34) is not optional.

### Architecture C — Research / High Performance

**Optimizes for:** advanced optimization research, high-fidelity simulation, computationally intensive planning, experimentation with novel routing/coordination algorithms.

**Stack:** Architecture B's core, with the routing/optimization layer given materially more investment — a dedicated Rust or C++ optimization service (rather than orchestration-layer OR-Tools calls) supporting pluggable solver backends (CP-SAT, custom MIP formulations, and a research sandbox for evaluating sampling-based/learning-guided planners per §12's survey of current literature); a dedicated high-fidelity simulation cluster (Gazebo/Cosys-AirSim with full sensor/perception modeling, not the lightweight kinematic default) sized for large-scale distributed simulation runs; an experiment-tracking and reproducibility layer built directly on §38's determinism/versioning discipline (every research run's seed, input snapshot, and algorithm version captured as a first-class artifact, not an afterthought).

**Strengths:** genuine research velocity for algorithm development; reproducible experiment infrastructure; can validate novel coordination/planning approaches against realistic fidelity before any operational commitment.

**Weaknesses:** highest cost and complexity of the three; the additional simulation/experiment infrastructure has no operational payoff for a deployment that only needs to fly real missions reliably — this architecture is deliberately over-built for pure operations and should not be the default.

**Ideal use case:** an organization whose product roadmap explicitly includes advancing routing/coordination algorithms as a differentiator (e.g., a research group or a vendor building proprietary planning IP), not a straightforward operational GCS deployment.

**Migration path across all three:** because all three share the same domain model, state machines, command contracts, and vehicle-interface abstraction (§54's critical early decisions), moving from A → B is an infrastructure and service-splitting exercise, not a domain rewrite; B → C is an additive investment in the optimization/simulation layers specifically, not a replacement of B's operational core. This is the direct payoff of getting the domain/contract layer right early, per the Migration and Evolution Strategy below.

---

---

## 46. Evolution Strategy

**Module extraction strategy:** any bounded context currently living as an in-process module in Architecture A is extracted into its own service by (1) confirming it already communicates with the rest of the system only through its defined command/event contract (§9) — never through direct shared in-memory state — and (2) standing up the new service behind the same contract, with the in-process dispatcher swapped for the NATS-based one (§9's explicit "module now, service later" design). Because the contract doesn't change, callers require no modification beyond a transport-binding swap.

**Schema/API evolution:** governed by §26's schema-evolution-with-backward-compatibility discipline (additive-only changes, CI-enforced breaking-change detection) — this is what makes it possible to extract or replace a service without a coordinated flag-day migration across every consumer.

**Protocol replacement:** the vehicle-link abstraction (§23's Vehicle interface) is the seam that allows swapping or adding support for a new vehicle protocol/SDK without touching mission planning, execution, or the UI — a new adapter is written against the existing interface, not a new interface invented per vehicle type.

**Database evolution:** starts as extensions within one PostgreSQL cluster (§19); if a specific workload genuinely outgrows that cluster (the measured, not assumed, threshold from §19), the affected data category is migrated to a dedicated store without touching unrelated categories, because each category's storage is already an implementation detail behind its owning bounded context (§9's persistence-as-a-library-convention principle).

**Message-broker adoption:** starts absent or as in-process dispatch (Architecture A); introduced as NATS once genuine cross-process decoupling is needed (§18); escalated to Redpanda/Kafka only if the specific organizational trigger named in §18 (many independent long-retention analytics consumers) actually materializes.

**Scaling transitions:** each transition named above has an explicit trigger condition stated in its originating section (§18, §19, §21, §33, §41) rather than a vague "when it gets big enough" — this is deliberate, so the decision to add complexity is always evidence-driven, matching this report's own prohibition on speculative infrastructure (§61).

---

---

## 47. Build Strategy

For every phase: prerequisites, deliverables, dependencies, tests, risks, exit criteria.

**Phase 1 — Domain Model.** *Prerequisites:* none. *Deliverables:* bounded-context definitions (§9), UAV and Mission state machines with guard/transition tables (§10), core invariants (§29). *Dependencies:* none — this phase is deliberately infrastructure-free. *Tests:* state-machine transition-table tests, invariant property-based tests (§37). *Risks:* under-specifying a state machine that later requires a breaking change; mitigated by the explicit "what would change this" analysis already built into §10. *Exit criteria:* every (state, event) pair has a defined, tested outcome, including illegal ones.

**Phase 2 — Core Contracts.** *Prerequisites:* Phase 1. *Deliverables:* API schemas (OpenAPI), event schemas (JSON Schema/Avro), command schemas, the UAV/Vehicle abstraction interface (§23), telemetry contracts, the routing data model (§13). *Dependencies:* Phase 1's domain model to derive contract shapes from. *Tests:* schema validation tests, contract tests (consumer-driven, §37). *Risks:* ambiguous altitude/coordinate semantics slipping through (§13's explicit mitigation: no bare altitude field permitted, enforced by a schema linter). *Exit criteria:* every cross-boundary contract is schema-defined and linted; no implicit "just a number" fields remain.

**Phase 3 — UAV Abstraction.** *Prerequisites:* Phase 2. *Deliverables:* the protocol adapter pattern (§23), command abstraction, telemetry abstraction, connection lifecycle (§10's UAV state machine wired to a real transport). *Dependencies:* a MAVLink library choice (pymavlink/MAVSDK per §15). *Tests:* adapter contract tests against both a real-protocol test harness and a stub. *Risks:* the adapter leaking protocol-specific concepts upward into domain logic (§23's explicit anti-pattern to avoid). *Exit criteria:* domain logic has zero MAVLink-specific imports/types anywhere outside the adapter boundary.

**Phase 4 — Simulator.** *Prerequisites:* Phase 3. *Deliverables:* a simulated-vehicle adapter implementing the identical Vehicle interface (§23), simulated clock, deterministic seeding, fault injection, virtual network modeling. *Dependencies:* ArduPilot/PX4 SITL integration (§23). *Tests:* contract tests proving the simulated adapter satisfies the same pre/post-conditions as the real adapter (§23's explicit requirement). *Risks:* simulation fidelity gaps that let a bug pass simulated testing and surface only against real hardware — mitigated by, not eliminated by, contract-test parity; flagged as an ongoing risk in the Risk Register. *Exit criteria:* a full mission can be planned, dispatched, executed, and completed against a simulated UAV with no code path aware it isn't real, except the vehicle-metadata tag (§23).

**Phase 5 — Routing.** *Prerequisites:* Phase 2 (data model), can proceed in parallel with Phases 3–4. *Deliverables:* the strategic planner (OR-Tools-backed), the mission-level A*/Dijkstra path generator, validation against constraints (§12–13). *Dependencies:* OR-Tools integration. *Tests:* golden-file routing-correctness tests, determinism re-run tests (§37–38). *Risks:* treating OR-Tools' bounded local-search solutions as certified-optimal in operator-facing messaging (§12's explicit caution). *Exit criteria:* every constraint type in §13's data model is enforced by validation, with a passing determinism test suite.

**Phase 6 — Mission Management.** *Prerequisites:* Phases 1, 2, 5. *Deliverables:* mission lifecycle implementation (§10), mission validation, route management integration. *Dependencies:* Phase 5's routing output feeding mission validation. *Tests:* full mission-lifecycle state-machine tests, integration tests against Phase 5. *Risks:* validation not being re-checked on every edit (§10's explicit "any edit reverts to Draft" rule). *Exit criteria:* no mission can reach `Scheduled` without passing every validation gate in §10's transition table.

**Phase 7 — Command Execution.** *Prerequisites:* Phases 3, 4, 6. *Deliverables:* the command lifecycle (§21), actor-per-vehicle dispatch, idempotency/retry/timeout handling, the five-stage safety pipeline (§32). *Dependencies:* Phase 3/4's Vehicle interface as the dispatch target. *Tests:* the full concurrency-risk matrix from §29, fault-injection tests for every failure mode in §27's tables, partial-failure/batch-command tests (§14/§21). *Risks:* this is the single highest-consequence phase in the whole build — under-testing idempotency or authorization-at-dispatch-time (§21) directly threatens the safety requirements in §7. *Exit criteria:* every command type passes the full reliability-table failure-mode suite (§27) against both the real-adapter test harness (or HITL rig) and the simulated adapter, with identical expected outcomes.

**Phase 8 — Telemetry.** *Prerequisites:* Phases 3, 4. *Deliverables:* ingestion gateway, State Management projections, UI streaming, historical persistence (§20, §22). *Dependencies:* NATS/JetStream stood up if not already present from an earlier phase. *Tests:* staleness/sequence-gap detection tests, backpressure/drop-policy tests, load tests at the high end of §3.4's telemetry-rate range. *Risks:* unbounded in-memory accumulation (§40) — mitigated by the explicit bounded-collection review gate. *Exit criteria:* every telemetry category in §22 has its lossless/lossy classification implemented and tested; soak tests show flat memory over extended runs.

**Phase 9 — Backend APIs.** *Prerequisites:* Phases 6–8. *Deliverables:* the full REST/gRPC surface for configuration, missions, routing, monitoring (§26). *Dependencies:* all prior phases' internal services to expose. *Tests:* API contract/black-box tests, authz-boundary tests. *Risks:* API versioning drift — mitigated by §26's schema-evolution discipline established from Phase 2 onward. *Exit criteria:* full OpenAPI/proto coverage with CI-enforced breaking-change detection active.

**Phase 10 — Frontend.** *Prerequisites:* Phase 9 (API surface must exist to build against, though UI work can start against contract stubs earlier). *Deliverables:* map (Cesium/MapLibre/deck.gl per §24), fleet view, mission planner, command interface, telemetry display, mission monitoring (§25). *Dependencies:* the state-management architecture (Zustand/XState/TanStack Query, §25). *Tests:* frontend unit tests, end-to-end browser tests against the simulator (Phase 4), reconciliation/conflict-handling tests (§28). *Risks:* frontend state silently being treated as authoritative — mitigated by §25's explicit "never ground truth" mechanism and its associated tests. *Exit criteria:* an operator can complete a full mission end-to-end through the UI against a simulated fleet, including a forced reconnect scenario.

**Phase 11 — Persistence.** *Prerequisites:* can begin as early as Phase 2 (schema design) but is substantively complete once Phases 6–8 have real data flowing. *Deliverables:* the full PostgreSQL/PostGIS/TimescaleDB schema, geospatial state, telemetry retention tiers, event/audit tables, archival jobs (§19, §36). *Dependencies:* none beyond the schemas from earlier phases. *Tests:* migration tests, retention-policy tests, immutability-enforcement tests (DB role permission checks, §36). *Risks:* retention/archival policy left undefined until storage becomes a problem — mitigated by defining it in this phase, not deferring it. *Exit criteria:* every data category in §36 has an implemented, tested retention/archival policy.

**Phase 12 — Observability.** *Prerequisites:* ideally threaded through every prior phase (instrumentation is cheapest when built in, per §9's "observability by design" principle), substantively complete once the full stack exists to observe. *Deliverables:* metrics, structured logs, traces, audit events (§30). *Dependencies:* OpenTelemetry SDK integration in every service from Phase 3 onward, ideally. *Tests:* verify every domain-specific metric in §30 is actually emitted; trace-continuity tests across the full command-dispatch flow. *Risks:* discovering gaps only during an incident — mitigated by making this an explicit phase with its own exit criteria rather than an ambient assumption. *Exit criteria:* the full end-to-end trace (operator action → ... → telemetry return, §30) is demonstrably reconstructable from the observability stack for a real test mission.

**Phase 13 — Security.** *Prerequisites:* ideally threaded through every prior phase (authn/authz cannot be safely retrofitted), substantively complete once the full trust-boundary model (§31) has a real deployment to enforce it in. *Deliverables:* authentication (OIDC), RBAC, service identity (SPIFFE/SPIRE), secrets management, audit (§31–32). *Dependencies:* an identity provider selection. *Tests:* the full authz-boundary test suite (§37), the compromised-account blast-radius scenarios (§31). *Risks:* treating security as a bolt-on phase rather than a cross-cutting concern from Phase 1 — explicitly flagged as an anti-pattern (§50) this build strategy is structured to avoid by having security-relevant tests (idempotency, authorization-at-dispatch) present from Phase 7 onward, with this phase formalizing and completing the coverage. *Exit criteria:* every command type passes the full Safety and Command Authorization stage-by-stage test suite (§32).

**Phase 14 — Distributed Deployment.** *Prerequisites:* Phases 1–13 complete and operating successfully as Architecture A (Pragmatic/Lean). *Deliverables:* the service-splitting migration described above, K3s/multi-site deployment, the edge-first/cloud-as-enhancement synchronization pattern (§34–35). *Dependencies:* an actual, measured need per the thresholds in §33 — this phase is explicitly not started speculatively. *Tests:* the full network-failure/partition test suite (§37), multi-site failover tests. *Risks:* introducing distributed-systems complexity before it's earned — this is precisely the anti-pattern (§50) the phase's own entry gate (measured need, not speculative) exists to prevent. *Exit criteria:* the deployment demonstrably survives the specific failure scenarios named in §27/§34 (network partition, site-local outage, reconnection) with the defined recovery behavior.

**Phase 15 — Production Hardening.** *Prerequisites:* Phase 14 (or, for an Architecture-A-only deployment, Phase 13). *Deliverables:* resilience validation, disaster-recovery procedures, load/stress/soak testing at target scale, fault-injection campaigns, operational runbooks. *Dependencies:* all prior phases. *Tests:* the full test taxonomy in §37, run at production-representative scale. *Risks:* declaring "production ready" without having actually executed the fault-injection and soak-test suites — this phase's exit criteria exist specifically to prevent that. *Exit criteria:* every failure mode in §27's tables has been *demonstrated*, not merely designed, to recover as specified, under load, at the deployment's target scale.

---

---

## 48. Risk Register

| Risk | Probability | Impact | Severity | Mitigation | Detection | Recovery |
|---|---|---|---|---|---|---|
| Distributed state inconsistency (two components believe they're authoritative) | Medium (if the single-writer discipline in §20 is not enforced in code review) | High — can lead to conflicting commands or stale-state-driven unsafe decisions | High | Single-writer-per-aggregate mechanism, DB role permissions, leased ownership registry (§20) | Automated tests asserting only one writer role has `UPDATE` grants per table; anomaly monitoring on conflicting-write attempts | Reconciliation against the authoritative store; incident review of the permission gap that allowed it |
| Race conditions in command dispatch | Medium | High — could double-execute or misorder a physical command | High | Actor-per-vehicle serialization, idempotency keys, optimistic concurrency (§21, §29) | Property-based concurrency tests (§37), production monitoring of duplicate-idempotency-key rejections | Idempotent-by-design receivers make most races safe no-ops; audit trail enables forensic reconstruction (§38) |
| Routing/optimization algorithmic performance degradation at scale | Medium (unvalidated at the high end of §3.4's range) | Medium — degraded planning latency, not a safety event given the tactical-layer fallback | Medium | Layered algorithm choice (§12); tactical layer never depends on strategic-layer performance | Route-calculation latency SLO monitoring (§39) | Fall back to simpler/cached routes; scale the worker pool horizontally |
| Multi-UAV coordination failure at high fleet counts | Medium (explicitly flagged as needing load validation, §12/§14) | High if it manifests as a deconfliction failure | High | Reservation-based tactical deconfliction plus an always-available deterministic distributed fallback independent of the central coordinator (§14) | Separation-violation monitoring, deconfliction-service health checks | The distributed fallback is designed to require no recovery step — it's a standing safety net, not a recovery mechanism |
| Network instability (UAV links, operator links, inter-service) | High (an explicit, expected operating condition, not an edge case) | Medium — the system is designed to degrade safely, not to prevent this class of failure | Medium | The full reliability-table treatment in §27; idempotency and reconciliation throughout | Heartbeat/staleness monitoring per §30's domain-specific metrics | Reconnection/reconciliation protocol (§28) |
| Stale state driving an unsafe decision | Low if staleness bounds are enforced everywhere they're specified | High | High | Explicit staleness bounds tied to `telemetry_staleness_seconds` gating command validation (§32) | Staleness-bound-breach metric/alert (§30) | Commands held, not sent, past the bound; only RTL/emergency-class remain eligible |
| Duplicate commands | Low given the idempotency-key mechanism | Medium-High depending on command type | Medium | Idempotency keys + MAVLink confirmation-field defense-in-depth (§21) | Duplicate-key-rejection metrics | No recovery needed — duplicates are designed to be safe no-ops |
| Message ordering violations | Low-Medium (expected under degraded links) | Medium | Medium | Per-UAV monotonic sequence numbers, bounded reorder buffers (§27) | Sequence-gap detection | Resync request, not blind retransmission |
| Database growth (telemetry/audit volume) | High (monotonic by nature) | Low if retention policy is implemented; High if not | Medium | Tiered retention/compression/archival (§19, §36) | Storage-growth trend monitoring | Enforced retention-class expiry jobs |
| Telemetry volume exceeding ingestion capacity | Medium at the high end of §3.4's range | Medium — degrades to sampling/dropped bulk telemetry, not a safety event given the priority-channel separation | Medium | Per-consumer sampling, safety-relevant-channel isolation from bulk telemetry (§22) | Dropped-sample counters (§22) | Horizontal scaling of the ingestion gateway (§41) |
| Memory growth from unbounded accumulators | Medium if not enforced in review | Medium-High (gradual degradation, eventual crash) | Medium-High | Explicit bound/eviction-policy requirement at introduction time, treated as a review-blocking defect (§40) | Soak-test memory-trend assertions (§37) | Requires a code fix, not a runtime recovery — this is why the review-gate mitigation matters more than any runtime detection |
| Simulation fidelity gaps | Medium (inherent to any simulation) | Medium — a bug that passes simulated testing but surfaces on real hardware | Medium | Contract-test parity between real and simulated adapters (§23); does not eliminate fidelity risk, only bounds it to genuinely physics-dependent behavior | HITL testing for firmware/timing-sensitive behavior (§23) | N/A — this risk is managed by testing depth, not runtime recovery |
| Frontend rendering performance at large fleet counts | Low-Medium | Low (UX degradation, not a safety event, given frontend-state-is-never-authoritative) | Low | deck.gl GPU-instanced rendering, selector-granular state (§24–25) | Frame-time monitoring (§39) | Reduce update rate/entity detail under load rather than freeze |
| Cloud dependency for safety-relevant function | Low, by design (§34's edge-first architecture explicitly prevents this) | Would be Critical if it occurred | Critical if the architecture were violated | The architectural rule itself: cloud never holds command authority (§34) | Architecture review / deployment audit against this rule | N/A — prevented by design, not recovered from |
| Vendor lock-in (cloud-specific managed services) | Medium if not actively managed | Low-Medium (migration cost, not an operational failure) | Low-Medium | Confine provider-specific services to the optional cloud-analytics tier; keep the safety-critical layer on portable primitives (§34, §52) | Periodic architecture review of what's provider-specific | Migration to a portable equivalent, planned rather than forced |
| Operational burden exceeding team capacity | Medium if distributed infrastructure is adopted prematurely | Medium-High | Medium-High | The explicit scale-gated adoption thresholds throughout (§18, §33, §41) | Team feedback, incident/toil tracking | Defer/reverse premature infrastructure adoption |
| Security compromise (operator account) | Low-Medium | High if the compromised role has broad scope | High | Per-mission/per-UAV RBAC scoping, cooldowns, step-up auth, two-person rule for the highest-consequence actions, session revocation (§31) | Anomaly detection on command patterns, full audit attribution (§30–31) | Session revocation, incident review via the immutable audit trail |
| Insufficient observability during an incident | Low if §30 is implemented as specified | High if it occurs | Medium | Observability-by-design principle threaded from Phase 3 onward (§9, build strategy Phase 12) | N/A (this risk *is* the detection gap) | Retroactive instrumentation — costly, which is exactly why it's built in from early phases instead |
| Over-engineering (adopting Architecture B/C complexity before it's earned) | Medium — a real risk this report itself is written to guard against | Medium (wasted effort, slower initial delivery, harder onboarding) | Medium | Explicit, named scale/complexity thresholds for every escalation decision (§18, §33, §41, this section's Build Strategy Phase 14 gate) | Team velocity/onboarding-time tracking, complexity audits | Deliberate simplification back toward Architecture A where a threshold was crossed speculatively rather than by measured need |

---

---

## 49. Architecture Anti-Patterns

Each is explained by the specific failure mode it produces in this system, not abstractly:

- **Shared mutable global state** — in this system, this would mean two bounded contexts directly reading/writing the same in-memory or database structure instead of going through the owning context's contract. Danger: it destroys the single-writer guarantee (§20) that prevents the "two components both think they're authoritative" failure — directly enabling the split-brain command-authority scenario named as the most dangerous failure mode in §27's network-partition analysis.
- **Multiple authorities for the same state** — the generalized form of the above; explicitly prevented by the single-writer-per-aggregate mechanism (§20), not merely discouraged by convention.
- **Business logic inside the gateway layer** — if the Telemetry Ingestion or Command dispatch gateway starts making domain decisions (e.g., deciding a command is illegal) rather than purely transporting to the owning domain service, the safety-relevant validation logic in §32 becomes duplicated and can drift from the authoritative version — precisely the "UI and backend silently drifting apart" hazard named in §32's impossible-command-rejection discussion, generalized to any gateway layer.
- **UI treated as source of truth** — explicitly and repeatedly ruled out (§25, §28) — the frontend's state is always a possibly-stale projection; treating it otherwise would let a stale client-side geofence or vehicle-state view drive a command decision, which §32's freshness-bound requirement exists specifically to prevent.
- **Direct database sharing between independent services** — once Command Execution or Simulation are split into their own services (§9), they must not reach into another context's tables directly; doing so recreates a distributed monolith with none of a monolith's simplicity and none of a service architecture's isolation, and breaks the migration path described above (extraction only works cleanly if contracts, not shared tables, are the coupling point).
- **Excessive microservices** — explicitly rejected as the default (§8's decision matrix, §61's prohibition) — splitting every bounded context into its own service before the fleet/team scale justifies it multiplies network hops on the command-latency-critical path (§39) for no corresponding benefit at initial scale.
- **Synchronous chains across many services** — if Command Execution's dispatch path ever grows to require several sequential synchronous calls across services before reaching the vehicle, the command-latency SLOs in §39 become the sum of every hop's latency and every hop's availability becomes a joint dependency — directly undermining the reliability requirements in §7.
- **Uncontrolled retries** — explicitly ruled out for non-idempotent operations (§21, §27's retry-policy tables) — a blind retry of a state-changing command is the exact mechanism by which "duplicate command" (§7) becomes a real incident rather than a handled, expected condition.
- **Unlimited in-memory telemetry** — the specific, named failure mode §40 exists to prevent; in this domain it manifests as a slow-onset backend crash under completely normal, expected operation (continuous telemetry from a live fleet), which is why §40 treats it as a code-review-blocking defect rather than a performance nicety.
- **Unbounded queues** — the command-dispatch and simulation-job queues specifically (§40); an unbounded queue defers an out-of-memory failure to a later, harder-to-diagnose point and defeats the backpressure principle (§9) that is supposed to make overload visible and safe rather than silently catastrophic.
- **Implicit state transitions** — directly prevented by the explicit transition-table + guard-clause + DB-constraint + version-column enforcement stack in §10; an implicit transition (a raw field assignment bypassing the state machine) is exactly what that four-layer stack exists to make structurally impossible, not merely discouraged.
- **Protocol leakage across domain layers** — MAVLink types/concepts appearing in Mission Management or the UI layer instead of being translated once at the vehicle-adapter boundary (§17, §23) — this would recreate the exact coupling that makes swapping or adding a vehicle protocol later an expensive rewrite instead of a new adapter.
- **Hard-coded coordinate assumptions** — the single most safety-relevant anti-pattern named anywhere in this report; §13's entire data-model section exists to make "which altitude reference, which CRS" structurally explicit rather than assumed, because this class of ambiguity is a documented real-world source of controlled-flight-into-terrain risk.
- **Ambiguous altitude semantics** — the specific instance of the above; explicitly prevented by disallowing any bare `altitude`/`height` field anywhere in the schema (§13), enforced by a linter, not by developer discipline alone.
- **Event systems without schema governance** — if NATS/JetStream events are introduced without the same schema-evolution discipline as REST/gRPC (§26), the decoupling benefit of eventing is paid for with silent consumer breakage whenever an event payload changes shape — the same schema-registry and additive-only discipline from §15/§26 must apply to event payloads, not just request/response APIs.
- **Distributed systems without observability** — explicitly what Phase 14's gating (Build Strategy) is designed to prevent: distributed deployment is not introduced until the observability stack from Phase 12 is already in place to actually operate it; a distributed system stood up before its own observability is a system nobody can safely debug.
- **Infrastructure introduced without scaling need** — the umbrella anti-pattern this entire report is structured to counter, made concrete by naming an explicit trigger condition for every escalation (Kafka/Redpanda in §18, Kubernetes in §33, a dedicated TSDB in §19, microservices splitting in §9/§47) rather than leaving "when do we need this" as a vague future judgment call.

---

---

## 50. Make-or-Buy Analysis

| Subsystem | Decision | Reasoning |
|---|---|---|
| Domain model, state machines, command contracts, mission/routing data model | **Build internally** | This is the system's actual intellectual property and differentiation (§9's "core" classification) — no external product encodes this domain's specific rules. |
| Routing/optimization algorithms | **Integrate open-source (OR-Tools) + build domain layer on top** | §12's verified evaluation: OR-Tools is a mature, permissively-licensed, actively-maintained solver; reimplementing CP-SAT/VRP solving internally would be pure waste. The domain-specific airspace graph/cost model built on top of it is where the real engineering investment belongs. |
| Vehicle simulation (SITL/physics) | **Integrate open-source (ArduPilot/PX4 SITL, Gazebo, optionally Cosys-AirSim)** | §23's explicit recommendation: building a credible flight-dynamics/autopilot-behavior model from scratch is a multi-year undertaking duplicating mature ecosystems. |
| Identity/authentication | **Buy/integrate (OIDC-compatible IdP)** | §9, §31: a generic, security-critical subdomain with no domain differentiation; bespoke auth is a long-tail liability. |
| Database engine | **Buy/integrate (PostgreSQL + PostGIS + TimescaleDB)** | §19: mature, extension-based, avoids building storage/indexing/query infrastructure that has no differentiation value. |
| Message broker | **Buy/integrate (NATS/JetStream, or nothing until needed)** | §18: infrastructure with no domain-specific value; building a message bus is explicitly out of scope. |
| Observability stack | **Buy/integrate (OpenTelemetry + Prometheus/Grafana/Loki/Jaeger)** | §30: a generic, solved-problem subdomain; the differentiating instrumentation is *what* is measured (domain-specific metrics), not the measurement infrastructure itself. |
| Mapping/geospatial rendering | **Buy/integrate (Cesium, MapLibre, deck.gl, PostGIS/GEOS/PROJ)** | §24: no organization should be building a WebGL globe-rendering engine or a geodesy library from scratch; the differentiation is in how these are composed and what domain data drives them. |
| Frontend framework and state libraries | **Buy/integrate (React, Zustand/XState, TanStack Query)** | §25: generic web-application infrastructure; differentiation is entirely in the domain-specific UI built on top. |
| Command execution service, safety pipeline | **Build internally** | §21, §32: this is where the system's safety-critical differentiation lives; no off-the-shelf product encodes this domain's specific command-authorization/idempotency/staleness rules. |
| Kubernetes/container orchestration | **Buy/integrate only once justified (managed K8s or K3s)** | §33: infrastructure, not differentiation — and explicitly not adopted before its complexity is earned. |

**Strategic IP vs. commodity infrastructure, summarized:** the domain model, state machines, command/safety pipeline, and the routing data model's coordinate/constraint discipline are this platform's actual strategic value. Everything else in this table — databases, brokers, observability, mapping, simulation physics, identity — is commodity infrastructure best obtained from mature existing sources, consistent with the "generic contexts" classification established in §9.

---

---

## 51. Replaceability Strategy

**Core / hard to replace** (per §9's classification, expanded): the domain model, state machines (§10), command/event contracts (§9, §21, §26), the mission/routing data model (§13), and the Vehicle interface abstraction (§23). These are hard to replace by design — they encode the system's actual behavior and safety guarantees, and changing them is a domain decision, not an infrastructure swap. They should be stable, well-tested, and changed deliberately (§54).

**Replaceable, with the abstraction boundary that preserves it:**

| Component | Abstraction boundary | What preserves replaceability |
|---|---|---|
| Database engine | The persistence-as-library-convention principle (§9): each bounded context owns its schema behind its own contract, never queried directly by another context | Swapping PostgreSQL for another engine (unlikely, but theoretically) or adding a specialized store for one category (§19's stated triggers) touches only that context's internals |
| Message broker | NATS is accessed only through the internal event/command contracts (§9, §21), never referenced by type in domain logic | Swapping NATS for Kafka/Redpanda if the §18 trigger is met requires no domain-logic changes, only the transport binding |
| Cloud provider | The provider-portable-primitives rule (§34, §52): safety-critical layer uses only Postgres, a standard broker, plain containers — never provider-specific managed services | Migrating cloud providers affects only the optional cloud-aggregation tier, never the edge/control-plane |
| Observability platform | OpenTelemetry as the instrumentation-layer abstraction (§30) | Swapping the self-hosted stack for a managed platform (or vice versa) requires no changes to instrumented code, only backend/exporter configuration |
| Mapping provider | The four-coordinate-representation boundary (§24): storage/compute/protocol/visualization are already explicitly separate, so the visualization layer specifically is isolated | Swapping Cesium/MapLibre for an alternative renderer touches only the visualization-coordinate consumption code, not routing/geofencing math |
| Vehicle protocol/SDK | The Vehicle interface (§23) | Adding support for a non-MAVLink vehicle (a different manufacturer's SDK) is a new adapter, not a domain-logic change |
| Deployment orchestrator (Compose ↔ K3s ↔ managed K8s) | Container packaging as the constant; orchestrator is purely a deployment-time choice (§33) | Moving between orchestrators changes deployment manifests only, never application code |

**Deliberately not abstracted:** internal function calls within a single bounded context, the specific choice of FastAPI vs. an equivalent Python framework for the core application (a real but low-stakes swap that doesn't justify an abstraction layer), and the specific frontend component library choices within React — these have no realistic near-term swap scenario and abstracting them would be pure speculative complexity, the exact YAGNI violation this report's own ground rules (§8, §61) warn against.

---

---

## 52. Architecture Decision Records

For each: decision, context, alternatives considered, rationale, consequences, reversibility.

**ADR-001 — Architecture style: Modular core + selective services.** *Context:* needed a macro-architecture balancing initial-team velocity against the safety/scaling needs of Command Execution and Telemetry Ingestion. *Alternatives:* pure modular monolith, full microservices, event-driven-everywhere. *Rationale:* §8's decision matrix — full monolith under-isolates the two contexts with genuinely different latency/failure profiles; full microservices over-pays in complexity at initial scale. *Consequences:* two languages (Python core, Rust/Go for the split services) from day one; a real, if small, service-to-service contract discipline is required immediately. *Reversibility:* Medium — re-merging a split service back into the core is more disruptive than the reverse, so this decision is asymmetric; err toward the monolith-first Architecture A for genuinely small deployments.

**ADR-002 — Single-writer-per-aggregate for state ownership.** *Context:* preventing the "multiple components believe they're authoritative" failure class. *Alternatives:* convention-only discipline; distributed-lock-everywhere; CRDTs/merge-based state. *Rationale:* §20 — a structural mechanism (leased registry, DB role permissions, API-boundary enforcement) is required, not developer discipline alone, given the safety stakes. *Consequences:* every new piece of state must be explicitly assigned an owner before it's introduced. *Reversibility:* High for any individual piece of state (reassigning ownership is a contract change, not an architectural rewrite); Low for abandoning the principle system-wide (would reintroduce the exact failure class it prevents).

**ADR-003 — Vehicle interface abstraction with contract-parity simulation.** *Context:* real and simulated aircraft must be interchangeable to the rest of the system. *Alternatives:* separate code paths for real vs. simulated with domain-logic branching; simulation as an afterthought bolted onto a real-vehicle-only design. *Rationale:* §23 — branching domain logic on "is this simulated" is an explicit anti-pattern; a shared interface with contract tests is the only design that keeps simulation genuinely useful for validating production logic. *Consequences:* every new command/telemetry field must be added to both adapters and re-validated by contract tests. *Reversibility:* Low — this is a foundational, Phase-3/4 decision (§48); retrofitting it after domain logic has already branched on simulation status would be a significant rewrite.

**ADR-004 — Domain state machines with layered enforcement.** *Context:* preventing invalid state transitions structurally, not just by validation convention. *Alternatives:* validation-only (no dedicated FSM structure); a heavyweight formal-methods/model-checked state machine. *Rationale:* §10's four-layer stack (guard clauses, transition table, DB constraint, version column) — proportionate to the risk without requiring formal verification tooling this team likely doesn't need at this stage. *Consequences:* every new state or transition requires updating the table and its DB constraint together. *Reversibility:* Medium — the transition table itself is easy to extend; removing the enforcement layers would be a deliberate safety regression, not a neutral simplification.

**ADR-005 — Command idempotency and the five-stage command pipeline.** *Context:* commands affect physical aircraft and must survive retries/duplication/reordering safely. *Alternatives:* at-most-once delivery (simpler, unsafe); trusting broker-level "exactly-once" claims without an application-level idempotency key. *Rationale:* §21's explicit finding that broker "exactly-once" is really at-least-once-plus-dedup, and the dedup window can be shorter than a plausible reconnection gap — the application-level idempotency key is the real guarantee. *Consequences:* every state-changing command requires a client-supplied idempotency key and a receiver designed as a pure function of (state, key). *Reversibility:* Low — removing this after commands are live would reopen the exact duplicate-command safety hazard named in §7.

**ADR-006 — PostgreSQL + PostGIS + TimescaleDB as the single relational/geospatial/time-series store.** *Context:* avoiding unjustified polyglot persistence while still meeting geospatial and time-series needs. *Alternatives:* MongoDB; a dedicated TSDB (InfluxDB/QuestDB) from day one; splitting geospatial into a separate spatial database. *Rationale:* §19 — both PostGIS and TimescaleDB are extensions of the same engine, giving full capability with one operational surface; MongoDB's time-series/geospatial combination is notably weaker per the verified limitation that `$near`/`$nearSphere` aren't usable on time-series collections. *Consequences:* one backup/replication/operational story for the vast majority of durable state. *Reversibility:* Medium — migrating a specific data category out later (§19's stated triggers) is possible without touching the rest, but migrating away from Postgres entirely would be a major undertaking.

**ADR-007 — NATS/JetStream as the default internal broker; no broker until genuinely needed.** *Context:* telemetry/event decoupling needs without premature distributed-messaging complexity. *Alternatives:* Kafka/Redpanda from day one; RabbitMQ; no broker, ever (pure request/response). *Rationale:* §18 — NATS's operating envelope comfortably covers the telemetry volume implied by §3.4's ranges, with far lower operational cost than Kafka-class systems; a broker is skipped entirely below the stated triggers. *Consequences:* an in-process event dispatcher is used until the trigger is met, then swapped for NATS behind the same contract (§9). *Reversibility:* High — this is explicitly designed as a staged introduction, not a one-way door.

**ADR-008 — Edge-first deployment: local control plane is always authoritative; cloud is an optional enhancement layer.** *Context:* the system must retain full command authority during a total, indefinite cloud/network outage. *Alternatives:* cloud-primary with edge caching; a fully synchronous two-way-sync hybrid. *Rationale:* §34's explicit safety reasoning — losing command authority mid-mission is a physical hazard, not a degraded-feature inconvenience; local-first writes with cloud as a downstream replica (outbox/store-and-forward pattern) avoids conflict-resolution complexity with no safety payoff. *Consequences:* every safety-relevant decision (geofence, failsafe, RTL trigger) must be evaluable locally with zero external dependency. *Reversibility:* Low — this is a foundational safety property, not an optimization; reversing it would mean accepting the exact hazard §34 was written to prevent.

**ADR-009 — Kubernetes deferred until explicit, named thresholds are met.** *Context:* avoiding premature operational complexity while keeping a credible scaling path. *Alternatives:* adopt Kubernetes from day one "because it's production-grade"; avoid container orchestration entirely, even at scale. *Rationale:* §33's explicit threshold analysis (service count, dedicated platform role, multi-region/multi-site need, or hundreds-of-aircraft scale) — Docker Compose and K3s cover the full range up to those thresholds with materially less operational burden. *Consequences:* the team must actively track when a threshold is crossed rather than defaulting to the more complex option by habit. *Reversibility:* High — this is explicitly a staged decision with a defined trigger, not a one-way commitment either direction.

**ADR-010 — Polyglot service implementation (Python core, Rust command execution, Go telemetry gateway, TypeScript console).** *Context:* per-subsystem requirements (safety-critical correctness, connection-concurrency, numerical/UAV ecosystem depth, browser integration) are different enough that one language would materially compromise at least one of them. *Alternatives:* single-language (Python-only) system; single-language (Go-only) system. *Rationale:* §15's per-subsystem evaluation table — the performance/safety delta between Python and Rust for command execution specifically, and the concurrency-ergonomics delta for Go in the telemetry gateway, are large enough to justify the onboarding/contract-discipline cost. *Consequences:* requires schema-defined, code-generated contracts (protobuf/OpenAPI) as a hard discipline, not an optional nicety (§15). *Reversibility:* Medium — collapsing to fewer languages later (§15's explicit small-team fallback) is a real, named option if team size or velocity pressure warrants it.

---

---

## 53. Critical Early Decisions

These must be finalized before substantial implementation, because changing them later is expensive:

- **Domain model and bounded-context boundaries (§9).** Downstream contracts, database schemas, and service boundaries all derive from this; a boundary drawn wrong is felt everywhere.
- **State ownership rules (§20).** Retrofitting single-writer discipline after multiple components have already grown used to writing the same state directly is a significant, risky refactor, not a config change.
- **The Vehicle interface / UAV protocol abstraction (§23).** Everything above it — mission planning, execution, the UI — is built assuming real and simulated aircraft are interchangeable; branching domain logic on simulation status early would be very costly to unwind later.
- **Coordinate and altitude semantics (§13).** The single most safety-relevant early decision in this report; an ambiguous altitude field that ships even briefly can propagate into stored historical data, UI assumptions, and operator habits that are all expensive to correct later.
- **Command semantics: idempotency keys and the five-stage pipeline (§21, §32).** Adding idempotency after commands are already live in production means reconciling a period of un-deduplicated command history, a genuinely hard retrofit.
- **Mission lifecycle and event semantics (§10, §26).** The state machine and its emitted events are consumed by every downstream context; changing the event vocabulary after multiple consumers exist requires a coordinated migration.
- **The persistence model's single-cluster, extension-based approach (§19).** Not because it's unchangeable, but because *not* deciding this early (letting different contexts independently pick different databases) is exactly the unjustified-polyglot-persistence anti-pattern this report explicitly warns against — the cost of not deciding is higher than the cost of the decision itself.

---

## 54. Deferred Decisions

These should intentionally remain flexible, with the abstraction established now so the decision can stay deferred without cost:

- **The exact message broker** (NATS vs. eventual Kafka/Redpanda, §18) — deferred behind the internal event-contract abstraction (§9); the trigger condition is named, the choice itself is not needed until that trigger fires.
- **The exact deployment orchestrator** (Compose vs. K3s vs. managed Kubernetes, §33) — deferred behind container packaging as the stable unit; orchestrator choice is a deployment-time, not a code-time, decision.
- **The cloud provider** (§34) — deferred behind the provider-portable-primitives rule; only the optional cloud-aggregation tier is provider-specific at all, and even that is deliberately kept swappable.
- **Advanced optimization framework choices beyond OR-Tools** (§12, Architecture C) — deferred because they only matter if the product roadmap commits to routing/coordination research as a differentiator; the domain layer built on top of OR-Tools today does not need to anticipate that commitment.
- **Large-scale partitioning strategy for telemetry/historical data** (§19, §41) — deferred behind the tiered-retention/hypertable-partitioning approach already handling the near-term range; a genuinely different partitioning scheme (e.g., true multi-node sharding) is only needed past a threshold this report explicitly declines to guess at without load-testing evidence.
- **Whether a GraphQL BFF layer is ever added** (§26) — deferred entirely; REST/WebSocket/gRPC cover every identified need today, and GraphQL's narrow, optional use case (rich composite console views) can be added later without touching the core API contracts.

---

---

## 55. Final Recommendation

1. **Recommended architecture:** Modular core (Python/FastAPI) with Command Execution (Rust), Telemetry Ingestion (Go), and Simulation (C++/Python orchestration) split into independent services from day one; actor-per-vehicle concurrency inside Command Execution; full microservices and event-driven-everywhere explicitly rejected at initial scale (§8, Technology Decision Matrices above).
2. **Recommended technology stack:** Python/FastAPI (core), Rust/Axum (command execution), Go (telemetry gateway), TypeScript/NestJS (console BFF), React + Zustand/XState + TanStack Query (frontend), PostgreSQL + PostGIS + TimescaleDB (persistence), Redis (ephemeral cache/coordination), NATS/JetStream (internal eventing, introduced when its trigger is met), Cesium + MapLibre + deck.gl (mapping), OR-Tools (strategic optimization), ArduPilot/PX4 SITL + Gazebo (simulation), OpenTelemetry + Prometheus/Grafana/Loki/Jaeger v2 (observability), SPIFFE/SPIRE (service identity).
3. **Recommended routing approach:** layered by problem type (§11–12) — A*/Dijkstra for mission-level point-to-point paths, OR-Tools CP-SAT/VRP for strategic fleet-to-task assignment, D* Lite/incremental A* plus a deterministic rule-based fallback for tactical replanning, reservation-based 4D deconfliction for multi-UAV coordination — never one monolithic "routing engine."
4. **Recommended communication model:** REST for CRUD, WebSocket for browser real-time, gRPC for internal RPC, NATS for internal eventing/telemetry fan-out, MQTT at constrained edges, MAVLink strictly as the vehicle protocol translated once at the adapter boundary (§17).
5. **Recommended state model:** single-writer-per-aggregate ownership, CQRS for Mission/Command Execution specifically, event-sourced command/mission-execution history, everything else standard versioned CRUD (§20).
6. **Recommended telemetry architecture:** category-differentiated (high-frequency/operational/historical/UI/analytics) with per-category lossless/lossy classification, safety-relevant events on a structurally separate guaranteed-delivery channel from bulk position data (§22).
7. **Recommended command architecture:** durable write-ahead command queue, actor-per-vehicle dispatch, idempotency keys as the real "exactly-once" guarantee, the five-stage transport/authorization/validation/execution/acknowledgement pipeline (§21, §32).
8. **Recommended database strategy:** one PostgreSQL cluster with PostGIS and TimescaleDB extensions as the durable core; Redis for ephemeral state only; object storage for blobs/archive; no MongoDB, no dedicated TSDB, no broker-as-database, by default (§19).
9. **Recommended simulation strategy:** integrate ArduPilot/PX4 SITL and Gazebo rather than building a flight-dynamics model from scratch; enforce contract parity between real and simulated vehicle adapters via shared interface plus contract tests (§23).
10. **Recommended deployment model:** Docker Compose for dev and small production; K3s for edge/fleet-site deployment; managed Kubernetes deferred until named thresholds are met; edge-first architecture where the local control plane is always authoritative and cloud is a strictly optional enhancement (§33–34).
11. **Recommended observability stack:** OpenTelemetry instrumentation everywhere; self-hosted Prometheus/Grafana/Loki/Jaeger v2 as the always-available local path; OpenSearch for the tamper-evident audit trail; optional managed-platform forwarding for cross-site rollups (§30).
12. **Recommended security architecture:** OIDC/SSO authentication, per-mission/per-UAV-scoped RBAC (never global), SPIFFE/SPIRE internal mTLS, protocol-native vehicle-link signing, the never-both-command-and-grant-command-authority admin-role rule (§31–32).
13. **Recommended alternatives:** Architecture A (Pragmatic/Lean, Python-monolith) for genuinely small deployments; Architecture C (Research/High-Performance) only if algorithm/simulation research is an explicit product differentiator (§46).
14. **Technologies explicitly rejected (as defaults):** Kubernetes at initial scale; Kafka/Redpanda at initial scale; MongoDB; a dedicated time-series database; GraphQL as the system-wide API style; genetic/evolutionary routing algorithms; sampling-based motion planners as a core GCS service; formation-flying coordination (no stated requirement); Mapbox GL JS (proprietary licensing) and Google Maps Platform (no-cache ToS conflicting with the offline requirement) as the default mapping engines; MinIO Community Edition for new self-hosted deployments given its 2025–2026 licensing/archival status; Nomad given HashiCorp's BSL license and IBM acquisition trajectory (viable but flagged, not excluded).
15. **Reasons for rejection:** in every case above, the technology scored well on general popularity/maturity but poorly against this system's *specific* requirements (operational-complexity budget at initial scale, offline/degraded-connectivity operation, safety-relevant determinism/reproducibility, or a direct licensing conflict) — never rejected on unsupported grounds, always with the specific disqualifying requirement named in its originating section.
16. **Components to build in-house:** domain model, state machines, command/safety pipeline, routing data model and its coordinate/constraint discipline, the Vehicle interface abstraction (§51's make-or-buy verdict).
17. **Components to adopt from existing technologies:** OR-Tools, ArduPilot/PX4 SITL + Gazebo, PostgreSQL/PostGIS/TimescaleDB, NATS, an OIDC identity provider, OpenTelemetry stack, Cesium/MapLibre/deck.gl, React ecosystem libraries (§51).
18. **Decisions that must be made immediately:** domain/bounded-context boundaries, state-ownership rules, the Vehicle interface, coordinate/altitude semantics, command idempotency semantics, the persistence model's single-cluster approach (§54).
19. **Decisions that can be deferred:** exact broker, exact deployment orchestrator, cloud provider, advanced optimization frameworks beyond OR-Tools, large-scale telemetry partitioning strategy, whether a GraphQL BFF is ever added (§55).
20. **Practical implementation roadmap:** the 15-phase Build Strategy above, beginning with the domain model and core contracts (Phases 1–2) before any infrastructure decision is locked in, reaching a fully operational Architecture-A-equivalent system by Phase 13, and escalating to distributed deployment (Phase 14) and production hardening (Phase 15) only once the named, measured thresholds throughout this report are actually met.

---

---

## 56. Final Architecture Summary

**Recommended Architecture:** Modular core with selective service extraction (Command Execution, Telemetry Ingestion, Simulation split out from day one); actor-per-vehicle concurrency; edge-first deployment with cloud as an optional enhancement layer.

**Recommended Languages:** Python (core/API/data), Rust (command execution), Go (telemetry gateway), TypeScript (console BFF/frontend), C++ (simulation internals, inherited from SITL/Gazebo).

**Recommended Frameworks:** FastAPI (core), Axum (command execution), NestJS (console BFF), React (frontend).

**Recommended Databases:** PostgreSQL + PostGIS + TimescaleDB (single cluster), Redis (ephemeral only), S3-compatible object storage (archival).

**Recommended Messaging:** NATS/JetStream (internal, introduced when its trigger is met); no broker before that; MQTT at constrained edges; Kafka/Redpanda deferred to a named, unlikely-at-initial-scale trigger.

**Recommended Routing Engine:** A*/Dijkstra (mission-level), OR-Tools CP-SAT/VRP (strategic), D* Lite + deterministic fallback (tactical), reservation-based 4D search (multi-UAV deconfliction) — five distinct layers, never one engine.

**Recommended Simulation Platform:** ArduPilot/PX4 SITL + Gazebo, with a Vehicle-interface contract shared with the real-vehicle adapter.

**Recommended Mapping Stack:** Cesium (3D/terrain) + MapLibre (2D) + deck.gl (large-entity-count rendering layer), PostGIS/GEOS/GeographicLib/PROJ (backend geospatial).

**Recommended API Strategy:** REST (CRUD), WebSocket (real-time), gRPC (internal), schema-evolution-with-backward-compatibility as the default versioning discipline.

**Recommended State Strategy:** single-writer-per-aggregate, CQRS for mission/command execution, event-sourced command history, frontend state as a never-authoritative projection.

**Recommended Deployment:** Docker Compose (dev/small prod), K3s (edge/fleet-site), managed Kubernetes deferred to named thresholds.

**Recommended Observability:** OpenTelemetry + self-hosted Prometheus/Grafana/Loki/Jaeger v2 + OpenSearch for audit.

**Recommended Security:** OIDC/SSO, per-mission/per-UAV RBAC, SPIFFE/SPIRE internal identity, five-stage command safety pipeline.

**Primary Alternative:** Architecture A (Pragmatic/Lean) for small initial deployments — same domain core, monolithic infrastructure.

**Secondary Alternative:** Architecture C (Research/High-Performance) if algorithm/simulation research becomes an explicit product differentiator.

**Major Rejected Technologies:** Kubernetes and Kafka/Redpanda at initial scale, MongoDB, dedicated TSDBs, GraphQL as a system-wide style, genetic/evolutionary routing algorithms, Mapbox GL JS and Google Maps Platform as default mapping engines.

**Highest-Risk Decisions:** the Vehicle interface abstraction and coordinate/altitude semantics (§54) — both foundational, both expensive to retrofit, both directly safety-relevant.

**First Implementation Milestone:** Phase 1–2 complete — a fully tested domain model (state machines, invariants) and schema-defined core contracts (API/event/command schemas, the routing data model with its explicit coordinate/altitude discipline) — before any service is stood up or any infrastructure technology is deployed.
