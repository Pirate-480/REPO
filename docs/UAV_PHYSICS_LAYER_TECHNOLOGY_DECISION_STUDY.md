# UAV Physics & Flight-Behavior Layer — Technology Decision Study

**Status:** v1, 2026-08-15 — audit only, no code changes.
**Scope:** Evaluates DroneKit, MAVSDK, ROS 2 + MAVROS, and Pymavlink as candidate foundations for the physics/flight-dynamics/vehicle-behavior/simulation layer of this platform, and determines the correct layered architecture for that responsibility.
**Companion doc:** [`docs/uav-platform-architecture-research.md`](./uav-platform-architecture-research.md) — an earlier, more general architecture-research pass that (§23) recommended integrating ArduPilot/PX4 SITL + Gazebo for a future large-scale version of this platform. This study re-examines that conclusion now that a working custom physics engine exists, and refines it (see §6).
**Audience:** anyone deciding what powers aircraft motion/behavior in this system, now or when real hardware is introduced.

**Framing note (2026-08-15):** this platform's primary product is a simulation platform, with real-UAV support as a deliberately deferred, replaceable execution backend — not a real-UAV platform with simulation as a stepping stone. This study's conclusion (keep custom physics; treat SITL as an optional later addition, not a replacement) was already correctly simulation-first under that framing and is unchanged. See the document family below for how the autopilot-vendor decision was refined under this same framing.

## Document family

| Doc | Question it answers |
|---|---|
| **This document** | Are DroneKit/MAVSDK/ROS2+MAVROS/Pymavlink physics engines? (No — none of them.) |
| [`AUTOPILOT_ARCHITECTURE_DECISION_STUDY.md`](./AUTOPILOT_ARCHITECTURE_DECISION_STUDY.md) | Which autopilot firmware belongs behind the simulation/real execution backend? (PX4 vs ArduPilot — see its §33 for the simulation-first-reweighted answer) |
| [`UAV_SIMULATION_ENGINE_DECISION_STUDY.md`](./UAV_SIMULATION_ENGINE_DECISION_STUDY.md) | How do we generate believable, deterministic UAV motion and sensor data? (Gazebo vs JSBSim vs Cosys-AirSim vs custom vs hybrid) |
| [`UAV_INTEGRATION_API_DECISION_STUDY.md`](./UAV_INTEGRATION_API_DECISION_STUDY.md) | How does the mission platform talk to whichever backend is active? (MAVSDK vs MAVROS vs Pymavlink vs direct MAVLink) |

---

## 1. Executive summary

None of the four candidate technologies (DroneKit, MAVSDK, ROS 2 + MAVROS, Pymavlink) is a physics engine, a flight-dynamics model, or a simulator. All four are, at different abstraction levels, ways of **talking to** whatever autopilot/physics already exists on the other end of a MAVLink connection. Treating any of them as "the physics layer" is a category error.

This system's actual physics — `Code/backend/kinematik/physics.py` — is a hand-written kinematics engine that already covers this fleet's real behavior set (taxi, takeoff with per-waypoint ground/climb staging, climb, loiter, formation join/leave, dive, RTB) deterministically and in-process. It should stay as-is. The correct near-term move is not adopting any of the four technologies, but preserving the option to add a second, SITL-backed execution path later — which the existing `Code/gateway` (a deliberately transport-agnostic MAVLink byte relay) already makes possible with zero rework of the mission/routing layer.

Of the four: **Pymavlink** is correctly scoped as the protocol/communication layer (and is already a dev/test-only dependency in this repo); **MAVSDK** is a reasonable autopilot-control/SDK layer if a command-issuing client is ever needed; **ROS 2 + MAVROS** is rejected as disproportionate to this system's needs (a second full ecosystem, Linux-first, no ROS footprint anywhere in this codebase); **DroneKit** is rejected outright as an unmaintained, archived (2019) library.

---

## 2. Grounding: what's actually in this repo

1. **Physics is already fully custom**, in [`Code/backend/kinematik/physics.py`](../Code/backend/kinematik/physics.py) — hand-written acceleration ramps, gamma-clamped climb, coordinated-turn speed limiting. No MAVLink SDK, autopilot, or simulator produces any of these numbers.
2. **The gateway deliberately does not parse MAVLink in production.** [`Code/gateway/requirements.txt`](../Code/gateway/requirements.txt):
   > "the relay path never imports pymavlink... the gateway is a byte relay, not a MAVLink parser."
   Pymavlink is a **dev/test-only** dependency (`requirements-dev.txt`, `fake_vehicle.py`, gateway tests).
3. **A prior research doc already recommended ArduPilot/PX4 SITL + Gazebo** for a future large-scale version of this platform (`docs/uav-platform-architecture-research.md` §23), written before this custom physics engine existed. This study refines that: the recommendation to *eventually* adopt a dedicated simulator stands, but the specific simulator choice and the timing are revisited below.

---

## 3. Per-technology analysis

### 3.1 DroneKit
A Python companion-computer scripting API (`dronekit-python`, 3DR, ~2014) wrapping pymavlink with higher-level objects (`vehicle.simple_goto()`, `vehicle.airspeed`). **Archived/unmaintained since 2019**; MAVLink 2 support is unreliable.

- Physics/flight-dynamics: none — telemetry mirrors of whatever the connected autopilot reports.
- Simulator: none built-in; historically paired with `sim_vehicle.py` (ArduPilot SITL).
- Multi-UAV: possible via multiple connections, not a first-class concept.
- **Verdict: reject.** Dead library; no scenario favors it over MAVSDK today.

### 3.2 MAVSDK
The modern, actively maintained control/telemetry SDK (C++ core, generated Python/Swift/Java/Go/gRPC bindings), PX4-sponsored, ArduPilot-compatible over MAVLink.

- Physics/flight-dynamics: none — plugin-based telemetry accessors and command issuers only.
- Simulator: none built-in; designed to pair with PX4 SITL primarily.
- Multi-UAV: supported via multiple `System` connections.
- **Verdict:** a well-built, modern **client/control SDK** — correctly the autopilot-integration/control-interface layer, not physics.

### 3.3 ROS 2 + MAVROS
ROS 2 is a general robotics middleware (pub/sub, actions, TF, launch orchestration), not UAV-specific. MAVROS bridges MAVLink onto ROS 2 topics/services.

- Physics/flight-dynamics: none in either — fidelity comes entirely from pairing with **Gazebo** driving PX4/ArduPilot SITL underneath.
- Multi-UAV: well-supported via ROS 2 namespacing.
- Platform fit: **Linux-first**; ROS 2 on native Windows is painful in practice, and this is a Windows dev environment.
- **Verdict:** the heaviest option — an entire second ecosystem (new language toolchain, DDS, launch files) with no evidence anywhere in this repo that a broader ROS-based robotics stack is needed.

### 3.4 Pymavlink
The reference low-level MAVLink protocol library (message pack/unpack, dialect codegen, `mavutil.mavlink_connection`) — the protocol substrate ArduPilot's own SITL/autotest tooling and MAVProxy are built on.

- Physics/flight-dynamics: none whatsoever — bytes-in, structured-message-out.
- Already in this repo: yes, as a dev/test-only dependency, exactly matching its correct scope.
- **Verdict:** correctly the lowest-level **communication/protocol layer** tool, already used that way here.

---

## 4. Comparison table

| Criterion | DroneKit | MAVSDK | ROS 2 + MAVROS | Pymavlink |
|---|---|---|---|---|
| Actual physics capability | None | None | None | None |
| Flight-dynamics capability | None (mirrors autopilot) | None (mirrors autopilot) | None (mirrors autopilot via MAVROS) | None (raw bytes only) |
| Simulation support | Indirect, via ArduPilot SITL | Indirect, via PX4 SITL (primary) | Indirect, via Gazebo + PX4/ArduPilot SITL | Indirect, via any SITL it connects to |
| Autopilot integration | ArduPilot-centric, MAVLink | PX4-centric, ArduPilot via MAVLink | Both, via MAVROS bridge | Both — protocol-level, autopilot-agnostic |
| MAVLink support | Full (v1, weak v2) | Full (v1/v2) | Full (v1/v2, via MAVROS) | Full — reference implementation |
| PX4 integration | Weak/legacy | Strong (native/primary) | Strong (via MAVROS) | Full (protocol-level) |
| ArduPilot integration | Strong (original target) | Supported | Strong (via MAVROS) | Full (protocol-level; ArduPilot's own tooling uses it) |
| Gazebo integration | None direct | None direct | Native (ROS 2 plugins) | None direct |
| JSBSim integration | None direct | None direct | None direct | None direct |
| Determinism | Inherited, unmanaged | Inherited, unmanaged | Inherited, complicated by DDS | N/A (protocol only) |
| Multi-UAV support | Weak (manual) | Good | Strong (namespacing) | Good (manual, port/sysid-based) |
| Real-time operation | Yes (as fast as link) | Yes | Yes | Yes (as fast as link) |
| Accelerated simulation | Only if underlying SITL supports it | Only if underlying SITL supports it | Only if underlying SITL/Gazebo supports it | Only if underlying SITL supports it |
| Extensibility | Low (archived) | High | High (huge plugin ecosystem) | High (raw layer everything else builds on) |
| Performance | Fine (thin client) | Fine (thin client, gRPC overhead) | Heavier (DDS overhead) | Best (minimal overhead) |
| Development complexity | Low, but fighting a dead library | Low–Moderate | High (new stack entirely) | Low–Moderate (manual message handling) |
| Testing suitability | Poor (unmaintained) | Good | Good, but heavy for CI | Good (this repo's own `fake_vehicle.py` proves it) |
| Ecosystem maturity | Dead (archived 2019) | Mature, active | Mature (robotics-wide), heavy | Mature, foundational |
| Maintainability | Poor | Good | Good, but adds a second stack | Good |
| Recommended role | None — reject | Autopilot/control-interface layer | Middleware, only within a broader ROS stack | Communication/protocol layer |

---

## 5. Is the question architecturally correct?

**No.** All four candidates cluster in the same two layers:

```text
Mission / Routing Layer        <- routes.py, timeline_store.py, flight_state.py, mission_tasks.py (custom; none of the 4 belong here)
        |
        v
Flight / Motion Model          <- kinematik/physics.py today — or a simulator's own model, if adopted later
        |
        v
Physics / Dynamics Simulator   <- NONE of the 4 candidates. This is Gazebo / JSBSim / the autopilot's own dynamics model.
        |
        v
Autopilot / Flight Controller  <- ArduPilot / PX4 firmware. MAVSDK / ROS 2+MAVROS are CLIENTS of this layer, not this layer.
        |
        v
MAVLink / Transport            <- Pymavlink lives here (already true in this repo).
        |
        v
UAV / Hardware                 <- real aircraft, or a SITL binary standing in for one
```

Treating MAVSDK, MAVROS, or Pymavlink as physics-layer candidates is a category error: none integrate accelerometers, aerodynamics, or an integrator of any kind.

---

## 6. Architecture combinations — evaluated

| Combination | Verdict |
|---|---|
| **PX4/ArduPilot + Gazebo** | Viable, most mature multi-vehicle option, but heavy (C++, Linux-first, rendering overhead) and a large rewrite of the current Vehicle-adapter boundary. Phase-2/3 candidate. |
| **PX4/ArduPilot + JSBSim** | Viable and arguably a **better fit than Gazebo for this fleet specifically** — fixed-wing aerodynamics specialist, no rendering overhead, easier determinism. Refines the earlier research doc's blanket Gazebo recommendation. |
| **ROS 2 + MAVROS + Gazebo** | Reject. Second full ecosystem, Linux-first, solves a robotics-middleware problem this web GCS platform doesn't have. |
| **MAVSDK + PX4 SITL** | Viable as a control-interface layer if active command issuance is ever needed — not a physics replacement, and not currently needed (gateway is a relay, not a command-issuing client). |
| **Pymavlink + ArduPilot SITL** | Correctly scoped protocol+SITL pairing, but adopting it as the sole execution backend today means discarding a working custom engine and re-deriving this fleet's staged-takeoff/formation behaviors against ArduPilot's own mission state machine — a large rewrite for no capability currently missing. |
| **DroneKit + ArduPilot** | Reject outright — unmaintained since 2019. |

---

## 7. Weighted decision matrix

Weights reflect this system's actual priorities (swarm mission planning, Windows-first Python/JS team, existing custom physics, transport-agnostic gateway) — not generic industry priorities.

| Criterion (weight) | A: Custom physics (status quo) | B: Custom physics + optional SITL adapter (same gateway) | C: PX4/ArduPilot + Gazebo | D: PX4/ArduPilot + JSBSim | E: ROS2+MAVROS+Gazebo | F: MAVSDK + PX4 SITL | G: Pymavlink + ArduPilot SITL | H: DroneKit + ArduPilot |
|---|---|---|---|---|---|---|---|---|
| Physics/flight-dynamics fidelity (12%) | 3 | 4 | 5 | 5 | 5 | 4 | 4 | 4 |
| Determinism/reproducibility (10%) | 5 | 5 | 3 | 4 | 3 | 3 | 3 | 3 |
| Multi-UAV/swarm scalability (15%) | 4 | 4 | 4 | 4 | 4 | 3 | 3 | 2 |
| Integration effort with existing mission/routing (15%) | 5 | 4 | 2 | 2 | 1 | 2 | 2 | 1 |
| Real-time + accelerated sim (8%) | 4 | 4 | 3 | 4 | 3 | 3 | 3 | 3 |
| Path to real hardware (10%) | 3 | 5 | 5 | 5 | 4 | 4 | 5 | 3 |
| Windows dev-environment fit (7%) | 5 | 4 | 2 | 3 | 1 | 3 | 3 | 3 |
| Ecosystem maturity/maintainability (10%) | 3 | 4 | 5 | 4 | 4 | 4 | 4 | 1 |
| Team/stack skill fit (8%) | 5 | 5 | 2 | 2 | 1 | 3 | 4 | 2 |
| Operational footprint (5%) | 5 | 4 | 2 | 3 | 1 | 3 | 3 | 3 |
| **Weighted total** | **4.13** | **4.28** | 3.44 | 3.64 | 2.89 | 3.17 | 3.35 | 2.39 |

---

## 8. Top 3 architecture combinations

1. **B — Custom physics (kept) + an optional ArduPilot/PX4 SITL adapter added later behind the existing gateway** (4.28). Not hypothetical — the natural next step of the architecture already in place. `Code/gateway` is already transport-agnostic (`udp`/`tcp`/`serial` interchangeable per its own README) and never assumes anything about what produces the telemetry it relays.
2. **A — Custom physics, unchanged** (4.13). Close second; B only edges it out by keeping the option open at no cost today.
3. **D — ArduPilot/PX4 SITL + JSBSim** (3.64), ahead of Gazebo (3.44) for this fleet specifically. This fleet is fixed-wing with no camera/perception requirement anywhere in the codebase — exactly JSBSim's strength and exactly the rendering overhead Gazebo doesn't need to pay for here. Gazebo becomes worth it specifically when photorealistic sensor/perception simulation becomes a real requirement.

**Explicitly rejected:** ROS2+MAVROS+Gazebo (2.89) and DroneKit (2.39).

---

## 9. Answers to the ten framing questions

1. **Use one of the four for the physics layer?** No — none contain a physics/flight-dynamics computation of any kind.
2. **Which belongs in the physics layer?** None. That's `kinematik/physics.py` today, or ArduPilot/PX4's own dynamics model (optionally paired with JSBSim/Gazebo) if a dedicated simulator is adopted later.
3. **Autopilot/control layer?** MAVSDK, if/when a service needs to actively command a real/SITL PX4 (or ArduPilot-via-MAVLink) vehicle — not needed today since the gateway is a relay, not a command-issuing client.
4. **Communication/protocol layer?** Pymavlink — already true in this repo.
5. **Need a dedicated physics simulator?** Not today. The custom engine already covers this fleet's real behavior set, deterministically, at zero external process/toolchain cost.
6. **Primary simulator candidate, if adopted?** ArduPilot or PX4 SITL, paired with **JSBSim** first; Gazebo as a later upgrade for sensor/perception simulation specifically.
7. **Custom-built or delegated?** Hybrid, staged: custom now, delegable later — the Vehicle-adapter boundary already exists and doesn't assume anything about what's behind it.
8. **Integration with routing/mission-planning?** Unchanged either way — `routes.py`/`timeline_store.py`/`flight_state.py` talk to a Vehicle/SwarmEngine abstraction, never physics internals, as long as that discipline is preserved.
9. **Integration with real UAVs later?** Through the same gateway — already documented as a one-line `GATEWAY_VEHICLES` config change ([`Code/gateway/README.md`](../Code/gateway/README.md)).
10. **Best path from deterministic simulation to real-world execution?** The one already built: Mission/Routing → Vehicle-adapter contract → swappable execution backend → MAVLink → transport-agnostic gateway → real/simulated vehicle. The only missing piece is a second Vehicle-adapter backed by SITL — additive work, not a rewrite.

---

## 10. Bottom line

The custom physics engine is not a stopgap awaiting replacement by one of these four technologies — it correctly occupies the one layer none of them can fill. The real gap, if any, is a second, optional Vehicle-adapter backed by ArduPilot/PX4 SITL (+ JSBSim), sitting behind the existing gateway, for whenever real-hardware-fidelity validation is needed — not a technology swap-in at the physics layer itself.
