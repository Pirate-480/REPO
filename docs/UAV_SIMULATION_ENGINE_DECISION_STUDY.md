# UAV Simulation Engine — Physics/FDM Decision Study

**Status:** v1, 2026-08-15 — audit only, no code changes.
**Scope:** For a platform whose primary product is simulation (real-UAV support deferred), evaluates the actual physics/flight-dynamics-model candidates — Gazebo, JSBSim, Cosys-AirSim, this repo's existing custom kinematics, and a hybrid combination — against one question: **how do we generate believable, deterministic UAV motion and sensor data?** This is deliberately separate from the autopilot-vendor question (PX4 vs ArduPilot) and the integration-API question (MAVSDK vs pymavlink vs MAVROS) — see the document family below.

## Document family

| Doc | Question it answers |
|---|---|
| [`UAV_PHYSICS_LAYER_TECHNOLOGY_DECISION_STUDY.md`](./UAV_PHYSICS_LAYER_TECHNOLOGY_DECISION_STUDY.md) | Are DroneKit/MAVSDK/ROS2+MAVROS/Pymavlink physics engines? (No — none of them.) |
| [`AUTOPILOT_ARCHITECTURE_DECISION_STUDY.md`](./AUTOPILOT_ARCHITECTURE_DECISION_STUDY.md) | Which autopilot firmware belongs behind the simulation/real execution backend? (PX4 vs ArduPilot, §33 for the simulation-first-reweighted answer) |
| **This document** | How do we generate believable, deterministic UAV motion and sensor data? |
| [`UAV_INTEGRATION_API_DECISION_STUDY.md`](./UAV_INTEGRATION_API_DECISION_STUDY.md) | How does the mission platform talk to whichever backend is active? |

---

## 1. Executive summary

**Recommendation: a hybrid architecture — keep the existing custom kinematics engine as the always-on default, and add JSBSim (paired with whichever autopilot, per the companion study) as a selectively-invoked high-fidelity validation path.** This scores highest (88.8%) in the weighted matrix below, ahead of JSBSim alone (85.8%), pure custom (77.8%), Gazebo (62.4%), and Cosys-AirSim (47.0%). This is not a new conclusion — it's the same "Option B" already reached in the physics-layer companion study, now derived independently from a dedicated engine-vs-engine comparison rather than as a byproduct of evaluating MAVLink SDKs.

The key discriminator for this fleet specifically: it is fixed-wing, has zero camera/perception features anywhere in the codebase, and its own roadmap targets large-scale (thousands-of-aircraft) accelerated simulation. That combination favors a lightweight, headless, aerodynamically-specialized, cheaply-scalable engine (JSBSim) over a rendering-capable general robotics simulator (Gazebo) or a photorealistic perception simulator (Cosys-AirSim) — neither of the latter two's core strength (3D world rendering, camera/lidar simulation) is a requirement this platform has today.

---

## 2. What's actually being compared

| Term | What it is |
|---|---|
| Physics/rigid-body simulator | Integrates forces/torques into motion; may or may not render a 3D world | Gazebo |
| Flight-dynamics model (FDM) | Aerodynamics-specific equations of motion for an aircraft — lift/drag/thrust/moments from a parametric airframe model, no rendering | JSBSim |
| Photorealistic simulator | Rendering-first, physics and sensors secondary but often GPU-accelerated and high-fidelity | Cosys-AirSim |
| Kinematics engine | Directly integrates position/velocity/attitude from commanded values — no forces, no mass, no aerodynamics | This repo's `kinematik/physics.py` |

This distinction matters: `physics.py` is explicitly **kinematic, not dynamic** — `CoordinatedUAVEngine.update()` computes `vz = speed * sin(gamma)` directly from a commanded speed and a gamma clamp, never from thrust/drag/lift/mass. That's why it's fast, deterministic, and cheap at scale — and also why it can't answer questions like "how does this airframe actually respond to a wind gust" the way JSBSim or Gazebo can.

---

## 3. Gazebo

Actively developed under Open Robotics ("Gazebo Sim," successor to Gazebo Classic), pluggable physics backends (ODE/Bullet/DART/TPE), full 3D world rendering, rich sensor plugin ecosystem (camera, lidar, IMU/GPS noise models), ROS 2-native. Used as the modern multi-vehicle SITL environment for both PX4 (`gz_x500` etc.) and ArduPilot (`ardupilot_gz`).

- **Fidelity:** good general rigid-body physics; not fixed-wing-aerodynamics-specialized out of the box the way JSBSim is.
- **Determinism:** reasonable with fixed-step configuration, but rendering and plugin scheduling introduce more nondeterminism sources than a pure numerical integrator.
- **Cost at scale:** heavier per-instance (rendering, even headless, plus a fuller world/physics stack) — the wrong tradeoff for "thousands of simulated aircraft," this platform's own stated roadmap direction.
- **Windows fit:** Linux-first; workable via WSL2/Docker but not a smooth native Windows dev-loop experience, and this is a Windows dev environment.
- **Where it earns its cost:** camera/lidar/perception simulation. Nothing in this codebase currently needs that.

## 4. JSBSim

A pure, open-source flight-dynamics-model library (no rendering, no world model) — aerodynamic coefficients, engine models, ground reaction, integrated via a parametric XML airframe definition. Paired as an alternative FDM backend by both ArduPilot SITL and FlightGear; drivable standalone or headless.

- **Fidelity:** purpose-built for exactly this fleet's airframe class — fixed-wing aerodynamics. Directly comparable, at a much higher fidelity level, to what `physics.py` currently hand-approximates (coordinated-turn speed limiting, gamma-clamped climb).
- **Determinism:** a pure numerical integrator — the most deterministic of the three external candidates.
- **Cost at scale:** no GPU, minimal rendering/world overhead, headless by design — scales to many concurrent instances far more cheaply than Gazebo or Cosys-AirSim.
- **Windows fit:** a C++ library with no rendering dependency; builds and runs on Windows more readily than Gazebo or Unreal-based options.
- **Gap:** no native sensor-noise/perception model of its own — sensor synthesis is normally the connecting autopilot's job (ArduPilot/PX4's SITL layer generates synthetic GPS/IMU/etc. from JSBSim's state output), not something JSBSim does standalone. A JSBSim-only integration (with no autopilot in the loop) would need this built separately.

## 5. Cosys-AirSim

An actively maintained fork of Microsoft's now-archived AirSim (Microsoft ended official development in 2022), Unreal-Engine-based, photorealistic rendering, GPU-heavy, strong sensor modalities (GPU lidar, echo/sonar sensors, cameras), ROS 2 support.

- **Fidelity:** excellent for perception/vision-heavy work; not aerodynamics-specialized the way JSBSim is.
- **Cost at scale:** the heaviest of all candidates — Unreal Engine plus GPU-accelerated rendering per instance does not scale to "thousands of aircraft" in any realistic compute budget.
- **Fit:** the least-fitting candidate today, given this codebase has no camera/perception feature anywhere in it. Worth revisiting only if photorealistic sensor/perception simulation becomes an actual product requirement.

## 6. Other simulators (brief, for completeness)

- **FlightGear** — an open-source flight simulator, historically paired with JSBSim as its FDM; more of a visualization/training flight-sim than a robotics/CI-oriented multi-vehicle SITL tool. Not a fit for automated large-scale regression testing.
- **Webots** — a general-purpose robotics simulator with some UAV plugin support; less UAV-ecosystem-native than Gazebo, no particular advantage over it here.
- **X-Plane / RealFlight** — commercial, licensed flight simulators usable as ArduPilot SITL external physics backends. Licensing cost and closed-source nature rule them out for an open, CI-automatable pipeline.

None of these change the ranking below; they're noted to confirm the comparison isn't missing an obvious candidate.

## 7. Custom kinematics (this repo, status quo)

Already covered in depth in the physics-layer companion study. Profile, for this comparison specifically: fast, fully deterministic, zero external process/GPU cost, already integrated and proven for this fleet's actual command set (taxi/takeoff/climb/loiter/join/leave/dive/RTB) — but kinematic, not dynamic (no forces, no real aerodynamics, no wind/drag model, no sensor model at all — its outputs *are* ground truth by construction).

## 8. Hybrid (custom + JSBSim, selectively invoked)

Keep the custom kinematics engine as the always-on default (mission planning, UI responsiveness, large-fleet scale, zero marginal compute cost per aircraft) and add a JSBSim-backed path invoked only for specific higher-fidelity validation runs — e.g., "does this staged-takeoff behavior actually hold up against a real aerodynamic model," or pre-flight-test confidence building before the eventual HITL/real-flight phases described in the autopilot study. This is additive, not a replacement, and matches the Vehicle-adapter abstraction already in place: the mission platform doesn't need to know or care which engine is answering a given mission's physics.

---

## 9. Weighted decision matrix

Weights reflect this fleet's actual profile: fixed-wing, no perception requirement, large-scale/many-aircraft roadmap, Windows-first dev team, existing custom engine already working.

| Criterion (weight) | Gazebo | JSBSim | Cosys-AirSim | Custom (status quo) | Hybrid (custom + JSBSim) |
|---|--:|--:|--:|--:|--:|
| Physics/aerodynamic fidelity (15%) | 4 | 5 | 4 | 2 | 5 |
| Determinism (12%) | 3 | 5 | 3 | 5 | 5 |
| Multi-UAV scalability at low compute cost (15%) | 3 | 5 | 1 | 5 | 5 |
| Sensor/perception simulation (8%) | 5 | 2 | 5 | 1 | 2 |
| Fixed-wing-specific fit (10%) | 3 | 5 | 3 | 3 | 5 |
| Windows dev/CI friendliness (10%) | 2 | 4 | 1 | 5 | 4 |
| Integration effort with existing engine (15%) | 2 | 3 | 1 | 5 | 4 |
| GPU/compute cost, 5=cheapest (8%) | 2 | 5 | 1 | 5 | 5 |
| Ecosystem maturity (7%) | 5 | 4 | 3 | 3 | 4 |
| **Weighted total (of 500 max)** | **312 (62.4%)** | **429 (85.8%)** | **235 (47.0%)** | **389 (77.8%)** | **444 (88.8%)** |

---

## 10. Recommendation

1. **Do not adopt Gazebo or Cosys-AirSim today.** Both are excellent, mature engines — for a perception-heavy or photorealistic-vision use case this codebase does not have. Revisit Gazebo specifically if/when camera/lidar simulation becomes an actual requirement; Cosys-AirSim only if photorealistic rendering specifically (not just perception) becomes a requirement.
2. **Keep the custom kinematics engine as the default.** It already covers this fleet's real behavior set, deterministically, at effectively zero marginal cost per simulated aircraft — the property that matters most for a "thousands of aircraft" roadmap.
3. **Add JSBSim as a selectively-invoked validation path, paired with whichever autopilot is chosen per the companion study.** This is the one change worth planning for: a JSBSim-backed adapter, run on-demand for higher-fidelity validation of specific behaviors (starting with the staged-Takeoff behavior flagged as a real integration risk in the autopilot study), not as a wholesale replacement of the default engine.
4. **This does not change anything about the mission/routing layer.** Exactly as established in the other two studies, the Vehicle-adapter boundary means the engine choice is swappable per-mission without touching `routes.py`, `timeline_store.py`, `flight_state.py`, or `uav_adapter.py`.
