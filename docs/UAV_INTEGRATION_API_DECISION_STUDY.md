# UAV Integration API Decision Study

**Status:** v1, 2026-08-15 — audit only, no code changes.
**Scope:** Given a simulation-first platform where the execution backend (custom kinematics today, optionally JSBSim/PX4/ArduPilot SITL later, per the two companion studies) may or may not involve MAVLink at all, this study answers one narrow question: **how should the mission platform talk to whichever backend is active?** Candidates: MAVSDK, MAVROS/ROS 2, Pymavlink, and this repo's existing direct/raw MAVLink client (browser-side).

## Document family

| Doc | Question it answers |
|---|---|
| [`UAV_PHYSICS_LAYER_TECHNOLOGY_DECISION_STUDY.md`](./UAV_PHYSICS_LAYER_TECHNOLOGY_DECISION_STUDY.md) | Are DroneKit/MAVSDK/ROS2+MAVROS/Pymavlink physics engines? (No — none of them.) |
| [`AUTOPILOT_ARCHITECTURE_DECISION_STUDY.md`](./AUTOPILOT_ARCHITECTURE_DECISION_STUDY.md) | Which autopilot firmware belongs behind the simulation/real execution backend? |
| [`UAV_SIMULATION_ENGINE_DECISION_STUDY.md`](./UAV_SIMULATION_ENGINE_DECISION_STUDY.md) | How do we generate believable, deterministic UAV motion and sensor data? |
| **This document** | How does the mission platform talk to whichever backend is active? |

---

## 1. The question that has to be answered first: is a MAVLink client even needed?

**Not for the default backend.** Today, the mission platform's default execution path (`kinematik`'s custom engine) involves **no MAVLink at all** — `routes.py`'s `/plan` endpoint and its WebSocket telemetry stream are a plain REST/WS contract between the frontend and backend, with no MAVLink codec anywhere in that path. A MAVSDK/MAVROS/pymavlink decision only becomes relevant the moment a SITL-backed (JSBSim/PX4/ArduPilot, per the other two studies) or real-hardware backend is added — at that point, *something* has to speak MAVLink to it, since that's the protocol every candidate autopilot uses.

**One of the four candidates already exists and is already working**, for a narrower purpose: `Code/frontend/src/services/mavlinkEncoder.js`/`mavlinkDecoder.js`/`mavlinkCommandClient.js` already implement a real, standards-compliant MAVLink v1/v2 client **in the browser**, gated behind `VITE_MAVLINK_COMMANDS_ENABLED`, talking through `Code/gateway`'s byte relay to a real MAVLink peer (`fake_vehicle.py` in dev). This is not hypothetical — `mavlinkCommandClient.js` builds real `CommandLong`/`CommandInt`/mission-item messages with ack/retry handling. Any recommendation here has to account for what already exists, not just propose a clean-slate choice.

---

## 2. The four candidates, and the safety-relevant distinction between them

| Candidate | What it is | Already in this repo? |
|---|---|---|
| **MAVSDK** | High-level, actively-maintained plugin-based client SDK (Python bindings available) | No |
| **MAVROS / ROS 2 interfaces** | ROS 2 topic/service bridge to MAVLink (MAVROS), or PX4's native uXRCE-DDS bridge (non-MAVLink, PX4-only) | No — no ROS footprint anywhere in this codebase |
| **Pymavlink** | Low-level protocol library, message pack/unpack | Yes — dev/test-only (`Code/gateway/requirements-dev.txt`, `fake_vehicle.py`, gateway tests) |
| **Direct/raw MAVLink (existing)** | This repo's own browser-side codec + command client | Yes — production frontend code, gated by a feature flag |

**The safety-relevant finding, carried over from the autopilot study (§17):** the existing direct-MAVLink path issues commands **from the browser**, with the gateway deliberately not validating any of it. That's an acceptable posture today (nothing on the other end is a real aircraft) and should **not** be the trusted command path once real hardware — or even a higher-fidelity SITL backend whose behavior actually matters — is in the loop. This shapes the recommendation below more than any abstract SDK-quality comparison does.

---

## 3. Two distinct use cases, evaluated separately

Blending "which SDK is best overall" into one score hides an important split: **issuing trusted commands to a vehicle** and **scripting/orchestrating SITL test scenarios** are different jobs with different right answers.

### 3a. Server-side trusted command issuance (new capability, needed before real hardware)
This is a new, narrow, safety-relevant responsibility: a backend service that issues real MAVLink commands to a SITL or real vehicle, sitting behind the same validation/legality gates `flight_state.py` already enforces for the simulated `/plan` path. **MAVSDK-Python is recommended for this specific role** — its plugin-based abstractions (`Action`, `Telemetry`, `Mission`, `Offboard`) come with built-in ack/retry semantics and materially less boilerplate than hand-rolling the same thing in pymavlink, and it's actively maintained. This is new code either way (nothing server-side speaks MAVLink today), so there's no "already proven here" tax to pay by choosing MAVSDK over pymavlink for this one component.

### 3b. SITL orchestration / test-harness scripting (matches the hybrid simulation-engine recommendation)
Driving/scripting SITL scenarios (spinning up instances, injecting faults per the `SIM_*`-style parameters discussed in the autopilot study, orchestrating multi-vehicle test runs) is a different job, and **pymavlink is recommended here** — it's already a proven dependency in this exact role (`fake_vehicle.py` already does exactly this kind of raw protocol scripting), needs no new dependency, and low-level protocol access is actually an advantage for test-harness code that wants to construct specific, sometimes non-standard message sequences for fault-injection scenarios.

### 3c. Existing browser-side direct MAVLink
Keep it, unchanged, for what it already correctly does: telemetry display and dev-time command testing against the relay/fake-vehicle. **Do not extend it to be the trusted command path for real hardware** — that's exactly the gap 3a exists to close.

### 3d. MAVROS / ROS 2
Not recommended, for either use case. No ROS footprint exists anywhere in this codebase; adopting it means taking on an entire second ecosystem (DDS, launch files, a new language toolchain) that is poorly suited to this Windows-first Python/JS team, to solve a problem (talking to one MAVLink peer per vehicle) MAVSDK and pymavlink already solve without that cost. This conclusion is unchanged from both companion studies.

---

## 4. Weighted decision matrix

This blended matrix is a general-purpose signal, not the final word — §3 above is the actual recommendation, split by use case, because a single blended score obscures that MAVSDK and pymavlink are each the right answer for a *different* one of the two jobs.

| Criterion (weight) | MAVSDK | Pymavlink | Direct MAVLink (existing) | MAVROS / ROS 2 |
|---|--:|--:|--:|--:|
| Server-side command/safety-gate fit (20%) | 5 | 3 | 1 | 3 |
| Already proven in this repo (15%) | 2 | 5 | 5 | 1 |
| Windows/Python-team fit (15%) | 4 | 5 | 5 | 1 |
| SITL-orchestration/test-harness fit (15%) | 3 | 5 | 1 | 2 |
| Multi-UAV/fleet client management (10%) | 4 | 3 | 3 | 5 |
| Maintenance burden, 5=lowest (10%) | 4 | 4 | 4 | 2 |
| Ecosystem/documentation (8%) | 4 | 4 | 3 | 4 |
| Real-hardware readiness (7%) | 5 | 5 | 2 | 4 |
| **Weighted total (of 500 max)** | **382 (76.4%)** | **422 (84.4%)** | **293 (58.6%)** | **250 (50.0%)** |

Pymavlink's higher blended score is driven by "already proven" and "Windows/Python fit" — real advantages for most of what this platform needs. It does **not** override §3a's narrower, safety-weighted conclusion that MAVSDK is the better purpose-built tool specifically for the new trusted-command-issuance service, where its single highest-weighted criterion (safety-gate fit, 20%) favors it 5-to-3.

---

## 5. Final recommendation

- **New server-side trusted command service (before real hardware):** MAVSDK-Python.
- **SITL orchestration / test-harness / fault-injection scripting:** Pymavlink — no change from today, extend its existing role rather than replace it.
- **Existing browser-side telemetry/dev-command path:** keep as-is, explicitly not the trusted path for real hardware.
- **MAVROS / ROS 2:** rejected, consistent with both companion studies.
- **None of this is needed for the default (custom-kinematics) backend** — it stays exactly as it is, REST/WebSocket, no MAVLink involved, until a SITL or real backend is actually added per the other two studies.
