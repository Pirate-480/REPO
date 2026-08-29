# System Architecture Specification & Research Report
## Greenfield Multi-UAV Ground Control, Autonomous Fleet Orchestration & Mission Planning Platform

---

### Document Control & Scope Notice

* **Document Classification:** Technical Architecture & Systems Engineering Specification
* **Target Domain:** Greenfield Multi-UAV Ground Control Station (GCS) and Autonomous Mission Planning Platform
* **Operational Profile:** Real physical aircraft and high-fidelity simulated vehicles, multi-operator concurrent control, multi-mission execution, and degraded/intermittent-connectivity operation as first-class architectural drivers.
* **Baseline Assumption:** Greenfield implementation; zero legacy code or deprecated architectural debt assumed.
* **Epistemological Taxonomy:** In accordance with rigorous systems engineering reporting standards, findings and decisions throughout this document are classified using explicit labels:
  * `[Established Fact / Verified]` — Empirically verified standard, protocol, or library state.
  * `[Engineering Judgment]` — Architectural trade-off derived from safety, reliability, and systems engineering principles.
  * `[Explicit Assumption]` — Baseline operational constraint or deployment parameter.
  * `[Recommendation]` — Prescriptive technical path for implementation.
  * `[Open Question]` — Unresolved domain parameter subject to operational benchmarking or customer regulatory context.

---

## 1. Executive Summary & Domain-Driven Strategic Classification

### 1.1 Strategic Bounded Context Classification
`[Engineering Judgment]` Prior to assigning service responsibilities, the architecture is partitioned into Core, Supporting, and Generic subdomains in accordance with Strategic Domain-Driven Design (DDD). This triage directly governs engineering investment, failure containment boundaries, and build-vs-buy decisions.

| Classification | Bounded Contexts | Domain Role & Engineering Justification |
| :--- | :--- | :--- |
| **Core** *(Build In-House)* | Mission Management, Route Planning, Mission Execution, Command Execution, State Management | Encodes proprietary multi-vehicle orchestration, safety constraints, dynamic routing, and safety-critical state reconciliation. Core IP and competitive differentiation. |
| **Supporting** *(Build with Standard Patterns)* | UAV Management, Aircraft Capabilities, Telemetry Ingestion, Simulation Engine, Geospatial/Airspace | Domain-specific but structurally standard (registries, high-throughput ingest pipelines, SITL wrappers, spatial indexing). |
| **Generic** *(Adopt Off-The-Shelf)* | Identity & Access Management (IAM), Persistence Layer, Event Transport, Notifications, Observability | Fully solved infrastructure problems (OIDC/Keycloak, PostgreSQL/Timescale, NATS JetStream, OpenTelemetry). Bespoke development here represents technical liability `[Recommendation]`. |

### 1.2 Core & Supporting Context Contracts

```
+-----------------------------------------------------------------------------------+
|                              OPERATOR INTERFACE (UI/BFF)                          |
+-----------------------------------------------------------------------------------+
       | REST/WS                                        | REST/WS            | REST
       v                                                v                    v
+-----------------------+                    +---------------------+  +-----------------+
|  Mission Management   |---(Validate/Plan)->|    Route Planning   |  | Aircraft Roster |
|  - Lifecycle Aggregate|                    |    - CP-SAT / A*    |  | & Capabilities  |
+-----------------------+                    +---------------------+  +-----------------+
       |                                                |                      |
(Event: MissionValidated)                               | (Route Artifact)     |
       v                                                v                      v
+-----------------------------------------------------------------------------------+
|                             MISSION EXECUTION WORKER                              |
| - Owns authoritative execution cursor, waypoint sequencing, and multi-UAV sync    |
+-----------------------------------------------------------------------------------+
       |
(Dispatch Command)
       v
+-----------------------------------------------------------------------------------+
|                        COMMAND EXECUTION BOUNDED CONTEXT                          |
| - In-flight deduplication (Idempotency Key), Pre-dispatch AuthZ, Ack/Retry Actor  |
+-----------------------------------------------------------------------------------+
       |                                                                       ^
(MAVLink/Wire Frames)                                                  (Telemetry Acks)
       v                                                                       |
+------------------------------------+               +----------------------------------+
|    VEHICLE LINK GATEWAY (REAL)     |               |    TELEMETRY INGESTION WORKER    |
| - Leased CAS connection owner      |               | - Frame normalization, sequence  |
| - Protocol translation & signing   |               |   tracking, and drop-oldest bus  |
+------------------------------------+               +----------------------------------+
       |                                                               ^
       | UDP/Serial                                                    | Telemetry
       v                                                               |
+-----------------------------------------------------------------------------------+
|                       PHYSICAL OR SIMULATED UAV FLEET                             |
+-----------------------------------------------------------------------------------+
```

* **UAV Management:** Owns aircraft identity, registration records, ownership assignment, and live connectivity pointers.
  * *Commands In:* `RegisterAircraft`, `DecommissionAircraft`, `AssignOperator`
  * *Events Out:* `AircraftRegistered`, `AircraftLinkStatusChanged`, `AircraftDecommissioned`
* **Aircraft Capabilities:** Static airframe, propulsion, sensor, and performance envelope catalog.
  * *Commands In:* `DefineAirframeProfile`, `UpdateCapabilityProfile`
  * *Events Out:* `CapabilityProfilePublished`
* **Mission Management:** Mission aggregate ownership (objectives, boundaries, assigned fleet, lifecycle state, version).
  * *Commands In:* `CreateMission`, `ValidateMission`, `ScheduleMission`, `ReassignAircraft`, `AbortMission`
  * *Events Out:* `MissionCreated`, `MissionValidated`, `MissionScheduled`, `MissionAborted`
* **Route Planning:** Versioned path generation and validation against geofences and airframe performance limits.
  * *Commands In:* `GenerateRoute`, `RecomputeRoute`, `ApproveRoute`
  * *Events Out:* `RouteGenerated`, `RouteRejected`, `RouteApproved`
* **Mission Execution:** Runtime orchestration cursor across single or multi-UAV operations.
  * *Commands In:* `StartExecution`, `PauseExecution`, `ResumeExecution`, `SkipWaypoint`
  * *Events Out:* `ExecutionStarted`, `WaypointReached`, `ExecutionPaused`, `ExecutionCompleted`
* **Command Execution:** Individual aircraft dispatch, acknowledgement tracking, retry orchestration, and result audit.
  * *Commands In:* `SubmitCommand`, `CancelCommand`, `SubmitBatchCommand`
  * *Events Out:* `CommandDispatched`, `CommandAcked`, `CommandFailed`, `CommandTimedOut`
* **Telemetry Ingestion:** High-rate normalization and fan-out of time-series observations. Stateless pass-through.
  * *Commands In:* `IngestTelemetryFrame`
  * *Events Out:* `TelemetryNormalized`
* **State Management:** Authoritative, sequence-ordered live state projection per aircraft.
  * *Commands In:* None (pure event projection).
  * *Events Out:* `AircraftStateUpdated`, `AircraftStateStale`
* **Simulation:** Synthetic aircraft and environment orchestration.
  * *Commands In:* `CreateSimSession`, `InjectFault`, `TerminateSimSession`
  * *Events Out:* `SimSessionStarted`, `SimTelemetryEmitted`
* **Geospatial / Airspace:** Authoritative spatial index of geofences, corridors, terrain elevation, and airspace constraints.
  * *Commands In:* `DefineGeofence`, `UpdateAirspaceRule`
  * *Events Out:* `GeofenceUpdated`, `AirspaceViolationDetected`

---

## 2. System State Machines & Concurrency Model

### 2.1 Layered State Machine Enforcement
To ensure invalid transitions are physically and logically unrepresentable, state machines employ a defense-in-depth enforcement stack:

```
+--------------------------------------------------------------------+
| 1. Aggregate Guard Clauses (Application Domain Layer)              |
|    - mission.start_execution() rejects invalid in-memory states    |
+--------------------------------------------------------------------+
                                  |
                                  v
+--------------------------------------------------------------------+
| 2. Declarative Transition Table (Aggregate Model)                  |
|    - Explicit Map: (current_state, event) -> (next_state, guard)   |
+--------------------------------------------------------------------+
                                  |
                                  v
+--------------------------------------------------------------------+
| 3. Optimistic Concurrency Locking (Persistence Layer)              |
|    - Version checks: UPDATE ... WHERE id = :id AND version = :ver  |
+--------------------------------------------------------------------+
                                  |
                                  v
+--------------------------------------------------------------------+
| 4. Database Constraints (Storage Layer Engine)                     |
|    - Schema-level CHECK (state IN ('DRAFT', 'VALIDATED', ...))     |
|    - Write-protection triggers on terminal states                  |
+--------------------------------------------------------------------+
```

| Enforcement Layer | Prevents Concurrent Race? | Prevents Illegal Value? | Operational Cost |
| :--- | :--- | :--- | :--- |
| **1. Guard Clauses Only** | No | No | Low |
| **2. Guard Clauses + Transition Table** | No | Yes | Low–Medium |
| **3. Database CHECK Constraints** | No | Yes | Low |
| **4. Optimistic Versioning (Full Stack)** | **Yes** | **Yes** | **Low–Medium `[Recommendation]`** |

### 2.2 UAV Lifecycle State Machine

```
                              +------------+
                              | Registered |
                              +------------+
                                     | Link Handshake Initiated
                                     v
                              +------------+
            +---------------->| Connecting |-------------------+
            |                 +------------+                   |
            |                        | Handshake Acked         | Handshake Timeout / Error
            |                        v                         v
            |                 +---------------+         +--------------+
            |  +------------->| ConnectedIdle |<--------| Registered   |
            |  |              +---------------+         +--------------+
            |  | Motors Disarmed     | ArmCommand Acked
            |  |                     v
            |  |                 +-------+
            |  +-----------------| Armed |---------------------+
            |                    +-------+                     |
            |                        | Takeoff Detected        |
            |                        v                         |
            | Heartbeat Lost   +----------+                    |
            +------------------| Airborne |                    | Failsafe Condition
                               +----------+                    | (Geofence Breach,
                              /      |     \                   |  Crit Battery,
               Mission Start /       |      \ RTL/Land Trigger |  Link Timeout)
                            v        |       v                 |
          +------------------+       |    +---------+          |
          | ExecutingMission |       |    | Landing |          |
          +------------------+       |    +---------+          |
                   | Pause           |         |               |
                   v                 |         | Touchdown     |
              +--------+             |         v               v
              | Paused |             |    +----------+   +-------------------+
              +--------+             +--->| Disarmed |<--| EmergencyFailsafe |
                                          +----------+   +-------------------+
                                               |                   | Human Override
                                               v                   v
                                     +-------------------------------+
                                     |      Maintenance/Failed       |
                                     +-------------------------------+
                                               | Decommission
                                               v
                                     +-------------------------------+
                                     |         Decommissioned        |
                                     +-------------------------------+
```

* **Connecting:** Link handshake initiated. Handshake timeout reverts state to `Registered` and raises an alert.
* **ConnectedIdle:** Heartbeat active within allowable window. Heartbeat loss transitions state to `Disconnected`.
* **Armed:** Preflight checks verified (geofence loaded, battery threshold met, GPS lock 3D fix). Command locks engaged.
* **Airborne:** Flight-time accounting initialized.
* **ExecutingMission:** Execution cursor actively advancing through assigned waypoint sequence.
* **Paused:** Aircraft loitering at current coordinate or holding altitude on station.
* **Disconnected:** Telemetry timeout exceeded. Last-known state frozen; if airborne, link-loss failsafe runs autonomously on the flight controller `[Established Fact]`.
* **Landing:** Active descent profile; command acceptance restricted to landing aborts.
* **EmergencyFailsafe:** Geofence breach, critical battery, or manual emergency override. Highest-priority bus notification.
* **Disarmed:** Touchdown confirmed, motors stopped, flight logging closed out.
* **Maintenance/Failed:** Diagnostic fault detected. Requires explicit human clearance; automated clearing is prohibited `[Recommendation]`.
* **Decommissioned:** Terminal state. Record write-protected.

### 2.3 Mission Lifecycle State Machine
* **Draft:** Route creation and parameter definition.
* **Validated:** Plan artifacts frozen, capability match confirmed, spatial geofence intersection verified. Edits revert state to `Draft` `[Engineering Judgment]`.
* **Scheduled:** Target aircraft assigned and locked; execution window established.
* **Active:** Target vehicles armed and airborne; execution cursor bound to real-time events.
* **Replanning:** Dynamic route recomputation triggered by airspace modification or tactical conflict. Old plan remains active until the replacement is verified `[Recommendation]`.
* **Completed:** Terminal success. All assigned vehicles recovered or released.
* **Aborted:** Operator cancellation or cascade failsafe. Aircraft autonomously execute RTL or land.
* **Archived:** Terminal state. Complete audit snapshot written to immutable storage.

### 2.4 Concurrency Control & Invariants

```
+---------------------------------------------------------------------------------------+
|                               CONCURRENCY CONTROL MATRIX                              |
+-----------------------------+-----------------------------+---------------------------+
| CONCURRENCY RISK            | MECHANISM APPLIED           | SYSTEM RATIONALE          |
+-----------------------------+-----------------------------+---------------------------+
| Multi-Operator Command Race | Actor Isolation             | Per-UAV mailbox enforces  |
| on Same Aircraft            | (Mailbox per Vehicle)       | strict FIFO serialization |
+-----------------------------+-----------------------------+---------------------------+
| Concurrent Mission Edits    | Optimistic Concurrency      | CAS check on mission      |
| vs Auto-Replanning Engine   | (Version / CAS Field)       | aggregate version token   |
+-----------------------------+-----------------------------+---------------------------+
| Parallel Multi-UAV Route    | Natural Disjoint Partition  | Partitioned by vehicle    |
| Computations                | (No Shared Locks)           | ID; horizontally parallel |
+-----------------------------+-----------------------------+---------------------------+
| Dynamic Replan vs Manual    | Pessimistic Route Lock      | Prevents nonsensical path |
| Waypoint Coordinate Drag    | (Time-Boxed Lease)          | mutation during solver run|
+-----------------------------+-----------------------------+---------------------------+
| Telemetry Stream Updates    | Single-Writer Ingestion +   | Monotonic sequence drops  |
| vs Live State Read          | Monotonic Sequence Token    | out-of-order stale frames |
+-----------------------------+-----------------------------+---------------------------+
```

#### Non-Negotiable System Invariants
1. A mission's assigned UAV set is immutable while in the `Active` state, modifiable only via an explicit, audited `ReassignAircraft` command resulting in an incremented mission schema version.
2. Every state machine transition must evaluate an idempotency key and version check; duplicate event delivery cannot execute side effects more than once.
3. Exactly one command may be in-flight (`Dispatched`, awaiting `Ack`) to an individual UAV's primary control channel at any given instant.
4. A UAV may serve as the active execution target of at most one `Active` mission at a time.
5. Telemetry sequence numbers are strictly monotonic per session; lower or duplicate tokens are dropped at the ingest boundary.

---

## 3. Command Architecture, Lifecycle & Authorization

### 3.1 Five-Stage Command Processing Pipeline
Treating command execution as a single "send" action is a critical safety defect. This platform enforces a distinct 5-stage pipeline:

```
+-----------------------------------------------------------------------------------+
| 1. TRANSPORT LAYER                                                                |
| - Framing, per-UAV sequence indexing, cryptographic packet signing, deduplication |
+-----------------------------------------------------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
| 2. AUTHORIZATION LAYER                                                            |
| - Scoped RBAC validation, fresh token verification, two-person rule enforcement   |
+-----------------------------------------------------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
| 3. VALIDATION LAYER (SAFETY PRE-CONDITIONS)                                       |
| - Freshness check (< T_stale), physical feasibility, state-machine legality check|
+-----------------------------------------------------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
| 4. VEHICLE EXECUTION LAYER                                                        |
| - Flight controller pre-arm / safety gates (Autopilot firmware is final defense)  |
+-----------------------------------------------------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
| 5. ACKNOWLEDGEMENT & RECONCILIATION LAYER                                         |
| - Correlation of COMMAND_ACK, timeout backoff, state reconciliation               |
+-----------------------------------------------------------------------------------+
```

### 3.2 High-Consequence Actions & Two-Person Authorization Rule
High-consequence actions (`ARM`, `TAKEOFF`, `PAYLOAD_RELEASE`, `GEOFENCE_OVERRIDE`, `ABORT_TERMINATE`) require cryptographic step-up confirmation with structured consequence dialogs. 

For designated safety-critical thresholds, the system enforces a strict **Two-Person Rule**:
1. Operator A submits a command payload (e.g., `GEOFENCE_OVERRIDE`).
2. The command is stored in `PendingApproval` state with a short expiration TTL (e.g., 60 seconds).
3. Operator B (holding Safety Officer credentials on that specific mission scope) cryptographically signs and confirms the request via an independent authenticated session.
4. Upon dual-signature verification, the command transitions to `Authorized` and proceeds to validation and dispatch.

### 3.3 Impossible-Command Rejection & Server-Authoritative Cooldowns
* **Impossible-Command Rejection:** The backend validates commands against a single, versioned state machine. Commands requesting physically or logically invalid actions (e.g., `TAKEOFF` while already airborne, `WAYPOINT` outside geofence boundary, `CLIMB` exceeding vehicle maximum climb rate) are rejected at Stage 3 with an explicit error code without generating vehicle link traffic.
* **Server-Authoritative Cooldowns:** Minimum inter-command intervals are enforced by the server-side vehicle actor. Rapid command toggling (e.g., alternating `RTL` and `RESUME` within milliseconds) is suppressed to prevent flight control surface flutter or autopilot mode thrashing.

### 3.4 Multi-UAV Command Execution (Fleet Sagas)
Fleet-level actions cannot be executed as atomic transactions because physical aircraft cannot be rolled back upon partial failure. Commands are executed as a distributed Saga pattern:

```json
{
  "batch_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "command_type": "NAV_TAKEOFF",
  "issued_at": "2026-08-14T14:46:00.000Z",
  "results": [
    {
      "aircraft_id": "UAV-01",
      "status": "ACCEPTED",
      "reason_code": null,
      "reason_detail": null,
      "responded_at": "2026-08-14T14:46:00.320Z"
    },
    {
      "aircraft_id": "UAV-02",
      "status": "REJECTED",
      "reason_code": "PREARM_FAIL_GPS_ACCURACY",
      "reason_detail": "HDOP 2.8 exceeds limit 1.5",
      "responded_at": "2026-08-14T14:46:00.410Z"
    },
    {
      "aircraft_id": "UAV-03",
      "status": "TIMED_OUT",
      "reason_code": "LINK_TIMEOUT",
      "reason_detail": "No ack received within 1500ms",
      "responded_at": "2026-08-14T14:46:01.500Z"
    }
  ],
  "summary": { "total": 3, "accepted": 1, "rejected": 1, "timed_out": 1, "pending": 0 },
  "batch_status": "PARTIAL_SUCCESS"
}
```

* UI rendering must display exact fractional progress (e.g., `1/3 Succeeded, 1 Failed, 1 Timed Out`); collapsing batch status to a single boolean is prohibited `[Recommendation]`.
* Rejections (`REJECTED`) do not auto-retry. Timeouts (`TIMED_OUT`) auto-retry with exponential backoff up to a hard cap of $N=3$.

---

## 4. Reliability, Failure & Reconnection Engineering

### 4.1 System Failure Modes: Detection, Containment & Recovery (Table A)

| Failure Mode | Detection Mechanism | Containment Strategy | Recovery Procedure | User-Visible Presentation |
| :--- | :--- | :--- | :--- | :--- |
| **UAV Disconnect** | Telemetry/heartbeat timeout per UAV ($T > 3.0\text{s}$) | Freeze last-known state; lock out non-emergency commands | Automatic link re-establishment; state snapshot sync | UAV flagged "LINK LOST" with staleness timer; controls locked except RTL/Emergency |
| **Intermittent Link** | Elevated packet jitter / loss rate over rolling window | Downshift to degraded-link protocol (strip secondary telemetry) | Hysteresis-based recovery: require 5s continuous stability | Amber "UNSTABLE LINK" banner; high-bandwidth operations disabled |
| **Backend Restart** | Process orchestrator health probe drop | Unacked commands recovered from write-ahead command ledger | Rehydrate active mission cursors; reconcile against fresh UAV snapshot | Modal overlay: "Service Reconnecting"; zero blind command duplication |
| **Database Outage** | Connection pool exhaust / health check fail | Transition to in-memory Read-Only mode; buffer state events locally | Reconnect with exponential backoff; drain local write-ahead log | Prominent "STORAGE DEGRADED" indicator; planning modifications blocked |
| **Broker Outage** | Producer publish error / consumer lag alarm | In-process bounded queue buffering; fail loudly past limit | Reconnect; restore consumer offsets; reconcile message sequence gap | Telemetry displays "DATA DELAYED" banner with lag magnitude indicator |
| **Network Partition** | Cross-node heartbeat failure | Authoritative control retained only by node holding active link lease | Handoff verification protocol upon network reunification | Operator on split side sees explicit "NO COMMAND AUTHORITY" indicator |
| **Delayed Packets** | Packet age ($\Delta T = T_{\text{recv}} - T_{\text{sent}}$) $> 1500\text{ms}$ | Stale frames tagged; dropped for vehicle-control paths | Resume applying frames when transit latency drops below threshold | Telemetry metrics displayed in amber with high-latency warning |
| **Duplicated Packets**| Idempotency key / sequence hash match | De-duplicate at gateway stage before triggering state machine | Process packet as no-op; re-ack if necessary | Completely transparent; duplicate execution strictly prevented |
| **Reordered Packets** | Non-monotonic sequence counter | Sliding-window reorder buffer (depth = 10 packets) | Reorder buffer emits sequenced stream; unrecoverable gaps logged | Timeline stays causally consistent; out-of-order data never causes jumps |
| **Stale Telemetry** | Timestamp delta exceeds max field staleness bound | Gray out dependent UI elements; block safety-critical validations | Automatic recovery when fresh telemetry packets ingest | Telemetry fields render in gray text labeled "STALE (Age: Xs)" |
| **Operator Drop** | WebSocket ping/pong timeout | Active mission execution cursor continues on server worker | Session resumption on re-auth; full state snapshot rehydrated | Other team operators see "Operator [Name] Disconnected" notification |
| **Service Restart** | Kubernetes liveness/readiness probe failure | Fast-fail incoming requests with retry-after header | Return service to active pool only after warm-up check succeeds | UI shows "Routing Planner Temporarily Unavailable — Retrying" |
| **Partial Execution**| Batch saga per-vehicle outcome ledger tracking | Isolate failed sub-actions; do not roll back physical vehicles | Operator-directed selective retry on failed subset only | Detailed modal showing per-vehicle success/failure status codes |
| **Failed Command** | Autopilot NACK or protocol ack timeout | Abort dispatch sequence; prevent silent automated resend | Surface error context; prompt human operator for next action | Alert banner: "Command [Type] Rejected: [Reason Detail]" |
| **Route Calc Fail** | Path planner exception / timeout ($T > 15\text{s}$) | Current vehicle route retained without modification | Operator prompted to adjust waypoint parameters/constraints | Banner: "Route Generation Infeasible: Constraint Conflict" |
| **Simulator Crash** | Orchestrator process exit code | Active simulated mission flagged as interrupted/degraded | Restart container; reseed and rehydrate from last checkpoint | Clear "SIMULATION OFFLINE" banner distinct from real link loss |

### 4.2 State Reconciliation, Audit & Retry Policies (Table B)

| Failure Mode | State Reconciliation Strategy | Audit Trail Requirements | Permissible Retry Policy |
| :--- | :--- | :--- | :--- |
| **UAV Disconnect** | Request full vehicle parameter and state snapshot upon link return; diff with local cache | Disconnect duration, packet loss statistics, state diff | Zero automated command resends across disconnect boundary |
| **Intermittent Link** | Require continuous stable sequence IDs over 5s window before exiting degraded mode | Link flap count, packet loss profile, mode transitions | Exponential backoff reconnect; retry idempotent commands only |
| **Backend Restart** | Rebuild active vehicle registry from database outbox; query UAVs for authoritative state | Process crash time, downtime duration, reconciled task count | Idempotent commands replayed; non-idempotent require human ack |
| **Database Outage** | Reconcile disk-buffered write-ahead events against primary DB when connection restored | Outage start/end timestamps, volume of buffered writes | Bounded exponential backoff; no drop without explicit log |
| **Broker Outage** | JetStream consumer offset resynchronization; verify stream sequence continuity | Broker failure duration, estimated un-replayed event count | Auto-reconnect with consumer redelivery; application dedup |
| **Network Partition** | Single-writer lease acquisition check; verify split-brain ownership tokens | Partition duration, elected authoritative node identifier | Zero blind retries across partition boundaries |
| **Delayed Packets** | Discard state-changing commands older than validity window; log drift | Delay magnitude distribution per message category | Retry idempotent reads only; discard time-critical writes |
| **Duplicated Packets**| Persistence-layer unique constraint check on idempotency key | Duplication event count, source IP and identifier | Resend cached acknowledgement without re-executing |
| **Reordered Packets** | Flush out-of-order buffer up to watermark; request resync on missing frame | Gap event timestamps, sequence numbers affected | Gap-triggered retransmit request for mission items |
| **Stale Telemetry** | Clear stale flag on receipt of frame with valid incremental timestamp | Duration of staleness incident, affected telemetry fields | N/A (Telemetry is push-based stream; dropped frames are gaps) |
| **Operator Drop** | Discard client-local UI state; transmit fresh server snapshot on reconnection | Session disconnection timestamp, active mission ID | Operator client performs full snapshot pull on re-auth |
| **Service Restart** | Verify downstream dependency health prior to processing queued RPC calls | Restart event timestamp, pending request queue depth | Idempotent RPC retry with backoff and jitter |
| **Partial Execution**| Reconcile aggregate batch state to terminal status (`PARTIAL_SUCCESS`) | Batch ID, per-vehicle failure codes and timestamp | Operator-initiated retry for rejected/timed-out items only |
| **Failed Command** | Retain state machine in current pre-command state; log rejection code | Target UAV ID, command type, raw autopilot error byte | No automated retry for safety-critical state mutations |
| **Route Calc Fail** | Roll back in-memory draft route to last approved version artifact | Input parameters snapshot, solver error output log | Manual retry after adjusting constraints; transient retry = 1 |
| **Simulator Crash** | Isolate failed simulation instance; prevent state contamination | Container crash logs, seed value, mission scenario ID | Re-instantiate sim container from recorded seed |

### 4.3 Reconnection Protocols
* **UAV Reconnection Protocol:** Upon radio link recovery, the GCS initiates a full state interrogation handshake (`REQUEST_MESSAGE` for autopilot status, current waypoint index, geofence checksum, armed state). Cached pre-disconnect GCS assumptions are invalidated. Any command in-flight during the disconnect is marked `TERMINAL_UNKNOWN` and requires operator intervention.
* **Operator Client Reconnection Protocol:** The web client transmits its last received global sequence token. The backend either streams missing delta events (if within the JetStream 5-minute replay buffer) or forces a full state snapshot hydration, resetting client-side stores.

---

## 5. Security Architecture & Blast Radius Mitigation

```
                               TRUST BOUNDARIES & ENCLAVES
=========================================================================================

[ OPERATOR BROWSER CLIENT ] (Untrusted Public / Enterprise Network)
             |
   ~ ~ ~ ~ ~ | ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ [ Trust Boundary 1 ]
             | TLS 1.3 / OAuth2 Bearer Token / WebSocket (Connect-then-Authenticate)
             v
+---------------------------------------------------------------------------------------+
| INGRESS API GATEWAY / REVERSE PROXY                                                   |
+---------------------------------------------------------------------------------------+
             |
   ~ ~ ~ ~ ~ | ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ [ Trust Boundary 2 ]
             | mTLS via SPIFFE/SPIRE (Short-Lived X.509 SVIDs)
             v
+---------------------------------------------------------------------------------------+
| INTERNAL MICROSERVICES MESH (FastAPI, Axum, Go Fan-Out, NATS JetStream, PostgreSQL)   |
+---------------------------------------------------------------------------------------+
             |                                              |
   ~ ~ ~ ~ ~ | ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ [ Trust Boundary 3 ] | ~ ~ ~ ~ ~ [ Trust Boundary 4 ]
             | Non-Prod Cert CA Authority                   | Protocol-Native Signatures
             v                                              v (Per-UAV Curve25519 Keys)
+-------------------------+                    +----------------------------------------+
| SIMULATION FARM (SITL)  |                    | VEHICLE LINK ADAPTERS (Physical UAVs)  |
+-------------------------+                    +----------------------------------------+
```

### 5.1 Trust Boundary Definitions
1. **Boundary 1 (Browser Client $\leftrightarrow$ Ingress Gateway):** Zero-trust perimeter. TLS 1.3 encryption, short-lived OIDC access tokens (15-minute TTL), strict HTTP-only secure cookie sessions, RFC 7807 structured error responses without stack trace leakage.
2. **Boundary 2 (Ingress $\leftrightarrow$ Internal Service Mesh):** Zero implicit trust between microservices. Enforced via **SPIFFE/SPIRE** `[Established Fact, Verified 2026]`, issuing cryptographic short-lived X.509 service identities (SVIDs) enabling automatic mTLS across all inter-service gRPC and HTTP communication.
3. **Boundary 3 (Service Mesh $\leftrightarrow$ Simulation Farm):** Strict isolation of synthetic traffic. Simulated UAV instances are issued certificates from an isolated non-production Root CA. Production command gateways reject any simulated certificate.
4. **Boundary 4 (Command Dispatch $\leftrightarrow$ Physical Aircraft):** Highest consequence boundary. Hardware-backed cryptographic packet signing (per-vehicle ED25519/Curve25519 keypairs). Root keys stored in a Hardware Security Module (HSM) or Cloud KMS `[Recommendation]`.
5. **Boundary 5 (Backend $\leftrightarrow$ External Feeds - Weather, NOTAM, ADS-B):** Outbound-only egress via forward proxies. Ingested data is parsed through strict schema sanitizers; external providers are granted zero network route into the command pipeline.
6. **Boundary 6 (Identity Provider $\leftrightarrow$ Platform):** Standardized OIDC/SAML integration. Role assignments are cryptographically signed by the IdP and mapped to internal mission-scoped permissions.

### 5.2 Scoped Role-Based Access Control (RBAC)
Roles are strictly contextual, scoped to `(Organization, Mission, UAV)` tuples rather than granted as global entitlements `[Recommendation]`:

```
+-----------------------------------------------------------------------------------+
|                        RBAC HIERARCHY & MISSION-SCOPED MATRIX                     |
+---------------------+-------------------------------------------------------------+
| ROLE                | ENTITLEMENTS & SCOPED AUTHORITY                             |
+---------------------+-------------------------------------------------------------+
| System Admin        | Global infrastructure management, IdP federation, audit log |
|                     | review. CANNOT issue vehicle flight commands.               |
+---------------------+-------------------------------------------------------------+
| Safety Officer      | Mission-scoped. Authorizes geofence overrides, emergency    |
|                     | terminations, and acts as 2nd signer in Two-Person Rule.    |
+---------------------+-------------------------------------------------------------+
| Mission Commander   | Mission-scoped. Full lifecycle management (Draft -> Active),|
|                     | route approval, fleet assignment, payload authorization.   |
+---------------------+-------------------------------------------------------------+
| Pilot / Operator    | UAV-scoped within mission. Manual flight mode toggling,     |
|                     | waypoint skip, tactical nudge, RTL execution.               |
+---------------------+-------------------------------------------------------------+
| Observer            | Read-only access to live telemetry, mission maps, and logs.  |
+---------------------+-------------------------------------------------------------+
```

### 5.3 Compromised Operator Account: Blast Radius Containment
If an active operator session token is compromised, damage is strictly bounded through layered controls:
1. **Blast Radius Limitation:** The attacker inherits only the specific mission and UAV entitlements tied to that user, preventing cross-fleet hijacking.
2. **Command Cooldowns & Anomaly Gates:** Server-side rate limits prevent flooding commands to the aircraft.
3. **Two-Person Rule Interception:** Destructive or critical commands (`PAYLOAD_RELEASE`, `DISARM_AIRBORNE`, `GEOFENCE_OVERRIDE`) require real-time cryptographic approval from an independent Safety Officer session.
4. **Session Kill-Switch:** Administrators can broadcast a global token invalidation event across the mesh, immediately severing the attacker's WebSocket connection and rejecting all subsequent API bearer tokens at the gateway.

---

## 6. Routing, Planning & Multi-UAV Coordination Architecture

### 6.1 Strict Five-Layer Separation of Planning Concerns
`[Engineering Judgment]` Merging tactical reaction, strategic assignment, and flight dynamics into one engine is an architectural failure mode. This platform enforces five decoupled layers:

```
+---------------------------------------------------------------------------------------+
| LAYER 1: STRATEGIC PLANNING                                                           |
| - Horizon: Minutes to Hours | Solver: Google OR-Tools (CP-SAT / VRP Metaheuristics)   |
| - Responsibility: Fleet-to-task assignment, inspection sequencing, battery budgeting  |
+---------------------------------------------------------------------------------------+
                                           | Waypoint & Task Sets
                                           v
+---------------------------------------------------------------------------------------+
| LAYER 2: MISSION PLANNING                                                             |
| - Horizon: Minutes | Solver: A* / Dijkstra over Precomputed 3D Airspace Graph         |
| - Responsibility: Single-aircraft 3D path generation, corridor & terrain compliance   |
+---------------------------------------------------------------------------------------+
                                           | Validated Mission Items
                                           v
+---------------------------------------------------------------------------------------+
| LAYER 3: TACTICAL REPLANNING & 4D DECONFLICTION                                       |
| - Horizon: Seconds | Solver: D* Lite / Incremental A* + Space-Time 4D Reservations    |
| - Responsibility: In-flight replanning for geofence breaches, traffic, or link loss  |
+---------------------------------------------------------------------------------------+
                                           | Approved Waypoints & Corridors
                                           v
+---------------------------------------------------------------------------------------+
| LAYER 4: TRAJECTORY GENERATION (AUTOPILOT / COMPANION COMPUTER)                       |
| - Horizon: 100ms - 1s | Solver: S-Curve Profile / Minimum-Snap Spline Optimization   |
| - Responsibility: Kinematically feasible trajectory generation from waypoints         |
+---------------------------------------------------------------------------------------+
                                           | Setpoints / Dynamic Commands
                                           v
+---------------------------------------------------------------------------------------+
| LAYER 5: LOW-LEVEL FLIGHT CONTROL (FIRMWARE: PX4 / ARDUPILOT)                         |
| - Horizon: 1ms - 20ms (50Hz - 1000Hz) | Closed-loop PID / Rate Controllers            |
| - Responsibility: Motor mixing, attitude/rate stabilization, raw sensor fusion        |
+---------------------------------------------------------------------------------------+
```

### 6.2 Routing Engine Candidate Evaluation & Decision Matrix

| Algorithm / Engine | Algorithmic Complexity | Determinism Profile | Multi-UAV Scalability | Dynamic Replanning Support | Recommended Subsystem Role |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Dijkstra** | $O((V+E)\log V)$ | Strict Bitwise | No (Single Agent) | Poor (Full Recompute) | Static corridor graph shortest path `[Recommendation]` |
| **A\*** | $O(E)$ (Heuristic dependent) | Strict (with fixed seed) | No (Single Agent) | Moderate | Mission-level 3D point-to-point path generation |
| **D\* Lite** | $O(E)$ incremental | Strict | No (Single Agent) | **Excellent (Reuses search)** | **Tactical in-flight replanning `[Recommendation]`** |
| **Google OR-Tools (CP-SAT)** | NP-Hard (Bounded) | Deterministic via Seed | **High (Native VRP)**| Poor (Batch Solver) | **Strategic task allocation & sequencing `[Recommendation]`** |
| **RRT\* / Kinodynamic** | Asymptotically Optimal | Non-deterministic | Poor | Moderate | Local obstacle avoidance (Edge/Companion only) |
| **Genetic Algorithms** | Tunable Metaheuristic | Stochastic / Poor | Moderate | Poor | Excluded: Weak auditability & verification |

### 6.3 Multi-UAV Tactical Deconfliction (4D Space-Time Reservation)
To prevent mid-air collisions across fleets operating in shared corridors, the system implements a **4D Space-Time Reservation System**:
1. Airspace is discretized into spatial bounding volumes (voxels) with a time dimension: $\text{Cell}(x, y, z, [t_{\text{entry}}, t_{\text{exit}}])$.
2. Planned routes reserve 4D cells along their trajectory, incorporating airframe-specific separation buffers (e.g., $50\text{m}$ horizontal, $15\text{m}$ vertical, $\pm 10\text{s}$ time window).
3. Tactical replanning calculates conflict-free trajectories using incremental space-time search.
4. **Autonomous Onboard Fallback:** In the event of a total ground control link drop, aircraft rely on autonomous onboard deconfliction (ADS-B In / ACAS sXu / optical sense-and-avoid) `[Established Fact]`. Ground software never serves as a single point of failure for real-time physical separation.

---

## 7. Geospatial Architecture & Data Schemas

### 7.1 Coordinate Reference System (CRS) Standards
To prevent coordinate reference mismatch—a documented cause of Controlled Flight Into Terrain (CFIT)—the platform enforces strict geometric standards:
* **Canonical Storage:** WGS84 (EPSG:4326), stored in double precision (`float64`).
* **Local Planning & Geodesy:** Calculations are projected into a local Topocentric Tangent Plane (Local ENU — East, North, Up) or Universal Transverse Mercator (UTM) projection via **PROJ** and **GeographicLib** to eliminate flat-earth distortion away from the equator `[Recommendation]`.

### 7.2 Strict Structural Data Schemas

#### Altitude Definition
Bare numeric values for altitude are strictly prohibited. Every vertical measurement must encapsulate its datum and reference frame:

```typescript
interface Altitude {
  value_m: number;                      // Double precision (float64)
  reference: 
    | "MSL"                             // Mean Sea Level (requires geoid_model)
    | "AGL"                             // Above Ground Level (requires terrain_source_id)
    | "WGS84_ELLIPSOID"                 // Raw GPS Ellipsoidal Height
    | "REL_HOME"                        // Relative to vehicle home/launch point
    | "REL_TAKEOFF";                    // Relative to mission takeoff altitude
  geoid_model: "EGM96" | "EGM2008" | null;
  terrain_source_id: string | null;     // e.g., "SRTM-V3-1ARC", "LIDAR-2026-Q2"
}
```

#### Waypoint Definition

```typescript
interface Waypoint {
  id: string;                           // UUIDv4
  seq: number;                          // Explicit monotonic sequence index
  position: {
    latitude_deg: number;               // [-90.0, 90.0]
    longitude_deg: number;              // [-180.0, 180.0]
    crs: "EPSG:4326";                   // Mandatory explicit CRS
    horizontal_accuracy_m: number | null;
  };
  altitude: Altitude;
  waypoint_type: 
    | "NAV" | "TAKEOFF" | "LAND" 
    | "LOITER_TIME" | "LOITER_TURNS" | "LOITER_UNLIMITED" 
    | "RTL" | "SPLINE" | "DO_ACTION";
  acceptance_radius_m: number;
  pass_through: boolean;                // Fly-by vs Fly-over
  hold_time_s: number | null;
  speed_override_mps: number | null;
  heading_constraint_deg: number | null;
  actions: Array<{ command: string; params: Record<string, unknown> }>;
}
```

#### No-Fly Zone Constraint Definition

```typescript
interface NoFlyZone {
  id: string;                           // UUIDv4
  name: string;
  polygon: Array<{ latitude_deg: number; longitude_deg: number }>; // Winding: CCW, >= 3 pts
  altitude_range: {
    floor: Altitude;
    ceiling: Altitude;
  } | null;                             // Null indicates surface to infinity
  severity: "HARD" | "SOFT";            // HARD = Infeasible; SOFT = Cost Penalized
  active_window: {
    start_utc: string;                  // ISO 8601 UTC
    end_utc: string;
  } | null;
}
```

### 7.3 Frontend Mapping & Visualization Stack

```
+--------------------------------------------------------------------+
| UI Presentation: React 19 + TypeScript                            |
+--------------------------------------------------------------------+
       |                                              |
       v                                              v
+-----------------------------+        +-----------------------------+
| 2D Tactical View Engine     |        | 3D Globe & Terrain Engine   |
| MapLibre GL JS (BSD-3)      |        | CesiumJS (Apache-2.0)       |
| - Fast vector tile overlays |        | - Quantized mesh terrain    |
| - Low memory footprint      |        | - Full 3D ellipsoid paths   |
+-----------------------------+        +-----------------------------+
       \                                              /
        \                                            /
         v                                          v
+--------------------------------------------------------------------+
| Hardware-Accelerated Entity Layer: deck.gl (vis.gl)               |
| - High-performance WebGL2 instanced rendering                      |
| - Renders 500+ active UAV icons, trails, and safety geofences at   |
|   a locked 60 FPS without DOM re-render overhead `[Recommendation]`|
+--------------------------------------------------------------------+
```

---

## 8. Telemetry, Database & Data Lifecycle Architecture

### 8.1 Polyglot Storage Architecture

```
                                  INCOMING TELEMETRY & EVENTS
                                                |
                                                v
+-----------------------------------------------------------------------------------------------+
| NATS JetStream Messaging Bus (Edge & Cloud Shared Ingest)                                     |
+-----------------------------------------------------------------------------------------------+
       |                                          |                                      |
       v (Hot Live Ephemeral)                     v (Hot Structured Relational)          v (Cold Binary Blobs)
+-------------------------------+ +------------------------------------+ +------------------------------+
| REDIS CLUSTER                 | | POSTGRESQL + POSTGIS + TIMESCALEDB | | S3-COMPATIBLE OBJECT STORAGE |
| - Current state cache         | | - Missions, waypoints, geofences   | | - Raw dataflash logs         |
| - Leased CAS ownership tokens | | - Timescale hypertables (telemetry)| | - SITL physics logs          |
| - WebSocket session tracking  | | - Append-only immutable audit log  | | - Cold Parquet telemetry     |
+-------------------------------+ +------------------------------------+ +------------------------------+
```

| Technology Engine | Primary Data Categories Owned | Consistency Model | Scaling Strategy |
| :--- | :--- | :--- | :--- |
| **PostgreSQL + PostGIS** | UAV registry, configurations, mission definitions, waypoints, geofence polygons, immutable audit ledger. | Strong ACID (Serialisable Snapshot Isolation) | Read replicas + vertical sizing; native partitioning. |
| **TimescaleDB** *(Postgres Extension)* | High-rate operational telemetry time-series, historical position tracks, sensor records. | Strong ACID (inherits Postgres) | Automated hypertable chunking, native columnar compression. |
| **Redis** | Ephemeral current-state cache, WebSocket presence, per-vehicle link lease locks, rate-limiting tokens. | In-memory / Eventual persistence | Redis Cluster (horizontal sharding across memory). |
| **S3-Compatible Object Store** | SITL recording artifacts, full dataflash flight logs, video streams, exported cold Parquet files. | Strong Read-After-Write Consistency | Object storage elasticity (Cloud S3 / MinIO / Ceph). |

### 8.2 Telemetry Ingest, Buffering & Downsampling Pipeline
1. **High-Frequency Telemetry ($\le 50\text{Hz}$):** Ingested from the vehicle link via UDP into the vehicle adapter, published to NATS Core subjects (`telemetry.raw.<uav_id>`).
2. **Persistence Pipeline:** A dedicated TimescaleDB ingest worker consumes the raw stream in micro-batches ($50\text{ms}$ windows), inserting records into hypertable partitions.
3. **UI Web Telemetry Stream:** A Go-based WebSocket gateway consumes from NATS, applying a **per-client conflation filter** (drop-oldest sliding buffer). Telemetry is downsampled to a perceptually optimal $5\text{Hz}$ rate per vehicle, ensuring browser tabs do not saturate memory.
4. **Safety-Critical Event Stream:** Mode transitions, geofence breaches, failsafes, and battery alerts bypass all downsampling and are delivered via dedicated NATS JetStream guaranteed subjects (`events.safety.<uav_id>`) with zero-drop backpressure.

### 8.3 Data Lifecycle & Retention Tiers

```
+------------------------------------------------------------------------------------+
| 1. HOT STORAGE TIER (TimescaleDB Hypertable)                                       |
| - Duration: 0 - 30 Days | Uncompressed | Full queryability & high-rate indexing    |
+------------------------------------------------------------------------------------+
                                           |
                                           v
+------------------------------------------------------------------------------------+
| 2. WARM STORAGE TIER (TimescaleDB Columnar Compressed)                             |
| - Duration: 30 Days - 12 Months | Continuous Aggregates (1s/10s rollups)           |
+------------------------------------------------------------------------------------+
                                           |
                                           v
+------------------------------------------------------------------------------------+
| 3. COLD STORAGE TIER (Object Storage - Apache Parquet)                             |
| - Duration: 12 Months - Indefinite | Exported columnar files, WORM compliance       |
+------------------------------------------------------------------------------------+
```

---

## 9. Simulation & Verification Architecture

### 9.1 Software-in-the-Loop (SITL) and Hardware-in-the-Loop (HITL) Integration
`[Recommendation]` The platform integrates directly with established open-source autopilot simulation runtimes, rather than developing a custom flight dynamics model:

```
+-----------------------------------------------------------------------------------+
| SIMULATION MANAGEMENT PLANE                                                       |
| - Orchestrates virtual containers, seed initialization, and clock stepping        |
+-----------------------------------------------------------------------------------+
       |                                                                       |
       v                                                                       v
+------------------------------------+               +----------------------------------+
| ARDUPILOT SITL CLUSTER             |               | PX4 AUTOPILOT / GAZEBO HARMONIC  |
| - Native firmware binary instances |               | - Full 6-DOF physics dynamics    |
| - MAVLink over virtual UDP ports   |               | - Dynamic sensor-noise modeling  |
+------------------------------------+               +----------------------------------+
       \                                                                       /
        \----------------------------------+----------------------------------/
                                           |
                                           v
+-----------------------------------------------------------------------------------+
| UNIFIED VEHICLE ADAPTER INTERFACE (`IVehicleAdapter`)                             |
| - Translates MAVLink / DDS frames into uniform platform command & telemetry model |
+-----------------------------------------------------------------------------------+
```

### 9.2 Contract Parity: Zero Branching on Simulated State
The platform enforces strict contract parity between simulated and physical aircraft:
* The core ground control services communicate exclusively via the abstract `IVehicleAdapter` interface.
* **Architecture Rule:** Mission planning, geofence evaluation, command dispatch, and safety validation engines are strictly prohibited from branching on an `"is_simulated"` flag `[Recommendation]`.
* The simulated vehicle adapter executes identical serialization, acknowledgment timeouts, and state transitions as the physical radio link adapter. The only permissible distinction is metadata labeling in the UI and test harness.

### 9.3 Deterministic Clock Injection & Virtual Fault Injection
* **Deterministic Clock:** Time is decoupled from the host CPU wall-clock via an injectable `IClock` interface. In regression test suites, time is stepped synchronously across simulation instances, ensuring reproducible runs.
* **Virtual Network Fault Injection:** A network emulation proxy (Toxiproxy / NetEm) sits between the simulator and the backend, enabling automated injection of:
  * Radio link loss ($T_{\text{loss}} \in [1\text{s}, 60\text{s}]$)
  * Asymmetric packet drop ($5\% - 40\%$) and latency jitter ($\sigma = 200\text{ms}$)
  * GPS Fix Degradation (3D Fix $\to$ 2D Fix $\to$ Complete Denied Environment)

---

## 10. Software Stack & Technology Selection

### 10.1 Programming Language Allocation by Subsystem

```
+-----------------------------------------------------------------------------------+
| RUST                                                                              |
| - Subsystems: Command Execution Engine, Tactical Replanner (D* Lite), Edge Proxy  |
| - Justification: Compile-time memory safety, zero-cost async, deterministic tails |
+-----------------------------------------------------------------------------------+

+-----------------------------------------------------------------------------------+
| GO (GOLANG)                                                                       |
| - Subsystems: Telemetry Ingest Gateway, WebSocket Fan-Out Server, Infrastructure  |
| - Justification: Lightweight goroutine concurrency, low memory footprint per conn |
+-----------------------------------------------------------------------------------+

+-----------------------------------------------------------------------------------+
| PYTHON (FASTAPI / PYDANTIC)                                                       |
| - Subsystems: Strategic Planning Wrapper (OR-Tools), REST APIs, Data Analytics    |
| - Justification: Ecosystem depth for scientific computing, OR-Tools bindings, dev velocity |
+-----------------------------------------------------------------------------------+

+-----------------------------------------------------------------------------------+
| TYPESCRIPT (REACT 19 / NODE.JS BFF)                                               |
| - Subsystems: Operator Console UI, Map Rendering (deck.gl/MapLibre), BFF Gateway |
| - Justification: Type-safe contracts shared across client-server boundaries       |
+-----------------------------------------------------------------------------------+
```

### 10.2 Backend Framework & Protocol Selection

| Protocol / Layer | Technology Chosen | System Role & Justification |
| :--- | :--- | :--- |
| **REST / HTTP** | **FastAPI** (Python) / **Axum** (Rust) | CRUD operations, mission authoring, administrative queries, authentication. |
| **Internal RPC** | **gRPC over HTTP/2** with Protocol Buffers | Inter-service synchronous communication, structured schema enforcement via `.proto`. |
| **Event Bus** | **NATS JetStream** `[Fact, Verified 2026]` | High-throughput domain events, telemetry fan-out, durable stream replay. |
| **Browser Stream**| **WebSockets (Native)** | Bi-directional live telemetry, operator command progress notifications. |
| **Vehicle Link** | **MAVLink 2** over UDP / Serial | Autopilot communication dialect, packet-level cryptographic signing. |

---

## 11. Observability, Metrics & Forensic Audit Architecture

### 11.1 OpenTelemetry Standardization
`[Established Fact, Verified 2026]` The platform standardizes entirely on **OpenTelemetry (OTel)** for vendor-neutral tracing, metrics, and log aggregation.

```
+-----------------------------------------------------------------------------------+
| INSTRUMENTATION (OTel SDKs: Rust, Go, Python, TypeScript)                         |
+-----------------------------------------------------------------------------------+
                                          | OTLP Export (gRPC)
                                          v
+-----------------------------------------------------------------------------------+
| OPENTELEMETRY COLLECTOR (Co-Located Daemon / Sidecar)                             |
| - Batching, tail-based trace sampling, metric scraping, attribute enrichment      |
+-----------------------------------------------------------------------------------+
       |                                    |                                 |
       v Metrics                            v Logs                            v Traces
+---------------------+             +-------------------+             +---------------+
| PROMETHEUS / GRAFANA|             | GRAFANA LOKI      |             | JAEGER V2     |
| - System gauges     |             | - System logs     |             | (OTLP Native) |
| - Latency histograms|             | - Telemetry debug |             | - Spans       |
+---------------------+             +-------------------+             +---------------+
```

### 11.2 Domain-Specific Telemetry Metrics
Beyond generic OS/container metrics, the system instruments safety-relevant domain indicators:
* `uav_command_dispatch_latency_seconds` (Histogram: p50, p95, p99)
* `uav_telemetry_staleness_seconds{uav_id="..."}` (Gauge: delta from last valid packet)
* `uav_geofence_distance_minimum_meters{uav_id="..."}` (Gauge: proximity to active breach)
* `uav_link_packet_loss_ratio{uav_id="..."}` (Gauge: rolling 10-second loss percentage)
* `mission_active_count{status="ACTIVE"}` (Gauge: count of in-flight operations)
* `command_authorization_failures_total{reason="..."}` (Counter: security-relevant rejections)
* `emergency_command_executed_total{type="..."}` (Counter: safety abort triggers)

### 11.3 Structured Logging & Tamper-Evident Audit Ledger
All application logs are emitted in structured JSON format with mandatory context fields:
```json
{
  "timestamp": "2026-08-14T14:46:00.128452Z",
  "severity": "WARN",
  "correlation_id": "c7a2b910-18e3-490e-b81f-7b0a3901bce2",
  "component": "command-execution-engine",
  "mission_id": "mis-8812-alpha",
  "uav_id": "uav-fixedwing-04",
  "command_id": "cmd-90124",
  "event_type": "COMMAND_DISPATCH_TIMEOUT",
  "payload": {
    "command_type": "SET_MODE_RTL",
    "attempt_number": 2,
    "elapsed_ms": 1500
  }
}
```

* **Tamper-Evident Audit Ledger:** State mutations, command authorizations, and geofence overrides are written to an append-only PostgreSQL table utilizing cryptographic hash-chaining ($H_i = \text{SHA-256}(H_{i-1} \parallel \text{Record}_i)$) and exported to WORM (Write Once, Read Many) object storage partitions `[Recommendation]`.

---

## 12. Testing, Determinism & Verification Matrix

### 12.1 Comprehensive Testing Architecture Matrix

| Testing Layer | Scope & Verification Target | Tooling / Harness | Execution Environment |
| :--- | :--- | :--- | :--- |
| **Unit** | Pure math, geofence polygon winding, state machine transitions | PyTest, Cargo Test, Go Test | Local CI / Pre-commit |
| **Property-Based**| Invariants across generated fuzz inputs (e.g., geofence math) | Hypothesis (Python), Proptest (Rust) | Nightly CI Pipeline |
| **Contract** | Service-to-service gRPC schema compatibility, OpenAPI diff | Buf Breaking, Pact | Automated PR Gate |
| **State Machine** | Exhaustive $(S, E) \to S'$ coverage including all error branches | Custom Model Runner | Local / CI Pipeline |
| **Deterministic Routing**| Bitwise reproducibility given identical (Seed, Graph, Input) | Automated snapshot diff runner | Regression Suite |
| **Simulation Integration**| End-to-end mission execution against 10–100 SITL aircraft | ArduPilot/PX4 SITL + PyTest | Virtual CI Cluster |
| **Fault Injection** | Network partition, packet loss, broker crash recovery | Toxiproxy, Chaos Mesh | Nightly Staging Lab |
| **Soak & Load** | 500 UAV streams over 24 hours (Memory leak / GC pause checks)| k6, Locust, NATS Bench | Dedicated Perf Cluster |
| **Security / AuthZ** | Bounded context token escalation and unauthorized command tests | Custom Security Test Suite | Automated PR Gate |

### 12.2 Deterministic Incident Reconstruction Workflow
When a field incident occurs, the platform enables exact post-mortem reconstruction:
1. Extract the incident audit record containing: `(Random Seed, Input Snapshot Hash, Build Git SHA, Environment Digest)`.
2. Instantiate the exact container image digest recorded during the mission.
3. Re-feed the recorded initial conditions and injected deterministic clock ticks.
4. The system executes the path calculation and state transitions identically, isolating whether the incident resulted from a software logic error, unexpected environmental telemetry, or external hardware failure.

---

## 13. Performance Budgets & Latency SLO Targets

### 13.1 Latency Target Budget (SLOs)
`[Engineering Judgment]` All latency budgets are defined at high percentiles ($p95, p99$) rather than meaningless averages, reflecting the reality of mission-critical human-in-the-loop control:

| Performance Dimension | $p50$ Target | $p95$ Target | $p99$ Target | SLO Invalidation Limit |
| :--- | :--- | :--- | :--- | :--- |
| **API Request Latency (Backend Hot Path)** | $< 50\text{ms}$ | $< 150\text{ms}$ | $< 400\text{ms}$ | $> 1000\text{ms}$ |
| **Command Dispatch (Ingress to RF Interface)** | $< 100\text{ms}$ | $< 300\text{ms}$ | $< 750\text{ms}$ | $> 2000\text{ms}$ |
| **Telemetry Ingest-to-Display Latency** | $< 150\text{ms}$ | $< 500\text{ms}$ | $< 1000\text{ms}$ | $> 3000\text{ms}$ |
| **Strategic Route Calculation (50 Waypoints)** | $< 800\text{ms}$ | $< 3000\text{ms}$ | $< 8000\text{ms}$ | $> 15000\text{ms}$ |
| **Tactical Replan Latency (D\* Lite)** | $< 50\text{ms}$ | $< 150\text{ms}$ | $< 300\text{ms}$ | $> 1000\text{ms}$ |
| **Database Write Latency (Hot Telemetry)** | $< 5\text{ms}$ | $< 25\text{ms}$ | $< 80\text{ms}$ | $> 200\text{ms}$ |
| **UI Map Rendering Frame Budget** | $16\text{ms}$ (60 FPS)| $20\text{ms}$ (50 FPS)| $33\text{ms}$ (30 FPS) | $< 30\text{ FPS}$ |
| **Operator Reconnection Resync Duration** | $< 500\text{ms}$ | $< 1500\text{ms}$ | $< 3000\text{ms}$ | $> 5000\text{ms}$ |

---

## 14. Deployment Topology, Cloud-Edge & Scalability

### 14.1 Edge-First Offline Control Plane vs. Cloud Aggregation Tier
`[Recommendation]` The system is architected as an **Edge-First Platform**. Safety-critical operations must never depend on an active WAN/Internet link:

```
+-----------------------------------------------------------------------------------------------+
| CENTRAL CLOUD AGGREGATION TIER (AWS / GCP / Self-Hosted Enterprise)                           |
| - Global Fleet Telemetry Rollups | Multi-Site Mission Planning | Long-Term Cold Parquet Store |
+-----------------------------------------------------------------------------------------------+
                                                 ^
                                                 | Opportunistic Asynchronous Replication
                                                 | (Outbox Store-and-Forward / Sync Worker)
                                                 v
+-----------------------------------------------------------------------------------------------+
| PHYSICAL OPERATION SITE / TACTICAL EDGE GROUND CONTROL STATION (RUGGEDIZED NODE)              |
| [ FULLY AUTONOMOUS LOCAL CONTROL PLANE - ZERO CLUSTER WAN DEPENDENCY ]                        |
|                                                                                               |
| +-------------------------+ +-------------------------+ +-----------------------------------+ |
| | Local FastAPI / Axum    | | Local Redis Cache &     | | Local Single-Node K3s /           | |
| | Command Gateway         | | NATS JetStream Message  | | Docker Compose Engine             | |
| +-------------------------+ +-------------------------+ +-----------------------------------+ |
|              |                           |                               |                    |
|              v                           v                               v                    |
| +-------------------------------------------------------------------------------------------+ |
| | LOCAL POSTGRESQL / POSTGIS / TIMESCALEDB INSTANCE (Authoritative Local Truth)             | |
| +-------------------------------------------------------------------------------------------+ |
|                                              |                                                |
|                                              v                                                |
|                     +--------------------------------------------------+                      |
|                     | HARDWARE RF LINK INTERFACE (MAVLink / Radio)     |                      |
|                     +--------------------------------------------------+                      |
|                                              |                                                |
|                                              v                                                |
|                     +--------------------------------------------------+                      |
|                     | AIRBORNE PHYSICAL UAV FLEET                      |                      |
|                     +--------------------------------------------------+                      |
+-----------------------------------------------------------------------------------------------+
```

### 14.2 Deployment Platform Evaluation & Recommendation

| Deployment Strategy | Dev Laptop Posture | Tactical Edge Posture | Enterprise Cloud Scale | Recommendation & Justification |
| :--- | :--- | :--- | :--- | :--- |
| **Docker Compose** | **Optimal** (Single command) | **Strong** (Simple, isolated)| Poor (No self-healing) | **Standard for dev workstations and single-box edge deployments.** |
| **K3s (Lightweight K8s)**| Good | **Optimal** (Declarative, low resource) | Moderate | **Recommended edge standard for multi-node ruggedized field clusters.** |
| **Full Managed K8s** *(EKS/GKE)*| Poor | Infeasible (Cloud-coupled) | **Optimal** (Multi-tenant) | Adopt in cloud aggregation tier only when scaling past 15 microservices. |
| **Nomad (HashiCorp/IBM)**| Good | Good | Good | Viable, but carry licensing review due to post-BSL trajectory `[Fact]`. |

### 14.3 Multi-Dimensional Scalability Model

| Scalability Dimension | Primary Scaling Axis | System Bottleneck / Limiting Factor | Mitigation Architecture Pattern |
| :--- | :--- | :--- | :--- |
| **UAV Count (Per Site)** | Vertical compute + RF link sharding | RF spectrum saturation & local I/O bandwidth | Distributed edge gateway nodes with independent RF transceivers. |
| **UAV Count (Fleet-Wide)**| Horizontal by site partitioning | Cloud aggregation ingestion throughput | Federated edge-first design; sites operate independently. |
| **Telemetry Volume** | Horizontal stream partitioning | Time-series database ingest IOPS | TimescaleDB hypertable chunking + client-side downsampling. |
| **Concurrent Operators** | Stateless web tier horizontal scale | Human span-of-control limits (Safety) | Scoped RBAC + optimistic concurrency locks on shared missions. |
| **Simulation Scale** | Ephemeral batch worker pool | CPU core allocation for physics modeling | Dynamic container autoscaling across dedicated simulation cloud nodes. |

---

## 15. Consolidated References & Verification Sources

1. **OpenTelemetry Project:** CNCF Graduated Status (May 2026); OTLP v1.x specification stability across Traces, Metrics, and Logs.
2. **MAVLink Protocol Specification:** MAVLink 2 Message Protocol, XML Dialect Schemas (`common.xml`), Command Protocol Verification and Acknowledgement Semantics.
3. **PostGIS & PostgreSQL Engine:** PostGIS 3.6.2 spatial indexing (GiST/SP-GiST), PostgreSQL 18/19 MVCC Transaction Isolation and Serializable Snapshot Isolation (SSI).
4. **Google OR-Tools:** Operations Research Software Suite; CP-SAT (Constraint Programming) Solver and Vehicle Routing Problem (VRP) metaheuristic algorithms (Apache-2.0).
5. **NATS Messaging:** NATS Core sub-millisecond pub/sub, JetStream persistent stream engine, consumer deduplication windows, and distributed leaf-node topology.
6. **SPIFFE / SPIRE:** Secure Production Identity Framework for Enterprise; X.509 SVID automated attestation and mTLS mesh identity.
7. **Spatial Coordinate Reference Standards:** EPSG:4326 (WGS84 Geodetic), EPSG:3857 (Web Mercator), EGM96/EGM2008 Geoid Models, GeographicLib ellipsoidal algorithms.
8. **MapLibre GL & deck.gl:** MapLibre GL JS (BSD-3 open-source fork), deck.gl WebGL2/WebGPU GPU-instanced high-throughput rendering layers.

---

### End of Specification