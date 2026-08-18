# Target Architecture & Evolution Plan

**Status:** v1, 2026-08-15 — derived from forensic evidence, no code changes.
**Scope:** Given the actual system documented in [`FORENSIC_SYSTEM_ARCHITECTURE_AUDIT.md`](./FORENSIC_SYSTEM_ARCHITECTURE_AUDIT.md), what should the target architecture be, and how do we get there without discarding working, well-evidenced components?

## Document family

| Doc | Question it answers |
|---|---|
| [`UAV_PHYSICS_LAYER_TECHNOLOGY_DECISION_STUDY.md`](./UAV_PHYSICS_LAYER_TECHNOLOGY_DECISION_STUDY.md) | Are DroneKit/MAVSDK/ROS2+MAVROS/Pymavlink physics engines? |
| [`AUTOPILOT_ARCHITECTURE_DECISION_STUDY.md`](./AUTOPILOT_ARCHITECTURE_DECISION_STUDY.md) | Which autopilot firmware belongs behind the execution backend? (§33 for the simulation-first reweighting) |
| [`UAV_SIMULATION_ENGINE_DECISION_STUDY.md`](./UAV_SIMULATION_ENGINE_DECISION_STUDY.md) | How do we generate believable, deterministic UAV motion and sensor data? |
| [`UAV_INTEGRATION_API_DECISION_STUDY.md`](./UAV_INTEGRATION_API_DECISION_STUDY.md) | How does the mission platform talk to whichever backend is active? |
| [`FORENSIC_SYSTEM_ARCHITECTURE_AUDIT.md`](./FORENSIC_SYSTEM_ARCHITECTURE_AUDIT.md) | What does the actual system do today, evidence-cited? |
| **This document** | What's the target architecture, and how do we evolve toward it? |

---

## 1. The one gap that matters most

Every prior study assumed a **UAV/Vehicle abstraction** — a stable interface behind which `SimulatedUAV`, `PX4SITLUAV`, `ArduPilotSITLUAV`, and `RealMAVLinkUAV` could be interchanged without touching mission/routing code. The forensic audit's single most consequential finding (§10, §25 of the forensic audit) is that **this interface does not exist today**. What exists instead:

- Backend-side: `kinematik`'s `SwarmEngine` is reached directly by `routes.py` — there is no seam where a second implementation (JSBSim-backed, PX4-SITL-backed) could be swapped in without touching `routes.py`/`uav_adapter.py` themselves.
- Frontend-side: two engines exist (`useBackendTelemetryEngine.js`, `useTelemetrySocket.js`), but they're selected by a build-time env var, not runtime-swappable behind one shared interface — and they have genuinely different reconciler implementations, not just different transports.

This is good news, not bad: the mission/routing *domain* (`routes.py`, `timeline_store.py`, `flight_state.py`, `mission_tasks.py`) is already correctly decoupled from execution details (confirmed throughout the forensic audit — nothing in that layer assumes anything about what produces telemetry). The missing piece is a thin seam immediately below it, not a redesign of it. Every recommendation below is organized around introducing that one seam.

---

## 2. Target Architecture, Derived From the Forensic Findings

```text
┌─────────────────────────────────────────────────────────────────────┐
│ GCS / UI  (Code/frontend — unchanged domain logic, refactored        │
│            transport: ONE engine interface, not two hand-selected)   │
└──────────────────────────────────┬────────────────────────────────────┘
                                    │ (existing contract: mission/command/
                                    │  telemetry REST+WS shape — KEEP)
┌──────────────────────────────────┴────────────────────────────────────┐
│ MISSION PLATFORM (Code/backend/kinematik — KEEP, unchanged)          │
│  routes.py · timeline_store.py · flight_state.py · mission_tasks.py  │
│  operational_store.py (fix auth — D-02)                              │
└──────────────────────────────────┬────────────────────────────────────┘
                                    │
┌──────────────────────────────────┴────────────────────────────────────┐
│ ROUTING / TRAJECTORY PLANNING (uav_adapter.py + uav/* — KEEP)        │
│  A* + energy heuristic + ALT + zone masking + corridor widening       │
└──────────────────────────────────┬────────────────────────────────────┘
                                    │
┌──────────────────────────────────┴────────────────────────────────────┐
│ ★ NEW: UAV / VEHICLE ADAPTER — the seam that doesn't exist today     │
│   One interface: identity · capabilities · state · telemetry ·       │
│                   commands · mission · connection · health           │
└───────┬───────────────────┬───────────────────┬───────────────────────┘
        │                   │                   │
┌───────┴────────┐  ┌───────┴─────────┐  ┌──────┴───────────┐
│ NativeSimUAV    │  │ SITLUAV          │  │ RealMAVLinkUAV    │
│ (KEEP, =today's │  │ (NEW, optional,  │  │ (REFACTOR of      │
│  SwarmEngine)   │  │  JSBSim first,   │  │  today's raw-     │
│                 │  │  PX4/ArduPilot   │  │  MAVLink engine,  │
│                 │  │  SITL pluggable) │  │  moved server-side│
│                 │  │                  │  │  for command trust)│
└─────────────────┘  └───────┬─────────┘  └──────┬────────────┘
                              │                    │
                     ┌────────┴────────────────────┴────────┐
                     │ MAVLink (Code/gateway — KEEP relay    │
                     │  design, ADD server-side validation   │
                     │  chokepoint per D-01)                 │
                     └────────┬───────────────────────────────┘
                              │
                     real/SITL vehicle
```

**Every box labeled KEEP is validated by direct forensic evidence, not aspiration** — see the forensic audit's Keep/Refactor/Replace/Externalize matrix (§27) for the evidence trail behind each.

---

## 3. Simulation-First Target Architecture

```text
                    UAV SIMULATION PLATFORM
                              |
                 +------------+-------------+
                 |                          |
             Simulation (PRIMARY,      Real Mode (DEFERRED,
             default, always-on)       config-gated, optional)
                 |                          |
          +------+-------+          +-------+------+
          | Native Fast  |          | Physical UAV |
          | Simulation   |          | Execution    |
          | = today's    |          | (does not    |
          | SwarmEngine  |          |  exist yet)  |
          +------+-------+          +-------+------+
                 |                          |
          +------+-------+          +-------+------+
          | Native       |          | PX4 (default │
          | kinematics   |          | for sim-mode │
          | (KEEP)       |          | SITL, per    │
          | + optional   |          | Autopilot    │
          | JSBSim-      │          | study §33) / │
          | backed       │          | ArduPilot    │
          | validation   │          | (pluggable)  │
          | adapter (NEW)│          |              │
          +------+-------+          +-------+------+
                 |                          |
                 +------------+-------------+
                              |
                        UAV Abstraction (★ NEW, §1)
                              |
                      Mission Platform (KEEP)
```

**This target model is validated, not assumed, by the forensic audit:**
- Native fast simulation should remain the default — Confirmed adequate for the platform's actual command set (§7, §11 of the forensic audit), with no fidelity gap for anything currently implemented.
- Autopilot-in-the-loop should be **added, not required** — nothing in the current system needs it today; it becomes valuable specifically for validating the one identified fidelity gap (staged-Takeoff behavior with no standard MAVLink mission-item equivalent, per the autopilot study §30) and for eventually exercising a *real* estimator (the forensic audit confirms today's simulation has none at all — §7/§8).
- Which simulator: **JSBSim first** (per the simulation-engine study), specifically because this fleet is fixed-wing with zero perception requirement anywhere in the audited codebase.
- Which autopilot: **PX4 as the simulation-mode default, ArduPilot kept equally pluggable** (per the autopilot study's §33 simulation-first reweighting — a near-statistical-tie, PX4 edging ahead on verified lockstep determinism, ArduPilot likely preferred once real fixed-wing hardware deployment becomes concrete).
- Which communication interface: **MAVSDK-Python for the new server-side command-issuance service** the forensic audit confirms doesn't exist yet; pymavlink stays exactly where it already correctly lives (dev/test tooling); the frontend's existing raw-MAVLink codec stays for telemetry display, explicitly not extended as the real-hardware trust boundary (integration-API study, reaffirmed by forensic finding D-01).
- How both modes share contracts: through the **UAV Adapter** interface that must be built (§1) — today, they don't share contracts at all; they're two different code paths with two different reconcilers.

---

## 4. Real-Mode Readiness

The evolution plan's target is `execution_mode = simulation → execution_mode = real` as a config flip. Evaluated against the forensic evidence, here's exactly what qualifies today and what doesn't:

| Requirement for a clean mode flip | Status today | Evidence |
|---|---|---|
| Mission domain is mode-independent | **Yes** | `routes.py`/`timeline_store.py`/`flight_state.py`/`mission_tasks.py` never assume anything about telemetry's source (forensic audit §3, §11) |
| Route/command semantics are mode-independent | **Yes** | `uav_adapter.py`'s A* planning output (a waypoint sequence) is consumable by any execution backend |
| Frontend telemetry contract is mode-independent | **No** | Two engines, two reconcilers, selected by a *build-time* env var, not a runtime config flip, and not behind one shared interface (forensic audit §17) |
| Command transport is mode-independent and safe | **No** | The raw-MAVLink path exists but has zero server-side validation (D-01) — flipping to it as "real mode" today would be unsafe, not just architecturally incomplete |
| A backend execution-backend abstraction exists | **No** | This is §1's gap — `SwarmEngine` is reached directly, no seam exists |
| Mission lifecycle/legality gating applies identically in both modes | **Partially** | `flight_state.py`'s legality gate runs for the simulated `/plan` path; nothing analogous gates the raw-MAVLink command path today |

**What must remain mode-independent, going forward** (the actual engineering discipline this requires): mission definition, route/waypoint data shape, command semantics (the 10 command types and their payload shapes), timeline task lifecycle, and the flight-state legality contract. None of these need to change to reach real-mode readiness — they already don't know or care about execution backend. What needs to be *built* is the UAV Adapter seam (§1) and the server-side command-validation chokepoint (D-01) — both additive, neither a rewrite of the mode-independent layer above them.

---

## 5. Architecture Evolution Strategy

```text
Current System (forensic baseline)
      |
      v
Phase 0 — Stabilize (cheap, high-value, no architecture change)
      |
      v
Phase 1 — Introduce the UAV Adapter seam, backend-side (refactor, zero behavior change)
      |
      v
Phase 2 — Unify the two frontend engines behind one interface
      |
      +----> Phase 3a — JSBSim-backed high-fidelity validation adapter
      |
      +----> Phase 3b — PX4/ArduPilot SITL adapter + MAVSDK server-side command service
      |
      v
Phase 4 — Server-side command-validation chokepoint (closes D-01, prerequisite for Phase 5)
      |
      v
Phase 5 — HITL on real Pixhawk-class hardware
      |
      v
Phase 6 — Optional real mode (config-gated, per §4's checklist fully satisfied)
```

| Phase | Prerequisites | Changes | Migration risk | Tests | Exit criteria |
|---|---|---|---|---|---|
| **0 — Stabilize** | None | Fix CI (`node.js.yml` directory + add a Python job); fix `MISSION_COMMAND_CONTRACT.md` drift (D-10); set `OPERATIONAL_API_TOKEN` in every real deployment (D-02 stopgap) | Low — no runtime behavior change | Existing suite, now actually running in CI | CI green on every PR; `/operational/*` requires a token in non-dev environments |
| **1 — UAV Adapter seam (backend)** | Phase 0 | Extract a thin interface `SwarmEngine` already satisfies structurally (identity/state/telemetry/commands/mission/connection/health per §1); `routes.py` calls the interface, not `SwarmEngine` directly | Low — pure refactor, `SwarmEngine`'s behavior is unchanged, only its call sites are indirected | Existing simulation-behavior tests must pass unchanged (regression gate) | `routes.py` has zero direct `SwarmEngine` references outside the adapter implementation itself |
| **2 — Unify frontend engines** | Phase 1 (so the backend side has a matching seam to design against) | Collapse `useBackendTelemetryEngine.js`/`useTelemetrySocket.js` behind one hook interface with pluggable transport; runtime-selectable (not build-time env var) | Medium — touches a large, working, well-tested surface; do incrementally, engine-by-engine, behind a feature flag | Existing frontend service/hook tests, expanded to cover the shared interface directly | One engine interface, `VITE_TELEMETRY_ENGINE` becomes a config value read at runtime, not a build-time branch |
| **3a — JSBSim validation adapter** | Phase 1 | New `SITLUAV` implementation of the adapter, backed by JSBSim, invoked selectively (not the default) | Low — additive | New adapter-contract tests + at least one staged-Takeoff validation scenario (closes the fidelity gap named in the autopilot study §30) | A mission can run against either `NativeSimUAV` or the JSBSim adapter with identical mission/route input and produce a comparably-shaped telemetry stream |
| **3b — PX4/ArduPilot SITL + MAVSDK** | Phase 1, Phase 4 (for anything beyond local dev testing) | New `SITLUAV`/`RealMAVLinkUAV`-adjacent implementation backed by real autopilot SITL; new MAVSDK-Python server-side service | Medium — new process orchestration (Docker/WSL2 given Linux-first SITL tooling on this Windows dev environment) | Contract tests against real SITL (mirroring the gateway's existing `fake_vehicle.py` pattern) | A mission can be issued against PX4 or ArduPilot SITL through the same UAV Adapter interface used by the native engine |
| **4 — Server-side command validation** | Phase 1 | New MAVSDK-Python service sits behind `flight_state.py`'s existing legality gate before issuing any real MAVLink command; raw-MAVLink browser path either retired or explicitly re-scoped as dev/telemetry-only | Medium — this is a real trust-boundary change, treat as security-relevant | New tests mirroring `test_flight_state_api_rejection.py`'s pattern, applied to the command-issuance service | No MAVLink command reaches a transport without passing through `flight_state.check_command_legal` first, for every execution backend |
| **5 — HITL** | Phase 3b, Phase 4 | Real Pixhawk-class hardware, simulated sensor injection over real I/O | Medium-High — first real-hardware contact | Manufacturer/firmware-standard HITL test patterns | Documented, not rushed — deferred until real deployment is an actual near-term goal |
| **6 — Optional real mode** | Phase 5 | `execution_mode = real` becomes a legitimate config value | High — physical safety | Full HITL + controlled flight test program | Every item in §4's checklist is "Yes" |

**Do not rewrite anything.** Every phase above is additive or a pure refactor behind an unchanged public contract — the forensic audit found no component whose problems are severe enough to justify a rewrite (§27 of the forensic audit: nothing landed in the REPLACE bucket).

---

## 6. Priority Roadmap

Ranked by (severity × how cheap the fix is), pulling directly from the forensic audit's debt register:

| Priority | Item | Effort | Why now |
|---|---|---|---|
| 1 | D-04: Fix CI (wrong directory, no Python job) | Trivial | Zero safety net today on ~370+ existing tests; pure config fix |
| 2 | D-02: `OPERATIONAL_API_TOKEN` set in real deployments | Trivial | Live, durable, revision-versioned store is currently open by default |
| 3 | D-01: Server-side MAVLink command validation (Phase 4) | Medium | Critical severity, but currently gates a non-default code path — urgent before real hardware, not before that |
| 4 | D-10: Fix `MISSION_COMMAND_CONTRACT.md` drift | Trivial | Pure documentation fix, prevents future implementers from missing real states |
| 5 | §1: UAV Adapter seam (Phase 1) | Medium | Unlocks everything else; pure refactor, low risk, high leverage |
| 6 | D-05/D-07: Altitude datum + terrain provenance reconciliation | Medium | Currently absorbed by clearance margins, but erodes during ground-hugging phases; fix before scale increases exposure |
| 7 | D-09: Correlation ID across gateway boundary | Low-Medium | Cheap relative to its debugging value once real hardware is in play |
| 8 | D-03: Determinism/replay capability | Medium-High | High value for any certification-adjacent future, not urgent for current simulation-only operation |
| 9 | D-06: Cross-mission deconfliction | High | Real gap for scale, but zero current missions are known to run concurrently in shared airspace in practice |
| 10 | D-08, D-11–D-15 | Low each | Cosmetic/robustness cleanups, batch with adjacent refactor work rather than scheduling separately |

---

## 7. Final Architecture Recommendation

```text
Mission Platform            <- routes.py, timeline_store.py, flight_state.py (KEEP, unchanged)
        |
Mission Execution           <- mission_tasks.py (KEEP, unchanged)
        |
Routing / Trajectory Planning  <- uav_adapter.py, uav/* A* engine (KEEP, unchanged)
        |
UAV Adapter                 <- ★ NEW — the one seam that doesn't exist today
        |
MAVSDK (Python, NEW) / direct-in-process (KEEP, for NativeSimUAV) / Pymavlink (KEEP, dev/test)
        |
MAVLink                     <- Code/gateway (KEEP relay design, ADD validation chokepoint)
        |
Selected Autopilot          <- PX4 (sim-mode default) / ArduPilot (pluggable, real-fixed-wing-favored)
        |
Flight Controller Hardware  <- deferred to Phase 5
        |
Sensors + Actuators
```

**Why each layer exists, who owns its state, what protocol connects it, where responsibility stops** — carried forward unchanged from the autopilot study's §27, now confirmed consistent with forensic evidence rather than assumed:

- **Mission Platform** owns mission definition and fleet-level legality state — confirmed today's sole owner (`state.py`, `timeline_store.py`, `operational_store.py`).
- **Routing/Trajectory Planning** owns *where* — confirmed a genuinely sophisticated A* implementation, not a placeholder.
- **UAV Adapter** (new) owns nothing itself — it's a pure interface boundary, the swap point.
- **MAVSDK/direct/pymavlink** own command issuance and ack/retry for their respective backend — confirmed distinct, correctly-scoped roles per the integration-API study, now with the forensic audit's confirmation of exactly which one is wired to what today.
- **MAVLink/gateway** owns bytes only — confirmed by exhaustive evidence (zero field-level parsing, zero validation, by design).
- **Autopilot** (when added) owns everything below Mission Execution in the flight-control cascade — confirmed today's system has none of this, cleanly, with no autopilot-like behavior hiding anywhere.

---

## 8. Final Decision Questions

### About the current system
1. **What exactly are we building today?** A kinematic, mission-first UAV swarm simulator with a genuinely sophisticated A* route planner, a durable operator task ledger, an operator-facing fleet/drawings config store, and a working (if currently non-default and under-trusted) real-MAVLink relay path.
2. **What is the real architecture?** Three loosely-coupled backend concerns (mission/simulation state in `state.py`, durable timeline in `timeline_store.py`, durable operational config in SQLite) behind one FastAPI process, plus a separate byte-relay gateway process, plus a browser that runs one of two mutually-exclusive telemetry engines.
3. **Strongest parts?** The A* routing engine (energy-heuristic, ALT acceleration, zone masking, corridor widening — genuinely mature); the mission/routing domain's clean independence from execution details; the bounded-growth discipline across both frontend and backend, evidently earned from a real prior incident.
4. **Architectural weaknesses?** No UAV/Vehicle abstraction exists yet (§1); the gateway's zero-trust posture (D-01); auth-open operational store (D-02); non-functional CI (D-04); no replay/determinism capability (D-03).
5. **Surprisingly mature capabilities?** The A* planner's energy-heuristic and multi-region stitching; the frontend's geoid-aware datum-conversion machinery (real EGM96/EGM2008 grids); the timeline ledger's OneDrive-aware atomic-write fallback design.
6. **Capabilities that are only approximations?** The entire flight-dynamics model (kinematic, with a one-way, non-feedback aerodynamic/energy shadow calculation); wind (cosmetic); all sensor telemetry (ground-truth, no noise/estimation).
7. **Responsibilities that are mixed?** `physics.py` currently performs both trajectory generation's *execution* (in the sense of flying the planned route) and what would be an autopilot's *control* job, because nothing else exists to do the latter — expected and fine for pure simulation, the exact thing that must un-mix once a real/SITL autopilot is introduced (forensic audit §3).

### About simulation
8. **Is the existing physics engine sufficient?** For everything currently implemented, yes — confirmed no fidelity gap against the platform's actual command set.
9. **Is it really a physics engine?** No — it's a kinematic integrator with a one-way aerodynamic/energy shadow model bolted on. Precise, evidence-corrected classification (forensic audit §7).
10. **Should it remain?** Yes, as the default.
11. **Should it become a kinematic simulation layer?** It already is one — no change needed, just accurate labeling going forward.
12. **Do we need JSBSim/Gazebo?** Not today; JSBSim becomes valuable specifically for validating the staged-Takeoff fidelity gap and any future certification-adjacent need.
13. **When should external physics be introduced?** Phase 3a — additive, selective, never replacing the default.

### About autopilot
14. **Do we currently have an autopilot?** No — definitively confirmed (forensic audit §8), not merely assumed.
15. **Should we add PX4?** As the simulation-mode SITL default, yes, per the autopilot study's §33 reweighting.
16. **Should we add ArduPilot?** As an equally pluggable alternative, yes — likely preferred once real fixed-wing hardware deployment becomes concrete.
17. **Should both be supported?** Yes, behind the same UAV Adapter interface — this was always the point of building that seam.
18. **What should the autopilot own?** Attitude/rate control, actuator mixing, real state estimation, vehicle-level failsafe — none of which this system has today.
19. **What must remain in our platform?** Mission definition, routing, fleet coordination, legality gating, timeline scheduling — all already correctly here and confirmed to have no autopilot-firmware equivalent (e.g., `JOIN_SWARM`/`LEAVE_SWARM` have no standard MAVLink mission-item analog at all).

### About MAVLink
20. **Should we use MAVSDK?** Yes, for the new server-side command-issuance service (Phase 4) — nothing server-side speaks MAVLink today.
21. **Should we use Pymavlink?** Yes, exactly where it already lives — dev/test tooling (`fake_vehicle.py`, gateway tests).
22. **Should we use MAVROS?** No — no ROS footprint anywhere in this audited codebase, confirmed exhaustively.
23. **Should we retain the current gateway?** Yes, unchanged in design — its byte-relay architecture is correct; it needs a validation chokepoint added upstream of it (in the new MAVSDK service), not a redesign of the relay itself.
24. **What should the UAV adapter become?** The one net-new component this whole evolution plan is organized around (§1) — not to be confused with the existing `uav_adapter.py`, which is route planning (forensic audit §10's disambiguation).

### About architecture
25. **What is authoritative state?** Split by concern, all confirmed: `state.py` for live simulation, `timeline_store.py` for operator scheduling, `operational_store.py` for fleet/drawings config — three legitimate, distinct authorities, not one that should be unified.
26. **Where should simulation state live?** Exactly where it lives today (`state.py`) for the native engine; a future SITL adapter would own its own equivalent state, never sharing `state.py`.
27. **How should simulation time be owned?** By `state.sim_clock`, unchanged — already a real, pausable/scalable, single-authority clock; the gap is replay capability (D-03), not ownership.
28. **How should telemetry flow?** Through the UAV Adapter interface once built, uniformly regardless of backend — today it flows through two different, non-uniform paths.
29. **How should commands flow?** Through the same interface, validated once (at the mission/legality layer, as `/plan` already is) regardless of which execution backend ultimately receives them.
30. **How should reconnection work?** Per-engine reconnect logic (already reasonably built on both sides) should be preserved, just unified behind one interface rather than duplicated across two engines.
31. **How should multi-UAV partial failure work?** As it does today at the mission level (one mission's crash doesn't stop the shared simulation loop) — this pattern should be preserved and extended to any new SITL adapter.

### About future evolution
32. **What should be kept?** Everything in the forensic audit's KEEP bucket (§27) — the large majority of the system.
33. **What should be refactored?** The two frontend engines (unify behind one interface); altitude/datum handling at the `/plan` boundary; documentation drift.
34. **What should be replaced?** Nothing identified — no component's problems rise to "a mature external technology is clearly superior," confirmed by the forensic audit.
35. **What should be externalized?** Server-side MAVLink command issuance (MAVSDK); optional high-fidelity flight dynamics (JSBSim); optional real autopilot behavior (PX4/ArduPilot SITL, later real hardware).
36. **What should be deferred?** Real hardware integration entirely (Phase 5-6); cross-mission deconfliction (until scale actually demands it); ROS 2 (until a genuine ROS-ecosystem need materializes, none found today).
37. **What are the highest-priority architectural changes?** In order: fix CI (trivial, currently zero safety net), close the operational-store auth gap (trivial, currently open by default), build the UAV Adapter seam (medium effort, unlocks everything downstream).

---

## 9. Major Risks

Carried forward and consolidated from the forensic audit's debt register (§23), ranked by what actually blocks safe forward progress:

1. **D-01 (Critical)** — gateway has zero command validation; must close before Phase 5/6, not before Phase 1-3.
2. **D-02 (Critical)** — operational store auth-open by default; trivial to close, should close immediately regardless of any other roadmap item.
3. **D-03 (High)** — no determinism/replay; matters increasingly as the system approaches any certification-adjacent or incident-investigation need.
4. **D-04 (High)** — CI non-functional; the cheapest possible fix with the highest immediate safety-net value.
5. **The staged-Takeoff mission-item gap** (from the autopilot study §30) — the one confirmed real fidelity risk when a SITL/real autopilot is eventually introduced; needs a design spike in Phase 3b, not before.
6. **D-05/D-07** — altitude datum and terrain-dataset provenance; low current numeric risk, real architectural inconsistency worth closing before scale increases exposure during ground-hugging phases specifically.

---

## 10. Rejected Alternatives (carried forward, reaffirmed by forensic evidence)

- **ROS 2 as an autopilot or as the integration middleware** — rejected in both prior studies; forensic audit found zero ROS footprint anywhere in the actual codebase, reinforcing the rejection with direct evidence rather than just architectural reasoning.
- **DroneKit** — rejected (unmaintained since 2019); nothing in the forensic audit changes this.
- **Building physics or autopilot behavior from scratch** — rejected in the physics and autopilot studies; the forensic audit confirms the existing kinematic engine is exactly the right scope for a from-scratch component (simulation-purpose, not flight-critical), and building an actual autopilot would still duplicate 15-20+ years of flight-tested PX4/ArduPilot code for no capability gap the audit identified.
- **Gazebo as the default/only simulator** — the simulation-engine study's JSBSim-first conclusion is reaffirmed: this fleet has zero perception/camera requirement anywhere in the audited codebase, confirmed exhaustively across both frontend and backend.
- **Replacing the A\* routing engine** — considered and rejected in this document (§ Technology Replacement Matrix in the forensic audit): the engine is mature and sophisticated; the actual gap (cross-mission deconfliction) is a missing capability, not a quality problem with what exists.
- **Replacing SQLite (`operational_store`) with PostgreSQL/PostGIS** — rejected for now; no measured requirement in the forensic audit exceeds SQLite's WAL-mode single/few-instance capability. Revisit only if genuine multi-instance concurrent-write scale becomes evidenced, not preemptively.
