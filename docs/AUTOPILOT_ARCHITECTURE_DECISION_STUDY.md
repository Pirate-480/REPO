# Autopilot / Flight-Controller Architecture Decision Study

**Status:** v1, 2026-08-15 — audit only, no code changes.
**Scope:** Evaluates candidate autopilot firmware/flight-control stacks (PX4, ArduPilot, Paparazzi UAV, ROS 2-based control architectures, custom) for this platform's routing, mission-planning, simulation, command, telemetry, and ground-control system; determines correct layer boundaries and integration path.
**Assumption flagged:** "Papara" is treated as **Paparazzi UAV** (ENAC/TU Delft, one of the oldest open-source autopilot projects). No other UAV autopilot project by that name was found. Flag if something else was meant.

**Revision note (2026-08-15):** §1 and §27 were revised, and §33 was added, after a framing correction: this platform's primary product is a *simulation platform* with real-UAV support as a replaceable, deferred execution backend — not a real-UAV platform with simulation as a stepping stone. §33 recomputes the decision matrix under that priority order, with claims verified against current official PX4/ArduPilot documentation rather than accepted at face value. The original §2–§32 analysis is left intact below as the real-deployment-weighted baseline; §33 is the authoritative current recommendation.

## Document family

| Doc | Question it answers |
|---|---|
| [`UAV_PHYSICS_LAYER_TECHNOLOGY_DECISION_STUDY.md`](./UAV_PHYSICS_LAYER_TECHNOLOGY_DECISION_STUDY.md) | Are DroneKit/MAVSDK/ROS2+MAVROS/Pymavlink physics engines? (No — none of them.) |
| **This document** | Which autopilot firmware belongs behind the simulation/real execution backend? |
| [`UAV_SIMULATION_ENGINE_DECISION_STUDY.md`](./UAV_SIMULATION_ENGINE_DECISION_STUDY.md) | How do we generate believable, deterministic UAV motion and sensor data? (Gazebo vs JSBSim vs Cosys-AirSim vs custom vs hybrid) |
| [`UAV_INTEGRATION_API_DECISION_STUDY.md`](./UAV_INTEGRATION_API_DECISION_STUDY.md) | How does the mission platform talk to whichever backend is active? (MAVSDK vs MAVROS vs Pymavlink vs direct MAVLink) |

---

## Table of contents

1. Executive Summary
2. Autopilot Layer Definition
3. System Responsibilities
4. Autopilot Architecture Candidates
5. PX4 Analysis
6. ArduPilot Analysis
7. ROS 2-Based Architecture Analysis
8. Custom Autopilot Analysis
9. Flight-Control Architecture
10. State Estimation
11. Navigation and Mission Execution
12. Vehicle/Hardware Support
13. Real-Time Architecture
14. MAVLink Integration
15. MAVSDK / MAVROS / Pymavlink Comparison
16. Simulation/SITL/HITL Integration
17. Failsafe and Safety Analysis
18. Multi-UAV Support
19. Determinism and Reproducibility
20. Testing
21. Security
22. Performance
23. Maintainability
24. Technology Decision Matrix
25. Complete Architecture Candidates
26. Responsibility Matrix
27. Recommended Autopilot Stack
28. Integration Architecture
29. Migration/Evolution Strategy
30. Major Risks
31. Rejected Alternatives
32. Final Recommendation

---

## 1. Executive Summary

> **Superseded by §33.** The paragraph below reflects §2–§32's original weighting, which over-indexed on real-hardware-deployment criteria (failsafe maturity, hardware breadth, HITL) for a platform whose primary product is simulation, with real-UAV support as a deferred, replaceable backend. §33 recomputes under simulation-first priorities (determinism, multi-UAV simulation, SITL quality, fault injection) with claims verified against current official docs. Net effect: the two candidates land in a near-tie (PX4 92.6% vs ArduPilot 91.6%, vs. 90.6%/93.0% below) — read §33 for the current recommendation, which is mode-dependent rather than a flat winner.

**[Original] ArduPilot is recommended as the primary autopilot firmware target**, with PX4 kept as a fully viable, near-tied, pluggable alternative — not a rewrite decision, an *addition* decision, made only when real-hardware-fidelity validation is actually needed. Neither is needed today. This system's mission/routing layer already treats "the vehicle" as an opaque, swappable component; that discipline is the actual asset here, more valuable than which autopilot eventually sits behind it.

Four findings drive everything below:

1. **ROS 2 is not an autopilot.** No ROS 2-based flight-control stack has a mature, flight-proven attitude/rate control loop of its own — every "ROS 2 flight stack" still delegates real flight control to PX4 or ArduPilot underneath. Comparing it to PX4/ArduPilot as an equal alternative is a category error, addressed head-on in §7.
2. **This system's own custom physics (`kinematik/physics.py`) is not a competing "custom autopilot."** It's a simulation kinematics model — no attitude loop, no actuator mixing, no real sensor fusion, never intended to fly hardware. Building an actual flight-critical autopilot from scratch is rejected (§8, §21).
3. **The existing gateway is autopilot-agnostic as well as vehicle-agnostic.** `Code/gateway`'s transport-only relay design (already documented as swappable via one config line) works identically whether the far end is ArduPilot SITL, PX4 SITL, or real hardware from either family — no gateway change is required by this decision.
4. **A concrete safety gap exists today, independent of which autopilot is chosen.** `Code/frontend/src/services/mavlinkCommandClient.js` already builds and sends real MAVLink `CommandLong`/`CommandInt`/mission-item messages directly from the browser (gated by `VITE_MAVLINK_COMMANDS_ENABLED`), with the gateway intentionally *not* validating any of it (pure byte relay). That's an acceptable posture against a fake/SITL vehicle. It is **not** an acceptable posture against a real, physical aircraft — command issuance needs a trusted server-side chokepoint, mirroring the validation `routes.py`/`flight_state.py` already do for the simulated `/plan` path, before real hardware is ever connected. See §17, §30.

---

## 2. Autopilot Layer Definition

Seven categories are used throughout this document. Conflating them is the single most common mistake in autopilot technology decisions.

| Category | Definition | Canonical example |
|---|---|---|
| Autopilot firmware | Code that runs *on the flight controller*, closes control loops, fuses sensors, drives actuators | PX4, ArduPilot |
| Flight-control stack | The firmware's control-loop hierarchy (position→velocity→attitude→rate→actuator) | PX4's multicopter/fixed-wing control modules; ArduPilot's `AC_AttitudeControl`/`AP_TECS` |
| Physics/flight-dynamics simulator | Numerically integrates forces/aerodynamics to produce a simulated vehicle state | Gazebo, JSBSim, ArduPilot SITL's own built-in model |
| MAVLink communication library | Encodes/decodes the wire protocol | Pymavlink, this repo's own `mavlinkEncoder.js`/`mavlinkDecoder.js` |
| Autopilot SDK | A client abstraction over MAVLink for issuing commands/reading telemetry | MAVSDK, DroneKit |
| Robotics middleware | General pub/sub/actions/lifecycle framework, not UAV-specific | ROS 2 (MAVROS is the UAV-specific bridge *within* it) |
| Ground-control software | Operator-facing mission planning, fleet monitoring, command UI | **This platform** (frontend + `kinematik` backend) |

Placing this document's candidates into that table immediately clarifies the comparison:

| Candidate | Category |
|---|---|
| PX4 | Autopilot firmware / flight-control stack |
| ArduPilot | Autopilot firmware / flight-control stack |
| Paparazzi UAV | Autopilot firmware / flight-control stack (niche) |
| "ROS 2-based flight control" | Robotics middleware — **not** an autopilot firmware category at all |
| Custom autopilot | Hypothetical — none of the above exist yet in this repo |

---

## 3. System Responsibilities

```text
Mission Planning        <- routes.py, timeline_store.py: WHAT should happen (routes, formations, staging, schedule)
        |
        v
Route / Trajectory Planning  <- uav_adapter.py: WHERE exactly (A*, altitude clamping, per-leg gamma feasibility)
        |
        v
Mission Execution        <- mission_tasks.py, flight_state.py: sequencing, legality gating, dispatch
        |
        v
Autopilot                <- (not yet present for real hardware) guidance-to-setpoint, mode management
        |
        v
State Estimation + Flight Control  <- EKF + cascaded control loops (PX4/ArduPilot's job)
        |
        v
Actuators                <- motor/servo mixing and output
        |
        v
Aircraft
```

**The one duplication that exists today, and must resolve when a real autopilot is introduced:** `kinematik/physics.py` currently performs *both* trajectory generation (via `uav_adapter.py`) *and* flight control (the accel/gamma integration in `CoordinatedUAVEngine.update()`), because there is no real autopilot to hand the second half to. That's correct and unavoidable for pure simulation. It stops being correct the moment a real (or SITL) autopilot enters the picture: trajectory generation stays in `uav_adapter.py`; flight control (attitude stabilization, actuator mixing, real-time disturbance rejection) must move to the autopilot, never be duplicated in both places.

**What must not move into the autopilot, regardless of which one is chosen:** fleet-level coordination (`JOIN_SWARM`/`LEAVE_SWARM`, formation offsets across many aircraft) is a mission-platform concept no single aircraft's firmware has any notion of — no autopilot tracks other aircraft's state. This confirms those responsibilities are correctly scoped outside the autopilot layer already, independent of the vendor decision below.

---

## 4. Autopilot Architecture Candidates

| Candidate | What it actually is |
|---|---|
| PX4 | Complete flight-control firmware stack, BSD-3, Dronecode/Linux Foundation governed |
| ArduPilot | Complete flight-control firmware stack, GPLv3, oldest/broadest open autopilot project |
| Paparazzi UAV | Complete flight-control firmware stack, academic-origin (ENAC/TU Delft, 2003), OCaml+C, own "Ivy" bus (not MAVLink-native) |
| ROS 2-based control | Middleware — not a firmware stack; always sits on top of PX4/ArduPilot or a research-grade, non-flight-proven controller |
| Custom | None of the above — a from-scratch flight-critical firmware project |

---

## 5. PX4 Analysis

- **Architecture:** modular, message-driven internally via **uORB** (an in-process pub/sub bus on the flight controller itself — not ROS, a separate lightweight IPC mechanism). Runs on **NuttX RTOS** on Pixhawk-class ARM Cortex-M hardware, or as a POSIX/Linux SITL build for simulation.
- **State estimation:** **EKF2** — a well-proven extended Kalman filter fusing GPS, barometer, magnetometer, IMU, optical flow, vision, and airspeed.
- **Real-time behavior:** preemptive priority-based scheduling under NuttX; genuine hard-real-time control loops (attitude/rate loop running at hundreds of Hz to multiple kHz depending on board/IMU).
- **Vehicle support:** multicopters, fixed-wing, VTOL (standard, tailsitter, tiltrotor), rover, sub (experimental) — broad, with particular strength in multicopter and VTOL.
- **Mission/command model:** standard MAVLink mission protocol (`MISSION_ITEM_INT`), plus **Offboard mode** — high-rate, externally-streamed position/velocity/attitude setpoints from a companion computer. This is the escape hatch for behavior standard mission items can't express (relevant to §11).
- **ROS 2 integration:** modern, **native** — the current PX4 recommendation is a direct **uXRCE-DDS** bridge, not MAVROS-mediated, giving PX4 a first-class, low-friction ROS 2 story if the platform ever needs one.
- **SITL:** `make px4_sitl gz_x500` (Gazebo, current default), jmavsim (legacy, lightweight); multi-vehicle SITL supported with ROS 2 namespacing.
- **License:** BSD-3-Clause — permissive; no copyleft obligation on external software communicating with it, and no obligation triggered by forking/modifying the firmware itself either.
- **Governance/longevity:** Linux Foundation Dronecode project, strong commercial backing (Auterion and others), active release cadence.

---

## 6. ArduPilot Analysis

- **Architecture:** the oldest, most flight-hour-tested open autopilot project (10+ years), with a clean **AP_HAL** hardware-abstraction layer separating board-specific drivers from the control/estimation core. Runs on **ChibiOS RTOS** on hundreds of supported boards, or Linux/SITL.
- **State estimation:** **EKF3** — notably supports **multiple concurrent EKF instances with lane-switching** on estimator fault, a resilience feature historically ahead of PX4's single-instance EKF2.
- **Real-time behavior:** ChibiOS fixed-rate task scheduler (e.g., Copter's main loop commonly documented at 400 Hz), hardware watchdogs, mature timing guarantees.
- **Vehicle support:** the **broadest** of any open autopilot — Copter, **Plane** (fixed-wing), Rover, Sub, Blimp, Tracker/AntennaTracker — and the broadest hardware board support of the field.
- **Fixed-wing relevance to this system:** ArduPilot's Plane firmware implements **TECS** (Total Energy Control System) — coordinated throttle/pitch management for altitude and airspeed on fixed-wing aircraft. This is directly analogous to what `physics.py` currently hand-rolls (coordinated-turn speed limiting, gamma-clamped climb) for this repo's fixed-wing tactical fleet. That parallel is a genuine, non-generic point in ArduPilot's favor for this specific fleet.
- **Failsafe/geofence:** historically the most mature, most configurable failsafe and geofence system in the open-source autopilot space.
- **SITL:** `sim_vehicle.py` — a fast, lightweight *built-in* flight-dynamics model requiring no external simulator for basic logic testing, **plus** first-class integrations with **JSBSim** (especially strong for fixed-wing/Plane aerodynamics), Gazebo (`ardupilot_gz`), X-Plane, and RealFlight.
- **License:** **GPLv3** — copyleft. This has no bearing on external software merely communicating with ArduPilot over documented MAVLink (that's not a derivative work), but it does mean **forking and distributing modified ArduPilot firmware** would require releasing those firmware modifications' source. Flagged for legal review if firmware forking is ever planned — not a blocker for the recommended integration path in this document, which does not modify firmware.
- **Testing/CI:** `autotest`, a large, decades-deep regression-test framework run in SITL.

---

## 7. ROS 2-Based Architecture Analysis

ROS 2 itself provides pub/sub messaging, actions, TF (coordinate transforms), lifecycle management, and a launch/orchestration system — none of it UAV-specific, none of it a flight-control loop. **Nav2**, ROS 2's navigation stack, is ground-robot-centric and immature for 3D flight guidance. There is no widely-adopted, flight-proven ROS 2 package that replaces PX4/ArduPilot's actual attitude/rate control and state estimation — every serious "ROS 2 flight stack" (PX4's own offboard-control patterns, various academic frameworks) still runs PX4 or ArduPilot underneath and uses ROS 2 purely as the layer *above* MAVLink/uXRCE-DDS for planning, perception, or multi-robot coordination.

**Conclusion: ROS 2 is correctly classified as robotics middleware, not an autopilot candidate.** Grading it against PX4/ArduPilot on flight-control maturity, real-time control-loop ownership, state estimation, or failsafe is comparing a messaging bus to an aircraft's actual flight software — it will and should score near zero on those axes, not because it is a bad technology, but because it doesn't attempt that job. It is retained in the decision matrix (§24) specifically to make this gap visible and quantified, not because it is a live contender.

---

## 8. Custom Autopilot Analysis

**This system already has custom code that could be mistaken for a competing option — it is not one.** `kinematik/physics.py`'s `CoordinatedUAVEngine`/`SwarmEngine` is a simulation kinematics model: it integrates simplified position/velocity/attitude math for the purpose of producing believable telemetry for a mission-planning UI. It has **no attitude stabilization loop, no actuator/motor mixing, no real sensor model, no failsafe state machine, and was never intended to fly real hardware.** It answers a different question ("what should the telemetry look like during a mission, fast and deterministically, for planning purposes") than an autopilot answers ("how do I keep this specific physical airframe stable and pointed the right way despite gusts, sensor noise, and actuator limits, safely, in real time").

Building an *actual* flight-critical autopilot from scratch — real-time attitude/rate control, a real EKF, real failsafe/geofence logic, hardware drivers, watchdogs — is a multi-year, safety-critical undertaking that would duplicate 15–20+ combined years of flight-hour-tested code in PX4 and ArduPilot, with materially higher crash risk during bring-up and no compensating capability this system currently lacks. **Rejected**, consistent with the equivalent conclusion already reached for physics simulation in the companion study.

---

## 9. Flight-Control Architecture

Both PX4 and ArduPilot implement the same canonical cascade:

```text
Position Control
      |
Velocity Control
      |
Acceleration / Attitude Target
      |
Attitude Control
      |
Rate Control
      |
Actuator Output
```

- **PX4:** modular control blocks per level, PID + feed-forward, explicit saturation/anti-windup handling, configurable via parameters; higher-level modes (Position, Offboard) set the top of the cascade, never bypass rate/attitude control underneath.
- **ArduPilot:** `AC_PosControl`/`AC_AttitudeControl` (Copter) and `AP_TECS`/`AP_L1_Control` (Plane, energy + lateral-guidance control) implement the same cascade with mature anti-windup and actuator-limit handling; extensive parameter-level tuning, Lua scripting for custom logic without firmware forking.
- **Both:** the mission platform should only ever set the *top* of this cascade (a position, a velocity, or a mission waypoint) — never attitude or rate directly. This is exactly the boundary `physics.py` currently collapses (because nothing exists below it); it's also exactly the boundary that must be respected once a real autopilot is added, per §3.

Neither requires source-level modification for this platform's needs — both cascades are configurable via standard parameters and, for anything beyond that, scripting (ArduPilot Lua) or Offboard/uORB-level extension (PX4), not firmware forking.

---

## 10. State Estimation

| | PX4 (EKF2) | ArduPilot (EKF3) |
|---|---|---|
| Sensor fusion | GPS, baro, mag, IMU, optical flow, vision, airspeed | Same, plus RTK, external nav |
| Multi-instance/lane-switching | Limited historically | **Yes — a genuine ArduPilot strength** |
| Simulation transparency | SITL exercises the real EKF2 code path with synthetic sensors | SITL exercises the real EKF3 code path with synthetic sensors |
| Determinism | Behaviorally deterministic given fixed seed/params/firmware version | Same |

**Fidelity gap worth naming honestly:** both autopilots' SITL exercises their *real* estimator code against synthetic sensor data — a materially higher-fidelity test than this repo's current custom kinematics engine, which has no estimator at all (its outputs *are* ground truth, by construction). Adopting either autopilot's SITL later would be a genuine upgrade in pre-hardware validation confidence, not merely a lateral move — this is the concrete payoff of eventually adding a SITL-backed Vehicle-adapter.

---

## 11. Navigation and Mission Execution

Mapping this system's ten existing commands (`docs/MISSION_COMMAND_CONTRACT.md`) onto standard MAVLink mission items clarifies exactly what an autopilot would and wouldn't absorb:

| This system's command | Standard MAVLink equivalent | Notes |
|---|---|---|
| TAXI | No direct standard item; approximated via ground-frame waypoints | Ground-roll-specific behavior is largely a mission-platform/planning concept |
| **TAKEOFF** | `MAV_CMD_NAV_TAKEOFF` + waypoint sequence | **Per-waypoint `GROUND`/`CLIMB` staging with emergency-landing reversal has no built-in equivalent** — see §30 |
| CLIMB | `MAV_CMD_NAV_WAYPOINT` with altitude change | Clean mapping |
| FOLLOW_ROUTE | `MAV_CMD_NAV_WAYPOINT` sequence | Clean mapping |
| LOITER | `MAV_CMD_NAV_LOITER_*` | Clean mapping |
| GOTO_POINT / GOTO_TARGET | `MAV_CMD_NAV_WAYPOINT` or Offboard/GUIDED setpoint | Clean mapping |
| RTB | `MAV_CMD_NAV_RETURN_TO_LAUNCH` | Clean mapping (note: today's RTB has no home-point concept, per the mission-command contract — this would actually gain fidelity from real RTL) |
| IMMEDIATE_DIVE | No standard equivalent | Mission-platform/tactical concept |
| **JOIN_SWARM / LEAVE_SWARM** | **No standard equivalent at all** | Confirms these are correctly mission-platform, not autopilot, concepts — no autopilot firmware has any notion of "another aircraft" |

**Conclusion:** most of this system's command set maps cleanly onto standard, well-tested autopilot mission execution — meaning adopting a real autopilot later would let it absorb genuine flight-execution responsibility for most commands. The swarm-coordination commands were never going to live in an autopilot regardless of vendor choice; the staged-takeoff behavior is the one real integration risk, flagged in §30.

**Boundary discipline:** mission *definition* (this system's routing/formation/staging logic) and trajectory *generation* (`uav_adapter.py`'s A*/altitude-clamp planning) stay in the mission platform; trajectory *tracking* (moment-to-moment control against wind/disturbance) and flight *control* belong in the autopilot. Neither should be duplicated once both exist.

---

## 12. Vehicle/Hardware Support

Both PX4 and ArduPilot support multicopter, fixed-wing, and VTOL configurations with parameterized actuator mixing (no control-allocation code changes needed for standard airframes); ArduPilot's hardware-board support is broader in raw count, and its Plane firmware has the deeper fixed-wing pedigree relevant to this fleet. Neither requires rewriting the mission-management platform to add a new airframe — that's a firmware-side parameter/mixer configuration concern, correctly isolated from this platform's mission logic either way.

---

## 13. Real-Time Architecture

| | PX4 | ArduPilot | ROS 2 (for contrast) |
|---|---|---|---|
| RTOS | NuttX | ChibiOS | None inherent; PREEMPT_RT possible but not used for either autopilot's actual control loop |
| Scheduling | Preemptive, priority-based | Fixed-rate task table with priorities | DDS-mediated pub/sub — not deterministic by default |
| Control-loop determinism | Hard real-time on real hardware | Hard real-time on real hardware | Not applicable — no control loop lives here |
| Watchdogs | Yes | Yes | N/A |

This table is the clearest evidence for §7's conclusion: both real autopilots provide genuine, hardware-enforced real-time guarantees no client-side or middleware layer can substitute for. "Runs quickly" is not the same claim as "real-time," and neither MAVSDK, MAVROS, nor pymavlink make any real-time guarantee at all — they inherit whatever timing the connection and the far-end firmware provide.

---

## 14. MAVLink Integration

Both PX4 and ArduPilot are native, reference-grade MAVLink implementations (ArduPilot is in fact one of MAVLink's co-originating projects). **Neither requires any change to this platform's existing MAVLink surface**: `Code/frontend`'s own `mavlinkEncoder.js`/`mavlinkDecoder.js` already implement standards-compliant MAVLink v1/v2, and `Code/gateway` already relays bytes without caring what's on the other end. This is a genuinely valuable existing property — the gateway's transport-agnostic design (documented in its own README as a one-line `GATEWAY_VEHICLES` change between SITL/fake-vehicle, real ArduPilot SITL, or USB hardware) turns out to be **autopilot-agnostic**, not merely vehicle-agnostic. Neither PX4 nor ArduPilot forces a gateway rewrite.

---

## 15. MAVSDK / MAVROS / Pymavlink Comparison

| | MAVSDK | MAVROS / ROS 2 | Pymavlink |
|---|---|---|---|
| Abstraction level | High (plugins: Action, Telemetry, Mission, Offboard) | High, ROS-idiomatic (topics/services/actions/QoS/lifecycle) | Low (raw message pack/unpack) |
| Language fit for this team | Python bindings available, actively maintained | Requires the whole ROS 2 stack — no footprint anywhere in this repo | Already a dependency here, Python-native |
| Multi-UAV | Good (multiple `System` connections) | Strong (namespacing) | Good (manual, port/sysid-based) — already how `fake_vehicle.py` works |
| Development complexity | Low–moderate, less boilerplate | High — adds an entire second ecosystem | Moderate — manual message handling, but this repo's team already does exactly this in `fake_vehicle.py`/tests |
| Maintenance burden | Low (actively maintained, generated bindings) | High (extra layer to maintain on top of the autopilot itself) | Low (stable, foundational, no framework overhead) |

**Recommendation for this system:** if/when a server-side, command-issuing MAVLink client is built (see §17's safety finding — this is a real, near-term need, independent of autopilot choice), use **MAVSDK-Python** for that new code (less boilerplate, built-in ack/retry semantics, actively developed) while **leaving pymavlink exactly where it already lives** (dev/test tooling, `fake_vehicle.py`) — no reason to replace something already working and understood. **MAVROS/ROS 2 is not recommended** — no ROS footprint exists anywhere in this codebase, and the operational/Windows-fit cost established in the companion physics study applies identically here.

---

## 16. Simulation/SITL/HITL Integration

Both provide excellent SITL and HITL support. ArduPilot's `sim_vehicle.py` is notably faster to iterate for pure logic/CI testing than PX4's current Gazebo-first default SITL path (PX4's lighter `jmavsim` legacy option narrows this gap). Both support HITL onto real Pixhawk-class hardware (simulated sensor injection over real I/O). Both support multi-vehicle SITL and accelerated-than-real-time simulation, though accel factor is inherently bounded by how fast the physics/control loop can be stepped without diverging from its model's valid integration step — this is a property of the numerical model, not of MAVSDK/MAVROS/pymavlink, which have no opinion on simulation speed at all.

**Path from deterministic simulation to real hardware**, for either candidate:

```text
Deterministic Software Simulation (this system's existing custom kinematics)
            -> SITL (ArduPilot sim_vehicle.py or PX4 SITL, added as a second Vehicle-adapter)
            -> HITL (same firmware on real Pixhawk-class hardware, simulated sensor injection)
            -> Real Flight Controller (real hardware, controlled test flight)
            -> Real UAV (operational)
```

---

## 17. Failsafe and Safety Analysis

### Inside the autopilot (regardless of PX4 vs ArduPilot)
Communication-loss failsafe, GPS-loss behavior, estimator-failure detection/lane-switching, sensor-failure handling, battery failsafe, geofence *enforcement*, RC-loss handling, actuator/motor-failure response, emergency landing, return-to-home, flight-mode fallback, watchdog/restart — these are exactly the responsibilities a real autopilot exists to own safely and reliably, tested against real flight hours. **The mission/GCS platform must not try to duplicate these** — it cannot enforce them with the same guarantees a real-time, hardware-resident control loop can.

### Inside the mission/GCS platform
Geofence *definition* (as data, enforced redundantly on the vehicle), command *validation and legality gating before issuance* (already built: `flight_state.py`'s `_TRANSITIONS`/`check_command_legal`), operator-facing alerting and cross-aircraft situational awareness, fleet-level failure response (e.g., what the *rest* of the swarm does if one aircraft fails — no single aircraft's autopilot can decide that), audit logging, and mission-corruption detection at the ledger level (`timeline_store.py`).

### A concrete, evidence-based gap
`Code/frontend/src/services/mavlinkCommandClient.js` already constructs and sends real `CommandLong`/`CommandInt`/mission-item MAVLink messages **directly from the browser**, gated only by `VITE_MAVLINK_COMMANDS_ENABLED`. The gateway deliberately does not parse or validate this traffic (by design, for the simulated/relay use case). None of `flight_state.py`'s legality gates apply to this path — they only guard the `/plan` REST path into `kinematik`. **This is fine today** (nothing on the other end is a real aircraft). **It must change before real hardware is connected**: command issuance needs to move to, or be validated by, a trusted server-side chokepoint — the same principle already correctly applied to the simulated mission path, just not yet extended to the raw-MAVLink command path. This is the single most concrete, actionable safety finding in this document.

---

## 18. Multi-UAV Support

Both PX4 and ArduPilot are proven at fleet scale in swarm research and industry (ArduPilot's multi-instance SITL is especially mature for this). Both are bound by MAVLink's own `MAV_SYS_ID` ceiling of 255 systems per network — a real, protocol-level constraint already noted in the companion architecture-research doc, applicable regardless of which autopilot is chosen. Fleet-level coordination (formation offsets, swarm join/leave) belongs in the mission platform in every case — no autopilot, PX4 or ArduPilot, has a concept of "the swarm."

---

## 19. Determinism and Reproducibility

SITL determinism is achievable on both platforms given fixed seeds, pinned parameters, identical firmware versions, and identical mission definitions — but, consistent with the companion study's caveat, this is "behaviorally deterministic given identical inputs," not bit-for-bit reproducible across machines/compilers. Sources of nondeterminism to expect regardless of vendor: floating-point summation order, sensor-noise-model RNG seeding, and scheduler jitter under load. Controller and estimator behavior, flight-mode transitions, and failsafe triggering can all be made reproducible enough for regression testing; exact bit-identical replay across environments should not be promised to stakeholders.

---

## 20. Testing

Both PX4 and ArduPilot ship mature, decades(ArduPilot)/years(PX4)-deep automated SITL regression-test frameworks (ArduPilot's `autotest` in particular). Both support fault injection (simulated sensor failure, simulated GPS loss) and CI integration. Recommendation: **adopt their existing regression-test patterns and harnesses** rather than building parallel test infrastructure — this mirrors the existing recommendation (companion study) not to duplicate mature open-source engineering investment.

---

## 21. Security

| Layer | Maps to (this system) |
|---|---|
| Cloud | Not yet present |
| GCS | `Code/frontend` + `Code/backend` |
| Edge / Companion Computer | `Code/gateway` |
| Autopilot | PX4/ArduPilot (future) |
| Aircraft | Real hardware |

Both PX4 and ArduPilot support MAVLink 2 message signing (HMAC-based) and, on supported boards, secure-boot/firmware-signing paths. **Recommendation:** the trust boundary for command authorization should sit at the GCS/backend line (mirroring §17's finding), not the browser — the browser is not, and should not be treated as, a trusted actor once real hardware is in scope. No fabricated claims are made here about specific certification status; verify current secure-boot/signing support against the specific board selected before hardware procurement.

---

## 22. Performance

No benchmark numbers are asserted as authoritative here, per instruction. Publicly documented, commonly cited figures (attitude/rate loop frequencies in the hundreds of Hz to low kHz range depending on board and IMU; ArduPilot Copter's main loop commonly documented at 400 Hz) are directional only and depend heavily on the specific flight-controller board, which has not yet been selected for this platform. **Recommendation:** run an actual benchmark experiment — SITL wall-clock throughput for both candidates on the target dev/CI hardware, at the multi-UAV counts this platform actually needs — before citing performance numbers in any planning document. This is a cheap, concrete next step if/when a SITL adapter is prototyped.

---

## 23. Maintainability

Both projects are long-lived (PX4 since 2012 under active Dronecode/Linux Foundation governance; ArduPilot since 2007, the longest-running open autopilot project), both have industrial/commercial deployment at scale, both have documented long-term upgrade/migration paths. Neither presents a meaningful maintainability risk relative to the other; the meaningful risk in this document is the ROS 2-as-autopilot pattern (§7) and custom-firmware-from-scratch (§8), both rejected.

---

## 24. Technology Decision Matrix

Weights sum to 100 and reflect this system's actual priorities (fixed-wing tactical swarm platform, safety-relevant, Windows-first Python/JS team, MAVLink-native browser client already built). Scores are 1–5, higher always better (for "Developer complexity," 5 = most manageable/lowest complexity, noted explicitly).

| Criterion | Weight | PX4 | ArduPilot | ROS 2 Flight Stack | Custom Autopilot | Note |
|---|--:|--:|--:|--:|--:|---|
| Flight-control maturity | 7 | 5 | 5 | 2 | 1 | Both flight-proven; ROS 2 has no control loop of its own |
| Real-time capability | 6 | 5 | 5 | 2 | 2 | Hard RTOS-backed on both real autopilots |
| State estimation | 7 | 5 | 5 | 2 | 1 | EKF2 vs EKF3 (lane-switching edge to ArduPilot) both mature |
| Navigation | 4 | 5 | 5 | 3 | 1 | Both implement the full standard mission-item set |
| Mission execution | 6 | 5 | 5 | 2 | 1 | Both mature; ArduPilot's command set is arguably richer (DO_JUMP, rally points) |
| Failsafe | 8 | 4 | 5 | 1 | 1 | ArduPilot's failsafe/geofence maturity is a historical strength |
| Hardware support | 4 | 4 | 5 | 2 | 1 | ArduPilot has the broadest board count |
| SITL | 5 | 5 | 5 | 3 | 1 | Both excellent; ArduPilot's sim_vehicle.py is lighter-weight |
| HITL | 2 | 4 | 4 | 2 | 1 | Both support HITL on real Pixhawk-class hardware |
| Simulation ecosystem | 3 | 5 | 5 | 3 | 1 | ArduPilot's JSBSim pairing is a strong fixed-wing fit for this fleet |
| MAVLink integration | 6 | 5 | 5 | 4 | 2 | Both native/reference-grade |
| ROS 2 integration | 2 | 4 | 3 | 5 | 2 | PX4's native uXRCE-DDS bridge edges ArduPilot here, but this criterion is low-weight for this system |
| SDK ecosystem | 2 | 5 | 4 | 3 | 1 | MAVSDK is PX4-primary but works with both |
| Multi-UAV support | 6 | 4 | 5 | 4 | 2 | ArduPilot's multi-instance SITL is especially mature for swarm work |
| Determinism | 6 | 4 | 4 | 2 | 3 | Both "behaviorally deterministic given fixed inputs," neither bit-exact |
| Testing | 3 | 5 | 5 | 3 | 1 | Both mature CI/regression frameworks |
| Documentation | 2 | 5 | 4 | 3 | 1 | PX4's docs site is notably polished; ArduPilot's is comprehensive but larger/older |
| Maintainability | 3 | 4 | 4 | 2 | 1 | Comparable |
| Extensibility | 4 | 4 | 4 | 5 | 5 | ROS 2/custom score high here but at the cost of everything else |
| Safety | 8 | 4 | 4 | 1 | 1 | Neither has a formal certification path out of the box; both are the mature, flight-tested baseline |
| Developer complexity (5=most manageable) | 2 | 3 | 3 | 2 | 1 | Both moderate; ROS 2 adds a stack on top, not less complexity |
| Long-term viability | 4 | 5 | 5 | 3 | 2 | Both well-governed and actively developed |
| **Weighted total (of 500 max)** | **100** | **453 (90.6%)** | **465 (93.0%)** | **249 (49.8%)** | **152 (30.4%)** | |

**ArduPilot edges PX4 (93.0% vs 90.6%)** — driven by failsafe/geofence maturity, broader hardware and multi-UAV SITL support, and the fixed-wing/TECS fit for this specific fleet. The margin is not large; PX4 remains fully viable and should be kept pluggable, not discarded, especially if the fleet later adds VTOL/multicopter airframes where PX4's investment has historically been deeper, or if the native ROS 2/uXRCE-DDS story becomes a real requirement.

---

## 25. Complete Architecture Candidates

### Candidate A — PX4-Based
```text
Mission Platform -> Mission Execution -> MAVSDK / ROS 2 -> MAVLink -> PX4 -> Flight Controller
```
**Strengths:** modern architecture, native ROS 2/DDS bridge, strong commercial ecosystem, permissive BSD license. **Weaknesses:** slightly less mature failsafe/geofence tooling than ArduPilot, historically shallower fixed-wing investment. **Risks:** low — mature, well-governed project. **Ideal use case:** this fleet if it diversifies into VTOL/multicopter, or if a native ROS 2 integration becomes a real requirement.

### Candidate B — ArduPilot-Based
```text
Mission Platform -> Mission Execution -> MAVSDK / Pymavlink / MAVROS -> MAVLink -> ArduPilot -> Flight Controller
```
**Strengths:** broadest hardware/vehicle support, most mature failsafe/geofence system, best fixed-wing (TECS) fit for this fleet, lightweight/fast SITL, strong JSBSim pairing. **Weaknesses:** GPLv3 (relevant only if firmware is forked/modified and distributed), less "native" modern ROS 2 story than PX4. **Risks:** low. **Ideal use case:** this fleet as it exists today (fixed-wing tactical). **Recommended primary candidate.**

### Candidate C — ROS 2-Centric
```text
Mission Platform -> ROS 2 -> Navigation/Planning -> Flight Control Stack -> Autopilot -> UAV
```
**Does this simplify the system, or move complexity into middleware?** The latter. ROS 2 does not remove the need for PX4 or ArduPilot underneath ("Flight Control Stack -> Autopilot" in this very diagram is still PX4/ArduPilot) — it adds a second full ecosystem (DDS, launch files, a new language toolchain) on top of one of them, for capabilities (ROS-ecosystem perception/navigation packages) this platform does not currently need. **Rejected as the primary architecture**; retained only as a future option if the platform later requires ROS-ecosystem sensor/perception packages this mission-planning web platform doesn't have today.

### Candidate D — Custom Flight-Control Stack
No realistic justification exists. See §8, §21.

---

## 26. Recommended Layer Separation

| Responsibility | Mission Platform | Routing Engine | Simulator | Autopilot | MAVLink Layer |
|---|:---:|:---:|:---:|:---:|:---:|
| Mission definition | **Owner** | | | | |
| Mission scheduling | **Owner** | | | | |
| Route optimization | | **Owner** | | | |
| Trajectory generation | | **Owner** | | | |
| Position control | | | (today, as a proxy) | **Owner** (once present) | |
| Attitude control | | | | **Owner** | |
| State estimation | | | (today: none — ground truth) | **Owner** | |
| Sensor fusion | | | | **Owner** | |
| Actuator control | | | | **Owner** | |
| Flight-mode management | | | | **Owner** | |
| Failsafe | Alerting/fleet-level only | | | **Owner** (vehicle-level) | |
| Telemetry transport | | | | | **Owner** |
| Command transport | | | | | **Owner** |

Today, "Simulator" and "Autopilot" collapse into `kinematik/physics.py` for everything except state estimation (which doesn't exist — the simulation has no sensor model, it *is* ground truth). This table is the specification for what unbundles when a real/SITL autopilot is added: position control, attitude control, state estimation, sensor fusion, actuator control, and vehicle-level failsafe all move to the Autopilot column; the Mission Platform and Routing Engine columns do not change at all.

---

## 27. Recommended Autopilot Stack

```text
Mission Platform            <- routes.py, timeline_store.py, flight_state.py (unchanged)
        |
Mission Execution           <- mission_tasks.py (unchanged)
        |
Routing / Trajectory Planning  <- uav_adapter.py (unchanged)
        |
UAV Adapter                 <- NEW: a second Vehicle-adapter, selected per-mission alongside the existing kinematik engine
        |
MAVSDK (Python)             <- NEW server-side command/telemetry client, behind the same validation gates flight_state.py already enforces
        |
MAVLink                     <- Code/gateway (unchanged — already transport- and autopilot-agnostic)
        |
ArduPilot (primary) / PX4 (kept pluggable)
        |
Flight Controller Hardware  <- deferred until HITL/real-flight phase
        |
Sensors + Actuators
```

**Why each layer exists, who owns its state, what protocol connects it, where responsibility stops:**
- **Mission Platform** owns mission *definition* and fleet-level state (who's flying what, formations, legality). Talks to Mission Execution via direct function calls (same process today).
- **Mission Execution** owns per-mission lifecycle and dispatch. Talks to the UAV Adapter via the same Vehicle-abstraction interface regardless of backend.
- **UAV Adapter** is the swap point — today it's `kinematik`'s in-process engine; the addition here is a second implementation backed by a real/SITL autopilot. This is additive, not a replacement.
- **MAVSDK (new)** owns command issuance and ack/retry against a real/SITL vehicle, sitting server-side specifically to close the safety gap identified in §17.
- **MAVLink / gateway** owns nothing but bytes — no state, no validation, no opinion about the vehicle. This is correct and unchanged.
- **Autopilot** owns everything below Mission Execution in the flight-control cascade: attitude, rate, actuators, state estimation, vehicle-level failsafe. Responsibility stops at "fly the aircraft safely given the setpoints/mission it's handed" — it never decides mission intent.

---

## 28. Integration Architecture

No existing file changes. New components, additive only:
- A new `kinematik`-sibling adapter (e.g., `kinematik/sitl_adapter.py`, illustrative name) implementing the same interface `physics.py`'s engine satisfies today, backed by an ArduPilot-SITL (or PX4-SITL) process instead of hand-rolled kinematics.
- A new backend service (Python, MAVSDK) responsible for command issuance/telemetry against that adapter's SITL/real vehicle, sitting behind `routes.py`'s existing validation and `flight_state.py`'s existing legality checks — the same trust boundary already enforced for `/plan`, extended to cover real/SITL command issuance instead of only the browser's direct MAVLink path.
- No change to `Code/gateway` (already correctly scoped) or to `Code/frontend`'s mission-side code (`useBackendTelemetryEngine.js`, `MapWindow.jsx`) — they continue talking to the same Vehicle-adapter contract.

---

## 29. Migration/Evolution Strategy

1. **Phase 1 (now):** keep custom physics as-is. No action required.
2. **Phase 2:** add an ArduPilot-SITL-backed (primary) or PX4-SITL-backed (pluggable) second Vehicle-adapter behind the existing gateway, run alongside the existing custom engine for higher-fidelity validation on selected missions — not a cutover.
3. **Phase 3 (before any real hardware):** move MAVLink command issuance server-side (MAVSDK-Python), closing the §17 safety gap, independent of and prior to hardware procurement.
4. **Phase 4:** HITL on real Pixhawk-class hardware with simulated sensor injection.
5. **Phase 5:** controlled real-flight testing.

---

## 30. Major Risks

- **No standard MAVLink mission-item equivalent for staged Takeoff.** This system's per-waypoint `GROUND`/`CLIMB` staging with emergency-landing reversal (the most distinctive feature of the existing Takeoff implementation) has no built-in autopilot equivalent. Achieving it against a real autopilot likely requires either approximating it with a `MAV_CMD_NAV_TAKEOFF` + per-item-altitude waypoint sequence, or streaming Offboard/GUIDED setpoints from the mission platform — trading some of the autopilot's own guidance smoothing for direct external control. This needs a design spike before Phase 2 is considered complete.
- **The browser-issues-MAVLink-directly safety gap** (§17) — must close before real hardware, independent of autopilot choice.
- **GPLv3 licensing** if ArduPilot firmware is ever forked/modified and distributed — legal review recommended before any firmware-level customization (not before adopting ArduPilot as an unmodified SITL/hardware target, which triggers no such obligation).
- **Windows dev-environment friction** — ArduPilot/PX4 SITL binaries are Linux-first; a WSL2 or Docker-based dev workflow will be needed for Phase 2 prototyping on this Windows-based dev environment.
- **Estimator fidelity gap** — logic validated only against the current custom kinematics engine (which has no sensor/estimator model) is not guaranteed to transfer 1:1 to real-autopilot behavior; genuine SITL validation is the only way to close this gap, which is itself the core justification for Phase 2.
- **MAVLink `MAV_SYS_ID` ceiling of 255** — a protocol-level constraint applicable to any autopilot choice, already flagged in the companion architecture-research doc, worth designing fleet-identity allocation around now rather than later.

---

## 31. Rejected Alternatives

- **Paparazzi UAV** — not MAVLink-native (own "Ivy" bus, MAVLink available only via a gateway module), smaller community, primarily academic/research adoption, weaker companion-SDK ecosystem. Poor fit against a platform whose browser and gateway are already built MAVLink-native end to end. Rejected.
- **ROS 2 as an autopilot** — no flight-critical control loop of its own; always a middleware layer on top of PX4/ArduPilot. Rejected as a primary candidate (§7); retained only as a possible future addition above whichever autopilot is chosen, if ROS-ecosystem needs materialize.
- **Custom autopilot firmware from scratch** — multi-year, safety-critical, duplicates mature flight-tested code for no missing capability. Rejected (§8).
- **DroneKit** as the SDK choice for any new integration — unmaintained since 2019 (reaffirming the companion study's conclusion). Rejected.

---

## 32. Final Recommendation

1. **Which autopilot should be selected?** ArduPilot, as the primary target, with PX4 kept pluggable behind the same Vehicle-adapter interface.
2. **Why better suited than the alternatives?** ArduPilot scores 93.0% vs PX4's 90.6% in the weighted matrix (§24), driven by failsafe/geofence maturity, broader hardware/multi-UAV SITL support, and — most specific to this platform — its TECS-based fixed-wing control model, which is directly analogous to what `physics.py` already hand-rolls for this fleet's fixed-wing tactical aircraft. The margin is real but not decisive, which is exactly why PX4 stays pluggable rather than rejected.
3. **PX4, ArduPilot, ROS 2-based control, or another platform?** ArduPilot primary / PX4 pluggable. ROS 2-based control is not a valid alternative in this comparison — it is not an autopilot (§7).
4. **MAVSDK, MAVROS, Pymavlink, or a combination?** MAVSDK-Python for new server-side command issuance; pymavlink retained exactly where it already lives (dev/test tooling); MAVROS not adopted (no ROS footprint anywhere in this codebase).
5. **Owns flight control?** The autopilot (ArduPilot/PX4), once added — never the mission platform.
6. **Owns mission execution?** `mission_tasks.py`/`flight_state.py` (mission-level sequencing/legality) handing off to the autopilot for in-flight guidance-to-setpoint execution.
7. **Owns routing?** `uav_adapter.py` — unchanged regardless of autopilot choice.
8. **Owns trajectory generation?** `uav_adapter.py` — unchanged; the autopilot handles trajectory *tracking*, not generation.
9. **Owns state estimation?** The autopilot's EKF — genuinely new capability this system doesn't have today (current simulation has no sensor model at all).
10. **Owns failsafes?** Vehicle-level failsafe (comm-loss, GPS-loss, battery, geofence enforcement) belongs in the autopilot; fleet-level/operator-facing failsafe response belongs in the mission platform. Never only in the mission platform for vehicle-level concerns (§17).
11. **Owns fleet coordination?** The mission platform, exclusively — no autopilot has any notion of other aircraft.
12. **How should simulation connect to the autopilot?** Via SITL, added as a second Vehicle-adapter alongside (not replacing) the existing custom kinematics engine.
13. **How should SITL/HITL be structured?** SITL first (Phase 2), HITL on real Pixhawk-class hardware second (Phase 4), following the deterministic-simulation → SITL → HITL → real-flight path already the standard in both ecosystems.
14. **How do we move from simulation to real UAV hardware?** Through the existing gateway, unchanged — already a one-line config change (`GATEWAY_VEHICLES`) from fake-vehicle/SITL to real hardware, for either autopilot family.
15. **What should be adopted rather than built?** The autopilot firmware itself (ArduPilot/PX4), their EKFs, their failsafe/geofence systems, their SITL/testing frameworks, MAVSDK.
16. **What should be customized?** Autopilot *parameters* and, if needed, Lua scripting (ArduPilot) or Offboard-mode integration (either) for the staged-takeoff behavior gap (§30) — not firmware forking.
17. **What should explicitly not be built ourselves?** A custom flight-control stack, a custom EKF/state estimator, a custom failsafe/geofence system, a custom MAVLink protocol implementation for server-side command issuance (use MAVSDK).
18. **Largest technical and safety risks?** The browser-issues-MAVLink-directly safety gap (§17, §30) and the staged-takeoff mission-item gap (§30) — both concrete, both addressable before hardware, neither blocking today's simulation-only operation.
19. **Decisions that must be made immediately?** None — this is an audit; no code changes are required now. The one decision worth making *early* (cheap now, expensive later) is committing to ArduPilot-primary/PX4-pluggable so any Phase 2 prototyping targets the right SITL first.
20. **Decisions that can remain replaceable?** Everything else — the specific autopilot (ArduPilot vs PX4) is deliberately kept swappable behind the Vehicle-adapter interface precisely so this decision never blocks or has to be revisited under pressure.

---

## 33. Addendum — Simulation-First Reweighting (2026-08-15)

### 33.1 The framing correction

§2–§32 above weighted this decision as if the goal were "a UAV system that can control real aircraft, with simulation support." The corrected objective is: **a UAV simulation platform whose primary operating mode is simulated aircraft, preserving a clean abstraction for a future real-UAV mode without redesigning the core system.** This is not a rejection of the earlier analysis — every architectural conclusion in §3–§21 (layer boundaries, responsibility separation, the browser-MAVLink safety gap, the staged-Takeoff mission-item gap) holds regardless of which mode is primary. What changes is **how the weights in §24's decision matrix should be set**, because several of those criteria (failsafe maturity, hardware breadth, HITL, real-flight safety record) matter far less when real hardware is an explicitly deferred concern, and several under-weighted criteria (determinism, multi-UAV simulation, fault injection, SITL quality) matter far more.

This also clarifies why the physics-layer companion study's conclusion (keep custom physics, treat a SITL adapter as an *optional addition*, not a replacement) was already correctly simulation-first — that conclusion does not change here. What changes is specifically the **relative standing of PX4 vs ArduPilot** as the candidate backend for that optional SITL adapter, once it's actually built.

### 33.2 Claims verified against current official sources

Before recomputing anything, the two specific technical claims driving this reweighting were checked against current documentation rather than accepted from a pasted secondary source:

- **PX4 lockstep simulation — confirmed.** Per current PX4 documentation, PX4 SITL and supported simulators (Gazebo, Gazebo Classic, jMAVSim, SIH) run in lockstep: "locked to run at the same speed, and therefore can react appropriately to sensor and actuator messages." This is on by default, not an opt-in mode, and is specifically designed so simulation can run faster than real time (`PX4_SIM_SPEED_FACTOR` for SIH) or be paused for debugging **without desynchronizing sensor input from actuator output.** Source: [PX4 Simulation docs](https://docs.px4.io/main/en/simulation/index.html).
- **ArduPilot `SIM_SPEEDUP` — confirmed, with a real caveat.** ArduPilot SITL supports faster-than-real-time via the `SIM_SPEEDUP` parameter (value N = Nx real time), but multiple independent community reports (ArduPilot's own GitHub issue tracker and developer Discourse) document practical instability at higher speedup values — dropped MAVProxy packets, GCS-failsafe triggers from network backpressure, and outright simulated-flight crashes on the JSBSim backend specifically when run without the realtime-pacing flag. This is a *documented operational risk*, not a hypothetical one. Sources: [ArduPilot SITL simulation parameters](https://ardupilot.org/dev/docs/SITL_simulation_parameters.html), [ArduPilot GitHub issue #15278](https://github.com/ArduPilot/ardupilot/issues/15278), [ArduPilot Discourse: "Optimize SITL to run faster?"](https://discuss.ardupilot.org/t/optimize-sitl-to-run-faster/27354).
- **ArduPilot `SIM_*` fault-injection breadth — confirmed, and genuinely deep.** ArduPilot exposes a large, mature, decade-plus-iterated family of `SIM_*` parameters covering wind (`SIM_WIND_SPD`/`SIM_WIND_DIR`), GPS failure/degradation (`SIM_GPS2_ENABLE` and related), sensor noise/vibration (`SIM_ACC_RND`), RC loss (`SIM_RC_FAIL`), and many more. Source: [ArduPilot SITL simulation parameters](https://ardupilot.org/dev/docs/SITL_simulation_parameters.html), [ArduPilot `SITL.cpp`/`SITL.h` source](https://github.com/ArduPilot/ardupilot/blob/master/libraries/SITL/SITL.h).

Net technical read: **PX4's lockstep is the more rigorous, by-design answer to deterministic accelerated simulation** (it prevents desync structurally, rather than relying on pacing that's been reported to degrade at scale); **ArduPilot's fault-injection surface is broader and more battle-tested.** Both claims are real; they pull the recommendation in different directions, which is exactly what the reweighted matrix below has to resolve honestly rather than pick a side rhetorically.

### 33.3 Reweighted decision matrix

Same 1–5 scoring convention as §24 (5 = best, "Developer complexity" inverted to 5 = most manageable). Weights re-derived from the simulation-first priority order (Very High: SITL quality, simulation integration, determinism, multi-UAV simulation, flight-control fidelity, fault injection, sensor simulation, MAVLink/API integration, mission integration; Medium: real hardware support, hardware portability/HITL; Low: failsafe/safety as real-hardware concerns; unchanged: everything else). Two rows not present in §24 are added because the new priority list calls them out explicitly and §24 had no row for them: **Fault injection** and **Sensor simulation**.

| Criterion | Weight | PX4 | ArduPilot | ROS 2 Flight Stack | Custom | Note |
|---|--:|--:|--:|--:|--:|---|
| Flight-control maturity | 6 | 5 | 5 | 2 | 1 | Unchanged from §24 |
| Real-time capability | 2 | 5 | 5 | 2 | 2 | Down-weighted — matters for control fidelity, not for real-hardware timing yet |
| State estimation | 5 | 5 | 5 | 2 | 1 | Unchanged |
| Navigation | 2 | 5 | 5 | 3 | 1 | Down-weighted |
| Mission execution | 6 | 5 | 5 | 2 | 1 | = "mission integration" in the new priority list |
| Failsafe | 3 | 4 | 5 | 1 | 1 | Down-weighted — real-hardware failsafe deferred; SITL-testable logic still counts for something |
| Hardware support | 3 | 4 | 5 | 2 | 1 | Down-weighted — "real hardware support," explicitly Medium now |
| SITL | 8 | 5 | 5 | 3 | 1 | Up-weighted — Very High |
| HITL | 2 | 4 | 4 | 2 | 1 | Down-weighted — "hardware portability," Medium |
| Simulation ecosystem | 6 | 5 | 5 | 3 | 1 | Up-weighted — Very High |
| MAVLink integration | 5 | 5 | 5 | 4 | 2 | Up-weighted slightly — "MAVLink/API integration" |
| ROS 2 integration | 2 | 4 | 3 | 5 | 2 | Unchanged, still low priority for this system |
| SDK ecosystem | 3 | 5 | 4 | 3 | 1 | Unchanged |
| Multi-UAV support | 8 | 4 | 5 | 4 | 2 | Up-weighted — Very High, matches this platform's swarm/large-scale roadmap |
| **Determinism** | **10** | **5** | **3** | **2** | **3** | **Up-weighted to the top criterion, and rescored** — PX4's verified lockstep vs ArduPilot's verified-but-flaky-at-scale `SIM_SPEEDUP` (§33.2) |
| Testing | 2 | 5 | 5 | 3 | 1 | Down-weighted |
| Documentation | 1 | 5 | 4 | 3 | 1 | Down-weighted |
| Maintainability | 3 | 4 | 4 | 2 | 1 | Unchanged |
| Extensibility | 2 | 4 | 4 | 5 | 5 | Down-weighted |
| Safety | 3 | 4 | 4 | 1 | 1 | Down-weighted — real-deployment safety/certification deferred |
| Developer complexity (5=most manageable) | 2 | 3 | 3 | 2 | 1 | Unchanged |
| Long-term viability | 3 | 5 | 5 | 3 | 2 | Down-weighted |
| **Fault injection** (new) | **7** | 4 | 5 | 2 | 1 | ArduPilot's `SIM_*` breadth (§33.2) vs PX4's `SYS_FAILURE_EN`/`MAV_CMD_INJECT_FAILURE` (real, less extensively parameterized) |
| **Sensor simulation** (new) | 6 | 5 | 5 | 3 | 1 | Both mature — real sensor models feeding the real EKF, a genuine capability neither this system's current custom kinematics has (it has no sensor model at all) |
| **Weighted total (of 500 max)** | **100** | **463 (92.6%)** | **458 (91.6%)** | **263 (52.6%)** | **148 (29.6%)** | |

### 33.4 Interpretation — a near-tie, not a reversal

**PX4 (92.6%) and ArduPilot (91.6%) are statistically indistinguishable under this weighting** — a 1-point gap out of 500 is well inside the noise of a 1–5 subjective scoring exercise. This is a materially different picture from §24's real-deployment-weighted matrix (ArduPilot 93.0% vs PX4 90.6%, a clearer edge), and it *is* driven by a real, verified, single dominant factor: Determinism is the highest-weighted criterion (10, reflecting this platform's own large-scale/many-aircraft roadmap), and PX4's lockstep is the more structurally rigorous answer to it, while ArduPilot's edge on Fault injection (weight 7) doesn't fully offset that at this specific weight allocation. Nudge either weight by one or two points and the ranking flips again — which is itself the honest conclusion: **this is a genuine toss-up, not a case where the earlier study got the wrong answer.**

**Refined recommendation:** don't force a single "primary" autopilot. Instead —

- **Default the simulation-mode backend to PX4** specifically because lockstep determinism is the property that matters most for this platform's stated direction (accelerated, reproducible, many-aircraft simulation) — see §33.2's verified structural advantage.
- **Keep ArduPilot equally pluggable behind the same interface**, and expect it to become the preferred choice specifically **when/if real fixed-wing hardware deployment becomes a concrete near-term goal** — its TECS fixed-wing pedigree (§6), broader hardware support, and richer fault-injection catalog are exactly what matters most once "does this really fly" starts to matter more than "does this simulate deterministically at scale."
- Because both remain behind the same Vehicle-adapter interface (§26–§28, unchanged), this is not a decision that blocks anything — it can be revisited cheaply when the simulation-vs-real balance of this platform's actual usage becomes clearer.

### 33.5 Refined stack diagram

```text
                    UAV SIMULATION PLATFORM
                              |
                +-------------+-------------+
                |                           |
          Simulation Mode              Real Mode
        (primary, today)             (deferred, later)
                |                           |
        +-------v--------+          +-------v--------+
        | SimulatedUAV   |          | RealUAV        |
        +-------+--------+          +-------+--------+
                |                           |
     +----------+----------+                |
     |                     |                |
kinematik (default,   PX4 SITL /            |
custom kinematics,    ArduPilot SITL        |
no MAVLink today)     (lockstep/            |
                       fault-injection       |
                       validation runs)      |
     |                     |                |
     |               +-----v-----+    +-----v-----+
     |               | PX4 or    |    | PX4 or    |
     |               | ArduPilot |    | ArduPilot |
     |               | (SITL)    |    | (hardware)|
     |               +-----+-----+    +-----+-----+
     |                     |                |
     +----------+----------+----------------+
                |
            UAV Adapter          <- same interface, mission platform never distinguishes
                |
          Mission Platform       <- routes.py, timeline_store.py, flight_state.py, mission_tasks.py, uav_adapter.py — unchanged in every branch above
```

This differs from §27 only by making explicit what §26–§29 already implied: the **default path today has no autopilot in it at all** (`kinematik`'s custom engine talks to the mission platform directly, no MAVLink involved) — PX4/ArduPilot SITL is an *additional*, parallel branch used for higher-fidelity validation runs and, eventually, as the substrate for Real Mode. The mission platform's contract is identical across all branches.

### 33.6 What this changes in the final recommendation (§32)

Questions 1–4 of §32 are revised; questions 5–20 are unaffected (they were never about PX4-vs-ArduPilot specifically):

1. **Which autopilot should be selected?** Neither exclusively — default the simulation-mode SITL backend to PX4 for its verified lockstep-determinism advantage; keep ArduPilot equally live behind the same interface for when real fixed-wing deployment becomes concrete.
2. **Why better suited than the alternatives?** Because the two are within noise of each other (92.6% vs 91.6%) once weighted for this platform's actual current priority (simulation-first, large-scale, deterministic) — the honest answer is "either, chosen per-mode," not a single winner.
3. **PX4, ArduPilot, ROS 2-based control, or another platform?** PX4 and ArduPilot both remain live candidates, mode-dependent; ROS 2-based control is still not a valid alternative (§7 stands unchanged — it's not an autopilot).
4. **MAVSDK, MAVROS, Pymavlink, or a combination?** Unchanged from §32 — see the dedicated [`UAV_INTEGRATION_API_DECISION_STUDY.md`](./UAV_INTEGRATION_API_DECISION_STUDY.md) for the full, simulation-first-aware answer to this specific question.
